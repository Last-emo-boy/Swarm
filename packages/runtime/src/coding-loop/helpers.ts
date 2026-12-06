import { isAbsolute, relative } from "node:path";
import type { ToolAction, ToolResult } from "@swarm/protocol";
import { writeTaskOutput } from "@swarm/storage";
import type { PromptBlock } from "@swarm/providers";
import type { WorkspaceIndex } from "@swarm/tooling/tools";
import type { RecoveryAdvice } from "@swarm/protocol";
import { formatRecoveryAdvice, recoveryAdviceFromToolFailure } from "@swarm/protocol";
import { formatSandboxFailureDetail, sandboxDecisionFromUnknown, sandboxRecoverySuggestion, type SandboxDecision } from "@swarm/tooling/tools";
import { ACTIVITY_PREVIEW_LENGTH, type CodingLoopFinalStatus, type CodingLoopFinalStatusInput, type CodingLoopOutcomeSignals, type CodingLoopToolCall, type CodingLoopToolResult, type LoopActivityPhase, TOOL_RESULT_FULL_HISTORY_LIMIT, TOOL_RESULT_PERSIST_PREVIEW_BYTES, TOOL_RESULT_PERSIST_THRESHOLD_BYTES, TOOL_RESULT_SUMMARY_PREVIEW_BYTES, type ToolFailureRecoveryStateInput } from "./types.js";

export function finalActivityPhase(finalStatus: CodingLoopFinalStatus): LoopActivityPhase {
  if (finalStatus.status === "stopped") {
    return "stopped";
  }
  if (finalStatus.status === "failed") {
    return "failed";
  }
  return "completed";
}

export function finalActivityMessage(finalStatus: CodingLoopFinalStatus, stopReason?: string): string {
  if (finalStatus.status === "stopped") {
    return `Stopped: ${stopReason || finalStatus.summary}`;
  }
  if (finalStatus.status === "failed") {
    return `Failed: ${finalStatus.summary}`;
  }
  return `Completed: ${finalStatus.summary}`;
}

export function summarizeToolBatch(calls: CodingLoopToolCall[]): string {
  const names = calls.map((call) => String(call.action ?? call.inputs?.action ?? "unknown"));
  const unique = [...new Set(names)].slice(0, 4);
  return unique.join(", ") + (names.length > unique.length ? `, +${names.length - unique.length}` : "");
}

