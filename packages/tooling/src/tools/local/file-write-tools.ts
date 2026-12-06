import { cp, mkdir, readFile, rm, stat, writeFile, rename } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { assertReadableByDenyRules, displayPath, resolveReadablePath, resolveWritablePath } from "../permissions.js";
import type { LocalToolContext, ToolAction, ToolResult, WorkspaceChangeMetadata } from "@swarm/protocol";
import { hashText, readSnapshots, rememberReadSnapshot, snapshotKey } from "./file-read-tools.js";
import { recoverySuggestionForToolFailure } from "./shell-process-tools.js";

const writeLocks = new Map<string, { holder: string; acquiredAt: string }>();

export async function writeLocalFile(action: Extract<ToolAction, { type: "file.write" }>, context: LocalToolContext): Promise<ToolResult> {
  const resolved = resolveWritablePath(action.path, context);
  const release = acquireWriteLock(resolved, context);
  try {
    const targetInfo = await stat(resolved).catch((error: unknown) => error as NodeJS.ErrnoException);
    if (!(targetInfo instanceof Error) && !targetInfo.isFile()) {
      return invalidFileTargetResult(action.type, resolved, action.path, context, fileTargetKind(targetInfo));
    }
    if (targetInfo instanceof Error && classifyFsError(targetInfo) !== "FS_NOT_FOUND") {
      throw targetInfo;
    }
    const existed = !(targetInfo instanceof Error) && targetInfo.isFile();
    await assertWritePrecondition(resolved, context);
    const original = existed ? await readFile(resolved, "utf8") : "";
    await mkdir(dirname(resolved), { recursive: true });
    await writeFile(resolved, action.content, "utf8");
    const info = await stat(resolved);
    rememberReadSnapshot(resolved, action.content, info.mtimeMs, context);
    const bytes = Buffer.byteLength(action.content, "utf8");
    const path = displayPath(resolved, context.workspace);
    const change = createWorkspaceChange({
      path,
      operation: existed ? "update" : "create",
      before: original,
      after: action.content,
      context,
      lockKey: release.key
    });
    context.onWorkspaceChange?.(change);
    return {
      action: action.type,
      status: "success",
      summary: `${existed ? "updated" : "created"} ${bytes} bytes at ${path}`,
      data: {
        path,
        bytes,
        operation: existed ? "update" : "create",
        change,
        diff: createSimpleDiff(path, original, action.content)
      }
    };
  } finally {
    release();
  }
}

export async function makeLocalDirectory(action: Extract<ToolAction, { type: "file.mkdir" }>, context: LocalToolContext): Promise<ToolResult> {
  const resolved = resolveWritablePath(action.path, context);
  const existing = await stat(resolved).catch((error: unknown) => error as NodeJS.ErrnoException);
  if (!(existing instanceof Error) && !existing.isDirectory()) {
    return {
      action: action.type,
      status: "failed",
      summary: `file.mkdir target exists and is not a directory: ${displayPath(resolved, context.workspace)}`,
      errors: [`target exists and is not a directory: ${displayPath(resolved, context.workspace)}`],
      errorCode: "INVALID_INPUT",
      retryable: false,
      recoverable: true,
      data: { path: displayPath(resolved, context.workspace), requestedPath: action.path, targetType: fileTargetKind(existing) }
    };
  }
  if (existing instanceof Error && classifyFsError(existing) !== "FS_NOT_FOUND") {
    throw existing;
  }
  await mkdir(resolved, { recursive: action.recursive ?? true });
  const path = displayPath(resolved, context.workspace);
  const change = createWorkspaceChange({
    path,
    operation: "mkdir",
    before: "",
    after: path,
    context
  });
  context.onWorkspaceChange?.(change);
  return {
    action: action.type,
    status: "success",
    summary: `${existing instanceof Error ? "created" : "confirmed"} directory ${path}`,
    data: { path, operation: existing instanceof Error ? "create" : "exists", change }
  };
}

