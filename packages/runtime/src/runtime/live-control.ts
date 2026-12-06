import type { RuntimeHost } from "./types.js";
import { randomUUID } from "node:crypto";
import type { SwarmEnvelope, SwarmSession } from "@swarm/protocol";
import type { ControllerLiveDecision } from "../swarm-controller.js";
import { createSourceUserMessageEnvelope, type SourceAdapterTrustLevel } from "../source-adapter.js";
import { parseJsonObject } from "../common-utilities.js";
import { normalizeLiveControlRequestId } from "../blackboard-live-control.js";
import { type ActiveLiveControlResult, type ActiveLiveTarget, CONTROL_PLANE_MAX_OUTPUT_TOKENS, NO_ACTIVE_INTERRUPT_MESSAGE, NO_ACTIVE_LIVE_REPLY_MESSAGE } from "./types.js";

  export function getActiveLiveTargetImpl(host: RuntimeHost): ActiveLiveTarget | undefined {
    if (host.activeCodingLoop && host.activeCodingLoopSessionId) {
      return {
        route: "coding_loop",
        session_id: host.activeCodingLoopSessionId
      };
    }
    if (host.activeSwarmSession?.session_id) {
      return {
        route: "full_swarm",
        session_id: host.activeSwarmSession.session_id
      };
    }
    return undefined;
  }

  export async function sendUserMessageImpl(host: RuntimeHost, content: string, options: {
    sessionId?: string;
    requestId?: string;
    source?: string;
    sourceId?: string;
    sourceRoute?: string;
    sourceMode?: string;
    sourceMetadata?: Record<string, unknown>;
    correlationId?: string;
  } = {}): Promise<ActiveLiveControlResult> {
    const requestId = normalizeLiveControlRequestId(options.requestId);
    const cached = requestId ? host.liveControlResults.get(requestId) : undefined;
    if (cached) {
      return { ...cached, duplicate: true };
    }
    const target = host.requireActiveLiveTarget(options.sessionId);
    await host.recordSourceUserMessage(content, {
      source: options.source ?? "runtime",
      route: options.sourceRoute ?? "runtime.live.message",
      mode: options.sourceMode ?? target.route,
      sessionId: target.session_id,
      requestId,
      correlationId: options.correlationId,
      sourceId: options.sourceId ?? "runtime.live",
      metadata: options.sourceMetadata
    });
    const control = await host.controller.submitUserMessage(content, "next", requestId);
    const result: ActiveLiveControlResult = {
      ...target,
      request_id: requestId,
      control
    };
    host.rememberLiveControlResult(requestId, result);
    return result;
  }

  export function requestInterruptImpl(host: RuntimeHost, content = "User requested an interrupt. Reassess the current work before continuing.", options: {
      sessionId?: string;
      requestId?: string;
      source?: string;
      sourceId?: string;
      sourceRoute?: string;
      sourceMode?: string;
      sourceMetadata?: Record<string, unknown>;
      correlationId?: string;
    } = {}): ActiveLiveControlResult {
    const requestId = normalizeLiveControlRequestId(options.requestId);
    const cached = requestId ? host.liveControlResults.get(requestId) : undefined;
    if (cached) {
      return { ...cached, duplicate: true };
    }
    const target = host.requireInterruptTarget(options.sessionId);
    void host.recordSourceUserMessage(content, {
      source: options.source ?? "runtime",
      route: options.sourceRoute ?? "runtime.live.interrupt",
      mode: options.sourceMode ?? target.route,
      sessionId: target.session_id,
      requestId,
      correlationId: options.correlationId,
      sourceId: options.sourceId ?? "runtime.live",
      metadata: options.sourceMetadata
    });
    if (target.route === "coding_loop") {
      const control = host.activeCodingLoop?.requestInterrupt(content, { requestId });
      const result: ActiveLiveControlResult = {
        ...target,
        request_id: requestId,
        control
      };
      host.rememberLiveControlResult(requestId, result);
      return result;
    }
    if (host.activeSwarmSession) {
      const control = host.recordFullSwarmLiveControl(host.activeSwarmSession, content, {
        action: "interrupt_and_redirect",
        reason: "Explicit user interrupt.",
        instruction: content
      }, requestId);
      host.orchestrator.requestStop(host.activeSwarmSession.session_id, content);
      host.takeBackActiveHandoffs(host.activeSwarmSession.session_id);
      const result: ActiveLiveControlResult = {
        ...target,
        request_id: requestId,
        control
      };
      host.rememberLiveControlResult(requestId, result);
      return result;
    }
    const result: ActiveLiveControlResult = { ...target, request_id: requestId };
    host.rememberLiveControlResult(requestId, result);
    return result;
  }

  export async function handleLiveUserMessageImpl(host: RuntimeHost, content: string, requestId?: string): Promise<ControllerLiveDecision | undefined> {
    const target = host.requireActiveLiveTarget();
    if (target.route === "coding_loop" && host.activeCodingLoop) {
      return host.activeCodingLoop.submitUserMessage(content, { requestId });
    }
    if (target.route === "full_swarm" && host.activeSwarmSession) {
      const id = host.emitFullSwarmLiveMessage(host.activeSwarmSession.session_id, content, requestId);
      const decision = await host.decideLiveControl(content, host.activeSwarmSession);
      const control = host.recordFullSwarmLiveControl(host.activeSwarmSession, content, decision, id);
      if (decision.action === "interrupt_and_redirect") {
        host.orchestrator.requestStop(host.activeSwarmSession.session_id, decision.instruction || content);
        host.takeBackActiveHandoffs(host.activeSwarmSession.session_id);
      }
      return control;
    }
    throw new Error(NO_ACTIVE_LIVE_REPLY_MESSAGE);
  }

  export function emitFullSwarmLiveMessageImpl(host: RuntimeHost, sessionId: string, content: string, requestId?: string): string {
    const id = requestId ?? `live_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    host.events.emitEvent({ type: "live_message", id, session_id: sessionId, content, status: "received" });
    host.events.emitEvent({ type: "live_message", id, session_id: sessionId, content, status: "processing" });
    return id;
  }

  export function recordFullSwarmLiveControlImpl(host: RuntimeHost, session: SwarmSession, content: string, decision: Omit<ControllerLiveDecision, "message_id"> | ControllerLiveDecision, existingMessageId?: string): ControllerLiveDecision {
    const messageId = existingMessageId ?? host.emitFullSwarmLiveMessage(session.session_id, content);
    const control: ControllerLiveDecision = {
      message_id: messageId,
      action: decision.action,
      reason: decision.reason,
      instruction: decision.instruction
    };
    host.events.emitEvent({ type: "control", ...control });
    try {
      host.orchestrator.recordLiveMessage(session, {
        message_id: messageId,
        content,
        decision: control
      });
    } catch (error) {
      host.events.emitEvent({
        type: "log",
        level: "warn",
        message: `Failed to persist full_swarm live control directive: ${error instanceof Error ? error.message : String(error)}`
      });
    }
    host.events.emitEvent({ type: "live_message", id: messageId, session_id: session.session_id, content, status: "applied" });
    return control;
  }

  export function rememberLiveControlResultImpl(host: RuntimeHost, requestId: string | undefined, result: ActiveLiveControlResult): void {
    if (!requestId) {
      return;
    }
    host.liveControlResults.set(requestId, result);
    if (host.liveControlResults.size > 200) {
      const first = host.liveControlResults.keys().next().value as string | undefined;
      if (first) {
        host.liveControlResults.delete(first);
      }
    }
  }

  export async function recordSourceUserMessageImpl(host: RuntimeHost, content: string, input: {
    source: "cli" | "gateway" | string;
    route: string;
    mode?: string;
    sessionId?: string;
    requestId?: string;
    sourceId?: string;
    trustLevel?: SourceAdapterTrustLevel;
    correlationId?: string;
    metadata?: Record<string, unknown>;
  }): Promise<SwarmEnvelope<Record<string, unknown>> | undefined> {
    const sessionId = input.sessionId ?? `source_${input.source}_${randomUUID()}`;
    const session = host.sessionStore.get(sessionId);
    const envelope = createSourceUserMessageEnvelope({
      source: input.source,
      sourceId: input.sourceId,
      trustLevel: input.trustLevel ?? (input.source === "gateway" ? "trusted" : "local"),
      content,
      swarmId: session?.swarm_id ?? `swarm_${sessionId}`,
      sessionId,
      route: input.route,
      mode: input.mode,
      requestId: input.requestId,
      correlationId: input.correlationId,
      metadata: input.metadata
    });
    try {
      await host.router.dispatch(envelope);
      host.agentActorStore.registerSystemActor({
        actor_id: envelope.from.agent_id ?? `source.${input.source}`,
        kind: "source_adapter",
        name: `${input.source} Source Adapter`,
        role: envelope.from.role ?? "source_adapter",
        capabilities: ["source.normalize", "envelope.emit"],
        status: "idle",
        metadata: {
          source: input.source,
          source_id: input.sourceId,
          trust_level: input.trustLevel ?? (input.source === "gateway" ? "trusted" : "local"),
          last_envelope_id: envelope.id,
          last_correlation_id: envelope.correlation_id
        }
      });
      return envelope;
    } catch (error) {
      host.events.emitEvent({
        type: "log",
        level: "warn",
        message: `Source adapter failed to record ${input.source} user.message: ${error instanceof Error ? error.message : String(error)}`
      });
      return undefined;
    }
  }

  export function interruptImpl(host: RuntimeHost, content = "User requested an interrupt. Reassess the current work before continuing."): void {
    try {
      host.requestInterrupt(content);
    } catch (error) {
      host.events.emitEvent({
        type: "log",
        level: "warn",
        message: error instanceof Error ? error.message : String(error)
      });
    }
  }

  export function requestStopActiveWorkImpl(host: RuntimeHost, reason = "Stop requested. Finish the current safe boundary and return a stopped result."): boolean {
    if (host.activeCodingLoop) {
      host.activeCodingLoop.requestStop(reason);
      host.events.emitEvent({ type: "log", level: "warn", message: `Stop requested for active coding loop: ${reason}` });
      return true;
    }
    if (host.activeSwarmSession) {
      host.orchestrator.requestStop(host.activeSwarmSession.session_id, reason);
      host.takeBackActiveHandoffs(host.activeSwarmSession.session_id);
      host.events.emitEvent({
        type: "log",
        level: "warn",
        message: `Stop requested for active full_swarm session ${host.activeSwarmSession.session_id}: ${reason}`
      });
      return true;
    }
    host.events.emitEvent({ type: "log", level: "warn", message: "No active work is available to stop." });
    return false;
  }

  export function requireActiveLiveTargetImpl(host: RuntimeHost, expectedSessionId?: string): ActiveLiveTarget {
    const target = host.getActiveLiveTarget();
    if (!target) {
      throw new Error(NO_ACTIVE_LIVE_REPLY_MESSAGE);
    }
    if (expectedSessionId && expectedSessionId !== target.session_id) {
      throw new Error(`Active live target is ${target.session_id} (${target.route}), not ${expectedSessionId}. Resume or start that session before sending a live reply.`);
    }
    return target;
  }

  export function requireInterruptTargetImpl(host: RuntimeHost, expectedSessionId?: string): ActiveLiveTarget {
    const target = host.getActiveLiveTarget();
    if (!target) {
      throw new Error(NO_ACTIVE_INTERRUPT_MESSAGE);
    }
    if (expectedSessionId && expectedSessionId !== target.session_id) {
      throw new Error(`Active live target is ${target.session_id} (${target.route}), not ${expectedSessionId}. Resume or start that session before requesting an interrupt.`);
    }
    if (target.route === "coding_loop" && !host.activeCodingLoop) {
      throw new Error(NO_ACTIVE_INTERRUPT_MESSAGE);
    }
    return target;
  }

  export function handleInterruptImpl(host: RuntimeHost, content: string, requestId?: string): ControllerLiveDecision | undefined {
    try {
      return host.requestInterrupt(content, { requestId }).control;
    } catch (error) {
      host.events.emitEvent({
        type: "log",
        level: "warn",
        message: error instanceof Error ? error.message : String(error)
      });
      return undefined;
    }
  }

  export async function decideLiveControlImpl(host: RuntimeHost, content: string, session: SwarmSession): Promise<{
    action: "continue_current" | "inject_next_turn" | "interrupt_and_redirect" | "ask_clarification";
    reason: string;
    instruction: string;
  }> {
    const response = await host.provider.generateText({
      model: host.provider.workerModel,
      system: [{
        text: [
          "You are Swarm's live control plane for a full swarm run.",
          "The user is always talking to the main Swarm. Decide how the active swarm should incorporate this message.",
          "Return exactly one JSON object with keys: action, reason, instruction.",
          "action must be one of: continue_current, inject_next_turn, interrupt_and_redirect, ask_clarification.",
          "Do not include Markdown fences or prose outside JSON."
        ].join(" "),
        cache: true
      }],
      user: JSON.stringify({
        objective: session.objective,
        session_status: session.status,
        active_handoffs: host.handoffStore.listRecent(20).filter((item) => item.parent_session_id === session.session_id && item.status === "active"),
        live_message: content
      }, null, 2),
      usage: {
        sessionId: session.session_id,
        purpose: "full_swarm_control"
      },
      responseFormat: "json_object",
      maxOutputTokens: CONTROL_PLANE_MAX_OUTPUT_TOKENS
    });
    const parsed = parseJsonObject(response);
    const action = parsed.action === "continue_current" ||
      parsed.action === "inject_next_turn" ||
      parsed.action === "interrupt_and_redirect" ||
      parsed.action === "ask_clarification"
      ? parsed.action
      : "inject_next_turn";
    return {
      action,
      reason: typeof parsed.reason === "string" && parsed.reason.trim() ? parsed.reason.trim().slice(0, 500) : "Swarm control decision.",
      instruction: typeof parsed.instruction === "string" && parsed.instruction.trim() ? parsed.instruction.trim() : content
    };
  }
