import type { RuntimeHost } from "./types.js";
import type { AgentCard } from "@swarm/protocol";
import type { AgentActorStore } from "@swarm/storage";
import type { ProviderUsageReport } from "@swarm/providers";
import { RuntimeEvents } from "../events.js";
import type { AgentRegistry } from "../registry.js";
import { finalAttemptStatus } from "../execution-status.js";
import { promptCacheStatusFromUsage } from "../prompt-cache-status.js";
import { approvalEnvelopeForGovernance, approvalEnvelopeForRequest } from "@swarm/protocol";
import { formatProtocolTimelineEvent, protocolTimelineEventsFromRuntimeEvent } from "../protocol-debug-timeline.js";
import { firstLine } from "../common-utilities.js";
import { normalizeAttemptStatus, governanceAuditDecision } from "../run-options.js";
import { riskClassForActionName } from "../policy-configuration.js";
import { stripEphemeralAgentPersona } from "../worker-identity.js";

  export function recordRuntimeEventImpl(host: RuntimeHost, event: Parameters<RuntimeEvents["emitEvent"]>[0]): void {
    if (host.disposed) {
      return;
    }
    try {
      if (event.type === "plan") {
        host.taskGraphStore.storePlan(event.session_id, event.plan);
        return;
      }
      if (event.type === "approval") {
        host.approvalStore.upsert(event.request, event.status);
        const approvalEnvelope = approvalEnvelopeForRequest(event.request, event.status, {
          actor_id: event.status === "pending" ? "policy_engine" : "local_user",
          actor_role: event.status === "pending" ? "policy" : "operator",
          decision_source: event.status === "pending" ? "runtime.approval.request" : "runtime.approval.decision",
          swarm_id: event.request.session_id ? host.sessionStore.get(event.request.session_id)?.swarm_id : undefined
        });
        if (approvalEnvelope) {
          host.router.receive(approvalEnvelope);
        }
        host.usageStore.append({
          session_id: event.request.session_id,
          task_id: event.request.task_id,
          kind: "approval",
          amount: 1,
          unit: "count",
          metadata: {
            status: event.status,
            action: event.request.action,
            risk_class: event.request.risk_class,
            governance: event.request.governance,
            approval_envelope_id: approvalEnvelope?.id
          }
        });
        host.auditStore.append({
          session_id: event.request.session_id,
          task_id: event.request.task_id,
          actor_type: event.status === "pending" ? "policy" : "user",
          actor_id: event.status === "pending" ? "policy_engine" : "local_user",
          action: event.request.action,
          resource: event.request,
          risk_class: event.request.risk_class,
          decision: event.status === "pending" ? "requested" : event.status,
          reason: event.request.why_now
        });
        return;
      }
      if (event.type === "governance") {
        const governanceEnvelope = event.envelope ?? approvalEnvelopeForGovernance(event.governance);
        if (governanceEnvelope) {
          host.router.receive(governanceEnvelope);
        }
        host.auditStore.append({
          session_id: event.governance.actor_binding.session_id,
          task_id: event.governance.actor_binding.task_id,
          actor_type: "policy",
          actor_id: event.governance.actor_id,
          action: event.governance.action,
          resource: { governance: event.governance, envelope_id: governanceEnvelope?.id },
          risk_class: event.governance.risk_class,
          decision: governanceAuditDecision(event.governance.status),
          reason: event.governance.policy_evidence.join("; ")
        });
        return;
      }
      if (event.type === "session") {
        if (event.parent_session_id) {
          host.sessionStore.updateMetadata(event.session_id, { parent_session_id: event.parent_session_id });
        }
        if (event.objective) {
          host.recordSessionContext(event.session_id, "objective", "user", event.objective, {
            status: event.status,
            parent_session_id: event.parent_session_id
          });
        }
        return;
      }
      if (event.type === "queue" && event.session_id) {
        host.recordSessionContext(event.session_id, "loop_activity", "system", `${event.queue} queue ${event.operation}: ${event.message ?? event.id ?? `size=${event.size}`}`, {
          queue: event.queue,
          operation: event.operation,
          id: event.id,
          size: event.size,
          priority: event.priority
        });
        return;
      }
      if (event.type === "task_attempt" && event.session_id) {
        host.recordSessionContext(event.session_id, "loop_activity", "system", `${event.status}: ${event.title}`, {
          task_id: event.task_id,
          attempt: event.attempt
        });
        host.runAttemptStore.upsert({
          session_id: event.session_id,
          task_id: event.task_id,
          runner_id: event.task_id.startsWith("worker_loop_") ? "worker" : event.task_id.startsWith("coding_turn") ? "main_swarm" : undefined,
          kind: event.task_id.startsWith("coding_turn") || event.task_id.includes("_turn_") ? "coding_turn" : "swarm_task",
          status: normalizeAttemptStatus(event.status),
          attempt: event.attempt,
          title: event.title,
          terminal_reason: event.status === "failed" ? event.title : undefined,
          workspace_path: host.workspaceForSession(event.session_id)
        });
        return;
      }
      if (event.type === "tool_result") {
        if (event.session_id) {
          host.recordSessionContext(event.session_id, "tool_result", "tool", [
            `${event.action}: ${event.summary}`,
            event.content
          ].filter(Boolean).join("\n"), {
            task_id: event.task_id,
            status: event.status ?? "success",
            outputRef: event.outputRef,
            errorCode: event.errorCode,
            recoverySuggestion: event.recoverySuggestion,
            recovery: event.recovery
          });
          const row = host.sessionStore.get(event.session_id);
          host.taskGraphStore.upsertSyntheticTool({
            session_id: event.session_id,
            swarm_id: row?.swarm_id ?? `swarm_${event.session_id}`,
            task_id: event.task_id,
            title: event.title,
            action: event.action,
            status: event.status === "failed" ? "failed" : "completed",
            attempt: event.attempt,
            write_policy: event.write_policy,
            file_scope: event.file_scope
          });
          host.usageStore.append({
            session_id: event.session_id,
            task_id: event.task_id,
            kind: "tool_call",
            amount: 1,
            unit: "count",
            metadata: {
              action: event.action,
              status: event.status ?? "success",
              summary: event.summary,
              capability_id: event.capability?.id,
              provider_id: event.capability?.providerId,
              permission: event.capability?.permissionName
            }
          });
          host.auditStore.append({
            session_id: event.session_id,
            task_id: event.task_id,
            trace_id: event.session_id,
            actor_type: "tool",
            actor_id: event.action,
            action: event.action,
            resource: {
              capability_id: event.capability?.id,
              provider_id: event.capability?.providerId,
              permission: event.capability?.permissionName,
              summary: event.summary,
              outputRef: event.outputRef,
              errorCode: event.errorCode,
              recoverySuggestion: event.recoverySuggestion,
              recovery: event.recovery
            },
            risk_class: event.capability?.riskClass ?? riskClassForActionName(event.action),
            decision: event.status === "failed" ? "failed" : "executed",
            reason: event.summary
          });
          host.runAttemptStore.upsert({
            session_id: event.session_id,
            task_id: event.task_id,
            runner_id: event.action,
            kind: "tool_call",
            status: event.status === "failed" ? "failed" : "completed",
            attempt: event.attempt ?? 0,
            title: event.title,
            terminal_reason: event.summary,
            workspace_path: host.workspaceForSession(event.session_id),
            error_code: event.errorCode,
            recovery_suggestion: event.recoverySuggestion,
            metadata: {
              ...(event.metadata ?? {}),
              action: event.action,
              summary: event.summary,
              capability_id: event.capability?.id,
              provider_id: event.capability?.providerId,
              permission: event.capability?.permissionName,
              outputRef: event.outputRef,
              recoverySuggestion: event.recoverySuggestion,
              recovery: event.recovery,
              status: event.status ?? "success"
            }
          });
        } else {
          host.usageStore.append({
            task_id: event.task_id,
            kind: "tool_call",
            amount: 1,
            unit: "count",
            metadata: {
              action: event.action,
              status: event.status ?? "success",
              summary: event.summary,
              capability_id: event.capability?.id,
              provider_id: event.capability?.providerId,
              permission: event.capability?.permissionName
            }
          });
          host.auditStore.append({
            task_id: event.task_id,
            actor_type: "tool",
            actor_id: event.action,
            action: event.action,
            resource: {
              capability_id: event.capability?.id,
              provider_id: event.capability?.providerId,
              permission: event.capability?.permissionName,
              summary: event.summary,
              outputRef: event.outputRef,
              errorCode: event.errorCode,
              recoverySuggestion: event.recoverySuggestion,
              recovery: event.recovery
            },
            risk_class: event.capability?.riskClass ?? riskClassForActionName(event.action),
            decision: event.status === "failed" ? "failed" : "executed",
            reason: event.summary
          });
        }
        return;
      }
      if (event.type === "provider_usage") {
        host.recordProviderUsage(event.usage);
        return;
      }
      if (event.type === "workspace_change") {
        host.recordSessionContext(event.session_id, "workspace_change", "tool", `${event.change.operation} ${event.change.path}`, {
          task_id: event.change.taskId,
          beforeHash: event.change.beforeHash,
          afterHash: event.change.afterHash
        });
        host.auditStore.append({
          session_id: event.session_id,
          task_id: event.change.taskId,
          trace_id: event.session_id,
          actor_type: "tool",
          actor_id: "tool.file",
          action: `file.${event.change.operation}`,
          resource: event.change,
          risk_class: "r1",
          decision: "executed",
          reason: `${event.change.operation} ${event.change.path}`
        });
        return;
      }
      if (event.type === "live_message" && event.session_id && event.status === "received") {
        host.recordSessionContext(event.session_id, "user", "user", event.content, {
          message_id: event.id
        });
        return;
      }
      if (event.type === "control") {
        const sessionId = host.activeCodingLoopSessionId ?? host.activeSwarmSession?.session_id;
        if (sessionId) {
          host.recordSessionContext(sessionId, "loop_activity", "system", `${event.action}: ${event.instruction}`, {
            message_id: event.message_id,
            reason: event.reason
          });
        }
        return;
      }
      if (event.type === "loop_activity") {
        host.recordSessionContext(event.session_id, "loop_activity", "system", event.message, {
          phase: event.phase,
          turn: event.turn,
          tool: event.tool,
          task_id: event.task_id,
          status: event.status,
          summary: event.summary,
          errorCode: event.errorCode,
          recoverySuggestion: event.recoverySuggestion
        });
        return;
      }
      if (event.type === "agent_run_started") {
        host.recordSessionContext(event.worker.parent_session_id, "worker", "worker", `Started ${event.worker.worker_id}: ${event.worker.objective}`, {
          worker_id: event.worker.worker_id,
          agent_spec_id: event.worker.agent_spec_id,
          invocation_mode: event.worker.invocation_mode
        });
        host.runAttemptStore.upsert({
          session_id: event.worker.parent_session_id,
          task_id: event.worker.worker_id,
          runner_id: event.worker.agent_spec_id ?? event.worker.capability,
          kind: "worker_run",
          status: "started",
          attempt: 1,
          title: event.worker.objective,
          workspace_path: host.workspaceForSession(event.worker.parent_session_id),
          metadata: {
            worker_id: event.worker.worker_id,
            agent_spec_id: event.worker.agent_spec_id,
            invocation_mode: event.worker.invocation_mode,
            task_packet: stripEphemeralAgentPersona(event.task_packet)
          }
        });
        host.usageStore.append({
          session_id: event.worker.parent_session_id,
          task_id: event.worker.worker_id,
          kind: "worker_spawn",
          amount: 1,
          unit: "count",
          metadata: { agent_spec_id: event.worker.agent_spec_id, capability: event.worker.capability }
        });
        host.auditStore.append({
          session_id: event.worker.parent_session_id,
          task_id: event.worker.worker_id,
          trace_id: event.worker.parent_session_id,
          actor_type: "runtime",
          actor_id: "main_swarm",
          action: "agent.spawn",
          resource: { worker_id: event.worker.worker_id, task_packet: stripEphemeralAgentPersona(event.task_packet) },
          risk_class: "r1",
          decision: "executed",
          reason: event.worker.spawn_reason
        });
        return;
      }
      if (event.type === "agent_run_completed") {
        host.recordSessionContext(event.worker.parent_session_id, "worker", "worker", `Completed ${event.worker.worker_id}: ${event.result}`, {
          worker_id: event.worker.worker_id,
          status: event.worker.status
        });
        host.runAttemptStore.upsert({
          session_id: event.worker.parent_session_id,
          task_id: event.worker.worker_id,
          runner_id: event.worker.agent_spec_id ?? event.worker.capability,
          kind: "worker_run",
          status: event.worker.status === "failed" ? "failed" : event.worker.status === "stopped" ? "stopped" : "completed",
          attempt: 1,
          title: event.worker.objective,
          terminal_reason: firstLine(event.result),
          workspace_path: host.workspaceForSession(event.worker.parent_session_id),
          metadata: {
            result: event.result,
            outcome: event.worker.outcome
          }
        });
        return;
      }
      if (event.type === "review_started" || event.type === "verification_started") {
        host.runAttemptStore.upsert({
          session_id: event.session_id,
          task_id: event.type === "review_started" ? "review.coding_loop" : "verification.coding_loop",
          runner_id: event.type === "review_started" ? "reviewer" : "verifier",
          kind: event.type === "review_started" ? "review" : "verification",
          status: "started",
          attempt: 1,
          title: event.objective,
          workspace_path: host.workspaceForSession(event.session_id)
        });
        return;
      }
      if (event.type === "review_completed") {
        host.recordSessionContext(event.session_id, "summary", "system", `Review: ${event.result.verdict} ${event.result.score} - ${event.result.summary}`, {
          target_task_id: event.result.target_task_id
        });
        host.runAttemptStore.upsert({
          session_id: event.session_id,
          task_id: "review.coding_loop",
          runner_id: "reviewer",
          kind: "review",
          status: event.result.verdict === "reject" ? "failed" : "completed",
          attempt: 1,
          title: "Post-change review",
          terminal_reason: event.result.summary,
          workspace_path: host.workspaceForSession(event.session_id),
          metadata: { result: event.result }
        });
        return;
      }
      if (event.type === "verification_completed") {
        host.recordSessionContext(event.session_id, "summary", "system", `Verification: ${event.result.status} - ${event.result.summary}`);
        host.runAttemptStore.upsert({
          session_id: event.session_id,
          task_id: "verification.coding_loop",
          runner_id: "verifier",
          kind: "verification",
          status: event.result.status === "failed" ? "failed" : "completed",
          attempt: 1,
          title: "Post-change verification",
          terminal_reason: event.result.summary,
          workspace_path: host.workspaceForSession(event.session_id),
          metadata: { result: event.result }
        });
        return;
      }
      if (event.type === "final") {
        host.recordSessionContext(event.session_id, "final", "assistant", event.content, {
          status: event.status ?? "completed",
          artifact_path: event.artifact_path,
          outcome: event.outcome
        });
        if (event.outcome) {
          host.sessionStore.setFinalOutcome(event.session_id, event.outcome);
        }
        host.runAttemptStore.upsert({
          session_id: event.session_id,
          task_id: "final",
          runner_id: "main_swarm",
          kind: event.session_id.startsWith("chat_") ? "chat_response" : "coding_turn",
          status: finalAttemptStatus(event.status),
          attempt: 0,
          title: "Final response",
          terminal_reason: event.outcome?.final_summary ?? firstLine(event.content),
          workspace_path: host.workspaceForSession(event.session_id),
          metadata: {
            artifact_path: event.artifact_path,
            outcome: event.outcome
          }
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      host.debug?.warn("runtime", `failed to persist runtime event ${event.type}: ${message}`);
      // this.debug is null without SWARM_DEBUG, so the warn above is a no-op in
      // production. Emit a visible log event so a dropped persistence (e.g. a
      // final outcome lost to SQLITE_BUSY) is observable in the TUI/gateway.
      host.events.emitEvent({
        type: "log",
        level: "warn",
        message: `failed to persist runtime event ${event.type}: ${message}`
      });
    }
  }

  export function recordProviderUsageImpl(host: RuntimeHost, usage: ProviderUsageReport): void {
    if (host.disposed) {
      return;
    }
    host.promptCacheUsageHistory.push(usage);
    if (host.promptCacheUsageHistory.length > 200) {
      host.promptCacheUsageHistory.splice(0, host.promptCacheUsageHistory.length - 200);
    }
    host.latestPromptCache = promptCacheStatusFromUsage(usage);
    host.usageStore.append({
      session_id: usage.sessionId,
      task_id: usage.taskId,
      kind: "llm_call",
      amount: 1,
      unit: "count",
      metadata: usage
    });
    for (const [name, amount] of [
      ["input", usage.inputTokens],
      ["output", usage.outputTokens],
      ["cached_input", usage.cachedInputTokens],
      ["cache_creation_input", usage.cacheCreationInputTokens],
      ["uncached_input", usage.uncachedInputTokens],
      ["total_input_with_cache", usage.totalInputWithCacheTokens],
      ["cacheable_prefix_estimate", usage.cacheablePrefixTokensEstimate]
    ] as const) {
      if (typeof amount !== "number" || amount <= 0) {
        continue;
      }
      host.usageStore.append({
        session_id: usage.sessionId,
        task_id: usage.taskId,
        kind: "llm_call",
        amount,
        unit: "tokens",
        metadata: {
          ...usage,
          token_type: name
        }
      });
    }
    if (usage.promptCacheDiagnostics?.status === "changed" || usage.promptCacheDiagnostics?.status === "cache_miss") {
      host.usageStore.append({
        session_id: usage.sessionId,
        task_id: usage.taskId,
        kind: "llm_call",
        amount: 1,
        unit: "count",
        metadata: {
          ...usage,
          event: "prompt_cache_diagnostic",
          diagnostic_status: usage.promptCacheDiagnostics.status,
          changed: usage.promptCacheDiagnostics.changed,
          changed_sections: usage.promptCacheDiagnostics.changedSections,
          miss_reason: usage.promptCacheDiagnostics.missReason,
          scope: usage.promptCacheDiagnostics.scope
        }
      });
    }
  }

export function attachRuntimeDebugEventLogger(host: RuntimeHost): (() => void) | undefined {
  if (!host.debug) {
    return undefined;
  }
  return host.events.onEvent((event) => {
    for (const timelineEvent of protocolTimelineEventsFromRuntimeEvent(event, new Date().toISOString())) {
      host.debug?.debug("protocol-timeline", formatProtocolTimelineEvent(timelineEvent), timelineEvent);
    }
    if (event.type === "envelope") {
      const env = event.envelope;
      host.debug?.debug("envelope", `${env.type} ${env.from.agent_id ?? "?"} → ${Array.isArray(env.to) ? env.to.map((a) => a.agent_id ?? a.capability ?? "?").join(",") : env.to.agent_id ?? env.to.capability ?? "?"}`, {
        id: env.id,
        type: env.type,
        intent: env.intent,
        task_id: env.task_id,
        correlation_id: env.correlation_id,
        reply_to: env.reply_to
      });
    } else if (event.type === "task") {
      host.debug?.debug("task", `${event.status} ${event.task_id} "${event.title}"`);
    } else if (event.type === "task_attempt") {
      host.debug?.debug("task", `${event.status} ${event.task_id} attempt=${event.attempt} "${event.title}"`);
    } else if (event.type === "tool_result") {
      host.debug?.debug("tool", `${event.task_id} attempt=${event.attempt ?? "?"} status=${event.status ?? "unknown"} ${event.summary}`, {
        outputRef: event.outputRef,
        recoverySuggestion: event.recoverySuggestion
      });
    } else if (event.type === "log") {
      host.debug?.log(event.level, "runtime", event.message);
    } else if (event.type === "plan") {
      host.debug?.debug("plan", `session=${event.plan.objective.slice(0, 80)}, ${event.plan.tasks.length} tasks`);
    } else if (event.type === "blackboard") {
      host.debug?.debug("blackboard", `${event.entry.type} ${event.entry.key}`);
    } else if (event.type === "final") {
      host.debug?.info("final", `session=${event.session_id} changed=${event.outcome?.changed_files.length ?? 0} artifact=${event.artifact_path ?? "none"}`, {
        changedFiles: event.outcome?.changed_files,
        testsRun: event.outcome?.tests_run,
        intermediateArtifacts: event.outcome?.intermediate_artifacts
      });
    } else if (event.type === "error") {
      host.debug?.error("runtime", event.message);
    } else if (event.type === "agent") {
      host.debug?.debug("agent", `${event.card.agent_id} (${event.card.role})`);
    } else if (event.type === "approval") {
      host.debug?.debug("approval", `${event.status} ${event.request.summary}`);
    } else if (event.type === "live_message") {
      host.debug?.debug("live", `${event.status} ${event.id}: ${event.content.slice(0, 120)}`);
    } else if (event.type === "control") {
      host.debug?.debug("control", `${event.action}: ${event.reason}`, { instruction: event.instruction, message_id: event.message_id });
    } else if (event.type === "controller") {
      host.debug?.debug("controller", `${event.action}: ${event.reason}`, { confidence: event.confidence, instruction: event.instruction, details: event.details });
    } else if (event.type === "queue") {
      host.debug?.debug("queue", `${event.operation} ${event.id ?? ""} priority=${event.priority ?? ""} size=${event.size}`);
    } else if (event.type === "worker") {
      host.debug?.debug("worker", `${event.worker.worker_id} ${event.status}: ${event.message ?? event.worker.objective}`);
    } else if (event.type === "agent_spawn_decision") {
      host.debug?.debug("agent-spawn", `${event.worker_id} ${event.decision.agent_spec_id}/${event.decision.invocation_mode}: ${event.decision.reason}`, {
        taskPacket: stripEphemeralAgentPersona(event.task_packet)
      });
    } else if (event.type === "agent_run_started") {
      host.debug?.debug("agent-run", `${event.worker.worker_id} started as ${event.worker.agent_spec_id ?? event.worker.capability}`);
    } else if (event.type === "agent_run_completed") {
      host.debug?.debug("agent-run", `${event.worker.worker_id} completed: ${event.result.slice(0, 160)}`);
    } else if (event.type === "handoff_started") {
      host.debug?.debug("handoff", `${event.handoff.handoff_id} -> ${event.handoff.target_agent_spec_id}: ${event.handoff.reason}`);
    } else if (event.type === "handoff_message") {
      host.debug?.debug("handoff", `${event.handoff_id}: ${event.message}`);
    } else if (event.type === "handoff_returned") {
      host.debug?.debug("handoff", `${event.handoff.handoff_id} returned: ${event.result.slice(0, 160)}`);
    } else if (event.type === "handoff_taken_back") {
      host.debug?.debug("handoff", `${event.handoff.handoff_id} taken back`);
    } else if (event.type === "workspace_change") {
      host.debug?.debug("change", `${event.session_id}: ${event.change.operation} ${event.change.path}`, event.change);
    } else if (event.type === "file_lock") {
      host.debug?.debug("lock", `${event.event.status} ${event.event.path}: ${event.event.reason ?? event.event.holder ?? ""}`, event.event);
    } else if (event.type === "review_started") {
      host.debug?.debug("review", `${event.session_id}: ${event.objective.slice(0, 120)}`);
    } else if (event.type === "review_completed") {
      host.debug?.debug("review", `${event.session_id}: ${event.result.verdict} score=${event.result.score} ${event.result.summary}`);
    } else if (event.type === "verification_started") {
      host.debug?.debug("verify", `${event.session_id}: ${event.objective.slice(0, 120)}`);
    } else if (event.type === "verification_completed") {
      host.debug?.debug("verify", `${event.session_id}: ${event.result.status} ${event.result.summary}`);
    } else if (event.type === "self_review") {
      host.debug?.info("self-review", event.summary, { findings: event.findings, recommendations: event.recommendations });
    } else if (event.type === "eval_result") {
      host.debug?.debug("eval", `${event.status} ${event.name}: ${event.message}`);
    } else if (event.type === "tui_focus") {
      host.debug?.debug(
        "tui-focus",
        `${event.key_event} ${event.detail_reason} ${event.focus_before}->${event.focus_after} detail=${event.detail_before}->${event.detail_after} pane=${event.pane_before}->${event.pane_after} allowed=${event.allowed}`,
        {
          route: event.route,
          session_id: event.session_id,
          action_id: event.action_id,
          detail_source: event.detail_source,
          blocked_reason: event.blocked_reason
        }
      );
    }
  });
}

export function registerCoreActorsImpl(actors: AgentActorStore, registry: AgentRegistry): void {
  const cards: AgentCard[] = [
    {
      agent_id: "main_swarm",
      name: "Main Swarm",
      role: "coordinator",
      capabilities: ["swarm.coordinate", "agent.delegate", "blackboard.write"],
      status: "idle",
      load: { running_tasks: 0, max_tasks: 1 },
      reliability: { success_rate: 1, avg_latency_ms: 0 },
      metadata: { kind: "main" }
    },
    {
      agent_id: "router",
      name: "Envelope Router",
      role: "router",
      capabilities: ["envelope.dispatch", "envelope.delivery", "envelope.ack"],
      status: "idle",
      load: { running_tasks: 0, max_tasks: 1 },
      reliability: { success_rate: 1, avg_latency_ms: 0 },
      metadata: { kind: "router" }
    },
    {
      agent_id: "blackboard",
      name: "Blackboard",
      role: "shared_workspace",
      capabilities: ["blackboard.read", "blackboard.write", "blackboard.lock"],
      status: "idle",
      load: { running_tasks: 0, max_tasks: 1 },
      reliability: { success_rate: 1, avg_latency_ms: 0 },
      metadata: { kind: "blackboard" }
    },
    {
      agent_id: "symphony.scheduler",
      name: "Symphony Scheduler",
      role: "scheduler",
      capabilities: ["work_item.intake", "task.schedule", "claim.manage"],
      status: "idle",
      load: { running_tasks: 0, max_tasks: 1 },
      reliability: { success_rate: 1, avg_latency_ms: 0 },
      metadata: { kind: "symphony" }
    }
  ];
  for (const card of cards) {
    registry.register(card);
  }
  for (const card of cards) {
    const kind = card.metadata?.kind === "main" ||
      card.metadata?.kind === "router" ||
      card.metadata?.kind === "blackboard" ||
      card.metadata?.kind === "symphony"
      ? card.metadata.kind
      : "builtin";
    actors.upsertFromCard(card, { kind });
  }
}