export function describeToolAction(action: ToolAction): string {
  switch (action.type) {
    case "file.read":
      return `file.read ${previewActivityValue(action.path ?? action.paths?.join(", ") ?? ".")}`;
    case "file.list":
      return `file.list ${previewActivityValue(action.root)}`;
    case "file.glob":
      return `file.glob ${previewActivityValue(action.pattern)} in ${previewActivityValue(action.root)}`;
    case "file.grep":
      return `file.grep ${previewActivityValue(action.pattern)} in ${previewActivityValue(action.root)}`;
    case "file.stat":
      return `file.stat ${previewActivityValue(action.path)}`;
    case "file.resolve":
      return `file.resolve ${previewActivityValue(action.path)}`;
    case "file.write":
      return `file.write ${previewActivityValue(action.path)}`;
    case "file.edit":
      return `file.edit ${previewActivityValue(action.path)}`;
    case "file.mkdir":
      return `file.mkdir ${previewActivityValue(action.path)}`;
    case "file.move":
      return `file.move ${previewActivityValue(action.source)} -> ${previewActivityValue(action.destination)}`;
    case "file.copy":
      return `file.copy ${previewActivityValue(action.source)} -> ${previewActivityValue(action.destination)}`;
    case "file.delete":
      return `file.delete ${previewActivityValue(action.path)}`;
    case "file.patch":
      return `file.patch ${previewActivityValue(action.path)}`;
    case "json.read":
      return `json.read ${previewActivityValue(action.path)}`;
    case "json.edit":
      return `json.edit ${previewActivityValue(action.path)} ${previewActivityValue(action.pointer)}`;
    case "todo.write":
      return `todo.write ${action.todos.length} item(s)`;
    case "blackboard.write":
      return `BlackboardWrite ${previewActivityValue(action.key)}`;
    case "blackboard.read":
      return `BlackboardRead ${previewActivityValue(action.entryId ?? action.key ?? "entry")}`;
    case "blackboard.search":
      return `BlackboardSearch ${previewActivityValue(action.query ?? action.keyPrefix ?? action.tag ?? "entries")}`;
    case "blackboard.list":
      return `BlackboardList ${previewActivityValue(action.keyPrefix ?? action.tag ?? "entries")}`;
    case "shell.exec":
      return `shell.exec ${previewActivityValue(action.command)}`;
    case "exec":
      return `exec ${previewActivityValue(action.command)}`;
    case "process.start":
      return `process.start ${previewActivityValue(action.command)}`;
    case "process.status":
      return `process.status ${previewActivityValue(action.processId ?? "recent")}`;
    case "process.list":
      return `process.list ${previewActivityValue(action.status ?? action.sessionId ?? "recent")}`;
    case "process.tail":
      return `process.tail ${previewActivityValue(action.processId)}`;
    case "process.grep":
      return `process.grep ${previewActivityValue(action.pattern)} in ${previewActivityValue(action.processId)}`;
    case "process.stop":
      return `process.stop ${previewActivityValue(action.processId)}`;
    case "web.search":
      return `web.search ${previewActivityValue(action.query)}`;
    case "web.fetch":
      return `web.fetch ${previewActivityValue(action.url)}`;
    case "notebook.edit":
      return `NotebookEdit ${previewActivityValue(action.notebookPath)}`;
    case "code.test":
      return `code.test ${previewActivityValue(action.command)}`;
    case "code.lint":
      return `code.lint ${previewActivityValue(action.root ?? action.include ?? ".")}`;
    case "code.build":
      return `code.build ${previewActivityValue(action.command)}`;
    case "git.status":
      return `git.status ${previewActivityValue(action.cwd ?? ".")}`;
    case "git.diff":
      return `git.diff ${previewActivityValue(action.cwd ?? ".")}${action.staged ? " --staged" : ""}`;
    case "git.log":
      return `git.log ${previewActivityValue(action.cwd ?? ".")}`;
    case "git.branch":
      return `git.branch ${action.action ?? "list"}${action.name ? ` ${previewActivityValue(action.name)}` : ""}`;
    case "git.show":
      return `git.show ${previewActivityValue(action.revision ?? action.path ?? "HEAD")}`;
    case "package.install":
      return `package.install ${previewActivityValue(action.command)}`;
    case "package.info":
      return `package.info ${previewActivityValue(action.cwd ?? action.manifest ?? ".")}`;
    case "project.detect":
      return `project.detect ${previewActivityValue(action.root ?? ".")}`;
    case "lsp.diagnostics":
      return `lsp.diagnostics ${previewActivityValue(action.path ?? action.file ?? ".")}`;
    case "lsp.hover":
      return `lsp.hover ${previewActivityValue(action.path ?? action.file ?? ".")}`;
    case "lsp.definition":
      return `lsp.definition ${previewActivityValue(action.path ?? action.file ?? ".")}`;
    case "lsp.references":
      return `lsp.references ${previewActivityValue(action.path ?? action.file ?? ".")}`;
    case "lsp.document_symbols":
      return `lsp.document_symbols ${previewActivityValue(action.path ?? action.file ?? ".")}`;
    case "lsp.workspace_symbols":
      return `lsp.workspace_symbols ${previewActivityValue(action.query ?? ".")}`;
    case "lsp.completion":
      return `lsp.completion ${previewActivityValue(action.path ?? action.file ?? ".")}`;
    case "lsp.code_actions":
      return `lsp.code_actions ${previewActivityValue(action.path ?? action.file ?? ".")}`;
    case "lsp.rename_preview":
      return `lsp.rename_preview ${previewActivityValue(action.path ?? action.file ?? ".")}`;
    case "lsp.format":
      return `lsp.format ${previewActivityValue(action.path ?? action.file ?? ".")}`;
    case "agent.delegate":
      return `agent.delegate ${previewActivityValue(action.capability)}: ${previewActivityValue(action.task)}`;
    case "agent.list":
      return `agent.list ${previewActivityValue(action.parent_session_id ?? action.status ?? "workers")}`;
    case "agent.status":
      return `agent.status ${previewActivityValue(action.worker_id)}`;
    case "agent.stop":
      return `agent.stop ${previewActivityValue(action.worker_id)}`;
    case "agent.continue":
      return `agent.continue ${previewActivityValue(action.worker_id)}: ${previewActivityValue(action.message)}`;
    case "swarm.directory":
      return `SwarmDirectory ${action.section ?? "all"}${action.refresh ? " (refresh)" : ""}`;
    case "swarm.read":
      return `SwarmRead ${previewActivityValue([action.name, ...action.args ?? []].join(" "))}`;
    case "swarm.dispatch":
      return `Dispatch${action.on ? ` on ${previewActivityValue(action.on)}` : ""}${action.harness ? ` via ${previewActivityValue(action.harness)}` : ""}: ${previewActivityValue(action.text)}`;
  }
}

