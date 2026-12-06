import { readFile, stat, writeFile } from "node:fs/promises";
import { displayPath, resolveReadablePath, resolveWritablePath } from "../permissions.js";
import type { LocalToolContext, ToolAction, ToolResult } from "@swarm/protocol";
import { acquireWriteLock, assertWritePrecondition, classifyFsError, createSimpleDiff, createWorkspaceChange, fileTargetKind, fsFailureResult, invalidFileTargetResult } from "./file-write-tools.js";
import { rememberReadSnapshot } from "./file-read-tools.js";

export async function readJsonFile(action: Extract<ToolAction, { type: "json.read" }>, context: LocalToolContext): Promise<ToolResult> {
  const resolved = resolveReadablePath(action.path, context);
  const targetInfo = await stat(resolved).catch((error: unknown) => error as NodeJS.ErrnoException);
  if (targetInfo instanceof Error) {
    return fsFailureResult(action.type, resolved, action.path, context, "json.read target not found", targetInfo, classifyFsError(targetInfo));
  }
  if (!targetInfo.isFile()) {
    return invalidFileTargetResult(action.type, resolved, action.path, context, fileTargetKind(targetInfo));
  }
  const raw = await readFile(resolved, "utf8");
  rememberReadSnapshot(resolved, raw, targetInfo.mtimeMs, context);
  const parsed = parseJsonWithContext(raw, action.path);
  const value = action.pointer ? readJsonPointer(parsed, action.pointer) : parsed;
  const path = displayPath(resolved, context.workspace);
  return {
    action: action.type,
    status: "success",
    summary: `read JSON${action.pointer ? ` pointer ${action.pointer}` : ""} from ${path}`,
    content: JSON.stringify(value, null, 2),
    data: value,
    metadata: { path, pointer: action.pointer }
  };
}

export async function editJsonFile(action: Extract<ToolAction, { type: "json.edit" }>, context: LocalToolContext): Promise<ToolResult> {
  const resolved = resolveWritablePath(action.path, context, "Edit");
  const release = acquireWriteLock(resolved, context);
  try {
    const targetInfo = await stat(resolved).catch((error: unknown) => error as NodeJS.ErrnoException);
    if (targetInfo instanceof Error) {
      return fsFailureResult(action.type, resolved, action.path, context, "json.edit target not found", targetInfo, classifyFsError(targetInfo));
    }
    if (!targetInfo.isFile()) {
      return invalidFileTargetResult(action.type, resolved, action.path, context, fileTargetKind(targetInfo));
    }
    await assertWritePrecondition(resolved, context);
    const original = await readFile(resolved, "utf8");
    const parsed = parseJsonWithContext(original, action.path);
    applyJsonEdit(parsed, action.pointer, action.operation, action.value);
    const next = `${JSON.stringify(parsed, null, 2)}\n`;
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
      summary: `json.edit ${action.operation} ${action.pointer} in ${path}`,
      data: {
        path,
        operation: action.operation,
        pointer: action.pointer,
        change,
        diff: createSimpleDiff(path, original, next)
      }
    };
  } finally {
    release();
  }
}

export async function editNotebook(action: Extract<ToolAction, { type: "notebook.edit" }>, context: LocalToolContext): Promise<ToolResult> {
  const resolved = resolveWritablePath(action.notebookPath, context, "Edit");
  const release = acquireWriteLock(resolved, context);
  try {
    const targetInfo = await stat(resolved).catch((error: unknown) => error as NodeJS.ErrnoException);
    if (targetInfo instanceof Error) {
      return fsFailureResult(action.type, resolved, action.notebookPath, context, "NotebookEdit target not found", targetInfo, classifyFsError(targetInfo));
    }
    if (!targetInfo.isFile()) {
      return invalidFileTargetResult(action.type, resolved, action.notebookPath, context, fileTargetKind(targetInfo));
    }
    if (!resolved.toLowerCase().endsWith(".ipynb")) {
      return {
        action: action.type,
        status: "failed",
        summary: `NotebookEdit requires a .ipynb file: ${displayPath(resolved, context.workspace)}`,
        errors: ["notebook_path must end with .ipynb"],
        errorCode: "INVALID_INPUT",
        retryable: false,
        recoverable: true,
        data: { path: displayPath(resolved, context.workspace), requestedPath: action.notebookPath }
      };
    }
    await assertWritePrecondition(resolved, context);
    const original = await readFile(resolved, "utf8");
    const notebook = parseJsonWithContext(original, action.notebookPath);
    if (!isRecord(notebook) || !Array.isArray(notebook.cells)) {
      throw new Error("NotebookEdit requires an ipynb JSON object with a cells array");
    }

    const editMode = action.editMode ?? "replace";
    const cells = notebook.cells as unknown[];
    let cellIndex = action.cellId ? cells.findIndex((cell) => isRecord(cell) && cell.id === action.cellId) : -1;
    if ((editMode === "replace" || editMode === "delete") && cellIndex < 0) {
      throw new Error(`${action.type} ${editMode} requires a matching cell_id`);
    }
    if (editMode === "delete") {
      cells.splice(cellIndex, 1);
    } else if (editMode === "insert") {
      const cellType = action.cellType ?? "code";
      const newCell = createNotebookCell(cellType, action.newSource ?? "");
      const insertAt = cellIndex < 0 ? 0 : cellIndex + 1;
      cells.splice(insertAt, 0, newCell);
      cellIndex = insertAt;
    } else {
      const target = cells[cellIndex];
      if (!isRecord(target)) {
        throw new Error("NotebookEdit target cell is not an object");
      }
      if (action.cellType) {
        target.cell_type = action.cellType;
      }
      target.source = notebookSourceLines(action.newSource ?? "");
    }

    const next = `${JSON.stringify(notebook, null, 2)}\n`;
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
      summary: `NotebookEdit ${editMode} cell in ${path}`,
      data: {
        path,
        editMode,
        cellId: action.cellId,
        cellIndex,
        change,
        diff: createSimpleDiff(path, original, next)
      }
    };
  } finally {
    release();
  }
}

