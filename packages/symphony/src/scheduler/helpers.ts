import type { RunAttempt, SwarmSession, WorkItem } from "@swarm/protocol";
import type { SwarmRuntime } from "@swarm/runtime";
import type { SessionRow } from "@swarm/storage";
import { loadWorkflow, normalizeWorkflowConfig, type WorkflowRuntimeConfig } from "../workflow.js";
import { createWorkSourceFromConfig, workSourceIdentity, type LocalWorkRecord, type WorkSource } from "../work-source.js";
import { workItemKey } from "../work-item.js";
import type { RecoveredRetry } from "./types.js";

export function createSchedulerWorkSource(workflowPath: string | undefined, records: LocalWorkRecord[] | undefined): WorkSource {
  const workflow = loadWorkflow(workflowPath);
  return createWorkSourceFromConfig(
    workflow.ok
      ? normalizeWorkflowConfig(workflow.workflow)
      : normalizeWorkflowConfig({ path: "", config: {}, prompt_template: "" }),
    { records }
  );
}

export function isActiveItem(item: WorkItem, config: WorkflowRuntimeConfig): boolean {
  if (!item.state) {
    return true;
  }
  const state = item.state.toLowerCase();
  return config.work_source.active_states.some((active) => active.toLowerCase() === state);
}

export function uniqueWorkItems(items: WorkItem[]): WorkItem[] {
  const seen = new Set<string>();
  const unique: WorkItem[] = [];
  for (const item of items) {
    const identity = workSourceIdentity(item);
    if (seen.has(identity)) {
      continue;
    }
    seen.add(identity);
    unique.push(item);
  }
  return unique;
}

export function sortWorkItems(items: WorkItem[]): WorkItem[] {
  return [...items].sort((a, b) => {
    const priorityA = typeof a.priority === "number" ? a.priority : Number.MAX_SAFE_INTEGER;
    const priorityB = typeof b.priority === "number" ? b.priority : Number.MAX_SAFE_INTEGER;
    if (priorityA !== priorityB) {
      return priorityA - priorityB;
    }
    const updatedA = typeof a.metadata.updated_at === "string" ? a.metadata.updated_at : "";
    const updatedB = typeof b.metadata.updated_at === "string" ? b.metadata.updated_at : "";
    return updatedA.localeCompare(updatedB);
  });
}

export function firstLine(value: string): string {
  return value.split(/\r?\n/).find((line) => line.trim())?.trim().slice(0, 180) ?? "";
}

export function priorityForItem(item: WorkItem): "low" | "normal" | "high" | "critical" {
  if (typeof item.priority !== "number") {
    return "normal";
  }
  if (item.priority <= 0) return "critical";
  if (item.priority <= 2) return "high";
  if (item.priority >= 5) return "low";
  return "normal";
}

export function parseWorkItem(value: string | null | undefined): WorkItem | undefined {
  if (!value) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(value) as WorkItem;
    return isWorkItem(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function isWorkItem(value: unknown): value is WorkItem {
  return typeof value === "object" &&
    value !== null &&
    "source" in value &&
    "title" in value &&
    "labels" in value &&
    "metadata" in value &&
    typeof (value as { source?: unknown }).source === "string" &&
    typeof (value as { title?: unknown }).title === "string" &&
    Array.isArray((value as { labels?: unknown }).labels) &&
    typeof (value as { metadata?: unknown }).metadata === "object" &&
    (value as { metadata?: unknown }).metadata !== null;
}

export function latestAttempt(attempts: RunAttempt[], predicate: (attempt: RunAttempt) => boolean): RunAttempt | undefined {
  return attempts
    .filter(predicate)
    .sort((a, b) => b.last_event_at.localeCompare(a.last_event_at) || b.started_at.localeCompare(a.started_at))[0];
}

export function retryStateFromAttempt(item: WorkItem, attempt: RunAttempt | undefined): RecoveredRetry {
  if (!attempt || attempt.status !== "started") {
    return { state: "missing" };
  }
  const dueAt = typeof attempt.metadata.due_at === "string" ? Date.parse(attempt.metadata.due_at) : NaN;
  if (!Number.isFinite(dueAt)) {
    return { state: "missing" };
  }
  return {
    state: dueAt <= Date.now() ? "due" : "pending",
    key: workItemKey(item),
    work_item: item,
    attempt: attempt.attempt,
    due_at_ms: dueAt,
    error: typeof attempt.metadata.error === "string" ? attempt.metadata.error : attempt.terminal_reason
  };
}

export function retryAttemptNumber(attempts: RunAttempt[]): number {
  return Math.max(
    1,
    ...attempts
      .filter((attempt) => attempt.task_id === "symphony.runner" || attempt.task_id === "symphony.retry")
      .map((attempt) => attempt.attempt + 1)
  );
}

export function isTerminalAttempt(attempt: RunAttempt | undefined): boolean {
  return attempt?.status === "failed" || attempt?.status === "cancelled" || attempt?.status === "stopped";
}

export function isActiveSession(status: SwarmSession["status"]): boolean {
  return status === "created" || status === "planning" || status === "running" || status === "reviewing" || status === "aggregating";
}

export function workspacePathForSession(runtime: SwarmRuntime, row: SessionRow, fallback: RunAttempt): string {
  const lease = row.workspace_lease_id
    ? runtime.workspaceLeaseStore.get(row.workspace_lease_id)
    : runtime.workspaceLeaseStore.getBySession(row.session_id);
  return lease?.workspace_path ?? fallback.workspace_path ?? "";
}

export function currentWorkflowPath(workflowPath: string | undefined): string {
  const workflow = loadWorkflow(workflowPath);
  return workflow.ok ? workflow.workflow.path : workflowPath ?? "";
}

export function sanitizeAttemptId(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 160);
}
