import type { RuntimeEvent } from "@swarm/runtime";
import { formatRecoveryAdviceInline } from "@swarm/protocol";
import type { WorkProtocolRecord } from "@swarm/runtime";
import { buildProtocolDebugTimeline, filterProtocolTimeline, type ProtocolTimelineEvent, type ProtocolTimelineFilter } from "@swarm/runtime";
import type { TuiActionDeepLink, TuiActionFacet, TuiActionRow, TuiActionStatus } from "./types.js";
import { approvalDetail, compactLines, enrichActionRow, loopStatus, safeJson, shortId, shortLinkLabel, statusFromText } from "./helpers.js";

export function buildProtocolTimelineActionRows(input: {
  events: RuntimeEvent[];
  filter?: ProtocolTimelineFilter;
  limit?: number;
}): TuiActionRow[] {
  const capturedEvents = input.events.map((event, index) => ({
    at: new Date(index).toISOString(),
    event
  }));
  const timeline = buildProtocolDebugTimeline({ capturedEvents, limit: input.limit });
  return filterProtocolTimeline(timeline.events, input.filter).map(protocolTimelineEventToActionRow);
}

export function protocolTimelineEventToActionRow(event: ProtocolTimelineEvent, index: number): TuiActionRow {
  const status: TuiActionStatus = event.severity === "error" ? "error" : event.severity === "warning" ? "warning" : "info";
  return enrichActionRow({
    id: `protocol:${index}:${event.timeline_id}`,
    kind: `protocol:${event.category}`,
    status,
    title: `Protocol ${event.category}`,
    summary: event.summary,
    meta: [
      event.correlation_id ? `correlation=${event.correlation_id}` : undefined,
      event.actor_id ? `actor=${event.actor_id}` : undefined,
      event.task_id ? `task=${event.task_id}` : undefined,
      event.envelope_id ? `envelope=${event.envelope_id}` : undefined
    ].filter((line): line is string => Boolean(line)).join(" "),
    facets: ["protocol", event.category === "cache" ? "cache" : undefined, event.category === "capability" ? "tool" : undefined].filter((facet): facet is TuiActionFacet => Boolean(facet)),
    deepLinks: [
      event.session_id ? { kind: "session", label: `session:${shortLinkLabel(event.session_id)}`, target: event.session_id } : undefined,
      event.task_id ? { kind: "task", label: `task:${shortLinkLabel(event.task_id)}`, target: event.task_id } : undefined,
      event.correlation_id ? { kind: "diagnosis", label: `diagnosis:${shortLinkLabel(event.correlation_id)}`, target: `/debug timeline correlation:${event.correlation_id}` } : undefined
    ].filter((link): link is TuiActionDeepLink => Boolean(link)),
    details: compactLines(
      `at=${event.at}`,
      `category=${event.category}`,
      `severity=${event.severity}`,
      `source=${event.source}`,
      event.session_id ? `session=${event.session_id}` : undefined,
      event.actor_id ? `actor=${event.actor_id}` : undefined,
      event.task_id ? `task=${event.task_id}` : undefined,
      event.correlation_id ? `correlation=${event.correlation_id}` : undefined,
      event.envelope_id ? `envelope=${event.envelope_id}` : undefined,
      event.metadata ? `metadata=${safeJson(event.metadata)}` : undefined
    )
  });
}

