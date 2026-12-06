import type { RuntimeEvent } from "@swarm/runtime";
import { formatWorkerBrief, formatWorkerDetail } from "@swarm/runtime";
import { formatRecoveryAdviceInline } from "@swarm/protocol";
import { buildWorkRecordFromRuntimeEvent } from "@swarm/runtime";
import type { ActionLogMessage, TuiActionRow } from "./types.js";
import { agentIdentityLabel, compactLines, enrichActionRow, formatPlanTask, loopStatus, row, safeJson, shortId, statusFromText } from "./helpers.js";
import { workProtocolToActionRow } from "./work-protocol.js";

export function messageToActionRow(message: ActionLogMessage, index: number): TuiActionRow {
  const title = message.role === "assistant"
    ? "Assistant response"
    : message.role === "user"
      ? "User request"
      : "System";
  return enrichActionRow({
    id: `message:${index}:${message.role}:${message.brief}`,
    kind: `message:${message.role}`,
    status: message.role === "assistant" ? "success" : message.role === "user" ? "pending" : "info",
    title,
    summary: message.brief,
    details: compactLines(message.preview, message.detail)
  });
}

export function runtimeEventToActionRow(event: RuntimeEvent, index: number): TuiActionRow {
  const work = buildWorkRecordFromRuntimeEvent(event, new Date(0).toISOString());
  const workRow = workProtocolToActionRow(work, event, index);
  // Keep successful tool calls compact in the trace. Full stdout/stderr still lives
  // behind Enter/Ctrl+O via the explicit tool_result row below.
  if (workRow && !(event.type === "tool_result" && work.kind === "task")) {
    return enrichActionRow(workRow, event);
  }

  switch (event.type) {
    case "log":
      return row(event, index, "log", event.level === "error" ? "error" : event.level === "warn" ? "warning" : "info", `${event.level.toUpperCase()} log`, event.message);

    case "error":
      return row(event, index, "error", "error", "Runtime error", event.message);

    case "session":
      return row(
        event,
        index,
        "session",
        statusFromText(event.status),
        `Session ${shortId(event.session_id)} ${event.status}`,
        event.objective,
        compactLines(
          event.parent_session_id ? `parent=${event.parent_session_id}` : undefined,
          `session_id=${event.session_id}`
        )
      );

    case "controller":
      return row(
        event,
        index,
        "controller",
        "running",
        `Controller ${event.action}`,
        event.reason,
        compactLines(
          event.confidence !== undefined ? `confidence=${Math.round(event.confidence * 100)}%` : undefined,
          event.instruction ? `instruction=${event.instruction}` : undefined,
          event.details ? `details=${safeJson(event.details)}` : undefined
        )
      );

    case "queue":
      return row(
        event,
        index,
        "queue",
        event.queue === "worker_slots" && event.operation === "enqueue" ? "pending" : "info",
        `Queue ${event.queue} ${event.operation}`,
        `size=${event.size}${event.priority ? ` priority=${event.priority}` : ""}`,
        compactLines(
          event.session_id ? `session=${event.session_id}` : undefined,
          event.id ? `id=${event.id}` : undefined,
          event.message
        )
      );

    case "budget":
      return row(
        event,
        index,
        "budget",
        event.decision.pressure === "exhausted" || event.decision.pressure === "critical" ? "warning" : "info",
        `Budget ${event.decision.action}`,
        `${event.decision.actor_id} pressure=${event.decision.pressure}`,
        compactLines(
          `session=${event.decision.session_id}`,
          event.decision.task_id ? `task=${event.decision.task_id}` : undefined,
          event.decision.provider_id ? `provider=${event.decision.provider_id}` : undefined,
          event.decision.envelope_id ? `envelope=${event.decision.envelope_id}` : undefined,
          `scope=${event.decision.scope}`,
          `preserve_ownership=${event.decision.preserve_ownership}`,
          event.decision.retry_after_ms ? `retry_after=${event.decision.retry_after_ms}` : undefined,
          event.decision.sleep_until ? `sleep_until=${event.decision.sleep_until}` : undefined,
          `reason=${event.decision.reason}`,
          `metrics=${safeJson(event.decision.metrics)}`
        )
      );

    case "governance":
      return row(
        event,
        index,
        "approval",
        event.governance.status === "denied" ? "error" : event.governance.status === "requested" ? "pending" : "success",
        `Governance ${event.governance.status}`,
        `${event.governance.action} actor=${event.governance.actor_binding.actor_id}`,
        compactLines(
          event.governance.actor_binding.session_id ? `session=${event.governance.actor_binding.session_id}` : undefined,
          event.governance.actor_binding.task_id ? `task=${event.governance.actor_binding.task_id}` : undefined,
          `approval=${event.governance.approval_id}`,
          `scope=${event.governance.scope.target}`,
          `ttl=${event.governance.ttl_ms}ms`,
          `expires=${event.governance.expires_at}`,
          event.governance.yolo_evidence,
          event.envelope ? `envelope=${event.envelope.id}` : undefined
        )
      );

    case "worker":
      return row(
        event,
        index,
        "worker",
        statusFromText(event.status),
        "Worker update",
        formatWorkerBrief(event.worker),
        compactLines(event.message, formatWorkerDetail(event.worker))
      );

    case "agent_spawn_decision":
      return row(
        event,
        index,
        "agent",
        "running",
        `Spawn ${event.worker_id}`,
        `${event.decision.agent_spec_id}/${event.decision.invocation_mode} confidence=${Math.round(event.decision.confidence * 100)}%`,
        compactLines(
          `parent=${event.parent_session_id}`,
          `reason=${event.decision.reason}`,
          event.decision.display_name ? `display=${event.decision.display_name}` : undefined,
          event.decision.role_title ? `role=${event.decision.role_title}` : undefined,
          `objective=${event.task_packet.objective}`,
          `policy=${event.task_packet.write_policy}`,
          event.task_packet.file_scope.length ? `scope=${event.task_packet.file_scope.join(", ")}` : undefined,
          event.task_packet.allowed_tools.length ? `tools=${event.task_packet.allowed_tools.join(", ")}` : undefined,
          event.task_packet.expected_output ? `output=${event.task_packet.expected_output}` : undefined
        )
      );

    case "agent_run_started":
      return row(
        event,
        index,
        "agent",
        "running",
        "Agent run started",
        formatWorkerBrief(event.worker),
        compactLines(
          `objective=${event.task_packet.objective}`,
          `policy=${event.task_packet.write_policy}`,
          event.task_packet.file_scope.length ? `scope=${event.task_packet.file_scope.join(", ")}` : undefined,
          event.task_packet.allowed_tools.length ? `tools=${event.task_packet.allowed_tools.join(", ")}` : undefined
        )
      );

    case "agent_run_completed":
      return row(
        event,
        index,
        "agent",
        statusFromText(event.worker.status),
        "Agent run completed",
        formatWorkerBrief(event.worker),
        compactLines(event.result)
      );

    case "handoff_started":
      return row(
        event,
        index,
        "handoff",
        "running",
        "Handoff started",
        `${event.handoff.handoff_id} -> ${event.handoff.target_agent_spec_id}`,
        compactLines(safeJson(event.handoff))
      );

    case "handoff_message":
      return row(event, index, "handoff", "running", `Handoff message ${shortId(event.handoff_id)}`, event.message);

    case "handoff_returned":
      return row(
        event,
        index,
        "handoff",
        statusFromText(event.handoff.status),
        "Handoff returned",
        `${event.handoff.handoff_id} [${event.handoff.status}]`,
        compactLines(event.result, safeJson(event.handoff))
      );

    case "handoff_taken_back":
      return row(event, index, "handoff", "warning", "Handoff taken back", `${event.handoff.handoff_id} [${event.handoff.status}]`, compactLines(safeJson(event.handoff)));

    case "workspace_change":
      return row(
        event,
        index,
        "workspace",
        event.change.operation === "delete" ? "warning" : "success",
        `Workspace ${event.change.operation}`,
        event.change.path,
        compactLines(
          `bytes ${event.change.beforeBytes} -> ${event.change.afterBytes}`,
          event.change.beforeHash ? `before=${event.change.beforeHash}` : undefined,
          `after=${event.change.afterHash}`,
          event.change.sessionId ? `session=${event.change.sessionId}` : undefined,
          event.change.taskId ? `task=${event.change.taskId}` : undefined,
          event.change.lockKey ? `lock=${event.change.lockKey}` : undefined
        )
      );

    case "file_lock":
      return row(
        event,
        index,
        "lock",
        event.event.status === "blocked" ? "warning" : "info",
        `File lock ${event.event.status}`,
        event.event.path,
        compactLines(
          `key=${event.event.key}`,
          event.event.holder ? `holder=${event.event.holder}` : undefined,
          event.event.reason ? `reason=${event.event.reason}` : undefined,
          event.event.sessionId ? `session=${event.event.sessionId}` : undefined,
          event.event.taskId ? `task=${event.event.taskId}` : undefined
        )
      );

    case "review_started":
      return row(event, index, "review", "running", "Review started", event.objective, compactLines(`session=${event.session_id}`));

    case "review_completed":
      return row(
        event,
        index,
        "review",
        event.result.verdict === "approve" ? "success" : event.result.verdict === "reject" ? "error" : "warning",
        `Review ${event.result.verdict}`,
        `score=${event.result.score} ${event.result.summary}`,
        compactLines(
          `target=${event.result.target_task_id}`,
          ...((event.result.issues ?? []).map((issue) =>
            `${issue.severity}${issue.task_id ? ` ${issue.task_id}` : ""}: ${issue.message}${issue.suggested_fix ? ` fix=${issue.suggested_fix}` : ""}`
          ))
        )
      );

    case "verification_started":
      return row(event, index, "verify", "running", "Verification started", event.objective, compactLines(`session=${event.session_id}`));

    case "verification_completed":
      return row(
        event,
        index,
        "verify",
        statusFromText(event.result.status),
        `Verification ${event.result.status}`,
        event.result.summary,
        compactLines(
          event.result.worker_id ? `worker=${event.result.worker_id}` : undefined,
          event.result.content
        )
      );

    case "self_review":
      return row(
        event,
        index,
        "review",
        event.findings.length ? "warning" : "success",
        "Self review",
        event.summary,
        compactLines(
          `inspected logs=${event.inspected.logs} sessions=${event.inspected.sessions} artifacts=${event.inspected.artifacts}`,
          ...event.findings.map((finding) => `finding=${finding}`),
          ...event.recommendations.map((recommendation) => `recommendation=${recommendation}`)
        )
      );

    case "eval_result":
      return row(event, index, "eval", event.status === "pass" ? "success" : "error", `Eval ${event.status}`, event.name, compactLines(event.message));

    case "tui_focus":
      return row(
        event,
        index,
        "focus",
        event.allowed ? "info" : "info",
        `TUI focus ${event.detail_reason}`,
        `${event.key_event} ${event.focus_before}->${event.focus_after}`,
        compactLines(
          `key=${event.key_event}`,
          `focus=${event.focus_before}->${event.focus_after}`,
          `detail=${event.detail_before}->${event.detail_after}`,
          event.detail_source ? `source=${event.detail_source}` : undefined,
          `pane=${event.pane_before}->${event.pane_after}`,
          `allowed=${event.allowed}`,
          event.blocked_reason ? `blocked=${event.blocked_reason}` : undefined,
          event.route ? `route=${event.route}` : undefined,
          event.session_id ? `session=${event.session_id}` : undefined,
          event.action_id ? `action=${event.action_id}` : undefined,
          "diagnosis=/debug latest"
        )
      );

    case "agent":
      return row(
        event,
        index,
        "agent",
        statusFromText(event.card.status),
        `Agent ${event.card.name || event.card.agent_id}`,
        `[${event.card.status}] running=${event.card.load.running_tasks}/${event.card.load.max_tasks}`,
        compactLines(safeJson(event.card))
      );

    case "envelope":
      return row(event, index, "envelope", "info", `Envelope ${event.envelope.type}`, event.envelope.task_id, compactLines(safeJson(event.envelope)));

    case "plan":
      return row(
        event,
        index,
        "plan",
        "pending",
        `Plan ${shortId(event.session_id)}`,
        event.plan.summary,
        compactLines(
          `objective=${event.plan.objective}`,
          event.plan.intent ? `intent=${event.plan.intent}` : undefined,
          ...event.plan.tasks.map((task, taskIndex) => formatPlanTask(task, taskIndex)),
          event.plan.final_artifact ? `artifact=${event.plan.final_artifact.path} (${event.plan.final_artifact.format})` : undefined
        )
      );

    case "task":
      return row(event, index, "task", statusFromText(event.status), `Task ${event.status}`, event.title || event.task_id, compactLines(`task=${event.task_id}`));

    case "task_attempt":
      return row(
        event,
        index,
        "attempt",
        statusFromText(event.status),
        `Attempt ${event.attempt} ${event.status}`,
        event.title || event.task_id,
        compactLines(event.session_id ? `session=${event.session_id}` : undefined, `task=${event.task_id}`)
      );

    case "blackboard":
      return row(
        event,
        index,
        "blackboard",
        "info",
        `Blackboard ${event.entry.type}`,
        event.entry.key,
        compactLines(
          `session=${event.entry.session_id}`,
          event.entry.task_id ? `task=${event.entry.task_id}` : undefined,
          `visibility=${event.entry.visibility} version=${event.entry.version}`,
          event.entry.tags?.length ? `tags=${event.entry.tags.join(", ")}` : undefined,
          `value=${safeJson(event.entry.value)}`
        )
      );

    case "approval":
      return row(
        event,
        index,
        "approval",
        event.status === "pending" ? "pending" : event.status === "approved" ? "success" : "error",
        `Approval ${event.status}`,
        `${event.request.action} ${event.request.risk_class}/${event.request.risk}: ${event.request.summary}`,
        compactLines(
          `target=${event.request.target}`,
          `why=${event.request.why_now}`,
          event.request.attention_note ? `attention=${event.request.attention_note}` : undefined,
          `impact=${event.request.predicted_impact}`,
          `rollback=${event.request.rollback_plan}`,
          event.request.detail,
          event.request.summary_diff ? `diff=${event.request.summary_diff}` : undefined
        )
      );

    case "live_message":
      return row(event, index, "live", statusFromText(event.status), `Live message ${event.status}`, event.content, compactLines(event.session_id ? `session=${event.session_id}` : undefined, `message=${event.id}`));

    case "control":
      return row(
        event,
        index,
        "control",
        event.action === "ask_clarification" ? "pending" : "warning",
        `Control ${event.action}`,
        event.reason,
        compactLines(`message=${event.message_id}`, `instruction=${event.instruction}`)
      );

    case "loop_activity":
      return row(
        event,
        index,
        "activity",
        loopStatus(event.phase),
        `AI ${event.phase.replace(/_/g, " ")}`,
        event.message,
        compactLines(
          `session=${event.session_id}`,
          event.agent ? `agent=${agentIdentityLabel(event.agent)}` : undefined,
          event.agent?.worker_id ? `worker=${event.agent.worker_id}` : undefined,
          event.turn ? `turn=${event.turn}` : undefined,
          event.tool ? `tool=${event.tool}` : undefined,
          event.task_id ? `task=${event.task_id}` : undefined
        )
      );

    case "final":
      return row(
        event,
        index,
        "final",
        statusFromText(event.status ?? "completed"),
        `Final ${event.status ?? "completed"}`,
        event.content,
        compactLines(
          `session=${event.session_id}`,
          event.artifact_path ? `artifact=${event.artifact_path}` : undefined,
          event.outcome?.changed_files.length ? `changed=${event.outcome.changed_files.join(", ")}` : undefined,
          event.outcome?.tests_run.length ? `checks=${event.outcome.tests_run.join(", ")}` : undefined,
          event.outcome?.intermediate_artifacts.length ? `artifacts=${event.outcome.intermediate_artifacts.join(", ")}` : undefined
        )
      );

    case "tool_result":
      return row(
        event,
        index,
        "tool",
        statusFromText(event.status ?? "completed"),
        `Tool ${event.action}`,
        event.summary,
        compactLines(
          event.errorCode ? `error=${event.errorCode}` : undefined,
          event.recoverySuggestion ? `recovery=${event.recoverySuggestion}` : undefined,
          event.recovery ? `recovery_detail=${formatRecoveryAdviceInline(event.recovery)}` : undefined,
          event.status === "failed" || event.recovery || event.recoverySuggestion ? "diagnosis=/debug latest" : undefined,
          event.title ? `title=${event.title}` : undefined,
          event.session_id ? `session=${event.session_id}` : undefined,
          event.agent ? `agent=${agentIdentityLabel(event.agent)}` : undefined,
          event.agent?.worker_id ? `worker=${event.agent.worker_id}` : undefined,
          `task=${event.task_id}`,
          event.attempt ? `attempt=${event.attempt}` : undefined,
          event.outputRef ? `output=${event.outputRef}` : undefined,
          event.write_policy ? `policy=${event.write_policy}` : undefined,
          event.file_scope?.length ? `scope=${event.file_scope.join(",")}` : undefined,
          event.sandbox ? `sandbox=${event.sandbox.policy}/${event.sandbox.decision} ${event.sandbox.reason}` : undefined,
          event.sandbox?.targets?.length ? `targets=${event.sandbox.targets.join(",")}` : undefined,
          event.sandbox?.file_scope?.length
            ? `${event.file_scope?.length ? "sandbox_scope" : "scope"}=${event.sandbox.file_scope.join(",")}`
            : undefined,
          event.capability ? `capability=${event.capability.providerId}/${event.capability.id} ${event.capability.riskClass}` : undefined,
          event.content
        )
      );

    case "provider_usage":
      return row(
        event,
        index,
        "usage",
        "info",
        `Usage ${event.usage.providerId}/${event.usage.model}`,
        `${event.usage.purpose} ${event.usage.totalTokens ?? "?"} tokens ${event.usage.durationMs}ms`,
        compactLines(safeJson(event.usage))
      );

    case "progress":
      return row(event, index, "progress", event.completed >= event.total && event.total > 0 ? "success" : "running", "Progress", `${event.completed}/${event.total}`);
  }
}
