import process from "node:process";
import type { AgentCard, BlackboardEntry, ReviewResult, SwarmEnvelope } from "@swarm/protocol";
import type { ToolAction, ToolResult } from "@swarm/protocol";
import { writeTaskOutput } from "@swarm/storage";
import { sandboxRecoverySuggestion, type SandboxDecision, type SandboxWritePolicy } from "@swarm/tooling/tools";
import { parseWorkerLoopModelResult, type WorkerToolCall, type WorkerToolResult } from "../worker-loop-contract.js";

export const CHILD_CONTROL_MAX_OUTPUT_TOKENS = 1_200;

export const CHILD_WORKER_LOOP_MAX_OUTPUT_TOKENS = 6_000;

export const CHILD_REVIEW_MAX_OUTPUT_TOKENS = 3_000;

export const CHILD_AGGREGATION_MAX_OUTPUT_TOKENS = 4_000;

export const MAX_WORKER_LOOP_TURNS = 6;

export const MAX_WORKER_TOOL_CALLS = 12;

export type WorkerLoopResult = ReturnType<typeof parseWorkerLoopModelResult> & {
  loop_turns: number;
  tool_results: WorkerToolResult[];
};

export function isWorkerLoopToolAllowed(action: ToolAction): boolean {
  return [
    "file.read",
    "file.list",
    "file.glob",
    "file.grep",
    "file.stat",
    "git.status",
    "git.diff",
    "git.log",
    "web.search",
    "web.fetch",
    "todo.write",
    "blackboard.write",
    "blackboard.search",
    "blackboard.read",
    "blackboard.list"
  ].includes(action.type);
}

export function filterBlackboardEntries(entries: BlackboardEntry[], query: string | undefined): BlackboardEntry[] {
  const needle = query?.trim().toLowerCase();
  if (!needle) {
    return entries;
  }
  return entries.filter((entry) => {
    const haystack = [
      entry.key,
      entry.type,
      entry.tags?.join(" "),
      JSON.stringify(entry.value)
    ].filter(Boolean).join("\n").toLowerCase();
    return haystack.includes(needle);
  });
}

export function errorMessageFromEnvelope(envelope: SwarmEnvelope): string {
  const payload = envelope.payload;
  if (isRecord(payload) && typeof payload.message === "string") {
    return payload.message;
  }
  return `${envelope.type}: ${envelope.intent}`;
}

export function routeableDelegateCapability(capability: string | undefined): string | undefined {
  const normalized = (capability ?? "").trim();
  if (!normalized) {
    return undefined;
  }
  if (CHILD_ROUTABLE_CAPABILITIES.has(normalized)) {
    return normalized;
  }
  return CHILD_DELEGATE_CAPABILITY_ALIASES[normalized];
}

const CHILD_ROUTABLE_CAPABILITIES = new Set([
  "analysis.synthesize",
  "research.summarize",
  "code.inspect",
  "design.reason",
  "review.general",
  "review.security",
  "review.code",
  "critique.result",
  "aggregation.summarize",
  "artifact.compose"
]);

const CHILD_DELEGATE_CAPABILITY_ALIASES: Record<string, string> = {
  "architecture.design": "design.reason",
  "refactor.plan": "design.reason",
  "protocol.design": "design.reason",
  "code.research": "code.inspect",
  "file.search": "code.inspect",
  "docs.summarize": "research.summarize",
  "log.analysis": "research.summarize",
  "risk.analysis": "critique.result",
  "architecture.critique": "critique.result",
  "security.review": "review.security",
  "code.review": "review.code",
  "diff.review": "review.code",
  "test.review": "review.code"
};

const LONG_OUTPUT_THRESHOLD_BYTES = 8_000;

const LONG_OUTPUT_PREVIEW_BYTES = 2_000;

export const CHILD_TOOL_RESULT_TOTAL_BUDGET_BYTES = 24_000;

export const CHILD_TOOL_RESULT_FRESH_BUDGET_BYTES = 8_000;

export const CHILD_TOOL_RESULT_PREVIEW_BYTES = 2_000;

export async function prepareToolOutput(
  envelope: SwarmEnvelope,
  result: ToolResult,
  detail: string
): Promise<{ content?: string; outputRef?: string; data?: unknown }> {
  const data = result.data ?? result.metadata;
  const bytes = Buffer.byteLength(detail, "utf8");
  const shouldPersist = result.status === "failed";
  if (!shouldPersist && bytes <= LONG_OUTPUT_THRESHOLD_BYTES) {
    return { content: detail, outputRef: result.outputRef, data };
  }

  const ref = await writeTaskOutput({
    sessionId: envelope.session_id,
    taskId: envelope.task_id ?? "task",
    attempt: envelope.attempt ?? 0,
    content: detail
  });
  return {
    content: bytes <= LONG_OUTPUT_THRESHOLD_BYTES
      ? detail
      : truncateMiddle(detail, LONG_OUTPUT_PREVIEW_BYTES, ref.bytes, ref.lines, ref.path),
    outputRef: ref.path,
    data: attachOutputRefData(data, ref)
  };
}

