import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { assertReadableByDenyRules, displayPath, resolveReadablePath, resolveWritablePath } from "../permissions.js";
import type { LocalToolContext, ToolAction, ToolResult } from "@swarm/protocol";
import { GREP_FALLBACK_MAX_DEPTH, GREP_FALLBACK_MAX_FILES, grepLocalFilesWithRipgrep, type GrepMatch } from "../file-grep.js";
import { classifyFsError, fileTargetKind, invalidFileTargetResult, isPathDenied, permissionCheck } from "./file-write-tools.js";
import { recoverySuggestionForToolFailure, runDirectCommand } from "./shell-process-tools.js";

type WalkedFile = {
  path: string;
  display: string;
};

type ReadSnapshot = {
  mtimeMs: number;
  hash: string;
  fullView: boolean;
  startLine: number;
  endLine: number;
  totalLines: number;
  truncated: boolean;
};

export const readSnapshots = new Map<string, ReadSnapshot>();

export async function readLocalFile(action: Extract<ToolAction, { type: "file.read" }>, context: LocalToolContext): Promise<ToolResult> {
  const paths = action.paths?.length ? action.paths : action.path ? [action.path] : [];
  if (paths.length === 0) {
    throw new Error("file.read requires path");
  }
  if (paths.length > 1) {
    const results = await Promise.all(
      paths.map(async (path) => {
        try {
          return await readSingleLocalFile(
          {
            ...action,
            path,
            paths: undefined
          },
          context
          );
        } catch (error) {
          return {
            action: action.type,
            status: "failed",
            summary: `failed to read ${path}: ${error instanceof Error ? error.message : String(error)}`,
            content: "",
            errors: [error instanceof Error ? error.message : String(error)],
            metadata: {
              path,
              error: error instanceof Error ? error.message : String(error)
            }
          } satisfies ToolResult;
        }
      })
    );
    const failures = results.filter((result) => result.status === "failed" || result.metadata?.error).length;
    return {
      action: action.type,
      status: failures === results.length ? "failed" : failures > 0 ? "partial" : "success",
      summary: `read ${results.length - failures}/${results.length} files${failures ? `, ${failures} failed` : ""}`,
      content: results
        .map((result) =>
          result.status === "failed" || result.metadata?.error
            ? `--- ${String(result.metadata?.path ?? "file")} ---\nERROR: ${String(result.errors?.[0] ?? result.metadata?.error ?? result.summary)}`
            : `--- ${String(result.metadata?.path ?? "file")} ---\n${result.content ?? ""}`
        )
        .join("\n\n"),
      data: results.map((result) => result.metadata),
      errors: results
        .map((result) => result.metadata?.error)
        .filter((error): error is string => typeof error === "string")
    };
  }
  return readSingleLocalFile({ ...action, path: paths[0], paths: undefined }, context);
}

async function readSingleLocalFile(
  action: Extract<ToolAction, { type: "file.read" }> & { path: string },
  context: LocalToolContext
): Promise<ToolResult> {
  const resolved = resolveReadablePath(action.path, context);
  const targetInfo = await stat(resolved).catch((error: unknown) => error as NodeJS.ErrnoException);
  if (targetInfo instanceof Error) {
    const errorCode = classifyFsError(targetInfo);
    return {
      action: action.type,
      status: "failed",
      summary: `file.read target not found: ${displayPath(resolved, context.workspace)}`,
      errors: [targetInfo.message],
      errorCode,
      retryable: false,
      recoverable: errorCode === "FS_NOT_FOUND",
      recoverySuggestion: recoverySuggestionForToolFailure(action.type, errorCode, targetInfo.message),
      metadata: {
        path: displayPath(resolved, context.workspace),
        requestedPath: action.path,
        error: targetInfo.message
      }
    };
  }
  if (!targetInfo.isFile()) {
    return invalidFileTargetResult(action.type, resolved, action.path, context, fileTargetKind(targetInfo));
  }
  const rawBuffer = await readFile(resolved);
  if (rawBuffer.includes(0)) {
    const path = displayPath(resolved, context.workspace);
    return {
      action: action.type,
      status: "failed",
      summary: `refusing to return binary file content from ${path}`,
      errors: ["binary file content is not supported by file.read"],
      errorCode: "INVALID_INPUT",
      retryable: false,
      recoverable: false,
      data: { path, bytes: rawBuffer.length, binary: true }
    };
  }
  const raw = rawBuffer.toString("utf8");
  const lines = raw.split(/\r?\n/);
  const totalLines = lines.length;
  const startLine = Math.max(1, action.startLine ?? action.offset ?? 1);
  const requestedEnd = action.limit !== undefined
    ? startLine + Math.max(1, action.limit) - 1
    : action.endLine === -1 || action.endLine === undefined
      ? totalLines
      : action.endLine;
  const endLine = Math.max(startLine - 1, Math.min(totalLines, requestedEnd));
  const selected = lines.slice(startLine - 1, endLine).join("\n");
  const maxBytes = Math.max(1, action.maxBytes ?? 200_000);
  const buffer = Buffer.from(selected, "utf8");
  const truncated = buffer.length > maxBytes;
  const content = truncated ? buffer.subarray(0, maxBytes).toString("utf8") : selected;
  rememberReadSnapshot(resolved, raw, targetInfo.mtimeMs, context, {
    fullView: startLine === 1 && endLine === totalLines && !truncated,
    startLine,
    endLine,
    totalLines,
    truncated
  });
  const path = displayPath(resolved, context.workspace);
  return {
    action: action.type,
    status: "success",
    summary: `read ${startLine}-${endLine} / ${totalLines} lines from ${path}${truncated ? " (truncated)" : ""}`,
    content,
    metadata: {
      path,
      totalLines,
      startLine,
      endLine,
      bytes: buffer.length,
      truncated
    }
  };
}