export function previewActivityValue(value: string): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length > ACTIVITY_PREVIEW_LENGTH
    ? `${normalized.slice(0, ACTIVITY_PREVIEW_LENGTH - 1)}…`
    : normalized;
}

export function nonEmptyPromptBlocks(blocks: PromptBlock[]): PromptBlock[] {
  return blocks.filter((block) => block.text.trim() !== "{}" && block.text.trim().length > 0);
}

export function stableJsonStringify(value: unknown): string {
  return JSON.stringify(sortJsonValue(value), null, 2);
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sortJsonValue(item));
  }
  if (!isRecord(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.keys(value)
      .sort((left, right) => left.localeCompare(right))
      .map((key) => [key, sortJsonValue(value[key])])
  );
}

export function normalizeWorkspacePath(index: WorkspaceIndex, path: string): string {
  const workspaceRelative = isAbsolute(path) ? relative(index.root, path) : path;
  return workspaceRelative.replace(/\\/g, "/");
}

export function estimateTokenCount(text: string): number {
  return text.trim() ? Math.ceil(text.length / 4) : 0;
}

export function uniqueNonEmptyStrings(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

export async function prepareToolOutput(
  sessionId: string,
  taskId: string,
  result: ToolResult,
  detail: string
): Promise<{ content?: string; outputRef?: string; data?: unknown }> {
  const data = result.data ?? result.metadata;
  const bytes = Buffer.byteLength(detail, "utf8");
  const shouldPersist = result.status === "failed" || bytes > TOOL_RESULT_PERSIST_THRESHOLD_BYTES;
  if (!shouldPersist) {
    return { content: detail, outputRef: result.outputRef, data };
  }
  const ref = await writeTaskOutput({ sessionId, taskId, attempt: 0, content: detail });
  return {
    content: bytes <= TOOL_RESULT_PERSIST_THRESHOLD_BYTES
      ? detail
      : truncateMiddle(detail, TOOL_RESULT_PERSIST_PREVIEW_BYTES, ref.bytes, ref.lines, ref.path),
    outputRef: ref.path,
    data: isRecord(data) ? { ...data, outputRef: ref } : { value: data, outputRef: ref }
  };
}

export function compactToolResultHistory(results: CodingLoopToolResult[]): CodingLoopToolResult[] {
  const keepFullFrom = Math.max(0, results.length - TOOL_RESULT_FULL_HISTORY_LIMIT);
  return results.map((result, index) => index >= keepFullFrom ? result : compactHistoricalToolResult(result));
}

function compactHistoricalToolResult(result: CodingLoopToolResult): CodingLoopToolResult {
  const ref = outputRefPath(result.outputRef) ?? outputRefPathFromData(result.data);
  const metadata = outputRefMetadata(result.outputRef, result.data);
  const content = [
    `${result.action}: ${result.summary}`,
    ref ? `Full output: ${ref}` : undefined,
    metadata ? `Original output: ${metadata}` : undefined,
    result.content ? `Preview:\n${truncateTextBytes(result.content, TOOL_RESULT_SUMMARY_PREVIEW_BYTES)}` : undefined
  ].filter(Boolean).join("\n");
  return {
    ...result,
    content,
    data: compactToolResultData(result.data, ref)
  };
}

function compactToolResultData(data: unknown, ref?: string): unknown {
  if (isRecord(data)) {
    const compacted: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      if ((key === "content" || key === "stdout" || key === "stderr" || key === "text") && typeof value === "string") {
        compacted[`${key}_preview`] = truncateTextBytes(value, TOOL_RESULT_SUMMARY_PREVIEW_BYTES);
        continue;
      }
      compacted[key] = value;
    }
    if (ref) {
      compacted.outputRef = compacted.outputRef ?? ref;
    }
    return compacted;
  }
  return ref ? { outputRef: ref } : data;
}

