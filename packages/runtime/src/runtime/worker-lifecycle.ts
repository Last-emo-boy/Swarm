import type { RuntimeHost } from "./types.js";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import type { AgentCard, SwarmEnvelope, SwarmPolicy } from "@swarm/protocol";
import { createEnvelope } from "@swarm/protocol";
import { makeWorkerIdentity } from "@swarm/storage";
import { writeTaskOutput } from "@swarm/storage";
import { builtinAgents } from "../builtin-agents.js";
import type { SessionOutcome } from "../events.js";
import type { AgentInvocationRequest, AgentSpawnDecision, AgentSpec, AgentTaskPacket } from "@swarm/tooling/extensions";
import type { WorkerRecord } from "@swarm/storage";
import { delay, uniqueStrings, parseJsonObject, firstLine } from "../common-utilities.js";
import { createLocalPolicy } from "../policy-configuration.js";
import { normalizeAgentSpawnDecision } from "../worker-identity.js";
import { handleRuntimeChildTransportMessage } from "../child-transport.js";
import { CONTROL_PLANE_MAX_OUTPUT_TOKENS, WORKER_SLOT_POLL_MS, type WorkerOwnershipProtocol } from "./types.js";

  export async function dispatchWorkerOwnershipAssignmentImpl(host: RuntimeHost, input: {
    worker: WorkerRecord;
    spec: AgentSpec;
    request: AgentInvocationRequest;
    decision: AgentSpawnDecision;
    taskPacket: AgentTaskPacket;
    handoffId?: string;
  }): Promise<WorkerOwnershipProtocol> {
    const workerActorId = `worker:${input.worker.worker_id}`;
    const session = host.sessionStore.get(input.request.parent_session_id);
    const swarmId = session?.swarm_id ?? `swarm_${input.request.parent_session_id}`;
    host.registry.register({
      agent_id: workerActorId,
      name: input.worker.display_name,
      role: input.worker.role_title ?? input.spec.role,
      capabilities: uniqueStrings([input.request.capability, input.spec.id, ...input.spec.capabilities]),
      status: "idle",
      load: {
        running_tasks: 0,
        max_tasks: 1
      },
      reliability: {
        success_rate: 1,
        avg_latency_ms: 0
      },
      metadata: {
        kind: "local_worker_adapter",
        worker_id: input.worker.worker_id,
        parent_session_id: input.request.parent_session_id,
        agent_spec_id: input.spec.id,
        invocation_mode: input.decision.invocation_mode,
        handoff_id: input.handoffId,
        write_policy: input.taskPacket.write_policy,
        file_scope: input.taskPacket.file_scope
      }
    });

    const assignment = createEnvelope({
      swarm_id: swarmId,
      session_id: input.request.parent_session_id,
      task_id: input.worker.worker_id,
      from: { agent_id: "main_swarm", role: "controller" },
      to: { agent_id: workerActorId, role: input.spec.role, capability: input.request.capability },
      type: "task.assign",
      intent: "worker.assignment",
      idempotency_key: `${swarmId}:${input.request.parent_session_id}:${input.worker.worker_id}:task.assign`,
      payload: {
        worker_id: input.worker.worker_id,
        owner_agent_id: workerActorId,
        parent_session_id: input.request.parent_session_id,
        capability: input.request.capability,
        objective: input.request.task,
        agent_spec_id: input.spec.id,
        invocation_mode: input.decision.invocation_mode,
        handoff_id: input.handoffId,
        decision: input.decision,
        task_packet: input.taskPacket,
        file_scope: input.taskPacket.file_scope,
        write_policy: input.taskPacket.write_policy,
        requested_by: input.request.requested_by,
        spawn_reason: input.request.spawn_reason,
        protocol: "local_worker_actor_adapter"
      },
      routing: { mode: "direct" },
      trace: {
        trace_id: input.request.parent_session_id,
        span_id: `span_worker_assign_${input.worker.worker_id}`
      }
    });

    try {
      await host.router.dispatch(assignment);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      host.events.emitEvent({ type: "log", level: "warn", message: `Worker assignment dispatch failed for ${input.worker.worker_id}: ${message}` });
    }

    const assignmentDelivered = host.agentActorStore
      .listMailboxMessages(workerActorId, "inbox", { limit: 50 })
      .some((message) =>
        message.envelope_id === assignment.id &&
        (message.status === "delivered" || message.status === "acked")
      );

    return {
      worker_id: input.worker.worker_id,
      worker_actor_id: workerActorId,
      assignment,
      assignment_delivered: assignmentDelivered,
      capability: input.request.capability,
      agent_spec_id: input.spec.id,
      invocation_mode: input.decision.invocation_mode,
      handoff_id: input.handoffId
    };
  }

  export function emitWorkerProtocolEnvelopeImpl(host: RuntimeHost, ownership: WorkerOwnershipProtocol, type: SwarmEnvelope["type"], intent: string, payload: Record<string, unknown>): SwarmEnvelope {
    const envelope = createEnvelope({
      swarm_id: ownership.assignment.swarm_id,
      session_id: ownership.assignment.session_id,
      task_id: ownership.assignment.task_id,
      from: { agent_id: ownership.worker_actor_id, role: "worker", capability: ownership.capability },
      to: { agent_id: "main_swarm", role: "controller" },
      type,
      intent,
      payload: {
        worker_id: ownership.worker_id,
        owner_agent_id: ownership.worker_actor_id,
        agent_spec_id: ownership.agent_spec_id,
        invocation_mode: ownership.invocation_mode,
        handoff_id: ownership.handoff_id,
        assignment_envelope_id: ownership.assignment.id,
        protocol: "local_worker_actor_adapter",
        ...payload
      },
      correlation_id: ownership.assignment.correlation_id ?? ownership.assignment.id,
      reply_to: ownership.assignment.id,
      trace: {
        trace_id: ownership.assignment.trace?.trace_id ?? ownership.assignment.session_id,
        span_id: `span_worker_${type.replace(/[^a-z0-9]+/gi, "_")}_${randomUUID()}`,
        parent_span_id: ownership.assignment.trace?.span_id
      }
    });
    host.router.receive(envelope);
    return envelope;
  }

  export async function compactWorkerResultForParentImpl(host: RuntimeHost, input: {
    parentSessionId: string;
    workerId: string;
    workerSessionId: string;
    specId: string;
    status: string;
    content: string;
    outcome?: SessionOutcome;
  }): Promise<{ summary: string; content: string; outputRef: string }> {
    const ref = await writeTaskOutput({
      sessionId: input.parentSessionId,
      taskId: `${input.workerId}.result`,
      attempt: 0,
      content: input.content
    });
    const outcome = input.outcome;
    const changed = outcome?.changed_files?.length
      ? `Changed files: ${outcome.changed_files.slice(0, 12).join(", ")}${outcome.changed_files.length > 12 ? `, +${outcome.changed_files.length - 12}` : ""}`
      : undefined;
    const tests = outcome?.tests_run?.length
      ? `Tests run: ${outcome.tests_run.slice(0, 8).join("; ")}${outcome.tests_run.length > 8 ? `; +${outcome.tests_run.length - 8}` : ""}`
      : undefined;
    const artifacts = outcome?.intermediate_artifacts?.length
      ? `Artifacts: ${outcome.intermediate_artifacts.slice(0, 8).join(", ")}${outcome.intermediate_artifacts.length > 8 ? `, +${outcome.intermediate_artifacts.length - 8}` : ""}`
      : undefined;
    const summary = firstLine(outcome?.final_summary ?? input.content) || `${input.specId} ${input.status}`;
    const question = outcome?.human_action ? `Needs the user's decision: ${outcome.human_action}` : undefined;
    const content = [
      `Worker ${input.workerId} (${input.specId}) ${input.status}: ${summary}`,
      question,
      `Worker session: ${input.workerSessionId}`,
      changed,
      tests,
      artifacts,
      `Full worker result: ${ref.path}`
    ].filter(Boolean).join("\n");
    return { summary, content, outputRef: ref.path };
  }

  export function checkWorkerBudgetImpl(host: RuntimeHost, parentSessionId: string): void {
    const { maxAgents } = host.workerLimits(parentSessionId);
    const activeWorkers = host.listActiveWorkers(parentSessionId);
    const active = activeWorkers.length;
    const running = activeWorkers.filter((worker) => worker.status === "running").length;
    const pending = activeWorkers.filter((worker) => worker.status === "pending").length;
    if (active >= maxAgents) {
      host.auditStore.append({
        session_id: parentSessionId,
        actor_type: "policy",
        actor_id: "resource_manager",
        action: "agent.spawn",
        resource: { active, running, pending, max_agents: maxAgents },
        risk_class: "r1",
        decision: "blocked",
        reason: `Worker budget exceeded: ${active}/${maxAgents}`
      });
      throw new Error(`Worker budget exceeded for ${parentSessionId}: ${active}/${maxAgents}`);
    }
  }

  export function workerLimitsImpl(host: RuntimeHost, parentSessionId: string): { maxAgents: number; maxParallelTasks: number } {
    const row = host.sessionStore.get(parentSessionId);
    const policy = row ? JSON.parse(row.policy_json) as SwarmPolicy : createLocalPolicy(host.settings);
    return {
      maxAgents: policy.budget?.max_agents ?? policy.max_agents ?? host.settings.runtime.maxAgents,
      maxParallelTasks: policy.max_parallel_tasks ?? policy.max_concurrency ?? host.settings.runtime.maxParallelTasks
    };
  }

  export function listActiveWorkersImpl(host: RuntimeHost, parentSessionId: string): WorkerRecord[] {
    return host.workerStateStore
      .listByParent(parentSessionId)
      .filter((worker) => worker.status === "pending" || worker.status === "running")
      .sort((left, right) => left.created_at.localeCompare(right.created_at) || left.worker_id.localeCompare(right.worker_id));
  }

  export function workerSlotBlockedReasonImpl(host: RuntimeHost, running: number, maxParallelTasks: number, queued: number): string {
    return `Waiting for a worker slot: running ${running}/${maxParallelTasks}, queued ${queued}`;
  }

  export async function waitForWorkerSlotImpl(host: RuntimeHost, parentSessionId: string, workerId: string, maxParallelTasks: number): Promise<WorkerRecord | undefined> {
    while (!host.disposed) {
      const worker = host.workerStateStore.get(workerId);
      if (!worker) {
        return undefined;
      }
      if (worker.status === "running") {
        return worker;
      }
      if (worker.status !== "pending") {
        return worker;
      }
      const activeWorkers = host.listActiveWorkers(parentSessionId);
      const running = activeWorkers.filter((item) => item.status === "running").length;
      const pendingWorkers = activeWorkers.filter((item) => item.status === "pending");
      const queueIndex = pendingWorkers.findIndex((item) => item.worker_id === workerId);
      if (queueIndex === -1) {
        return host.workerStateStore.get(workerId);
      }
      const blockedReason = host.workerSlotBlockedReason(running, maxParallelTasks, pendingWorkers.length);
      if (worker.blocked_reason !== blockedReason) {
        const updated = host.workerStateStore.setResult({
          worker_id: workerId,
          status: "pending",
          blocked_reason: blockedReason
        });
        host.events.emitEvent({ type: "worker", worker: updated, status: updated.status, message: blockedReason });
      }
      if (running < maxParallelTasks && queueIndex === 0) {
        const admitted = host.workerStateStore.setResult({
          worker_id: workerId,
          status: "running",
          blocked_reason: null
        });
        host.events.emitEvent({
          type: "queue",
          queue: "worker_slots",
          operation: "dequeue",
          id: workerId,
          size: Math.max(0, pendingWorkers.length - 1),
          session_id: parentSessionId,
          message: `Worker slot granted: running ${running + 1}/${maxParallelTasks}`
        });
        return admitted;
      }
      await delay(WORKER_SLOT_POLL_MS);
    }
    return host.workerStateStore.setResult({
      worker_id: workerId,
      status: "stopped",
      last_result: "Runtime disposed before the worker could start."
    });
  }

  export async function decideAgentSpawnImpl(host: RuntimeHost, request: AgentInvocationRequest): Promise<AgentSpawnDecision> {
    try {
      const response = await host.provider.generateText({
        model: host.provider.workerModel,
        system: [{
          text: [
            "You are the main Swarm controller deciding how to dispatch an internal agent request.",
            "The user only talks to the main Swarm. Subagents and handoffs are internal implementation details.",
            "Choose the best fixed agent_spec_id and invocation mode using the available specs.",
            "agent_spec_id controls the tool surface, write policy, and budget. It must be one of the available specs.",
            "Generate a fresh worker identity for this task without changing the selected fixed spec.",
            "Return exactly one JSON object with keys: agent_spec_id, invocation_mode, reason, confidence, display_name, role_title, persona_brief.",
            "invocation_mode must be one of: call_subagent, handoff, parallel.",
            "display_name must be a short human name in ASCII, using English or romanized Japanese, 2-16 characters.",
            "role_title must be a concrete task-specific role title in ASCII, 2-32 characters, such as Diff Investigator or Cache Analyst.",
            "persona_brief must be one concise sentence describing this worker's operating style for only the current task; do not mention persistence, memory, or future recall.",
            "Use handoff only when a focused specialist should own a segment across multiple tool turns.",
            "Use call_subagent for bounded research, review, implementation, or verification whose result returns to main Swarm.",
            "Use parallel only when the request describes independent side work that can run in the background while the main agent continues.",
            "Prefer read_only agents for exploration, review, critique, and verification.",
            "Choose scoped_write or workspace_write agents only when the task genuinely requires edits and the request includes an appropriate file_scope or the task is explicitly self-improvement.",
            "Do not escalate a read-only request to a writer agent just because the target capability is vague.",
            "Respect preferred_agent_spec_id or preferred_mode when it is appropriate, but explain the choice.",
            "Do not include Markdown fences or prose outside JSON."
          ].join(" "),
          cache: true
        }],
        user: [
          {
            text: JSON.stringify({
              available_agent_specs: host.listAgentSpecs().map((spec) => ({
                id: spec.id,
                role: spec.role,
                description: spec.description,
                when_to_use: spec.when_to_use,
                capabilities: spec.capabilities,
                write_policy: spec.write_policy,
                budget: spec.default_budget,
                output_contract: spec.output_contract
              }))
            }, null, 2),
            cache: true
          },
          {
            text: JSON.stringify({ request }, null, 2),
            cache: false
          }
        ],
        usage: {
          sessionId: request.parent_session_id,
          purpose: "agent_spawn_decision"
        },
        responseFormat: "json_object",
        maxOutputTokens: CONTROL_PLANE_MAX_OUTPUT_TOKENS
      });
      return normalizeAgentSpawnDecision(parseJsonObject(response), request, host.listAgentSpecs());
    } catch (error) {
      const preferred = request.preferred_agent_spec_id && host.getAgentSpec(request.preferred_agent_spec_id)
        ? request.preferred_agent_spec_id
        : "researcher";
      return {
        agent_spec_id: preferred,
        invocation_mode: request.preferred_mode ?? "call_subagent",
        reason: `LLM dispatch decision failed; using fallback spec ${preferred}: ${error instanceof Error ? error.message : String(error)}`,
        confidence: 0,
        ...makeWorkerIdentity({
          worker_id: `fallback:${request.parent_session_id}:${request.task}`,
          agent_spec_id: preferred,
          capability: request.capability
        })
      };
    }
  }

  export function spawnBuiltinsImpl(host: RuntimeHost, workspace: string): void {
    const childEntryJs = resolve(dirname(fileURLToPath(import.meta.url)), "./agents/child-entry.js");
    const childEntry = existsSync(childEntryJs) ? childEntryJs : resolve(dirname(fileURLToPath(import.meta.url)), "./agents/child-entry.ts");
    for (const card of builtinAgents) {
      host.spawnAgent(card, childEntry, workspace);
    }
  }

  export function spawnAgentImpl(host: RuntimeHost, card: AgentCard, childEntry: string, workspace: string): void {
    const child = fork(childEntry, [], {
      execArgv: [],
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      env: {
        ...process.env,
        SWARM_AGENT_SPEC: JSON.stringify(card),
        SWARM_WORKSPACE: workspace,
        SWARM_DEBUG: process.env.SWARM_DEBUG ?? "",
        SWARM_DEBUG_LEVEL: process.env.SWARM_DEBUG_LEVEL ?? "",
        SWARM_DEBUG_SESSION_ID: host.debugSessionId ?? ""
      }
    });

    child.on("message", (message: unknown) => {
      handleRuntimeChildTransportMessage({
        disposed: host.disposed,
        message,
        child,
        router: host.router,
        events: host.events,
        forwardToAddressedAgent: (envelope) => host.forwardToAddressedAgent(envelope)
      });
    });
    child.on("exit", (code) => {
      if (host.disposed) {
        host.debug?.debug("agent", `${card.agent_id} exited during runtime dispose code=${code ?? "unknown"}`);
        return;
      }
      host.registry.updateStatus(card.agent_id, "offline");
      host.events.emitEvent({
        type: "log",
        level: code === 0 ? "info" : "warn",
        message: `${card.agent_id} exited with code ${code ?? "unknown"}`
      });
    });
    child.on("error", (error) => {
      if (host.disposed) {
        host.debug?.debug("agent", `${card.agent_id} child error during runtime dispose: ${error.message}`);
        return;
      }
      host.registry.updateStatus(card.agent_id, "degraded");
      host.events.emitEvent({ type: "error", message: `${card.agent_id}: ${error.message}` });
    });

    host.children.push(child);
    host.registry.register({ ...card, status: "idle", load: { ...card.load, running_tasks: 0 } }, child);
  }

  export function forwardToAddressedAgentImpl(host: RuntimeHost, envelope: SwarmEnvelope): void {
    const addresses = Array.isArray(envelope.to) ? envelope.to : [envelope.to];
    for (const address of addresses) {
      if (!address.agent_id || address.agent_id === "orchestrator") {
        continue;
      }
      const target = host.registry.get(address.agent_id);
      target?.process?.send(envelope);
    }
  }

  export function markActiveWorkStoppedImpl(host: RuntimeHost, reason: string): void {
    const timestamp = new Date().toISOString();
    const sessionIds = new Set<string>();
    if (host.activeCodingLoopSessionId) {
      sessionIds.add(host.activeCodingLoopSessionId);
    }
    if (host.activeSwarmSession?.session_id) {
      sessionIds.add(host.activeSwarmSession.session_id);
    }
    try {
      for (const sessionId of host.ownedSessionIds) {
        sessionIds.add(sessionId);
      }
      for (const sessionId of sessionIds) {
        const row = host.sessionStore.get(sessionId);
        if (row?.status === "running") {
          host.sessionStore.setFinalOutput(sessionId, reason, "cancelled");
        }
      }

      const runningWorkers = host.workerStateStore.listRecent(1000).filter((worker) =>
        (worker.status === "running" || worker.status === "pending") &&
        (sessionIds.has(worker.parent_session_id) || (worker.worker_session_id ? sessionIds.has(worker.worker_session_id) : false))
      );
      for (const worker of runningWorkers) {
        const stopped = host.workerStateStore.setResult({
          worker_id: worker.worker_id,
          status: "stopped",
          last_result: reason
        });
        host.runAttemptStore.upsert({
          session_id: stopped.parent_session_id,
          task_id: stopped.worker_id,
          runner_id: stopped.agent_spec_id ?? stopped.capability,
          kind: "worker_run",
          status: "stopped",
          attempt: 1,
          title: stopped.objective,
          terminal_reason: reason,
          workspace_path: host.workspaceForSession(stopped.parent_session_id),
          metadata: { worker_id: stopped.worker_id, dispose_at: timestamp }
        });
        if (stopped.worker_session_id) {
          host.sessionStore.setFinalOutput(stopped.worker_session_id, reason, "cancelled");
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      host.debug?.warn("runtime", `failed to mark active work stopped during dispose: ${message}`);
    }
  }