export function workProtocolToActionRow(
  work: WorkProtocolRecord,
  event: RuntimeEvent | undefined,
  index: number
): TuiActionRow | undefined {
  switch (work.kind) {
    case "session":
      return {
        id: `work:${index}:session:${work.session_id}:${work.status}`,
        kind: "work:session",
        status: statusFromText(work.status),
        title: `Session ${shortId(work.session_id)} ${work.status}`,
        summary: work.objective,
        meta: work.schema_version,
        details: compactLines(
          work.parent_session_id ? `parent=${work.parent_session_id}` : undefined,
          `session_id=${work.session_id}`,
          event ? `runtime=${safeJson(event)}` : undefined
        )
      };
    case "task":
      return {
        id: `work:${index}:task:${work.task_id}:${work.phase}:${work.status ?? ""}`,
        kind: "work:task",
        status: statusFromText(work.result_status ?? work.phase),
        title: work.action ? `Tool ${work.action}` : `Task ${work.phase}`,
        summary: work.summary ?? work.title,
        meta: work.schema_version,
        details: compactLines(
          work.session_id ? `session=${work.session_id}` : undefined,
          `task=${work.task_id}`,
          work.error_code ? `error=${work.error_code}` : undefined,
          work.recovery_suggestion ? `recovery=${work.recovery_suggestion}` : undefined,
          work.recovery ? `recovery_detail=${formatRecoveryAdviceInline(work.recovery)}` : undefined,
          work.error_code || work.recovery_suggestion || work.recovery || work.phase === "failed" ? "diagnosis=/debug latest" : undefined,
          work.title !== work.summary ? `title=${work.title}` : undefined,
          work.attempt ? `attempt=${work.attempt}` : undefined,
          work.agent_label ? `agent=${work.agent_label}` : undefined,
          work.worker_id ? `worker=${work.worker_id}` : undefined,
          work.parent_session_id ? `parent=${work.parent_session_id}` : undefined,
          work.worker_session_id ? `worker_session=${work.worker_session_id}` : undefined,
          work.agent_spec_id ? `agent=${work.agent_spec_id}` : undefined,
          work.invocation_mode ? `mode=${work.invocation_mode}` : undefined,
          work.handoff_id ? `handoff=${work.handoff_id}` : undefined,
          work.capability ? `capability=${work.capability}` : undefined,
          work.action ? `action=${work.action}` : undefined,
          work.write_policy ? `policy=${work.write_policy}` : undefined,
          work.file_scope?.length ? `scope=${work.file_scope.join(", ")}` : undefined,
          work.tool_budget ? `budget=${work.tool_budget.max_turns}/${work.tool_budget.max_tool_calls}` : undefined,
          work.source_agent ? `source=${work.source_agent}` : undefined,
          work.target_agent_spec_id ? `target=${work.target_agent_spec_id}` : undefined,
          work.output_contract ? `output=${work.output_contract}` : undefined,
          work.output_ref ? `output_ref=${work.output_ref}` : undefined,
          work.sandbox ? `sandbox=${work.sandbox.policy}/${work.sandbox.status} ${work.sandbox.reason}` : undefined,
          work.sandbox?.targets?.length ? `targets=${work.sandbox.targets.join(", ")}` : undefined,
          work.sandbox?.file_scope?.length
            ? `${work.file_scope?.length ? "sandbox_scope" : "scope"}=${work.sandbox.file_scope.join(", ")}`
            : undefined,
          work.spawn_reason ? `reason=${work.spawn_reason}` : undefined,
          work.requested_by ? `requested_by=${work.requested_by}` : undefined,
          work.blocked_reason ? `blocked=${work.blocked_reason}` : undefined,
          work.changed_files?.length ? `changed=${work.changed_files.join(", ")}` : undefined,
          work.tests_run?.length ? `checks=${work.tests_run.join(", ")}` : undefined,
          work.intermediate_artifacts?.length ? `artifacts=${work.intermediate_artifacts.join(", ")}` : undefined,
          work.status ? `status=${work.status}` : undefined,
          event ? `runtime=${safeJson(event)}` : undefined
        )
      };
    case "permission":
      return {
        id: `work:${index}:permission:${work.approval_id}:${work.status}`,
        kind: "work:permission",
        status: work.status === "pending" ? "pending" : work.status === "approved" ? "success" : "error",
        title: `Permission ${work.status}`,
        summary: `${work.action} ${work.risk_class}/${work.risk}: ${work.summary}`,
        meta: work.schema_version,
        details: compactLines(
          `target=${work.target}`,
          approvalDetail(event, "why"),
          approvalDetail(event, "attention"),
          approvalDetail(event, "impact"),
          approvalDetail(event, "rollback"),
          work.status === "pending" ? "next=approve or deny after checking target, impact, and rollback" : undefined,
          `approval=${work.approval_id}`,
          work.session_id ? `session=${work.session_id}` : undefined,
          work.task_id ? `task=${work.task_id}` : undefined,
          work.permission_name ? `permission=${work.permission_name}` : undefined,
          work.permission_rule ? `rule=${work.permission_rule}` : undefined,
          work.permission_reason ? `reason=${work.permission_reason}` : undefined,
          work.governance ? `governance=actor:${work.governance.actor_binding.actor_id} scope:${work.governance.scope.target} ttl:${work.governance.ttl_ms}ms expires:${work.governance.expires_at}` : undefined,
          event ? `runtime=${safeJson(event)}` : undefined
        )
      };
    case "sandbox":
      return {
        id: `work:${index}:sandbox:${work.task_id ?? ""}:${work.policy}:${work.status}`,
        kind: "work:sandbox",
        status: work.status === "denied" ? "error" : "success",
        title: `Sandbox ${work.status}`,
        summary: `${work.policy}/${work.subject}: ${work.reason}`,
        meta: work.schema_version,
        details: compactLines(
          work.session_id ? `session=${work.session_id}` : undefined,
          work.task_id ? `task=${work.task_id}` : undefined,
          work.action ? `action=${work.action}` : undefined,
          work.capability_id ? `capability=${work.capability_id}` : undefined,
          work.targets?.length ? `targets=${work.targets.join(", ")}` : undefined,
          work.file_scope?.length ? `scope=${work.file_scope.join(", ")}` : undefined,
          event ? `runtime=${safeJson(event)}` : undefined
        )
      };
    case "control":
      return {
        id: `work:${index}:control:${work.message_id ?? ""}:${work.action}`,
        kind: "work:control",
        status: work.action === "ask_clarification" ? "pending" : "warning",
        title: `Control ${work.action}`,
        summary: work.reason,
        meta: work.schema_version,
        details: compactLines(
          work.session_id ? `session=${work.session_id}` : undefined,
          work.message_id ? `message=${work.message_id}` : undefined,
          work.instruction ? `instruction=${work.instruction}` : undefined,
          event ? `runtime=${safeJson(event)}` : undefined
        )
      };
    case "queue":
      return {
        id: `work:${index}:queue:${work.queue}:${work.operation}:${work.id ?? ""}`,
        kind: "work:queue",
        status: work.queue === "worker_slots" && work.operation === "enqueue" ? "pending" : "info",
        title: `Queue ${work.queue} ${work.operation}`,
        summary: `size=${work.size}${work.priority ? ` priority=${work.priority}` : ""}`,
        meta: work.schema_version,
        details: compactLines(
          work.session_id ? `session=${work.session_id}` : undefined,
          work.id ? `id=${work.id}` : undefined,
          work.worker_id ? `worker=${work.worker_id}` : undefined,
          work.message,
          event ? `runtime=${safeJson(event)}` : undefined
        )
      };
    case "activity":
      return {
        id: `work:${index}:activity:${work.session_id}:${work.phase}:${work.task_id ?? ""}:${work.tool ?? ""}`,
        kind: "work:activity",
        status: loopStatus(work.phase),
        title: `Activity ${work.phase.replace(/_/g, " ")}`,
        summary: work.agent_label ? `${work.agent_label}: ${work.message}` : work.message,
        meta: work.schema_version,
        details: compactLines(
          `session=${work.session_id}`,
          work.agent_label ? `agent=${work.agent_label}` : undefined,
          work.worker_id ? `worker=${work.worker_id}` : undefined,
          work.agent_spec_id ? `agent_spec=${work.agent_spec_id}` : undefined,
          work.invocation_mode ? `mode=${work.invocation_mode}` : undefined,
          work.task_id ? `task=${work.task_id}` : undefined,
          work.turn ? `turn=${work.turn}` : undefined,
          work.tool ? `tool=${work.tool}` : undefined,
          work.status ? `status=${work.status}` : undefined,
          work.summary ? `summary=${work.summary}` : undefined,
          work.error_code ? `error=${work.error_code}` : undefined,
          work.recovery_suggestion ? `recovery=${work.recovery_suggestion}` : undefined,
          work.recovery ? `recovery_detail=${formatRecoveryAdviceInline(work.recovery)}` : undefined,
          work.error_code || work.recovery_suggestion || work.recovery || work.phase === "failed" ? "diagnosis=/debug latest" : undefined,
          event ? `runtime=${safeJson(event)}` : undefined
        )
      };
    case "run":
      return {
        id: `work:${index}:run:${work.phase}:${work.session_id ?? ""}`,
        kind: "work:run",
        status: statusFromText(work.status ?? work.phase),
        title: `Run ${work.phase}`,
        summary: work.objective ?? work.message,
        meta: work.schema_version,
        details: compactLines(
          work.session_id ? `session=${work.session_id}` : undefined,
          work.mode ? `mode=${work.mode}` : undefined,
          work.permission_mode ? `permission=${work.permission_mode}` : undefined,
          work.sandbox_mode ? `sandbox=${work.sandbox_mode}` : undefined,
          work.operation ? `operation=${work.operation}` : undefined,
          work.resume_session_id ? `resume=${work.resume_session_id}` : undefined,
          event ? `runtime=${safeJson(event)}` : undefined
        )
      };
    case "runtime_event":
      return undefined;
  }
}