export async function listLocalFiles(action: Extract<ToolAction, { type: "file.list" }>, context: LocalToolContext): Promise<ToolResult> {
  const root = resolveReadablePath(action.root || ".", context);
  const files = await collectFiles(root, context, {
    maxFiles: Math.max(1, action.maxFiles ?? 200),
    maxDepth: Math.max(0, action.maxDepth ?? 6)
  });
  return {
    action: action.type,
    status: "success",
    summary: `listed ${files.length} files under ${displayPath(root, context.workspace)}`,
    data: files.map((file) => file.display)
  };
}

export async function globLocalFiles(action: Extract<ToolAction, { type: "file.glob" }>, context: LocalToolContext): Promise<ToolResult> {
  const root = resolveReadablePath(action.root || ".", context);
  const maxResults = Math.max(1, action.maxResults ?? 200);
  const files = await collectFiles(root, context, {
    maxFiles: maxResults,
    maxDepth: Math.max(0, action.maxDepth ?? 12),
    filter: (file) => matchesGlob(file.display, action.pattern) || matchesGlob(basename(file.display), action.pattern)
  });
  return {
    action: action.type,
    status: "success",
    summary: `matched ${files.length} files for ${action.pattern}`,
    data: files.map((file) => file.display)
  };
}

export async function grepLocalFiles(action: Extract<ToolAction, { type: "file.grep" }>, context: LocalToolContext): Promise<ToolResult> {
  if (!action.pattern) {
    throw new Error("file.grep requires pattern");
  }
  const root = resolveReadablePath(action.root || ".", context);
  const rootInfo = await stat(root).catch((error: unknown) => error as Error);
  if (rootInfo instanceof Error) {
    const errorCode = classifyFsError(rootInfo);
    return {
      action: action.type,
      status: "failed",
      summary: `grep root not found: ${displayPath(root, context.workspace)}`,
      errors: [rootInfo.message],
      errorCode,
      retryable: false,
      recoverable: errorCode === "FS_NOT_FOUND",
      recoverySuggestion: recoverySuggestionForToolFailure(action.type, errorCode, rootInfo.message),
      data: {
        root: displayPath(root, context.workspace),
        requestedRoot: action.root || ".",
        pattern: action.pattern
      }
    };
  }
  if (!rootInfo.isDirectory() && !rootInfo.isFile()) {
    return {
      action: action.type,
      status: "failed",
      summary: `grep root is not a file or directory: ${displayPath(root, context.workspace)}`,
      errors: [`not a file or directory: ${displayPath(root, context.workspace)}`],
      errorCode: "INVALID_INPUT",
      retryable: false,
      recoverable: false,
      recoverySuggestion: recoverySuggestionForToolFailure(action.type, "INVALID_INPUT", `not a file or directory: ${displayPath(root, context.workspace)}`),
      data: {
        root: displayPath(root, context.workspace),
        requestedRoot: action.root || ".",
        pattern: action.pattern
      }
    };
  }
  const regex = compileSearchRegex(action.pattern);
  const maxMatches = Math.max(1, action.maxMatches ?? 100);
  const contextLines = Math.max(0, action.contextLines ?? 0);
  const rgResult = await grepLocalFilesWithRipgrep({
    root,
    action,
    context,
    maxMatches,
    contextLines,
    runCommand: runDirectCommand,
    displayPath,
    isPathDenied
  });
  if (rgResult) {
    return rgResult;
  }
  const files = await collectFiles(root, context, {
    maxFiles: GREP_FALLBACK_MAX_FILES,
    maxDepth: GREP_FALLBACK_MAX_DEPTH,
    filter: (file) => !action.include || matchesGlob(file.display, action.include) || matchesGlob(basename(file.display), action.include)
  });
  const matches: GrepMatch[] = [];
  for (const file of files) {
    if (matches.length >= maxMatches) {
      break;
    }
    const text = await readTextIfPossible(file.path);
    if (text === undefined) {
      continue;
    }
    const lines = text.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      if (!regex.test(lines[index])) {
        continue;
      }
      regex.lastIndex = 0;
      matches.push({
        path: file.display,
        line: index + 1,
        text: lines[index],
        before: contextLines ? lines.slice(Math.max(0, index - contextLines), index) : undefined,
        after: contextLines ? lines.slice(index + 1, index + 1 + contextLines) : undefined
      });
      if (matches.length >= maxMatches) {
        break;
      }
    }
  }
  return {
    action: action.type,
    status: "success",
    summary: `found ${matches.length} matches for ${action.pattern}`,
    data: matches,
    metadata: {
      root: displayPath(root, context.workspace),
      requestedRoot: action.root || ".",
      engine: "js-fallback",
      scannedFiles: files.length,
      fileLimit: GREP_FALLBACK_MAX_FILES,
      truncated: files.length >= GREP_FALLBACK_MAX_FILES
    }
  };
}