function outputRefPath(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) {
    return value;
  }
  if (isRecord(value) && typeof value.path === "string") {
    return value.path;
  }
  return undefined;
}

function outputRefPathFromData(data: unknown): string | undefined {
  if (!isRecord(data)) {
    return undefined;
  }
  return outputRefPath(data.outputRef);
}

function outputRefMetadata(outputRef: unknown, data: unknown): string | undefined {
  const value = isRecord(outputRef)
    ? outputRef
    : isRecord(data) && isRecord(data.outputRef)
      ? data.outputRef
      : undefined;
  if (!value) {
    return undefined;
  }
  const bytes = typeof value.bytes === "number" ? `${value.bytes} bytes` : undefined;
  const lines = typeof value.lines === "number" ? `${value.lines} lines` : undefined;
  return [bytes, lines].filter(Boolean).join(", ") || undefined;
}

export function codingLoopResultFromTool(
  id: string,
  action: string,
  result: ToolResult
): CodingLoopToolResult {
  const sandbox = sandboxDecisionFromUnknown(result.metadata?.sandbox ?? result.data);
  const recovery = result.recovery ?? recoveryAdviceForRawToolResult(action, result, sandbox);
  return {
    id,
    action,
    status: result.status ?? "success",
    summary: result.summary,
    content: result.content,
    outputRef: result.outputRef,
    data: result.data ?? result.metadata,
    errors: result.errors,
    errorCode: result.errorCode,
    recoverySuggestion: result.recoverySuggestion,
    recovery,
    metadata: result.metadata,
    sandbox
  };
}

export function recoveryAdviceForRawToolResult(action: string, result: ToolResult, sandbox?: SandboxDecision): RecoveryAdvice | undefined {
  if ((result.status ?? "success") !== "failed" && !result.recoverySuggestion && !result.errorCode) {
    return undefined;
  }
  if (result.recovery) {
    return result.recovery;
  }
  if (!result.recoverySuggestion && !result.errorCode) {
    return undefined;
  }
  return recoveryAdviceFromToolFailure({
    action,
    reason: result.errors?.[0] ?? result.content ?? result.summary,
    errorCode: result.errorCode,
    recoverySuggestion: result.recoverySuggestion,
    sandbox
  });
}

export function collectOutcome(
  result: CodingLoopToolResult,
  changedFiles: Set<string>,
  testsRun: Set<string>,
  intermediateArtifacts: Set<string>
): void {
  if (result.outputRef) {
    intermediateArtifacts.add(result.outputRef);
  }
  if (result.action === "code.test" || result.action === "code.lint" || result.action === "code.build") {
    testsRun.add(result.summary);
  }
  const signals = collectCodingLoopOutcomeSignals(result.data);
  signals.changed_files.forEach((path) => changedFiles.add(path));
  signals.intermediate_artifacts.forEach((path) => intermediateArtifacts.add(path));
}

