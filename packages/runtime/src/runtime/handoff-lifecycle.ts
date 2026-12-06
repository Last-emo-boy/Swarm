import type { RuntimeHost } from "./types.js";
import { randomUUID } from "node:crypto";
import type { SwarmEnvelope } from "@swarm/protocol";
import { createEnvelope } from "@swarm/protocol";
import type { ToolResult } from "@swarm/protocol";
import type { HandoffSessionRecord } from "@swarm/storage";
import type { HandoffEnvelopeDirection, WorkerOwnershipProtocol } from "./types.js";

  export function takeBackActiveHandoffsImpl(host: RuntimeHost, sessionId: string): void {
    for (const handoff of host.handoffStore.listRecent(20).filter((item) => item.parent_session_id === sessionId && item.status === "active")) {
      host.takeBackHandoff(handoff.handoff_id);
    }
  }

  export function takeBackHandoffImpl(host: RuntimeHost, handoffId: string): HandoffSessionRecord {
    const existing = host.handoffStore.get(handoffId);
    if (!existing) {
      throw new Error(`Unknown handoff: ${handoffId}`);
    }
    if (existing.status !== "active") {
      return existing;
    }
    const previousOwner = existing.owner_agent_id ?? `worker:${existing.worker_id}`;
    const session = host.sessionStore.get(existing.parent_session_id);
    const takeBackEnvelope = createEnvelope({
      swarm_id: session?.swarm_id ?? `swarm_${existing.parent_session_id}`,
      session_id: existing.parent_session_id,
      task_id: existing.handoff_id,
      from: { agent_id: "main_swarm", role: "controller" },
      to: { agent_id: previousOwner, role: "worker" },
      type: "handoff.take_back",
      intent: "handoff.ownership.take_back",
      payload: {
        handoff_id: existing.handoff_id,
        worker_id: existing.worker_id,
        requester_agent_id: "main_swarm",
        reason: "Taken back by main Swarm.",
        previous_owner: previousOwner,
        resulting_owner: "main_swarm",
        owner_agent_id: previousOwner,
        target_agent_spec_id: existing.target_agent_spec_id,
        protocol: "local_handoff_ownership_protocol"
      },
      correlation_id: existing.request_envelope_id ?? existing.accept_envelope_id ?? existing.handoff_id,
      reply_to: existing.accept_envelope_id ?? existing.request_envelope_id,
      trace: {
        trace_id: existing.parent_session_id,
        span_id: `span_handoff_take_back_${randomUUID()}`
      }
    });
    host.router.receive(takeBackEnvelope);
    const handoff = host.handoffStore.takeBack(handoffId, {
      requester_agent_id: "main_swarm",
      reason: "Taken back by main Swarm.",
      envelope_id: takeBackEnvelope.id
    });
    const worker = host.workerStateStore.requestStop(handoff.worker_id);
    host.events.emitEvent({ type: "worker", worker, status: worker.status, message: "Handoff taken back by main Swarm." });
    host.events.emitEvent({ type: "handoff_taken_back", handoff });
    return handoff;
  }

  export async function continueAgentImpl(host: RuntimeHost, workerId: string, message: string, options: { runInBackground?: boolean } = {}): Promise<ToolResult> {
    const worker = host.workerStateStore.get(workerId);
    if (!worker) {
      throw new Error(`Unknown worker: ${workerId}`);
    }
    if (worker.status === "running" || worker.status === "pending") {
      throw new Error(`Worker is still active: ${workerId}. Wait for it to finish or stop it before starting a continuation.`);
    }
    host.events.emitEvent({
      type: "controller",
      id: `worker_continue_${randomUUID()}`,
      action: "worker_continuation",
      reason: `Continuation requested for ${worker.worker_id}`,
      instruction: message,
      details: {
        worker_id: worker.worker_id,
        worker_status: worker.status,
        worker_session_id: worker.worker_session_id,
        handoff_id: worker.handoff_id
      }
    });
    if (worker.handoff_id) {
      host.events.emitEvent({
        type: "handoff_message",
        session_id: worker.parent_session_id,
        handoff_id: worker.handoff_id,
        worker_id: worker.worker_id,
        message
      });
    }
    const workspaceFreshness = host.renderWorkspaceFreshnessContract({
      sessionId: worker.parent_session_id,
      fileScope: worker.file_scope,
      reason: "continuing a previous worker"
    });
    return host.invokeAgent({
      parent_session_id: worker.parent_session_id,
      requested_by: "main_swarm",
      capability: worker.capability,
      task: message,
      context: [
        workspaceFreshness,
        `Continuation of worker ${worker.worker_id}.`,
        worker.agent_spec_id ? `Previous agent spec: ${worker.agent_spec_id}.` : undefined,
        worker.invocation_mode ? `Previous invocation mode: ${worker.invocation_mode}.` : undefined,
        worker.handoff_id ? `Previous handoff: ${worker.handoff_id}.` : undefined,
        worker.worker_session_id ? `Previous worker session: ${worker.worker_session_id}. Reuse its transcript as historical context, but refresh workspace facts before relying on it.` : undefined,
        worker.task_packet ? `Previous task packet:\n${JSON.stringify(worker.task_packet, null, 2)}` : undefined,
        worker.last_result ? `Previous result:\n${worker.last_result}` : undefined
      ].filter(Boolean).join("\n\n"),
      preferred_agent_spec_id: worker.agent_spec_id,
      preferred_mode: options.runInBackground ? "parallel" : worker.invocation_mode === "handoff" ? "handoff" : "call_subagent",
      file_scope: worker.file_scope,
      prior_worker_session_id: worker.worker_session_id,
      permission_snapshot: worker.task_packet?.permission_context,
      spawn_reason: `Continuation requested for ${worker.worker_id}`
    });
  }

  export async function dispatchHandoffProtocolEnvelopeImpl(host: RuntimeHost, ownership: WorkerOwnershipProtocol, type: SwarmEnvelope["type"], intent: string, payload: Record<string, unknown>, options: { replyTo?: string; correlationId?: string; idempotencyKey?: string } = {}): Promise<SwarmEnvelope> {
    const envelope = host.createHandoffProtocolEnvelope(
      ownership,
      type,
      intent,
      payload,
      "main_to_worker",
      options
    );
    try {
      await host.router.dispatch(envelope);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      host.events.emitEvent({ type: "log", level: "warn", message: `Handoff protocol dispatch failed for ${ownership.handoff_id ?? ownership.worker_id}: ${message}` });
    }
    return envelope;
  }

  export function receiveHandoffProtocolEnvelopeImpl(host: RuntimeHost, ownership: WorkerOwnershipProtocol, type: SwarmEnvelope["type"], intent: string, payload: Record<string, unknown>, options: { replyTo?: string; correlationId?: string; idempotencyKey?: string } = {}): SwarmEnvelope {
    const envelope = host.createHandoffProtocolEnvelope(
      ownership,
      type,
      intent,
      payload,
      "worker_to_main",
      options
    );
    host.router.receive(envelope);
    return envelope;
  }

  export function createHandoffProtocolEnvelopeImpl(host: RuntimeHost, ownership: WorkerOwnershipProtocol, type: SwarmEnvelope["type"], intent: string, payload: Record<string, unknown>, direction: HandoffEnvelopeDirection, options: { replyTo?: string; correlationId?: string; idempotencyKey?: string } = {}): SwarmEnvelope {
    const handoffId = ownership.handoff_id;
    if (!handoffId) {
      throw new Error(`Cannot emit ${type} without a handoff id.`);
    }
    const from = direction === "main_to_worker"
      ? { agent_id: "main_swarm", role: "controller" }
      : { agent_id: ownership.worker_actor_id, role: "worker", capability: ownership.capability };
    const to = direction === "main_to_worker"
      ? { agent_id: ownership.worker_actor_id, role: "worker", capability: ownership.capability }
      : { agent_id: "main_swarm", role: "controller" };
    return createEnvelope({
      swarm_id: ownership.assignment.swarm_id,
      session_id: ownership.assignment.session_id,
      task_id: handoffId,
      from,
      to,
      type,
      intent,
      payload: {
        handoff_id: handoffId,
        worker_id: ownership.worker_id,
        target_agent_id: ownership.worker_actor_id,
        agent_spec_id: ownership.agent_spec_id,
        target_agent_spec_id: ownership.agent_spec_id,
        invocation_mode: ownership.invocation_mode,
        assignment_envelope_id: ownership.assignment.id,
        protocol: "local_handoff_ownership_protocol",
        ...payload
      },
      correlation_id: options.correlationId ?? options.replyTo ?? ownership.assignment.id,
      reply_to: options.replyTo,
      idempotency_key: options.idempotencyKey,
      routing: direction === "main_to_worker" ? { mode: "direct" } : undefined,
      trace: {
        trace_id: ownership.assignment.trace?.trace_id ?? ownership.assignment.session_id,
        span_id: `span_handoff_${type.replace(/[^a-z0-9]+/gi, "_")}_${randomUUID()}`,
        parent_span_id: ownership.assignment.trace?.span_id
      }
    });
  }