function truncateMiddle(content: string, maxBytes: number, totalBytes: number, totalLines: number, path: string): string {
  const buffer = Buffer.from(content, "utf8");
  if (buffer.length <= maxBytes) {
    return content;
  }
  const headBytes = Math.floor(maxBytes * 0.7);
  const tailBytes = maxBytes - headBytes;
  const head = buffer.subarray(0, headBytes).toString("utf8");
  const tail = buffer.subarray(Math.max(headBytes, buffer.length - tailBytes)).toString("utf8");
  const omitted = Math.max(0, totalBytes - headBytes - tailBytes);
  return [
    head.trimEnd(),
    "",
    `[... ${omitted} bytes omitted from ${totalLines} lines. Full output: ${path}]`,
    "",
    tail.trimStart()
  ].join("\n");
}

function attachOutputRefData(data: unknown, ref: { path: string; bytes: number; lines: number }): unknown {
  const outputRef = { path: ref.path, bytes: ref.bytes, lines: ref.lines };
  if (isRecord(data)) {
    return { ...data, outputRef };
  }
  if (data === undefined) {
    return { outputRef };
  }
  return { value: data, outputRef };
}

export function selectFallbackReadPaths(context: BlackboardEntry[]): string[] {
  const candidates = new Set<string>();
  for (const entry of context) {
    collectPathCandidates(entry.value, candidates, 0);
  }
  return [...candidates]
    .map((path) => path.trim())
    .filter((path) => scoreCandidatePath(path) > 0)
    .sort((a, b) => scoreCandidatePath(b) - scoreCandidatePath(a) || a.localeCompare(b))
    .slice(0, 12);
}

export function selectFallbackGrepRoot(context: BlackboardEntry[], requestedRoot: string): string | undefined {
  const discoveredPaths = selectFallbackReadPaths(context);
  const roots = new Map<string, number>();
  for (const path of discoveredPaths) {
    const normalized = path.replace(/\\/g, "/");
    const parts = normalized.split("/").filter(Boolean);
    if (parts.length > 1) {
      roots.set(parts[0], (roots.get(parts[0]) ?? 0) + scoreCandidatePath(path));
    }
  }
  const best = [...roots.entries()]
    .filter(([root]) => root !== requestedRoot && !["node_modules", "dist", ".git", ".swarm"].includes(root))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
  return best ?? ".";
}

function collectPathCandidates(value: unknown, target: Set<string>, depth: number): void {
  if (depth > 4 || value === null || value === undefined) {
    return;
  }
  if (typeof value === "string") {
    if (looksLikeFilePath(value)) {
      target.add(value);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectPathCandidates(item, target, depth + 1);
    }
    return;
  }
  if (!isRecord(value)) {
    return;
  }

  const directPath = value.path;
  if (typeof directPath === "string" && looksLikeFilePath(directPath)) {
    target.add(directPath);
  }
  for (const key of ["data", "files", "paths", "fallbackPaths", "metadata"]) {
    if (key in value) {
      collectPathCandidates(value[key], target, depth + 1);
    }
  }
}

function looksLikeFilePath(value: string): boolean {
  const text = value.trim();
  if (!text || text.length > 300 || /[\r\n]/.test(text) || /^https?:\/\//i.test(text)) {
    return false;
  }
  const lower = text.replace(/\\/g, "/").toLowerCase();
  return lower.includes("/") || /\.[a-z0-9]{1,8}$/.test(lower) || ["readme", "makefile", "dockerfile"].includes(lower);
}

function scoreCandidatePath(path: string): number {
  const normalized = path.replace(/\\/g, "/").toLowerCase();
  if (!normalized || ["node_modules/", "dist/", ".git/", ".swarm/", "coverage/", ".next/"].some((part) => normalized.includes(part))) {
    return -1;
  }
  const base = normalized.split("/").pop() ?? normalized;
  if (["package.json", "requirements.txt", "pyproject.toml", "cargo.toml", "go.mod", "makefile", "dockerfile"].includes(base)) {
    return 100;
  }
  if (base === "readme.md" || base === "readme") {
    return 90;
  }
  if (/\.(py|ts|tsx|js|jsx|go|rs|java|cs|php|rb|swift|kt)$/.test(normalized)) {
    return 80;
  }
  if (/\.(json|yaml|yml|toml|md|sol|sql|sh|ps1)$/.test(normalized)) {
    return 60;
  }
  if (/\.(lock|png|jpg|jpeg|gif|webp|ico|pdf|zip|gz|tar|bin|exe|dll)$/.test(normalized)) {
    return -1;
  }
  return normalized.includes("/") ? 10 : -1;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function estimateBidTimeMs(load: number): number {
  return 15_000 + Math.max(0, load) * 10_000;
}

export function estimateBidCost(load: number, matchingCapabilities: number): number {
  return Math.max(1, 1_000 + load * 250 - matchingCapabilities * 100);
}

export function classifyToolError(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = String((error as { code?: unknown }).code ?? "");
    if (code === "ENOENT") return "FS_NOT_FOUND";
    if (code === "EACCES" || code === "EPERM") return "PERMISSION_DENIED";
    if (code === "ENOTDIR" || code === "EISDIR") return "INVALID_INPUT";
    if (code) return `FS_${code}`;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/not found|no such file|ENOENT/i.test(message)) return "FS_NOT_FOUND";
  if (/permission|denied|EACCES|EPERM/i.test(message)) return "PERMISSION_DENIED";
  if (/requires|invalid|unsupported/i.test(message)) return "INVALID_INPUT";
  return "TOOL_FAILED";
}

