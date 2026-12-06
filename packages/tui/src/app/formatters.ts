import { SwarmRuntime } from "@swarm/runtime";
import type { RuntimeEvent } from "@swarm/runtime";
import { formatRuntimeEventBrief, formatWorkerBrief } from "@swarm/runtime";
import type { RunMode } from "@swarm/runtime";
import type { PromptCacheRuntimeStatus } from "@swarm/runtime";
import type { BlackboardEntry, RunAttempt, WorkItem, WorkspaceLease } from "@swarm/protocol";
import type { WorkerRecord } from "@swarm/storage";
import type { HandoffSessionRecord } from "@swarm/storage";
import { buildDoctorReport } from "@swarm/gateway/doctor";
import type { SymphonyStatus } from "@swarm/symphony";
import type { SymphonyCleanupResult } from "@swarm/symphony";
import type { SymphonyDaemonRecord } from "@swarm/symphony";
import type { SymphonyTickResult } from "@swarm/symphony";
import { workItemLabel } from "@swarm/symphony";
import { normalizeWorkflowConfig, type WorkflowLoadResult } from "@swarm/symphony";
import { compactWorkSnapshotLines } from "../work-snapshot-display.js";
import type { McpServerRecord } from "@swarm/tooling/extensions";
import type { PluginRecord } from "@swarm/tooling/extensions";
import type { SkillRecord, ActivatedSkill } from "@swarm/tooling/extensions";
import type { CustomCommandRecord } from "@swarm/tooling/extensions";
import type { CapabilityDescriptor } from "@swarm/protocol";
import { summarizeCapabilityCatalog, summarizeMcpCatalog, summarizePluginCatalog, summarizeSkillCatalog } from "@swarm/tooling/extensions";
import { mcpSettingsSnapshot } from "@swarm/tooling/extensions";
import { skillSettingsSnapshot } from "@swarm/tooling/extensions";
import type { LspStatusReport } from "@swarm/tooling/lsp";
import { lspHealthStatusFromReport, lspStatusSummaryFromReport } from "../lsp-status.js";
import { formatServiceStatusSection } from "../status-surface.js";
import { formatSwarmTopologySummary } from "../swarm-surface.js";
import type { CapabilityProviderSummaryRow, PluginSlashCommandRecord, RouteState, TaskState, ToolResultState } from "./types.js";
import { defaultMcpSettingsSnapshot, defaultSkillSettingsSnapshot, firstLine, formatRouteState, safeSwarmSurface, safeWorkSnapshot, safeWorkspaceWorkBoard, statusIcon, stringMetadata, uniqueStrings } from "./helpers.js";

export function formatTaskStatePolicyHint(task: TaskState): string {
  const parts = [
    task.writePolicy ? `policy=${task.writePolicy}` : undefined,
    task.capability ? `cap=${task.capability}` : undefined,
    task.fileScope?.length ? `scope=${task.fileScope.slice(0, 2).join(",")}${task.fileScope.length > 2 ? ",..." : ""}` : undefined
  ].filter(Boolean);
  return parts.length ? ` (${parts.join(" ")})` : "";
}

export async function formatDoctorReport(runtime: SwarmRuntime | undefined, workflowPath?: string): Promise<string> {
  return (await buildDoctorReport({ runtime, workflowPath })).detail;
}