export async function moveLocalPath(action: Extract<ToolAction, { type: "file.move" }>, context: LocalToolContext): Promise<ToolResult> {
  const source = resolveWritablePath(action.source, context, "Edit");
  const destination = resolveWritablePath(action.destination, context);
  const sourceInfo = await stat(source).catch((error: unknown) => error as NodeJS.ErrnoException);
  if (sourceInfo instanceof Error) {
    const errorCode = classifyFsError(sourceInfo);
    return fsFailureResult(action.type, source, action.source, context, `file.move source not found`, sourceInfo, errorCode);
  }
  const destinationInfo = await stat(destination).catch((error: unknown) => error as NodeJS.ErrnoException);
  if (!(destinationInfo instanceof Error) && !action.overwrite) {
    return {
      action: action.type,
      status: "failed",
      summary: `file.move destination already exists: ${displayPath(destination, context.workspace)}`,
      errors: [`destination already exists: ${displayPath(destination, context.workspace)}`],
      errorCode: "INVALID_INPUT",
      retryable: false,
      recoverable: true,
      data: { source: displayPath(source, context.workspace), destination: displayPath(destination, context.workspace) }
    };
  }
  if (destinationInfo instanceof Error && classifyFsError(destinationInfo) !== "FS_NOT_FOUND") {
    throw destinationInfo;
  }
  const releaseSource = acquireWriteLock(source, context);
  const releaseDestination = acquireWriteLock(destination, context);
  try {
    const original = sourceInfo.isFile() ? await readFile(source, "utf8").catch(() => "") : "";
    if (sourceInfo.isFile()) {
      await assertWritePrecondition(source, context);
    }
    if (!(destinationInfo instanceof Error)) {
      await rm(destination, { recursive: destinationInfo.isDirectory(), force: true });
    }
    await mkdir(dirname(destination), { recursive: true });
    await rename(source, destination);
    if (sourceInfo.isFile()) {
      const info = await stat(destination);
      rememberReadSnapshot(destination, original, info.mtimeMs, context);
    }
    const sourceDisplay = displayPath(source, context.workspace);
    const destinationDisplay = displayPath(destination, context.workspace);
    const change = createWorkspaceChange({
      path: destinationDisplay,
      operation: "move",
      before: sourceDisplay,
      after: destinationDisplay,
      context,
      lockKey: `${releaseSource.key},${releaseDestination.key}`
    });
    context.onWorkspaceChange?.(change);
    return {
      action: action.type,
      status: "success",
      summary: `moved ${sourceDisplay} to ${destinationDisplay}`,
      data: {
        source: sourceDisplay,
        destination: destinationDisplay,
        targetType: fileTargetKind(sourceInfo),
        overwritten: !(destinationInfo instanceof Error),
        change
      }
    };
  } finally {
    releaseDestination();
    releaseSource();
  }
}

export async function copyLocalPath(action: Extract<ToolAction, { type: "file.copy" }>, context: LocalToolContext): Promise<ToolResult> {
  const source = resolveReadablePath(action.source, context);
  const destination = resolveWritablePath(action.destination, context);
  const sourceInfo = await stat(source).catch((error: unknown) => error as NodeJS.ErrnoException);
  if (sourceInfo instanceof Error) {
    return fsFailureResult(action.type, source, action.source, context, "file.copy source not found", sourceInfo, classifyFsError(sourceInfo));
  }
  if (sourceInfo.isDirectory() && !action.recursive) {
    return {
      action: action.type,
      status: "failed",
      summary: `file.copy source is a directory; set recursive=true to copy it: ${displayPath(source, context.workspace)}`,
      errors: ["recursive=true is required to copy directories"],
      errorCode: "INVALID_INPUT",
      retryable: false,
      recoverable: true,
      data: { source: displayPath(source, context.workspace), destination: displayPath(destination, context.workspace) }
    };
  }
  const destinationInfo = await stat(destination).catch((error: unknown) => error as NodeJS.ErrnoException);
  if (!(destinationInfo instanceof Error) && !action.overwrite) {
    return {
      action: action.type,
      status: "failed",
      summary: `file.copy destination already exists: ${displayPath(destination, context.workspace)}`,
      errors: [`destination already exists: ${displayPath(destination, context.workspace)}`],
      errorCode: "INVALID_INPUT",
      retryable: false,
      recoverable: true,
      data: { source: displayPath(source, context.workspace), destination: displayPath(destination, context.workspace) }
    };
  }
  if (destinationInfo instanceof Error && classifyFsError(destinationInfo) !== "FS_NOT_FOUND") {
    throw destinationInfo;
  }
  const release = acquireWriteLock(destination, context);
  try {
    await mkdir(dirname(destination), { recursive: true });
    await cp(source, destination, { recursive: action.recursive ?? false, force: action.overwrite ?? false, errorOnExist: !(action.overwrite ?? false) });
    const copiedInfo = await stat(destination);
    if (copiedInfo.isFile()) {
      const copied = await readFile(destination, "utf8").catch(() => "");
      rememberReadSnapshot(destination, copied, copiedInfo.mtimeMs, context);
    }
    const sourceDisplay = displayPath(source, context.workspace);
    const destinationDisplay = displayPath(destination, context.workspace);
    const change = createWorkspaceChange({
      path: destinationDisplay,
      operation: "copy",
      before: sourceDisplay,
      after: destinationDisplay,
      context,
      lockKey: release.key
    });
    context.onWorkspaceChange?.(change);
    return {
      action: action.type,
      status: "success",
      summary: `copied ${sourceDisplay} to ${destinationDisplay}`,
      data: {
        source: sourceDisplay,
        destination: destinationDisplay,
        targetType: fileTargetKind(sourceInfo),
        overwritten: !(destinationInfo instanceof Error),
        change
      }
    };
  } finally {
    release();
  }
}

