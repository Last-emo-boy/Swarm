import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { BlackboardEntry, GeneratedPlan, ReviewResult, SwarmError, SwarmPolicy, SwarmSession, SwarmTask } from "@swarm/protocol";
import { nowIso } from "@swarm/protocol";
import type { SwarmSettings } from "@swarm/config";
import type { ToolAction } from "@swarm/protocol";
import { declaredToolTaskFileScope, declaredToolTaskWritePolicy } from "@swarm/tooling/tools";

export function taskRuntimeMetadata(sessionId: string, capability: string, inputs: Record<string, unknown>): {
  session_id: string;
  capability: string;
  write_policy?: "read_only" | "scoped_write" | "workspace_write";
  file_scope?: string[];
} {
  const writePolicy = declaredToolTaskWritePolicy(inputs);
  const fileScope = declaredToolTaskFileScope(inputs);
  return {
    session_id: sessionId,
    capability,
    ...(writePolicy ? { write_policy: writePolicy } : {}),
    ...(fileScope?.length ? { file_scope: fileScope } : {})
  };
}

export function routeableTaskCapability(task: SwarmTask): string {
  const capability = task.required_capabilities.map((item) => item.trim()).find(Boolean);
  if (capability) {
    task.required_capabilities = [
      capability,
      ...task.required_capabilities.map((item) => item.trim()).filter((item) => item && item !== capability)
    ];
    return capability;
  }
  throw new Error(`Task ${task.task_id} has no routeable capability.`);
}

export function createSession(objective: string, settings: SwarmSettings): SwarmSession {
  const sessionId = `sess_${randomUUID()}`;
  const swarmId = `swarm_${randomUUID()}`;
  const timestamp = nowIso();
  const source = {
    source: "user",
    human_id: sessionId,
    title: objective.split(/\r?\n/).find((line) => line.trim())?.trim().slice(0, 160) ?? "Swarm objective",
    description: objective,
    labels: ["interactive", "full_swarm"],
    state: "active",
    metadata: { mode: "full_swarm" }
  };
  return {
    swarm_id: swarmId,
    session_id: sessionId,
    user_request_id: `user_req_${randomUUID()}`,
    source,
    objective,
    status: "created",
    coordinator: { agent_id: "orchestrator", role: "coordinator" },
    participants: [],
    created_at: timestamp,
    updated_at: timestamp,
    policy: defaultPolicy(settings)
  };
}

function defaultPolicy(settings: SwarmSettings): SwarmPolicy {
  return {
    max_agents: settings.runtime.maxAgents,
    max_parallel_tasks: settings.runtime.maxParallelTasks,
    max_depth: 2,
    max_concurrency: settings.runtime.maxParallelTasks,
    timeout_ms: Number(process.env.SWARM_TASK_TIMEOUT_MS ?? settings.runtime.taskTimeoutMs),
    retry: { max_attempts: 1, backoff_ms: 1000 },
    require_review: true,
    consensus: "reviewer_approval",
    approval_mode: settings.permissions.defaultMode === "yolo"
      ? "yolo"
      : settings.permissions.defaultMode === "full-auto" || settings.permissions.defaultMode === "auto"
        ? "auto"
        : "on-request",
    network_access: settings.tools.webSearch ? "allow" : "deny",
    allow_domains: [],
    human_approval_for: settings.permissions.ask,
    safety: {
      require_human_approval_for: settings.permissions.ask,
      forbidden_capabilities: ["credential.exfiltrate"],
      sandbox_required: false
    },
    memory: {
      allow_read: true,
      allow_write: true,
      retention: "session"
    },
    budget: {
      max_tool_calls: 50,
      max_agents: settings.runtime.maxAgents
    }
  };
}

export function resolveIssueTaskIds(reviewResult: ReviewResult, plan: GeneratedPlan): Set<string> {
  const validTaskIds = new Set(plan.tasks.map((task) => task.task_id));
  const taskIds = new Set<string>();

  for (const issue of reviewResult.issues ?? []) {
    if (issue.task_id && validTaskIds.has(issue.task_id)) {
      taskIds.add(issue.task_id);
      continue;
    }
    const byTitle = plan.tasks.find((task) => task.title === issue.message);
    if (byTitle) {
      taskIds.add(byTitle.task_id);
    }
  }

  return taskIds;
}

export function normalizeTaskErrorCode(errorCode: string | undefined): SwarmError["error_code"] {
  if (errorCode === "PERMISSION_DENIED") {
    return "PERMISSION_DENIED";
  }
  if (errorCode === "INVALID_INPUT") {
    return "INVALID_PAYLOAD";
  }
  return "TASK_FAILED";
}

export function isRetryableTaskError(errorCode: string | undefined): boolean {
  return !["FS_NOT_FOUND", "INVALID_INPUT", "PERMISSION_DENIED"].includes(errorCode ?? "");
}