export function formatKernelStatusView(input: {
  runtime?: SwarmRuntime;
  busy: boolean;
  runMode: RunMode;
  lastRoute?: RouteState;
  lastSessionId?: string;
  taskCompleted: number;
  taskTotal: number;
  taskStates: Map<string, TaskState>;
  toolResults: ToolResultState[];
  workers: Map<string, WorkerRecord>;
  handoffs: Map<string, HandoffSessionRecord>;
  symphonyStatus?: SymphonyStatus;
  symphonyDaemons: SymphonyDaemonRecord[];
  lspStatusReport?: LspStatusReport;
  cacheStatus?: PromptCacheRuntimeStatus;
  events: RuntimeEvent[];
}): string {
  const sessions = input.runtime?.listRecentSessionsForWorkspace(8) ?? [];
  const attempts = input.runtime?.listRecentAttemptsForWorkspace(12) ?? [];
  const leases = input.runtime?.listRecentLeasesForWorkspace(8) ?? [];
  const persistedWorkers = input.runtime?.listRecentWorkersForWorkspace(8) ?? [];
  const approvals = input.runtime?.listRecentApprovalsForWorkspace(8) ?? [];
  const persistedHandoffs = input.runtime?.listHandoffsForWorkspace(8) ?? [];
  const recentBlackboard = input.runtime?.listRecentBlackboardForWorkspace(8) ?? [];
  const workBoard = input.runtime ? safeWorkspaceWorkBoard(input.runtime, 8) : undefined;
  const swarmSurface = input.runtime ? safeSwarmSurface(input.runtime, 12) : undefined;
  const lastSnapshot = input.runtime && input.lastSessionId
    ? safeWorkSnapshot(input.runtime, input.lastSessionId)
    : undefined;
  const symphony = input.symphonyStatus;
  const lspHealthStatus = lspHealthStatusFromReport(input.lspStatusReport);
  const extensionDiagnostics = extensionRuntimeDiagnostics(input.runtime);
  const activeDaemons = input.symphonyDaemons.filter((daemon) => daemon.status === "running" || daemon.status === "stopping");
  return [
    "Swarm Kernel",
    `state=${input.busy ? "running" : "idle"} mode=${input.runMode} last_session=${input.lastSessionId ?? "-"}`,
    `latest_route=${input.lastRoute ? formatRouteState(input.lastRoute) : "-"}`,
    `active_tasks=${input.taskCompleted}/${input.taskTotal} memory_tasks=${input.taskStates.size} tool_outputs=${input.toolResults.length}`,
    `memory_workers=${input.workers.size} memory_handoffs=${input.handoffs.size} events=${input.events.length}`,
    "",
    "Current Work",
    ...(input.taskStates.size
      ? [...input.taskStates.entries()].slice(-10).map(([id, state]) => `${statusIcon(state.status)} ${id} [${state.status}]${state.attempt ? ` #${state.attempt}` : ""} ${state.title}${formatTaskStatePolicyHint(state)}`)
      : ["(none)"]),
    "",
    "Recent Sessions",
    ...(sessions.length
      ? sessions.map((row) => `${row.session_id} [${row.status}] ${row.updated_at} ${row.objective}`)
      : ["(none)"]),
    "",
    "Last Session Snapshot",
    ...(lastSnapshot ? compactWorkSnapshotLines(lastSnapshot) : ["(none)"]),
    "",
    "Work Board",
    workBoard
      ? `sessions=${workBoard.summary.sessions} active=${workBoard.summary.active_sessions} workers=${workBoard.summary.workers} active_workers=${workBoard.summary.active_workers} resumable=${workBoard.summary.resumable} tasks=${workBoard.summary.tasks} claims=${workBoard.summary.claims} blocked=${workBoard.summary.blocked} failed=${workBoard.summary.failed} checks=${workBoard.summary.checks} artifacts=${workBoard.summary.artifacts}`
      : "(none)",
    ...(workBoard?.next_actions.length
      ? workBoard.next_actions.slice(0, 5).map((action) => `next=${action.severity} ${action.source}:${action.id} ${action.action}`)
      : []),
    "",
    "Swarm Surface",
    ...(swarmSurface
      ? [
        formatSwarmTopologySummary(swarmSurface),
        ...swarmSurface.actors.slice(0, 6).map((actor) => `${actor.actor_id} [${actor.kind}/${actor.status}/${actor.heartbeat_state}] in=${actor.mailbox.inbox_total}/${actor.mailbox.inbox_pending + actor.mailbox.inbox_failed} out=${actor.mailbox.outbox_total}/${actor.mailbox.outbox_pending + actor.mailbox.outbox_failed}${actor.current_task_id ? ` task=${actor.current_task_id}` : ""}${actor.current_worker_id ? ` worker=${actor.current_worker_id}` : ""}`),
        ...swarmSurface.ownership.slice(0, 5).map((item) => `owner=${item.kind}:${item.id} [${item.status}] agent=${item.owner ?? "-"}${item.envelope_id ? ` env=${item.envelope_id}` : ""}`),
        ...swarmSurface.conflicts.slice(0, 5).map((item) => `conflict=${item.kind}:${item.id} severity=${item.severity} ${item.summary}`)
      ]
      : ["(none)"]),
    "",
    "Recent Attempts",
    ...(attempts.length
      ? attempts.map(formatRunAttemptSummary)
      : ["(none)"]),
    "",
    "Workspace Leases",
    ...(leases.length
      ? leases.map(formatWorkspaceLeaseSummary)
      : ["(none)"]),
    "",
    "Workers",
    ...(persistedWorkers.length ? persistedWorkers.map(formatWorkerBrief) : ["(none)"]),
    "",
    "Approvals",
    ...(approvals.length ? approvals.map((approval) => `${approval.approval_id} [${approval.status}] ${approval.risk_class}/${approval.risk} ${approval.action} ${approval.target}`) : ["(none)"]),
    "",
    "Handoffs",
    ...(persistedHandoffs.length ? persistedHandoffs.map((handoff) => `${handoff.handoff_id} [${handoff.status}] ${handoff.source_agent} -> ${handoff.target_agent_spec_id} ${handoff.reason}`) : ["(none)"]),
    "",
    "Symphony",
    symphony?.workflow.ok
      ? `workflow=${symphony.workflow.workflow.path}`
      : `workflow=${symphony?.workflow.ok === false ? symphony.workflow.error.message : "-"}`,
    symphony
      ? `sessions=${symphony.totals.sessions} running=${symphony.totals.running} retrying=${symphony.totals.retrying} capacity=${symphony.scheduler.capacity.running}/${symphony.scheduler.capacity.max_concurrent}`
      : "status=(not loaded)",
    symphony
      ? `live_control=${symphony.live_control.status} severity=${symphony.live_control.severity}${symphony.live_control.next_action ? ` next=${symphony.live_control.next_action}` : ""}`
      : "live_control=unknown",
    activeDaemons.length
      ? `daemons=${activeDaemons.map((daemon) => `${daemon.daemon_id}:${daemon.status}:ticks=${daemon.tick_count}`).join(" ")}`
      : "daemons=(none)",
    ...(symphony?.scheduler.running.length
      ? symphony.scheduler.running.slice(0, 5).map((item) => `${item.session_id} [${item.status}] live=${item.live_control.status}/${item.live_control.severity} ${workItemLabel(item.work_item)}`)
      : []),
    "",
    formatServiceStatusSection({
      cache: input.cacheStatus,
      gatewayStatus: "local",
      mcpStatus: extensionDiagnostics.mcp?.state,
      mcpSummary: extensionDiagnostics.mcp?.reason,
      skillStatus: extensionDiagnostics.skills?.state,
      skillSummary: extensionDiagnostics.skills?.reason,
      symphonyStatus: symphonyStatusForServiceSection(symphony),
      symphonyLiveControl: symphony?.live_control,
      lspStatus: lspHealthStatus
    }),
    "",
    "Blackboard",
    ...(recentBlackboard.length
      ? recentBlackboard.map((entry) => `${entry.created_at} ${entry.session_id} ${entry.key} [${entry.type}] tags=${(entry.tags ?? []).join(",")}`)
      : ["(none)"]),
    "",
    "Recent Events",
    ...(input.events.length ? input.events.slice(-20).map(formatRuntimeEventBrief) : ["(none)"])
  ].join("\n");
}

function symphonyStatusForServiceSection(status: SymphonyStatus | undefined): string {
  if (!status) {
    return "unknown";
  }
  return status.live_control.status;
}

function extensionRuntimeDiagnostics(runtime: SwarmRuntime | undefined): {
  mcp?: ReturnType<typeof summarizeMcpCatalog>["runtime"];
  skills?: ReturnType<typeof summarizeSkillCatalog>["runtime"];
} {
  if (!runtime || typeof runtime.listMcpServers !== "function" || typeof runtime.listSkills !== "function") {
    return {};
  }
  const mcpSettings = mcpSettingsSnapshot(runtime);
  const skillSettings = skillSettingsSnapshot(runtime);
  return {
    mcp: summarizeMcpCatalog(runtime.listMcpServers(), mcpSettings).runtime,
    skills: summarizeSkillCatalog(runtime.listSkills(), skillSettings).runtime
  };
}

export function formatLspStatusReport(report: LspStatusReport): string {
  const summary = lspStatusSummaryFromReport(report);
  return [
    "LSP",
    `workspace=${report.workspace}`,
    `generated=${report.generatedAt}`,
    `health=${summary.health} providers=${summary.providers} ready=${summary.readyProviders} fallback=${summary.fallbackProviders} partial=${summary.partialProviders} unavailable=${summary.unavailableProviders} failed=${summary.failedProviders}`,
    `semantic_graph=${summary.semanticGraphHealth}${summary.semanticEvidenceSources.length ? ` sources=${summary.semanticEvidenceSources.join(",")}` : ""}`,
    `semantic_planning=${summary.semanticPlanningState}${summary.semanticPlanningParticipant ? ` participant=${summary.semanticPlanningParticipant}` : ""}${summary.semanticPlanningEvidenceSources.length ? ` sources=${summary.semanticPlanningEvidenceSources.join(",")}` : ""}`,
    summary.semanticPlanningDegradedReason ? `semantic_planning_reason=${summary.semanticPlanningDegradedReason}` : undefined,
    summary.semanticPlanningNextAction ? `semantic_planning_next=${summary.semanticPlanningNextAction}` : undefined,
    summary.staleReasons.length ? `stale_reasons=${summary.staleReasons.join(",")}` : undefined,
    summary.fallbackReasons.length ? `fallback_reasons=${summary.fallbackReasons.join(",")}` : undefined,
    summary.nextActions.length ? `next=${summary.nextActions.join(" | ")}` : undefined,
    "",
    ...report.providers.map((provider) => [
      `${provider.providerId} [${provider.status}] detected=${provider.detected ? "yes" : "no"} available=${provider.available ? "yes" : "no"}`,
      ...formatLspCapabilityLines(provider.capabilities),
      provider.command ? `command=${[provider.command, ...(provider.args ?? [])].join(" ")}` : undefined,
      provider.pid ? `pid=${provider.pid}` : undefined,
      provider.reason ? `reason=${provider.reason}` : undefined,
      provider.lastError ? `error=${provider.lastError}` : undefined,
      `log=${provider.logPath}`
    ].filter(Boolean).join("\n")).join("\n\n")
  ].filter(Boolean).join("\n");
}

function formatLspCapabilityLines(capabilities: LspStatusReport["providers"][number]["capabilities"]): string[] {
  if (!capabilities?.length) {
    return [];
  }
  const modes = uniqueStrings(capabilities.map((capability) => capability.mode));
  const fallbackReasons = uniqueStrings(capabilities.flatMap((capability) => capability.fallback_reason ? [capability.fallback_reason] : []));
  const nextActions = uniqueStrings(capabilities.flatMap((capability) => capability.next_action ? [capability.next_action] : [])).slice(0, 2);
  return [
    `capabilities=${capabilities.filter((capability) => capability.available).length}/${capabilities.length} modes=${modes.join(",")}`,
    fallbackReasons.length ? `fallback_reasons=${fallbackReasons.join(",")}` : undefined,
    nextActions.length ? `next=${nextActions.join(" | ")}` : undefined
  ].filter((line): line is string => Boolean(line));
}

export function lspStatusReportSignature(report: LspStatusReport): string {
  const semanticPlanning = report.semanticPlanning
    ? [
        "semantic",
        report.semanticPlanning.state,
        report.semanticPlanning.participant_id,
        report.semanticPlanning.degraded_reason ?? "",
        report.semanticPlanning.next_action ?? "",
        ...report.semanticPlanning.providers.map((provider) => [
          provider.provider_id,
          provider.state,
          provider.reason ?? "",
          provider.next_action ?? "",
          provider.evidence_sources.join(",")
        ].join("="))
      ].join(":")
    : "semantic:none";
  return [
    semanticPlanning,
    ...report.providers
    .map((provider) => [
      provider.providerId,
      provider.status,
      provider.detected ? "detected" : "undetected",
      provider.available ? "available" : "unavailable",
      provider.pid ?? "-",
      provider.exitCode ?? "-",
      provider.signal ?? "-",
      provider.lastError ?? "",
      provider.reason ?? "",
      ...(provider.capabilities ?? []).map((capability) => [
        capability.action,
        capability.available ? "available" : "unavailable",
        capability.mode,
        capability.fallback_reason ?? "",
        capability.next_action ?? ""
      ].join("="))
    ].join(":"))
  ].join("|");
}

export function formatSymphonyStatus(status: SymphonyStatus): string {
  return [
    status.workflow.ok ? `Workflow: ${status.workflow.workflow.path}` : `Workflow error: ${status.workflow.error.message}`,
    `Generated: ${status.generated_at}`,
    `Live Control: status=${status.live_control.status} severity=${status.live_control.severity}${status.live_control.next_action ? ` next=${status.live_control.next_action}` : ""}`,
    "",
    "Totals",
    `sessions=${status.totals.sessions} running=${status.totals.running} completed=${status.totals.completed} failed=${status.totals.failed} cancelled=${status.totals.cancelled} retrying=${status.totals.retrying}`,
    `capacity=${status.scheduler.capacity.running}/${status.scheduler.capacity.max_concurrent} available=${status.scheduler.capacity.available}`,
    "",
    "Running",
    ...(status.scheduler.running.length
      ? status.scheduler.running.map((item) => `${item.session_id} [${item.status}] live=${item.live_control.status}/${item.live_control.severity} ${workItemLabel(item.work_item)} workspace=${item.workspace_path || "-"}`)
      : ["(none)"]),
    "",
    "Retrying",
    ...(status.scheduler.retrying.length
      ? status.scheduler.retrying.map((item) => `${workItemLabel(item.work_item)} live=${item.live_control.status}/${item.live_control.severity} attempt=${item.attempt} due=${item.due_at}${item.error ? ` error=${item.error}` : ""}${item.live_control.next_action ? ` next=${item.live_control.next_action}` : ""}`)
      : ["(none)"]),
    "",
    "Recent Sessions",
    ...(status.sessions.length
      ? status.sessions.map((session) => `${session.session_id} [${session.status}] live=${session.live_control.status}/${session.live_control.severity} ${workItemLabel(session.work_item)}${session.runner_attempt ? ` runner=${session.runner_attempt.status}` : ""}${session.next_retry_at ? ` retry=${session.next_retry_at}` : ""}${session.live_control.next_action ? ` next=${session.live_control.next_action}` : ""}`)
      : ["(none)"])
  ].join("\n");
}

export function formatSymphonyTick(result: SymphonyTickResult): string {
  return [
    result.workflow.ok ? `Workflow: ${result.workflow.workflow.path}` : `Workflow error: ${result.workflow.error.message}`,
    `candidates=${result.candidates.length} dispatched=${result.dispatched.length} skipped=${result.skipped.length} failed=${result.failed.length} runs=${result.runs?.length ?? 0}`,
    result.preflight ? `preflight=${result.preflight.ok ? "ok" : "failed"} issues=${result.preflight.issues.length}` : "preflight=(not run)",
    ...(result.preflight?.issues.length
      ? result.preflight.issues.map((issue) => `preflight ${issue.severity} ${issue.code}: ${issue.message}`)
      : []),
    "",
    "Dispatched",
    ...(result.dispatched.length
      ? result.dispatched.map((record) => `${record.session?.session_id ?? "-"} ${workItemLabel(record.work_item)} workspace=${record.workspace_path ?? "-"}${record.reason ? ` reason=${record.reason}` : ""}`)
      : ["(none)"]),
    "",
    "Skipped",
    ...(result.skipped.length
      ? result.skipped.map((record) => `${workItemLabel(record.work_item)} ${record.reason ?? "skipped"}`)
      : ["(none)"]),
    "",
    "Failed",
    ...(result.failed.length
      ? result.failed.map((record) => `${workItemLabel(record.work_item)} ${record.error ?? record.reason ?? "failed"}`)
      : ["(none)"]),
    "",
    "Runs",
    ...(result.runs?.length
      ? result.runs.map((run) => `${run.session_id ?? "-"} [${run.status}]${run.error ? ` ${run.error}` : ""}`)
      : ["(none)"]),
    "",
    "Scheduler",
    `claimed=${result.snapshot.claimed.length} completed=${result.snapshot.completed.length} running=${result.snapshot.capacity.running}/${result.snapshot.capacity.max_concurrent} retrying=${result.snapshot.retrying.length}`,
    ...(result.snapshot.running.length
      ? result.snapshot.running.map((item) => `${item.session_id} [${item.status}] ${workItemLabel(item.work_item)} workspace=${item.workspace_path}`)
      : []),
    ...(result.snapshot.retrying.length
      ? result.snapshot.retrying.map((item) => `${workItemLabel(item.work_item)} retry=${item.attempt} due=${item.due_at}${item.error ? ` error=${item.error}` : ""}`)
      : [])
  ].join("\n");
}

export function formatSymphonyCleanup(result: SymphonyCleanupResult): string {
  return [
    result.workflow.ok ? `Workflow: ${result.workflow.workflow.path}` : `Workflow error: ${result.workflow.error.message}`,
    `Mode: ${result.execute ? "execute" : "dry-run"}`,
    `Retention: min_age_ms=${result.retention.min_age_ms} keep_latest=${result.retention.keep_latest} preserve_artifacts=${result.retention.preserve_artifacts}`,
    `inspected=${result.inspected} removed=${result.removed} skipped=${result.skipped} failed=${result.failed}`,
    "",
    "Records",
    ...(result.records.length
      ? result.records.map((record) => `${record.session_id} [${record.status}] ${workItemLabel(record.work_item)} ${record.workspace?.workspace_path ?? ""}${record.reason ? ` - ${record.reason}` : ""}${record.age_ms !== undefined ? ` age_ms=${record.age_ms}` : ""}${record.artifact_path ? ` artifact=${record.artifact_path}` : ""}${record.error ? ` error=${record.error}` : ""}`)
      : ["(none)"])
  ].join("\n");
}

export function formatSymphonyDaemons(records: SymphonyDaemonRecord[]): string {
  return [
    `Daemons: ${records.length}`,
    "",
    ...(records.length
      ? records.map((record) => [
        `${record.daemon_id} [${record.status}] ticks=${record.tick_count}${record.execute ? " execute" : ""}${record.stop_reason ? ` reason=${record.stop_reason}` : ""}`,
        `workflow=${record.workflow_path ?? "-"}`,
        `created=${record.created_at} updated=${record.updated_at}${record.next_tick_at ? ` next=${record.next_tick_at}` : ""}`,
        record.last_result
          ? `last tick=${record.last_result.tick} candidates=${record.last_result.candidates} dispatched=${record.last_result.dispatched} skipped=${record.last_result.skipped} failed=${record.last_result.failed} running=${record.last_result.running}/${record.last_result.max_concurrent}`
          : "last=(none)",
        record.history.length
          ? `history=${record.history.slice(-5).map((item) => `#${item.tick}:${item.status}:${item.dispatched}/${item.skipped}/${item.failed}`).join(" ")}`
          : undefined,
        record.last_error ? `error=${record.last_error}` : undefined
      ].filter(Boolean).join("\n"))
      : ["(none)"])
  ].join("\n\n");
}

export function formatWorkItems(workflow: Extract<WorkflowLoadResult, { ok: true }>, sourceKind: string, active: WorkItem[], terminal: WorkItem[]): string {
  const config = normalizeWorkflowConfig(workflow.workflow);
  return [
    `Workflow: ${workflow.workflow.path}`,
    `Source: ${sourceKind} ${config.work_source.path ?? "WORK_ITEMS.md"}`,
    `Active states: ${config.work_source.active_states.join(", ")}`,
    `Terminal states: ${config.work_source.terminal_states.join(", ")}`,
    "",
    `Active Work Items: ${active.length}`,
    ...(active.length ? active.map(formatWorkItemLine) : ["(none)"]),
    "",
    `Terminal Work Items: ${terminal.length}`,
    ...(terminal.length ? terminal.slice(0, 50).map(formatWorkItemLine) : ["(none)"])
  ].join("\n");
}

function formatWorkItemLine(item: WorkItem): string {
  const priority = typeof item.priority === "number" ? ` p=${item.priority}` : "";
  const labels = item.labels.length ? ` labels=${item.labels.join(",")}` : "";
  return `${workItemLabel(item)} [${item.state ?? "-"}]${priority}${labels} ${item.title}`;
}

export function formatHandoff(handoff: HandoffSessionRecord): string {
  return [
    `${handoff.handoff_id} [${handoff.status}]`,
    `worker=${handoff.worker_id}`,
    `parent=${handoff.parent_session_id}`,
    `source=${handoff.source_agent}`,
    `target=${handoff.target_agent_spec_id}`,
    `reason=${handoff.reason}`,
    handoff.result ? `result=${handoff.result}` : undefined,
    `task_packet=${JSON.stringify(handoff.task_packet, null, 2)}`,
    `updated=${handoff.updated_at}`
  ].filter(Boolean).join("\n");
}

export function formatCapabilities(capabilities: CapabilityDescriptor[], providers: CapabilityProviderSummaryRow[]): string {
  const providerLines = [...providers]
    .sort((left, right) => right.capabilities - left.capabilities || left.providerId.localeCompare(right.providerId))
    .map((provider) => {
      const diagnostics = provider.diagnostics.length
        ? ` diagnostics=${provider.diagnostics.map((item) => item.code ?? item.severity).join(",")}`
        : "";
      return `${provider.providerId}: ${provider.capabilities} capabilities${diagnostics}`;
    });
  const grouped = new Map<string, CapabilityDescriptor[]>();
  for (const capability of capabilities) {
    grouped.set(capability.kind, [...(grouped.get(capability.kind) ?? []), capability]);
  }
  const capabilityLines = [...grouped.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([kind, rows]) => [
      "",
      kind,
      ...rows.map((capability) => [
        `  ${capability.id} [${capability.providerId}/${capability.trust}/${capability.riskClass}]`,
        `    ${capability.title ?? capability.name}`,
        `    ${capability.description}`,
        `    permission=${capability.permissionName} model=${capability.modelVisible ? "yes" : "no"} user=${capability.userVisible ? "yes" : "no"}`
      ].join("\n"))
    ]);
  return [
    "Providers",
    ...(providerLines.length ? providerLines : ["No providers registered."]),
    ...capabilityLines
  ].join("\n");
}

export function formatCapabilitySummary(capabilities: CapabilityDescriptor[], providers: CapabilityProviderSummaryRow[]): string {
  const summary = summarizeCapabilityCatalog(capabilities, providers);
  if (summary.totals.capabilities === 0) {
    return [
      "Capability summary",
      "No capabilities discovered.",
      "Use /capabilities all after loading skills, plugins, or MCP servers."
    ].join("\n");
  }

  return [
    "Capability summary",
    `${summary.totals.capabilities} capabilities across ${summary.totals.providers} providers.`,
    `Ready=${summary.totals.ready} model-visible=${summary.totals.modelVisible} hidden=${summary.totals.hidden}.`,
    "",
    "By kind",
    ...summary.byKind.map((item) => `  ${item.kind}: ${item.count}`),
    "",
    "Top surfaces",
    ...(summary.topCapabilities.length
      ? summary.topCapabilities.map((item) => `  ${item.id} - ${item.title} [${item.kind}/${item.providerId}]`)
      : ["  (none)"]),
    "",
    "Provider health",
    ...(summary.providers.length
      ? summary.providers.map((provider) => {
          const diagnostics = provider.diagnostics.length
            ? ` diagnostics=${provider.diagnostics.map((item) => item.code ?? item.severity).join(",")}`
            : "";
          return `  ${provider.providerId}: ${provider.capabilities} capabilities${diagnostics}`;
        })
      : ["  (none)"]),
    ...(summary.diagnostics.length
      ? ["", "Diagnostics", ...summary.diagnostics.map((item) => `  ${item.providerId}: ${item.code ?? "diagnostic"} ${item.message}`)]
      : []),
    "",
    "Use /capabilities all for the full catalog."
  ].join("\n");
}

export function formatSkillsSummary(skills: SkillRecord[]): string {
  const settings = defaultSkillSettingsSnapshot();
  const summary = summarizeSkillCatalog(skills, settings);
  if (summary.totals.skills === 0) {
    return [
      "Skill summary",
      summary.runtime ? `${summary.runtime.label} state=${summary.runtime.state} evidence=${summary.runtime.evidence}` : undefined,
      "No skills discovered.",
      summary.runtime?.reason,
      summary.runtime?.nextAction
    ].filter(Boolean).join("\n");
  }

  return [
    "Skill summary",
    summary.runtime ? `${summary.runtime.label} state=${summary.runtime.state} evidence=${summary.runtime.evidence}` : undefined,
    `${summary.totals.active} active skills, ${summary.totals.shadowed} shadowed.`,
    "",
    "Active skills",
    ...(summary.topSkills.length
      ? summary.topSkills.map((skill) => `  ${skill.name} [${skill.scope}/${skill.trust}] - ${firstLine(skill.description, 96)}`)
      : ["  (none)"]),
    ...(summary.diagnostics.length
      ? ["", "Diagnostics", ...summary.diagnostics.map((item) => `  ${item.name}: ${item.code ?? "diagnostic"} ${item.message}`)]
      : []),
    "",
    summary.runtime?.nextAction ?? "Use /skills all for the full catalog."
  ].filter(Boolean).join("\n");
}

export function formatSkills(skills: SkillRecord[]): string {
  if (skills.length === 0) {
    return "No skills discovered.";
  }
  return skills.map((skill) => [
    `${skill.name} [${skill.scope}/${skill.trust}]${skill.shadowedBy ? " shadowed" : ""}`,
    skill.description,
    `path=${skill.path}`,
    skill.allowedTools.length ? `allowed-tools=${skill.allowedTools.join(", ")}` : undefined,
    skill.resourcePaths.length ? `resources=${skill.resourcePaths.length}` : undefined,
    skill.shadowedBy ? `shadowed_by=${skill.shadowedBy}` : undefined,
    ...(skill.diagnostics ?? []).map((item) => `${item.severity}: ${item.code ?? "diagnostic"} ${item.message}`)
  ].filter(Boolean).join("\n")).join("\n\n");
}

export function formatCustomCommandsSummary(commands: CustomCommandRecord[]): string {
  const active = commands.filter((command) => !command.shadowedBy);
  if (commands.length === 0) {
    return [
      "Custom command summary",
      "No custom commands discovered.",
      "Add Markdown files under ~/.swarm/commands or .swarm/commands."
    ].join("\n");
  }
  return [
    "Custom command summary",
    `${active.length} active commands, ${commands.length - active.length} shadowed.`,
    "",
    "Active commands",
    ...(active.length
      ? active.slice(0, 8).map((command) => `  /${command.name} [${command.scope}/${command.trust}] - ${firstLine(command.description, 96)}`)
      : ["  (none)"]),
    "",
    "Use /commands all for paths, diagnostics, and prompt previews."
  ].join("\n");
}

export function formatCustomCommands(commands: CustomCommandRecord[]): string {
  if (commands.length === 0) {
    return "No custom commands discovered.";
  }
  return commands.map((command) => [
    `/${command.name} [${command.scope}/${command.trust}]${command.shadowedBy ? " shadowed" : ""}`,
    command.description,
    command.argumentHint ? `arguments=${command.argumentHint}` : undefined,
    `path=${command.path}`,
    command.shadowedBy ? `shadowed_by=${command.shadowedBy}` : undefined,
    command.content ? `prompt_preview=${firstLine(command.content, 180)}` : undefined,
    ...(command.diagnostics ?? []).map((item) => `${item.severity}: ${item.code ?? "diagnostic"} ${item.message}`)
  ].filter(Boolean).join("\n")).join("\n\n");
}

export function formatPluginSlashCommandsSummary(commands: PluginSlashCommandRecord[]): string {
  return [
    "Plugin slash command summary",
    commands.length
      ? `${commands.length} trusted plugin slash commands.`
      : "No trusted plugin slash commands discovered.",
    "",
    "Active plugin commands",
    ...(commands.length
      ? commands.slice(0, 8).map(({ plugin, contribution }) => `  /${contribution.id} [plugin:${plugin.id}] - ${firstLine(contribution.description, 96)}`)
      : ["  (none)"]),
    "",
    "Use /plugins all for plugin manifests and diagnostics."
  ].join("\n");
}

export function formatPluginSlashCommands(commands: PluginSlashCommandRecord[]): string {
  if (commands.length === 0) {
    return "No trusted plugin slash commands discovered.";
  }
  return commands.map(({ plugin, contribution }) => [
    `/${contribution.id} [plugin:${plugin.id}/${plugin.trust}]`,
    contribution.description,
    `usage=${stringMetadata(contribution.metadata.usage) || `/${contribution.id}`}`,
    `plugin_path=${plugin.path}`,
    stringMetadata(contribution.metadata.prompt) ? `prompt_preview=${firstLine(stringMetadata(contribution.metadata.prompt) as string, 180)}` : undefined
  ].filter(Boolean).join("\n")).join("\n\n");
}

export function formatPluginsSummary(plugins: PluginRecord[]): string {
  const summary = summarizePluginCatalog(plugins);
  if (summary.totals.plugins === 0) {
    return [
      "Plugin summary",
      "No plugins discovered.",
      "Use /plugins all after installing a project or user plugin."
    ].join("\n");
  }

  return [
    "Plugin summary",
    `${summary.totals.plugins} plugins discovered, ${summary.totals.trusted} trusted, ${summary.totals.contributions} contributions.`,
    "",
    "Top plugins",
    ...(summary.topPlugins.length
      ? summary.topPlugins.map((plugin) => `  ${plugin.id} [${plugin.scope}/${plugin.trust}] - ${firstLine(plugin.description, 96)} (${plugin.contributions} contributions)`)
      : ["  (none)"]),
    ...(summary.slashContributions.length
      ? ["", "Slash contributions", ...summary.slashContributions.map((item) => `  ${item.pluginId}:${item.id} ${firstLine(item.description, 96)}`)]
      : []),
    ...(summary.diagnostics.length
      ? ["", "Diagnostics", ...summary.diagnostics.map((item) => `  ${item.pluginId}: ${item.code ?? "diagnostic"} ${item.message}`)]
      : []),
    "",
    "Use /plugins all for the full catalog."
  ].join("\n");
}

export function formatPlugins(plugins: PluginRecord[]): string {
  if (plugins.length === 0) {
    return "No plugins discovered.";
  }
  return plugins.map((plugin) => [
    `${plugin.id} [${plugin.scope}/${plugin.trust}]${plugin.version ? ` v${plugin.version}` : ""}`,
    plugin.description,
    `path=${plugin.path}`,
    `checksum=${plugin.checksum.slice(0, 16)}`,
    plugin.contributions.length
      ? [
        "contributions",
        ...plugin.contributions.map((item) => [
          `  ${item.kind}:${item.id} [${item.riskClass}] ${item.title}`,
          item.kind === "slash_command" ? `    usage=${String(item.metadata.usage ?? `/${item.id}`)}` : undefined
        ].filter(Boolean).join("\n"))
      ].join("\n")
      : "contributions=(none)",
    ...(plugin.diagnostics ?? []).map((item) => `${item.severity}: ${item.code ?? "diagnostic"} ${item.message}`)
  ].filter(Boolean).join("\n")).join("\n\n");
}

export function formatMcpServersSummary(servers: McpServerRecord[]): string {
  const settings = defaultMcpSettingsSnapshot(servers);
  const summary = summarizeMcpCatalog(servers, settings);
  if (summary.totals.servers === 0) {
    return [
      "MCP summary",
      summary.runtime ? `${summary.runtime.label} state=${summary.runtime.state} evidence=${summary.runtime.evidence}` : undefined,
      "No MCP servers configured.",
      summary.runtime?.reason,
      summary.runtime?.nextAction
    ].filter(Boolean).join("\n");
  }

  return [
    "MCP summary",
    summary.runtime ? `${summary.runtime.label} state=${summary.runtime.state} evidence=${summary.runtime.evidence}` : undefined,
    `${summary.totals.servers} servers configured.`,
    `  connected: ${summary.totals.connected}`,
    `  pending: ${summary.totals.pending}`,
    `  failed: ${summary.totals.failed}`,
    `  disabled: ${summary.totals.disabled}`,
    "",
    "Top servers",
    ...(summary.topServers.length
      ? summary.topServers.map((server) => `  ${server.id} [${server.status}/${server.transport}/${server.trust}] tools=${server.tools} resources=${server.resources} prompts=${server.prompts}`)
      : ["  (none)"]),
    ...(summary.errors.length ? ["", "Recent errors", ...summary.errors.map((item) => `  ${item.serverId}: ${item.message}`)] : []),
    ...(summary.diagnostics.length
      ? ["", "Diagnostics", ...summary.diagnostics.map((item) => `  ${item.serverId}: ${item.code ?? "diagnostic"} ${item.message}`)]
      : []),
    "",
    summary.runtime?.nextAction ?? "Use /mcp all for the full catalog."
  ].filter(Boolean).join("\n");
}

export function formatActivatedSkill(skill: ActivatedSkill): string {
  return [
    `${skill.name} [${skill.scope}/${skill.trust}]`,
    skill.description,
    `path=${skill.path}`,
    skill.allowedTools.length ? `allowed-tools=${skill.allowedTools.join(", ")}` : undefined,
    skill.resourcePaths.length ? `resources=\n${skill.resourcePaths.map((path) => `  ${path}`).join("\n")}` : undefined,
    "",
    skill.content
  ].filter(Boolean).join("\n");
}

export function formatMcpServers(servers: McpServerRecord[]): string {
  if (servers.length === 0) {
    return "No MCP servers configured.";
  }
  return servers.map((server) => [
    `${server.id} [${server.status}/${server.transport}/${server.trust}] tools=${server.toolCount}`,
    server.serverName ? `server=${server.serverName}${server.serverVersion ? ` ${server.serverVersion}` : ""}` : undefined,
    server.command ? `command=${[server.command, ...(server.args ?? [])].join(" ")}` : undefined,
    server.cwd ? `cwd=${server.cwd}` : undefined,
    server.url ? `url=${server.url}` : undefined,
    `expose tools=${server.exposeTools ? "yes" : "no"} resources=${server.exposeResources ? "yes" : "no"} prompts=${server.exposePrompts ? "yes" : "no"}`,
    server.lastConnectedAt ? `connected=${server.lastConnectedAt}` : undefined,
    server.lastError ? `error=${server.lastError}` : undefined,
    ...(server.diagnostics ?? []).slice(-8).map((item) => `${item.severity}: ${item.code ?? "diagnostic"} ${item.message}`)
  ].filter(Boolean).join("\n")).join("\n\n");
}

export function formatMcpResource(resource: { uri: string; name: string; title?: string; description?: string; mimeType?: string; size?: number }): string {
  return [
    `${resource.name} ${resource.title ? `(${resource.title})` : ""}`,
    `uri=${resource.uri}`,
    resource.mimeType ? `mime=${resource.mimeType}` : undefined,
    typeof resource.size === "number" ? `size=${resource.size}` : undefined,
    resource.description
  ].filter(Boolean).join("\n");
}

export function formatMcpPrompt(prompt: { name: string; title?: string; description?: string; arguments?: Array<{ name: string; description?: string; required?: boolean }> }): string {
  return [
    `${prompt.name} ${prompt.title ? `(${prompt.title})` : ""}`,
    prompt.description,
    prompt.arguments?.length
      ? `args=${prompt.arguments.map((arg) => `${arg.name}${arg.required ? "*" : ""}`).join(", ")}`
      : "args=(none)"
  ].filter(Boolean).join("\n");
}

export function formatMcpResourceReadResult(result: { contents: Array<{ uri: string; text?: string; blob?: string; mimeType?: string }> }): string {
  return result.contents.map((item) => [
    `--- ${item.uri}${item.mimeType ? ` (${item.mimeType})` : ""} ---`,
    item.text ?? (item.blob ? `[blob base64 ${item.blob.length} chars]` : "")
  ].join("\n")).join("\n\n");
}

export function formatMcpPromptResult(result: { description?: string; messages: Array<{ role: string; content: unknown }> }): string {
  return [
    result.description,
    ...result.messages.map((message, index) => [
      `--- ${index + 1}. ${message.role} ---`,
      formatMcpPromptContent(message.content)
    ].join("\n"))
  ].filter(Boolean).join("\n\n");
}

function formatMcpPromptContent(content: unknown): string {
  if (typeof content === "object" && content !== null && "type" in content) {
    const typed = content as { type?: unknown; text?: unknown; mimeType?: unknown; data?: unknown; resource?: unknown };
    if (typed.type === "text" && typeof typed.text === "string") {
      return typed.text;
    }
    if (typed.type === "image" || typed.type === "audio") {
      return `[${String(typed.type)} ${String(typed.mimeType ?? "")} ${typeof typed.data === "string" ? `${typed.data.length} chars` : ""}]`;
    }
    if (typed.type === "resource") {
      return JSON.stringify(typed.resource, null, 2);
    }
  }
  return JSON.stringify(content, null, 2);
}

export function formatApprovalRecord(approval: ReturnType<SwarmRuntime["approvalStore"]["list"]>[number]): string {
  return [
    `${approval.approval_id} [${approval.status}] ${approval.risk_class}/${approval.risk}`,
    `session=${approval.session_id ?? "-"} task=${approval.task_id ?? "-"}`,
    `action=${approval.action} target=${approval.target}`,
    approval.summary,
    `why=${approval.challenge.why_now}`,
    approval.challenge.attention_note ? `attention=${approval.challenge.attention_note}` : undefined,
    `impact=${approval.challenge.predicted_impact}`,
    `rollback=${approval.challenge.rollback_plan}`,
    approval.challenge.summary_diff ? `diff=\n${approval.challenge.summary_diff}` : undefined
  ].filter(Boolean).join("\n");
}

function formatRunAttemptSummary(attempt: RunAttempt): string {
  return [
    `${attempt.last_event_at} ${attempt.session_id}`,
        `${attempt.kind} ${attempt.task_id ?? attempt.runner_id ?? "-"}`,
        `[${attempt.status}] #${attempt.attempt}`,
        attempt.title,
        attempt.terminal_reason ? `- ${attempt.terminal_reason}` : undefined,
        attempt.recovery_suggestion ? `recovery=${attempt.recovery_suggestion}` : undefined
      ].filter(Boolean).join(" ");
}

export function formatRunAttempt(attempt: RunAttempt): string {
  return [
    `${attempt.attempt_id} [${attempt.status}]`,
    `session=${attempt.session_id} kind=${attempt.kind} attempt=${attempt.attempt}`,
    `task=${attempt.task_id ?? "-"} runner=${attempt.runner_id ?? "-"}`,
    attempt.title ? `title=${attempt.title}` : undefined,
    `started=${attempt.started_at} last_event=${attempt.last_event_at}${attempt.ended_at ? ` ended=${attempt.ended_at}` : ""}`,
    `workspace=${attempt.workspace_path ?? "-"}`,
    attempt.terminal_reason ? `reason=${attempt.terminal_reason}` : undefined,
    attempt.error_code ? `error=${attempt.error_code}` : undefined,
    attempt.recovery_suggestion ? `recovery=${attempt.recovery_suggestion}` : undefined,
    Object.keys(attempt.metadata).length ? `metadata=${JSON.stringify(attempt.metadata, null, 2)}` : undefined
  ].filter(Boolean).join("\n");
}

function formatWorkspaceLeaseSummary(lease: WorkspaceLease): string {
  return `${lease.created_at} ${lease.session_id} ${lease.lease_id} boundary=${lease.write_boundary} path=${lease.workspace_path}`;
}

export function formatWorkspaceLease(lease: WorkspaceLease): string {
  return [
    `${lease.lease_id} [${lease.write_boundary}]`,
    `session=${lease.session_id}`,
    `root=${lease.workspace_root}`,
    `path=${lease.workspace_path}`,
    `scope=${lease.scope.length ? lease.scope.join(", ") : "-"}`,
    `created=${lease.created_at}`,
    Object.keys(lease.metadata).length ? `metadata=${JSON.stringify(lease.metadata, null, 2)}` : undefined
  ].filter(Boolean).join("\n");
}

export function formatAuditRecord(record: ReturnType<SwarmRuntime["auditStore"]["list"]>[number]): string {
  return [
    `${record.created_at} ${record.decision} ${record.risk_class} ${record.action}`,
    `session=${record.session_id ?? "-"} task=${record.task_id ?? "-"} actor=${record.actor_type}:${record.actor_id}`,
    record.reason ? `reason=${record.reason}` : undefined,
    `checksum=${record.checksum.slice(0, 16)}`
  ].filter(Boolean).join(" | ");
}

export function formatBlackboardEntry(entry: BlackboardEntry): string {
  return [
    `${entry.entry_id} ${entry.key} [${entry.type}]`,
    `session=${entry.session_id}${entry.task_id ? ` task=${entry.task_id}` : ""}`,
    `by=${entry.created_by.agent_id ?? entry.created_by.role ?? "unknown"} tags=${(entry.tags ?? []).join(",")}`,
    `value=${JSON.stringify(entry.value, null, 2)}`,
    `created=${entry.created_at}${entry.updated_at ? ` updated=${entry.updated_at}` : ""}`
  ].join("\n");
}
