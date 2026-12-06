import { createHash } from "node:crypto";
import type { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { assertReadableByDenyRules, displayPath, type LocalToolContext, type ToolAction, type ToolResult } from "@swarm/protocol";

export type ReadSnapshot = {
  mtimeMs: number;
  hash: string;
  fullView: boolean;
  startLine: number;
  endLine: number;
  totalLines: number;
  truncated: boolean;
};

export const readSnapshots = new Map<string, ReadSnapshot>();

export function rememberReadSnapshot(
  path: string,
  content: string,
  mtimeMs: number,
  context: LocalToolContext,
  view: Pick<ReadSnapshot, "fullView" | "startLine" | "endLine" | "totalLines" | "truncated"> = {
    fullView: true,
    startLine: 1,
    endLine: content.split(/\r?\n/).length,
    totalLines: content.split(/\r?\n/).length,
    truncated: false
  }
): void {
  readSnapshots.set(snapshotKey(path, context), { mtimeMs, hash: hashText(content), ...view });
}

export function hashText(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

export function snapshotKey(path: string, context: LocalToolContext): string {
  return `${context.sessionId ?? "global"}:${resolve(path)}`;
}

export function invalidFileTargetResult(
  action: ToolAction["type"],
  resolved: string,
  requestedPath: string,
  context: LocalToolContext,
  targetType: string
): ToolResult {
  const path = displayPath(resolved, context.workspace);
  return {
    action,
    status: "failed",
    summary: `${action} target is a ${targetType}, not a file: ${path}`,
    errors: [`target is a ${targetType}, not a file: ${path}`],
    errorCode: "INVALID_INPUT",
    retryable: false,
    recoverable: action !== "file.read",
    recoverySuggestion: invalidFileTargetRecovery(action),
    data: {
      path,
      requestedPath,
      targetType
    }
  };
}

function invalidFileTargetRecovery(action: ToolAction["type"]): string {
  if (action === "file.read") {
    return "Use file.list, file.glob, or file.grep to select a concrete file, then retry file.read with that file path.";
  }
  return `Use file.stat or file.list to inspect the target, then retry ${action} with a full file path including a filename.`;
}

export function fileTargetKind(info: Pick<Awaited<ReturnType<typeof stat>>, "isDirectory" | "isFile">): string {
  if (info.isDirectory()) {
    return "directory";
  }
  if (info.isFile()) {
    return "file";
  }
  return "non-file";
}

export function permissionCheck(check: () => string): { allowed: boolean; reason?: string } {
  try {
    check();
    return { allowed: true };
  } catch (error) {
    return { allowed: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

export function classifyFsError(error: NodeJS.ErrnoException | Error): string {
  const code = "code" in error ? error.code : undefined;
  if (code === "ENOENT") return "FS_NOT_FOUND";
  if (code === "EACCES" || code === "EPERM") return "PERMISSION_DENIED";
  if (code === "ENOTDIR" || code === "EISDIR") return "INVALID_INPUT";
  return code ? `FS_${code}` : "TOOL_FAILED";
}

export function isPathDenied(path: string, context: LocalToolContext): boolean {
  try {
    assertReadableByDenyRules(path, context);
    return false;
  } catch {
    return true;
  }
}