export function recoverySuggestionForChildToolError(
  errorCode: string | undefined,
  message: string,
  sandbox?: SandboxDecision
): string {
  if (sandbox?.decision === "deny") {
    return sandboxRecoverySuggestion(sandbox);
  }
  if (errorCode === "PERMISSION_DENIED") {
    return "Inspect the approval or permission rule, then retry with a narrower command or explicitly allow the action.";
  }
  if (errorCode === "FS_NOT_FOUND") {
    return "Run file.list, file.glob, or git.status to confirm the path, then retry with the resolved workspace-relative path.";
  }
  if (errorCode === "INVALID_INPUT") {
    return "Correct the tool arguments and retry; use file.read or tool context to build a more precise request.";
  }
  if (/timeout|timed out/i.test(message)) {
    return "Retry with a longer timeout or a narrower command that produces less output.";
  }
  return "Inspect the tool output, adjust the command or inputs, and retry from the current workspace state.";
}

export function isRetryableToolError(errorCode: string): boolean {
  return !["FS_NOT_FOUND", "INVALID_INPUT", "PERMISSION_DENIED"].includes(errorCode);
}

export function workerToolActionName(call: WorkerToolCall): string {
  return typeof call.action === "string"
    ? call.action
    : typeof call.inputs?.action === "string"
      ? call.inputs.action
      : "unknown";
}

export function toolTaskActionName(envelope: SwarmEnvelope): string {
  const payload = envelope.payload as { inputs?: Record<string, unknown> };
  return typeof payload.inputs?.action === "string" ? payload.inputs.action : envelope.intent;
}

export function parseToolTaskSandboxSettings(inputs: Record<string, unknown>): { writePolicy?: SandboxWritePolicy; fileScope?: string[] } {
  const fileScope = parseToolTaskFileScope(inputs);
  const writePolicy = parseToolTaskWritePolicy(inputs) ?? (fileScope?.length ? "scoped_write" : undefined);
  return {
    writePolicy,
    fileScope
  };
}

function parseToolTaskWritePolicy(inputs: Record<string, unknown>): SandboxWritePolicy | undefined {
  if (inputs.read_only === true || inputs.readOnly === true) {
    return "read_only";
  }
  const value = [inputs.write_policy, inputs.writePolicy, inputs.sandbox_mode, inputs.sandboxMode, inputs.sandbox]
    .find((item) => typeof item === "string" && item.trim().length > 0);
  if (typeof value !== "string") {
    return undefined;
  }
  if (value === "workspace_write" || value === "workspace-write") {
    return "workspace_write";
  }
  if (value === "scoped_write" || value === "scoped-write") {
    return "scoped_write";
  }
  if (value === "read_only" || value === "read-only" || value === "readonly") {
    return "read_only";
  }
  throw new Error(`Invalid tool task sandbox mode: ${value}`);
}

function parseToolTaskFileScope(inputs: Record<string, unknown>): string[] | undefined {
  const value = inputs.file_scope ?? inputs.fileScope;
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new Error("Tool task file_scope must be an array of non-empty strings.");
  }
  const normalized = value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
  if (normalized.length !== value.length) {
    throw new Error("Tool task file_scope must be an array of non-empty strings.");
  }
  return normalized;
}

export function parseAgentSpec(): AgentCard {
  const raw = process.env.SWARM_AGENT_SPEC;
  if (!raw) {
    throw new Error("Missing SWARM_AGENT_SPEC");
  }
  return JSON.parse(raw) as AgentCard;
}

export function parseJsonObject(text: string): Record<string, unknown> {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) {
      return {};
    }
    try {
      return JSON.parse(match[0]) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
}

export function normalizeReviewIssues(value: unknown): ReviewResult["issues"] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((item) => {
    const record = item && typeof item === "object" ? item as Record<string, unknown> : {};
    const severity = record.severity === "high" || record.severity === "medium" || record.severity === "low"
      ? record.severity
      : "medium";
    return {
      severity,
      task_id: typeof record.task_id === "string" ? record.task_id : undefined,
      message: typeof record.message === "string" ? record.message : "Review issue",
      evidence: typeof record.evidence === "string" ? record.evidence : undefined,
      suggested_fix: typeof record.suggested_fix === "string" ? record.suggested_fix : undefined
    };
  });
}

export function firstLine(text: string): string {
  return text.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim().slice(0, 180) ?? "Completed";
}