export async function deleteLocalPath(action: Extract<ToolAction, { type: "file.delete" }>, context: LocalToolContext): Promise<ToolResult> {
  const resolved = resolveWritablePath(action.path, context, "Edit");
  const targetInfo = await stat(resolved).catch((error: unknown) => error as NodeJS.ErrnoException);
  if (targetInfo instanceof Error) {
    return fsFailureResult(action.type, resolved, action.path, context, "file.delete target not found", targetInfo, classifyFsError(targetInfo));
  }
  if (targetInfo.isDirectory() && !action.recursive) {
    return {
      action: action.type,
      status: "failed",
      summary: `file.delete target is a directory; set recursive=true to delete it: ${displayPath(resolved, context.workspace)}`,
      errors: ["recursive=true is required to delete directories"],
      errorCode: "INVALID_INPUT",
      retryable: false,
      recoverable: true,
      data: { path: displayPath(resolved, context.workspace), requestedPath: action.path }
    };
  }
  const release = acquireWriteLock(resolved, context);
  try {
    if (targetInfo.isFile()) {
      await assertWritePrecondition(resolved, context);
    }
    const original = targetInfo.isFile() ? await readFile(resolved, "utf8").catch(() => "") : "";
    await rm(resolved, { recursive: action.recursive ?? false, force: false });
    const path = displayPath(resolved, context.workspace);
    const change = createWorkspaceChange({
      path,
      operation: "delete",
      before: original || path,
      after: "",
      context,
      lockKey: release.key
    });
    context.onWorkspaceChange?.(change);
    return {
      action: action.type,
      status: "success",
      summary: `deleted ${path}`,
      data: {
        path,
        operation: "delete",
        targetType: fileTargetKind(targetInfo),
        change
      }
    };
  } finally {
    release();
  }
}

export async function patchLocalFile(action: Extract<ToolAction, { type: "file.patch" }>, context: LocalToolContext): Promise<ToolResult> {
  if (action.hunks.length === 0) {
    throw new Error("file.patch requires at least one hunk");
  }
  const resolved = resolveWritablePath(action.path, context, "Edit");
  const release = acquireWriteLock(resolved, context);
  try {
    const targetInfo = await stat(resolved).catch((error: unknown) => error as NodeJS.ErrnoException);
    if (targetInfo instanceof Error) {
      return fsFailureResult(action.type, resolved, action.path, context, "file.patch target not found", targetInfo, classifyFsError(targetInfo));
    }
    if (!targetInfo.isFile()) {
      return invalidFileTargetResult(action.type, resolved, action.path, context, fileTargetKind(targetInfo));
    }
    await assertWritePrecondition(resolved, context);
    const original = await readFile(resolved, "utf8");
    let next = original;
    for (const [index, hunk] of action.hunks.entries()) {
      if (!hunk.oldText) {
        throw new Error(`file.patch hunk ${index + 1} requires oldText`);
      }
      const matches = next.split(hunk.oldText).length - 1;
      if (matches !== 1) {
        throw new Error(`file.patch hunk ${index + 1} requires exactly one match; found ${matches}.`);
      }
      next = next.replace(hunk.oldText, hunk.newText);
    }
    await writeFile(resolved, next, "utf8");
    const info = await stat(resolved);
    rememberReadSnapshot(resolved, next, info.mtimeMs, context);
    const path = displayPath(resolved, context.workspace);
    const change = createWorkspaceChange({
      path,
      operation: "edit",
      before: original,
      after: next,
      context,
      lockKey: release.key
    });
    context.onWorkspaceChange?.(change);
    return {
      action: action.type,
      status: "success",
      summary: `patched ${path} with ${action.hunks.length} hunk(s)`,
      data: {
        path,
        hunks: action.hunks.length,
        beforeBytes: Buffer.byteLength(original, "utf8"),
        afterBytes: Buffer.byteLength(next, "utf8"),
        change,
        diff: createSimpleDiff(path, original, next)
      }
    };
  } finally {
    release();
  }
}

