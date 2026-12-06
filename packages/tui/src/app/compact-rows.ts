import type { BlackboardEntry, RunAttempt, WorkspaceLease } from "@swarm/protocol";
import { workerDisplayLabel, type WorkerRecord } from "@swarm/storage";
import type { SymphonyDaemonRecord } from "@swarm/symphony";
import { compactValue, statusBadge } from "../theme.js";
import type { ApprovalStoreRecord, CompactIdleOutputRow, CompactIdleRowData, RecentSessionRow, ToolResultState } from "./types.js";
import { firstLine, sessionSourceKind, shortId, shortPath } from "./helpers.js";

export function formatCompactIdleRow(row: CompactIdleRowData): string {
  const parts = compactIdleRowParts(row);
  return [
    `${parts.badge} ${parts.id} ${parts.title}${parts.status ? ` [${parts.status}]` : ""}`,
    parts.meta.length ? parts.meta.join(" · ") : undefined
  ].filter(Boolean).join(" · ");
}

export function formatCompactIdleRows(rows: CompactIdleRowData[]): string[] {
  return orderCompactIdleRows(rows).map(formatCompactIdleRow);
}

export function compactIdleRowParts(row: CompactIdleRowData): {
  badge: string;
  id: string;
  title: string;
  status?: string;
  meta: string[];
} {
  return {
    badge: row.badge ?? statusBadge(row.status),
    id: compactIdleText(row.id, 14) || "-",
    title: compactIdleText(row.title, 56) || "(untitled)",
    status: row.status ? compactIdleText(row.status, 18) : undefined,
    meta: (row.meta ?? [])
      .map((item) => compactIdleText(item ?? "", 28))
      .filter((item) => item.length > 0)
  };
}

function compactIdleText(value: string, maxLength: number): string {
  return compactValue(firstLine(value, maxLength), maxLength);
}

export function orderCompactIdleRows<T extends CompactIdleRowData | { row: CompactIdleRowData }>(rows: T[]): T[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      const leftRow = compactIdleSortData(left.row);
      const rightRow = compactIdleSortData(right.row);
      const priority = (rightRow.priority ?? 0) - (leftRow.priority ?? 0);
      if (priority !== 0) {
        return priority;
      }
      return (leftRow.order ?? left.index) - (rightRow.order ?? right.index);
    })
    .map((item) => item.row);
}

function compactIdleSortData<T extends CompactIdleRowData | { row: CompactIdleRowData }>(item: T): CompactIdleRowData {
  return (item as { row?: CompactIdleRowData }).row ?? (item as CompactIdleRowData);
}

export function compactIdleOutputRow(result: ToolResultState, index: number): CompactIdleOutputRow {
  const status = result.status ?? "completed";
  return {
    row: {
      key: `${result.task_id}-${result.attempt ?? 0}-${index}`,
      id: result.agentLabel ?? result.workerId ?? result.task_id,
      title: result.summary || result.title || result.action,
      status,
      meta: [
        result.action,
        result.outputRef ? "saved" : undefined,
        result.errorCode ? `error=${result.errorCode}` : undefined
      ],
      priority: compactIdlePriority(status, result.recoverySuggestion ? 8 : 0),
      order: index
    },
    source: result
  };
}

export function compactIdleSessionRow(session: RecentSessionRow, lastSessionId: string | undefined, index: number): CompactIdleRowData {
  const source = sessionSourceKind(session.source_json);
  return {
    key: session.session_id,
    id: session.session_id,
    title: session.objective,
    status: session.status,
    meta: [
      source,
      session.session_id === lastSessionId ? "last" : undefined,
      `updated=${compactTimestamp(session.updated_at)}`
    ],
    priority: compactIdlePriority(session.status, session.session_id === lastSessionId ? 2 : 0),
    order: index
  };
}

export function compactIdleLeaseRow(lease: WorkspaceLease, index: number): CompactIdleRowData {
  return {
    key: lease.lease_id,
    id: lease.session_id,
    title: shortPath(lease.workspace_path),
    status: lease.write_boundary,
    badge: lease.write_boundary === "read_only" ? "ro" : lease.write_boundary === "workspace" ? "rw" : "fs",
    tone: lease.write_boundary === "read_only" ? "warning" : "muted",
    meta: [
      lease.scope.length ? compactScope(lease.scope) : undefined,
      `created=${compactTimestamp(lease.created_at)}`
    ],
    priority: lease.write_boundary === "read_only" ? 45 : 10,
    order: index
  };
}

export function compactIdleAttemptRow(attempt: RunAttempt, index: number): CompactIdleRowData {
  const owner = attempt.task_id ?? attempt.runner_id ?? attempt.session_id;
  return {
    key: attempt.attempt_id,
    id: owner,
    title: attempt.title ?? attempt.session_id,
    status: attempt.status,
    meta: [
      attempt.kind,
      `#${attempt.attempt}`,
      shortId(attempt.session_id),
      attempt.error_code ? `error=${attempt.error_code}` : undefined
    ],
    priority: compactIdlePriority(attempt.status, attempt.recovery_suggestion ? 8 : 0),
    order: index
  };
}