export async function renderWritePreflight(action: ToolAction, workspace: string): Promise<string> {
  if (action.type === "file.write") {
    const target = resolve(workspace, action.path);
    const before = await stat(target).then((info) => info.isFile() ? readFile(target, "utf8") : "").catch(() => "");
    return createSimpleDiffPreview(action.path, before, action.content);
  }
  if (action.type === "file.edit") {
    const target = resolve(workspace, action.path);
    const before = await readFile(target, "utf8").catch(() => "");
    let after = before;
    if (action.operation === "str_replace" && action.oldText) {
      after = before.replace(action.oldText, action.newText ?? "");
    } else if (action.operation === "insert") {
      after = `${before}${before.endsWith("\n") ? "" : "\n"}${action.content ?? action.newText ?? ""}`;
    }
    return createSimpleDiffPreview(action.path, before, after);
  }
  return "";
}

function createSimpleDiffPreview(path: string, before: string, after: string): string {
  if (before === after) {
    return "Diff preview: no textual change detected.";
  }
  const beforeLines = before.split(/\r?\n/);
  const afterLines = after.split(/\r?\n/);
  const lines = [`Diff preview`, `--- ${path}`, `+++ ${path}`];
  const max = Math.max(beforeLines.length, afterLines.length);
  let emitted = 0;
  for (let index = 0; index < max && emitted < 80; index += 1) {
    if (beforeLines[index] === afterLines[index]) continue;
    if (beforeLines[index] !== undefined) {
      lines.push(`-${beforeLines[index]}`);
      emitted += 1;
    }
    if (afterLines[index] !== undefined) {
      lines.push(`+${afterLines[index]}`);
      emitted += 1;
    }
  }
  if (emitted >= 80) {
    lines.push("... diff preview truncated");
  }
  return lines.join("\n");
}

function isReadOnlyToolAction(action: ToolAction): boolean {
  if (action.type === "git.branch") {
    return !action.action || action.action === "list";
  }
  return [
    "file.list",
    "file.read",
    "file.glob",
    "file.grep",
    "file.stat",
    "web.search",
    "web.fetch",
    "code.test",
    "code.lint",
    "git.status",
    "git.diff",
    "git.log"
  ].includes(action.type);
}

export function collectPathsFromValue(value: unknown, changedFiles: Set<string>, intermediateArtifacts: Set<string>, testsRun: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectPathsFromValue(item, changedFiles, intermediateArtifacts, testsRun);
    }
    return;
  }
  if (!isRecord(value)) {
    return;
  }

  const action = typeof value.action === "string" ? value.action : undefined;
  const operation = typeof value.operation === "string" ? value.operation : undefined;
  const path = typeof value.path === "string" ? value.path : undefined;
  const outputRef = isRecord(value.outputRef) && typeof value.outputRef.path === "string"
    ? value.outputRef.path
    : typeof value.outputRef === "string"
      ? value.outputRef
      : undefined;
  const command = typeof value.command === "string" ? value.command : undefined;
  const passed = typeof value.passed === "boolean" ? value.passed : undefined;

  if (path) {
    if (isSwarmInternalPath(path)) {
      intermediateArtifacts.add(path);
    } else if (action === "file.write" || action === "file.edit" || operation === "create" || operation === "update" || operation === "edit" || "beforeBytes" in value || "afterBytes" in value || "created" in value) {
      changedFiles.add(path);
    }
  }
  if (outputRef) {
    intermediateArtifacts.add(outputRef);
  }
  if (command || passed !== undefined || "exitCode" in value) {
    testsRun.add(command ?? String(value.exitCode ?? "tool verification"));
  }

  for (const key of ["data", "metadata", "artifact", "artifacts", "outputRef", "value"]) {
    if (key in value) {
      collectPathsFromValue(value[key], changedFiles, intermediateArtifacts, testsRun);
    }
  }
}

export function isSwarmInternalPath(path: string): boolean {
  const normalized = path.replace(/\\/g, "/").toLowerCase();
  return normalized.includes("/.swarm/") || normalized.startsWith(".swarm/") || normalized.includes("/.swarm-");
}

export function isLiveDirectiveEntry(entry: BlackboardEntry): boolean {
  return entry.key.startsWith("user.live_message.") || (entry.tags ?? []).includes("live-message");
}

export function mergeBlackboardEntries(primary: BlackboardEntry[], additional: BlackboardEntry[]): BlackboardEntry[] {
  const seen = new Set<string>();
  const merged: BlackboardEntry[] = [];
  for (const entry of [...primary, ...additional]) {
    if (seen.has(entry.entry_id)) {
      continue;
    }
    seen.add(entry.entry_id);
    merged.push(entry);
  }
  return merged;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function arrayOfStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}