export async function editLocalFile(action: Extract<ToolAction, { type: "file.edit" }>, context: LocalToolContext): Promise<ToolResult> {
  const resolved = resolveWritablePath(action.path, context, "Edit");
  const release = acquireWriteLock(resolved, context);
  try {
    const targetInfo = await stat(resolved).catch((error: unknown) => error as NodeJS.ErrnoException);
    if (targetInfo instanceof Error) {
      const errorCode = classifyFsError(targetInfo);
      return {
        action: action.type,
        status: "failed",
        summary: `file.edit target not found: ${displayPath(resolved, context.workspace)}`,
        errors: [targetInfo.message],
        errorCode,
        retryable: false,
        recoverable: errorCode === "FS_NOT_FOUND",
        recoverySuggestion: recoverySuggestionForToolFailure(action.type, errorCode, targetInfo.message),
        data: {
          path: displayPath(resolved, context.workspace),
          requestedPath: action.path
        }
      };
    }
    if (!targetInfo.isFile()) {
      return invalidFileTargetResult(action.type, resolved, action.path, context, fileTargetKind(targetInfo));
    }
    await assertWritePrecondition(resolved, context);
    const original = await readFile(resolved, "utf8");
    let next: string;
    if (action.operation === "insert") {
      const insert = action.content ?? action.newText ?? "";
      if (!insert) {
        throw new Error("file.edit insert requires content");
      }
      const lines = original.split(/\r?\n/);
      if (action.line === undefined || action.line === -1) {
        next = `${original}${original.endsWith("\n") ? "" : "\n"}${insert}`;
      } else {
        const index = Math.max(0, Math.min(lines.length, action.line - 1));
        lines.splice(index, 0, insert);
        next = lines.join("\n");
      }
    } else {
      if (!action.oldText) {
        throw new Error("file.edit str_replace requires oldText");
      }
      const matches = original.split(action.oldText).length - 1;
      if (action.replaceAll && matches < 1) {
        throw new Error("file.edit replace_all requires at least one match; found 0.");
      }
      if (!action.replaceAll && matches !== 1) {
        throw new Error(`file.edit str_replace requires exactly one match; found ${matches}. Use file.grep or file.read to narrow the replacement target, then retry with a unique oldText.`);
      }
      next = action.replaceAll ? original.split(action.oldText).join(action.newText ?? "") : original.replace(action.oldText, action.newText ?? "");
    }
    await writeFile(resolved, next, "utf8");
    const info = await stat(resolved);
    rememberReadSnapshot(resolved, next, info.mtimeMs, context);
    const path = displayPath(resolved, context.workspace);
    const change = createWorkspaceChange({
      path,
      operation: "edit",
      before: original,
      after: next,
      context,
      lockKey: release.key
    });
    context.onWorkspaceChange?.(change);
    return {
      action: action.type,
      status: "success",
      summary: `edited ${path}`,
      data: {
        path,
        operation: "edit",
        beforeBytes: Buffer.byteLength(original, "utf8"),
        afterBytes: Buffer.byteLength(next, "utf8"),
        change,
        diff: createSimpleDiff(path, original, next)
      }
    };
  } finally {
    release();
  }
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

export async function assertWritePrecondition(path: string, context: LocalToolContext): Promise<void> {
  const currentInfo = await stat(path).catch(() => undefined);
  if (!currentInfo?.isFile()) {
    return;
  }

  const snapshot = readSnapshots.get(snapshotKey(path, context));
  if (!snapshot) {
    throw new Error(
      `Refusing to modify existing file before reading it in this session: ${displayPath(path, context.workspace)}`
    );
  }
  if (!snapshot.fullView) {
    throw new Error(
      `Refusing to modify ${displayPath(path, context.workspace)} after only reading lines ${snapshot.startLine}-${snapshot.endLine}/${snapshot.totalLines}${snapshot.truncated ? " with truncation" : ""}. Read the full file first.`
    );
  }

  const current = await readFile(path, "utf8");
  const currentHash = hashText(current);
  if (currentInfo.mtimeMs !== snapshot.mtimeMs || currentHash !== snapshot.hash) {
    throw new Error(
      `Refusing to modify ${displayPath(path, context.workspace)} because it changed after the last read. Read it again first.`
    );
  }
}

export function acquireWriteLock(path: string, context: LocalToolContext): (() => void) & { key: string } {
  const key = `file.write:${resolve(path).toLowerCase()}`;
  const holder = `${context.sessionId ?? "session"}:${context.taskId ?? "task"}`;
  const existing = writeLocks.get(key);
  const display = displayPath(path, context.workspace);
  if (existing && existing.holder !== holder) {
    const reason = `Write lock for ${display} is held by ${existing.holder}`;
    context.onFileLock?.({ key, path: display, status: "blocked", holder: existing.holder, sessionId: context.sessionId, taskId: context.taskId, reason });
    throw new Error(reason);
  }
  writeLocks.set(key, { holder, acquiredAt: new Date().toISOString() });
  context.onFileLock?.({ key, path: display, status: "acquired", holder, sessionId: context.sessionId, taskId: context.taskId });
  const release = (() => {
    const current = writeLocks.get(key);
    if (current?.holder === holder) {
      writeLocks.delete(key);
      context.onFileLock?.({ key, path: display, status: "released", holder, sessionId: context.sessionId, taskId: context.taskId });
    }
  }) as (() => void) & { key: string };
  release.key = key;
  return release;
}

export function createWorkspaceChange(input: {
  path: string;
  operation: WorkspaceChangeMetadata["operation"];
  before: string;
  after: string;
  context: LocalToolContext;
  lockKey?: string;
}): WorkspaceChangeMetadata {
  return {
    path: input.path,
    operation: input.operation,
    beforeHash: input.before ? hashText(input.before) : undefined,
    afterHash: hashText(input.after),
    beforeBytes: Buffer.byteLength(input.before, "utf8"),
    afterBytes: Buffer.byteLength(input.after, "utf8"),
    sessionId: input.context.sessionId,
    taskId: input.context.taskId,
    lockKey: input.lockKey
  };
}

export function permissionCheck(check: () => string): { allowed: boolean; reason?: string } {
  try {
    check();
    return { allowed: true };
  } catch (error) {
    return { allowed: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

export function fsFailureResult(
  action: ToolAction["type"],
  resolved: string,
  requestedPath: string,
  context: LocalToolContext,
  message: string,
  error: NodeJS.ErrnoException,
  errorCode: string
): ToolResult {
  return {
    action,
    status: "failed",
    summary: `${message}: ${displayPath(resolved, context.workspace)}`,
    errors: [error.message],
    errorCode,
    retryable: false,
    recoverable: errorCode === "FS_NOT_FOUND",
    recoverySuggestion: recoverySuggestionForToolFailure(action, errorCode, error.message),
    data: {
      path: displayPath(resolved, context.workspace),
      requestedPath
    }
  };
}

export function createSimpleDiff(path: string, before: string, after: string): string {
  if (before === after) {
    return "";
  }
  const beforeLines = before.split(/\r?\n/);
  const afterLines = after.split(/\r?\n/);
  const maxChangedLines = 160;
  const lines = [`--- ${path}`, `+++ ${path}`];
  const max = Math.max(beforeLines.length, afterLines.length);
  let emitted = 0;
  for (let index = 0; index < max; index += 1) {
    if (beforeLines[index] === afterLines[index]) {
      continue;
    }
    if (emitted >= maxChangedLines) {
      lines.push(`... diff truncated after ${maxChangedLines} changed lines`);
      break;
    }
    if (beforeLines[index] !== undefined) {
      lines.push(`-${beforeLines[index]}`);
      emitted += 1;
    }
    if (afterLines[index] !== undefined) {
      lines.push(`+${afterLines[index]}`);
      emitted += 1;
    }
  }
  return lines.join("\n");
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