export async function statLocalPath(action: Extract<ToolAction, { type: "file.stat" }>, context: LocalToolContext): Promise<ToolResult> {
  const resolved = resolveReadablePath(action.path, context);
  const info = await stat(resolved);
  let lineCount: number | undefined;
  if (info.isFile() && info.size <= 1_000_000) {
    const text = await readTextIfPossible(resolved);
    lineCount = text ? text.split(/\r?\n/).length : undefined;
  }
  const data = {
    path: displayPath(resolved, context.workspace),
    type: info.isDirectory() ? "directory" : info.isFile() ? "file" : "other",
    bytes: info.size,
    modifiedAt: info.mtime.toISOString(),
    lineCount
  };
  return {
    action: action.type,
    status: "success",
    summary: `${data.path}: ${data.type}, ${data.bytes} bytes${lineCount ? `, ${lineCount} lines` : ""}`,
    data
  };
}

export async function resolveLocalPath(action: Extract<ToolAction, { type: "file.resolve" }>, context: LocalToolContext): Promise<ToolResult> {
  const resolved = resolve(context.workspace, action.path);
  const info = await stat(resolved).catch((error: unknown) => error as NodeJS.ErrnoException);
  const readable = permissionCheck(() => resolveReadablePath(action.path, context));
  const writable = permissionCheck(() => resolveWritablePath(action.path, context));
  const exists = !(info instanceof Error);
  const data = {
    requestedPath: action.path,
    path: displayPath(resolved, context.workspace),
    absolutePath: resolved,
    exists,
    type: exists ? info.isDirectory() ? "directory" : info.isFile() ? "file" : "other" : undefined,
    bytes: exists ? info.size : undefined,
    readable,
    writable
  };
  return {
    action: action.type,
    status: "success",
    summary: `${data.path}: ${exists ? data.type : "missing"}, readable=${readable.allowed}, writable=${writable.allowed}`,
    data
  };
}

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

async function collectFiles(
  root: string,
  context: LocalToolContext,
  options: {
    maxFiles: number;
    maxDepth: number;
    filter?: (file: WalkedFile) => boolean;
  }
): Promise<WalkedFile[]> {
  const files: WalkedFile[] = [];
  const ignored = new Set(["node_modules", "dist", ".git", ".swarm"]);

  async function walk(dir: string, depth: number): Promise<void> {
    if (files.length >= options.maxFiles || depth > options.maxDepth) {
      return;
    }
    assertReadableByDenyRules(dir, context);
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (files.length >= options.maxFiles || ignored.has(entry.name)) {
        continue;
      }
      const fullPath = resolve(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath, depth + 1);
      } else if (entry.isFile() && !isPathDenied(fullPath, context)) {
        const file = { path: fullPath, display: displayPath(fullPath, context.workspace) };
        if (!options.filter || options.filter(file)) {
          files.push(file);
        }
      }
    }
  }

  const rootInfo = await stat(root);
  if (rootInfo.isFile()) {
    const file = { path: root, display: displayPath(root, context.workspace) };
    return !options.filter || options.filter(file) ? [file] : [];
  }
  await walk(root, 0);
  return files;
}

async function readTextIfPossible(path: string): Promise<string | undefined> {
  try {
    const text = await readFile(path, "utf8");
    if (text.includes("\u0000")) {
      return undefined;
    }
    return text;
  } catch {
    return undefined;
  }
}

function compileSearchRegex(pattern: string): RegExp {
  try {
    return new RegExp(pattern);
  } catch {
    return new RegExp(escapeRegex(pattern));
  }
}

function matchesGlob(path: string, pattern: string): boolean {
  const normalizedPath = path.replace(/\\/g, "/");
  return expandBracePatterns(pattern.replace(/\\/g, "/")).some((expanded) => globToRegExp(expanded).test(normalizedPath));
}

function expandBracePatterns(pattern: string): string[] {
  const match = pattern.match(/\{([^{}]+)\}/);
  if (!match || match.index === undefined) {
    return [pattern];
  }
  const before = pattern.slice(0, match.index);
  const after = pattern.slice(match.index + match[0].length);
  return match[1]
    .split(",")
    .flatMap((option) => expandBracePatterns(`${before}${option.trim()}${after}`));
}

function globToRegExp(pattern: string): RegExp {
  let source = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    const next = pattern[index + 1];
    if (char === "*" && next === "*") {
      if (pattern[index + 2] === "/") {
        source += "(?:.*/)?";
        index += 2;
      } else {
        source += ".*";
        index += 1;
      }
    } else if (char === "*") {
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += escapeRegex(char);
    }
  }
  source += "$";
  return new RegExp(source);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