export function compactIdleWorkerRow(worker: WorkerRecord, index: number): CompactIdleRowData {
  const agent = worker.agent_spec_id
    ? `${worker.agent_spec_id}${worker.invocation_mode ? `/${worker.invocation_mode}` : ""}`
    : worker.capability;
  return {
    key: worker.worker_id,
    id: workerDisplayLabel(worker),
    title: worker.objective,
    status: worker.status,
    tone: worker.blocked_reason ? "warning" : undefined,
    meta: [
      agent,
      worker.file_scope.length ? compactScope(worker.file_scope) : undefined,
      worker.last_result ? "result" : undefined
    ],
    priority: compactIdlePriority(worker.status, worker.blocked_reason ? 18 : 0),
    order: index
  };
}

export function compactIdleApprovalRow(approval: ApprovalStoreRecord, index: number): CompactIdleRowData {
  return {
    key: approval.approval_id,
    id: approval.approval_id,
    title: `${approval.action} ${approval.target}`,
    status: approval.status,
    meta: [
      `${approval.risk_class}/${approval.risk}`,
      approval.task_id ? `task=${shortId(approval.task_id)}` : undefined,
      approval.session_id ? `session=${shortId(approval.session_id)}` : undefined
    ],
    priority: compactIdlePriority(approval.status, approval.status === "pending" ? 20 + riskClassPriority(approval.risk_class) : 0),
    order: index
  };
}

export function compactIdleDaemonRow(daemon: SymphonyDaemonRecord, index: number): CompactIdleRowData {
  return {
    key: daemon.daemon_id,
    id: daemon.daemon_id,
    title: shortPath(daemon.workflow_path ?? daemon.daemon_id),
    status: daemon.status,
    tone: daemon.status === "stopping" ? "warning" : undefined,
    meta: [
      `ticks=${daemon.tick_count}`,
      daemon.last_error ? `error=${firstLine(daemon.last_error, 24)}` : undefined
    ],
    priority: compactIdlePriority(daemon.status, daemon.last_error ? 12 : 0),
    order: index
  };
}

export function compactIdleBlackboardRow(entry: BlackboardEntry, index: number): CompactIdleRowData {
  return {
    key: entry.entry_id,
    id: entry.type,
    title: entry.key,
    status: entry.visibility,
    badge: blackboardTypeBadge(entry.type),
    tone: entry.type === "critique" ? "warning" : entry.type === "decision" ? "brand" : "muted",
    meta: [
      shortId(entry.session_id),
      entry.task_id ? `task=${shortId(entry.task_id)}` : undefined,
      (entry.tags ?? []).length ? `tags=${(entry.tags ?? []).slice(0, 2).join(",")}` : undefined,
      `v${entry.version}`
    ],
    priority: blackboardTypePriority(entry.type),
    order: index
  };
}

function compactIdlePriority(status: string | undefined, bonus = 0): number {
  const normalized = (status ?? "").toLowerCase();
  let base = 35;
  if (["failed", "failure", "error", "denied", "reject", "cancelled"].includes(normalized)) {
    base = 95;
  } else if (["blocked", "stopped", "needs_revision", "partial", "warn", "warning"].includes(normalized)) {
    base = 85;
  } else if (["pending", "queued", "assigned", "waiting", "received", "awaiting approval"].includes(normalized)) {
    base = 80;
  } else if (["running", "started", "processing", "applied", "thinking", "executing", "planning", "reviewing", "aggregating", "stopping"].includes(normalized)) {
    base = 75;
  } else if (["completed", "complete", "success", "approved", "pass", "done", "ok"].includes(normalized)) {
    base = 10;
  }
  return base + bonus;
}

function riskClassPriority(riskClass: string): number {
  const match = /^r(\d+)$/i.exec(riskClass);
  return match ? Number(match[1]) : 0;
}

function compactScope(paths: string[]): string {
  const visible = paths.slice(0, 2).map(shortPath).join(",");
  return `scope=${visible}${paths.length > 2 ? `,+${paths.length - 2}` : ""}`;
}

function compactTimestamp(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  const time = /T(\d{2}:\d{2})/.exec(value)?.[1];
  return time ?? compactValue(value, 16);
}

function blackboardTypeBadge(type: BlackboardEntry["type"]): string {
  return {
    plan: "[PLN]",
    observation: "[OBS]",
    evidence: "[EVD]",
    result: "[RES]",
    critique: "[CRT]",
    decision: "[DEC]",
    artifact: "[ART]"
  }[type];
}

function blackboardTypePriority(type: BlackboardEntry["type"]): number {
  return {
    critique: 70,
    decision: 60,
    evidence: 50,
    observation: 40,
    plan: 30,
    result: 20,
    artifact: 20
  }[type];
}