export function collectCodingLoopOutcomeSignals(value: unknown): CodingLoopOutcomeSignals {
  const changedFiles = new Set<string>();
  const intermediateArtifacts = new Set<string>();
  collectPaths(value, changedFiles, intermediateArtifacts);
  return {
    changed_files: [...changedFiles],
    intermediate_artifacts: [...intermediateArtifacts]
  };
}

function collectPaths(value: unknown, changedFiles: Set<string>, intermediateArtifacts: Set<string>): void {
  if (Array.isArray(value)) {
    value.forEach((item) => collectPaths(item, changedFiles, intermediateArtifacts));
    return;
  }
  if (!isRecord(value)) {
    return;
  }
  const operation = typeof value.operation === "string" ? value.operation : "";
  const path = typeof value.path === "string" ? value.path : undefined;
  if (path && isWorkspaceMutationOperation(operation)) {
    changedFiles.add(path);
  }
  const change = value.change;
  if (isRecord(change) && typeof change.path === "string") {
    const changeOperation = typeof change.operation === "string" ? change.operation : "";
    if (isWorkspaceMutationOperation(changeOperation)) {
      changedFiles.add(change.path);
    }
  }
  const destination = typeof value.destination === "string" ? value.destination : undefined;
  if (destination && (operation === "move" || operation === "copy")) {
    changedFiles.add(destination);
  }
  const outputRef = value.outputRef;
  if (isRecord(outputRef) && typeof outputRef.path === "string") {
    intermediateArtifacts.add(outputRef.path);
  }
  Object.entries(value).forEach(([key, nested]) => {
    if (key !== "outputRef") {
      collectPaths(nested, changedFiles, intermediateArtifacts);
    }
  });
}

function isWorkspaceMutationOperation(operation: string): boolean {
  return ["create", "update", "edit", "delete", "mkdir", "move", "copy", "set", "merge"].includes(operation);
}

export function summarizeCodingLoopFinalStatus(input: CodingLoopFinalStatusInput): CodingLoopFinalStatus {
  const lastFailure = [...input.toolResults].reverse().find((result) => result.status === "failed");
  const summary = firstLine(input.content);
  if (input.stopRequested) {
    return { status: "stopped", summary };
  }
  if (input.modelStatus === "failed") {
    return { status: "failed", summary };
  }
  if (input.budgetExhausted) {
    return {
      status: "failed",
      summary: [summary, "Budget exhausted before completion."].filter(Boolean).join(" ")
    };
  }
  if (input.modelStatus === "continue") {
    return {
      status: "failed",
      summary: [summary, "Model requested continuation without executable tool calls."].filter(Boolean).join(" ")
    };
  }
  if (input.unresolvedFailure && lastFailure) {
    return {
      status: "failed",
      summary: [summary, `Failed tool: ${firstLine(lastFailure.summary)}`].filter(Boolean).join(" ")
    };
  }
  return { status: "completed", summary };
}

export function hasUnresolvedToolFailure(input: ToolFailureRecoveryStateInput): boolean {
  if (!input.toolResults.length) {
    return false;
  }
  const lastFailedIndex = findLastToolResultIndex(input.toolResults, (result) => result.status === "failed");
  if (lastFailedIndex < 0) {
    return false;
  }
  const hasLaterSuccess = input.toolResults.slice(lastFailedIndex + 1).some((result) => result.status === "success" || result.status === "partial");
  if (hasLaterSuccess) {
    return false;
  }
  const finalText = (input.finalText ?? "").toLowerCase();
  return !/\b(recovered|resolved|fixed|reran|retried|passed|succeeded|worked around)\b/.test(finalText);
}

function findLastToolResultIndex(
  results: Array<{ status: "success" | "partial" | "failed"; summary: string }>,
  predicate: (result: { status: "success" | "partial" | "failed"; summary: string }) => boolean
): number {
  for (let index = results.length - 1; index >= 0; index -= 1) {
    if (predicate(results[index])) {
      return index;
    }
  }
  return -1;
}