function parseJsonWithContext(raw: string, path: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid JSON in ${path}: ${reason}`);
  }
}

function readJsonPointer(root: unknown, pointer: string): unknown {
  if (pointer === "" || pointer === "/") {
    return root;
  }
  const tokens = jsonPointerTokens(pointer);
  let current = root;
  for (const token of tokens) {
    if (Array.isArray(current)) {
      const index = parseArrayIndex(token, current.length, false);
      current = current[index];
      continue;
    }
    if (isRecord(current) && Object.prototype.hasOwnProperty.call(current, token)) {
      current = current[token];
      continue;
    }
    throw new Error(`JSON pointer not found: ${pointer}`);
  }
  return current;
}

function applyJsonEdit(root: unknown, pointer: string, operation: "set" | "delete" | "merge", value: unknown): void {
  const tokens = jsonPointerTokens(pointer);
  if (tokens.length === 0) {
    throw new Error("json.edit cannot replace the document root; use file.write for complete replacement");
  }
  const key = tokens[tokens.length - 1];
  const parent = tokens.slice(0, -1).reduce((current, token) => {
    if (Array.isArray(current)) {
      return current[parseArrayIndex(token, current.length, false)];
    }
    if (isRecord(current)) {
      if (!Object.prototype.hasOwnProperty.call(current, token)) {
        throw new Error(`JSON pointer parent not found: ${pointer}`);
      }
      return current[token];
    }
    throw new Error(`JSON pointer parent is not an object or array: ${pointer}`);
  }, root);

  if (Array.isArray(parent)) {
    const index = parseArrayIndex(key, parent.length, operation === "set");
    if (operation === "delete") {
      parent.splice(index, 1);
    } else if (operation === "merge") {
      parent[index] = mergeJsonValues(parent[index], value);
    } else {
      parent[index] = value;
    }
    return;
  }
  if (!isRecord(parent)) {
    throw new Error(`JSON pointer parent is not an object or array: ${pointer}`);
  }
  if (operation === "delete") {
    if (!Object.prototype.hasOwnProperty.call(parent, key)) {
      throw new Error(`JSON pointer not found: ${pointer}`);
    }
    delete parent[key];
  } else if (operation === "merge") {
    parent[key] = mergeJsonValues(parent[key], value);
  } else {
    parent[key] = value;
  }
}

function mergeJsonValues(existing: unknown, value: unknown): unknown {
  if (!isRecord(existing) || !isRecord(value)) {
    return value;
  }
  return { ...existing, ...value };
}

function jsonPointerTokens(pointer: string): string[] {
  if (!pointer || pointer === "/") {
    return [];
  }
  if (!pointer.startsWith("/")) {
    throw new Error(`JSON pointer must start with /: ${pointer}`);
  }
  return pointer
    .slice(1)
    .split("/")
    .map((token) => token.replace(/~1/g, "/").replace(/~0/g, "~"));
}

function parseArrayIndex(token: string, length: number, allowAppend: boolean): number {
  if (allowAppend && token === "-") {
    return length;
  }
  const index = Number(token);
  if (!Number.isInteger(index) || index < 0 || index >= length) {
    throw new Error(`JSON array index out of range: ${token}`);
  }
  return index;
}

function createNotebookCell(cellType: "code" | "markdown", source: string): Record<string, unknown> {
  return cellType === "code"
    ? {
        cell_type: "code",
        execution_count: null,
        metadata: {},
        outputs: [],
        source: notebookSourceLines(source)
      }
    : {
        cell_type: "markdown",
        metadata: {},
        source: notebookSourceLines(source)
      };
}

function notebookSourceLines(source: string): string[] {
  if (!source) {
    return [];
  }
  const lines = source.split(/\r?\n/);
  return lines.map((line, index) => index < lines.length - 1 ? `${line}\n` : line);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