export function formatToolFailureContent(
  action: string,
  reason: string,
  errorCode?: string,
  recoverySuggestion?: string,
  sandbox?: SandboxDecision,
  recovery?: RecoveryAdvice
): string {
  const advice = recovery ?? (recoverySuggestion || errorCode || sandbox
    ? recoveryAdviceFromToolFailure({ action, reason, errorCode, recoverySuggestion, sandbox })
    : undefined);
  return [
    `ERROR: ${reason}`,
    errorCode ? `Error code: ${errorCode}` : undefined,
    sandbox ? formatSandboxFailureDetail(sandbox) : undefined,
    recoverySuggestion ? `Recovery: ${recoverySuggestion}` : undefined,
    advice ? formatRecoveryAdvice(advice) : undefined,
    `Action: ${action}`
  ].filter(Boolean).join("\n");
}

function truncateMiddle(content: string, maxBytes: number, totalBytes: number, totalLines: number, path: string): string {
  const buffer = Buffer.from(content, "utf8");
  if (buffer.length <= maxBytes) {
    return content;
  }
  const headBytes = Math.floor(maxBytes * 0.7);
  const tailBytes = maxBytes - headBytes;
  const omitted = Math.max(0, totalBytes - headBytes - tailBytes);
  return [
    buffer.subarray(0, headBytes).toString("utf8").trimEnd(),
    "",
    `[... ${omitted} bytes omitted from ${totalLines} lines. Full output: ${path}]`,
    "",
    buffer.subarray(Math.max(headBytes, buffer.length - tailBytes)).toString("utf8").trimStart()
  ].join("\n");
}

export function truncateTextBytes(content: string, maxBytes: number): string {
  const buffer = Buffer.from(content, "utf8");
  if (buffer.length <= maxBytes) {
    return content;
  }
  return [
    buffer.subarray(0, maxBytes).toString("utf8").trimEnd(),
    "",
    `[... ${buffer.length - maxBytes} bytes omitted]`
  ].join("\n");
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

export function classifyToolError(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = String((error as { code?: unknown }).code ?? "");
    if (code === "ENOENT") return "FS_NOT_FOUND";
    if (code === "EACCES" || code === "EPERM") return "PERMISSION_DENIED";
    if (code === "ENOTDIR" || code === "EISDIR") return "INVALID_INPUT";
    if (code) return `FS_${code}`;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/permission|denied/i.test(message)) return "PERMISSION_DENIED";
  if (/requires|invalid|unsupported/i.test(message)) return "INVALID_INPUT";
  return "TOOL_FAILED";
}

export function recoverySuggestionForToolError(errorCode: string | undefined, message: string, sandbox?: SandboxDecision): string {
  if (sandbox?.decision === "deny") {
    return sandboxRecoverySuggestion(sandbox);
  }
  if (/file\.edit str_replace requires exactly one match/i.test(message) || /file\.edit replace_all requires at least one match/i.test(message)) {
    return "Re-read the target file or use file.grep to locate the current text, then retry file.edit with a unique oldText or set replaceAll only when all matches should change.";
  }
  if (/Refusing to modify .*after only reading lines/i.test(message) || /Refusing to modify existing file before reading it/i.test(message)) {
    return "Read the full target file with file.read before retrying file.edit; partial reads are not enough for existing-file edits.";
  }
  if (/because it changed after the last read/i.test(message)) {
    return "Re-read the target file to refresh the edit snapshot, then retry file.edit against the current content.";
  }
  if (errorCode === "TOOL_DEFERRED") {
    return "Use ToolSearch with a focused query first, then retry on the next turn after the tool is loaded.";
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

export function firstLine(text: string): string {
  return text.split(/\r?\n/).find((line) => line.trim())?.trim().slice(0, 180) ?? "Completed";
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
