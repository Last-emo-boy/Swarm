import type { BlackboardEntry, ToolAction } from "@swarm/protocol";
import { isRecord } from "./json-notebook-tools.js";

export function isLspActionType(action: ToolAction["type"]): action is Extract<ToolAction, { type: `lsp.${string}` }>["type"] {
  return [
    "lsp.diagnostics",
    "lsp.hover",
    "lsp.definition",
    "lsp.references",
    "lsp.document_symbols",
    "lsp.workspace_symbols",
    "lsp.completion",
    "lsp.code_actions",
    "lsp.rename_preview",
    "lsp.format"
  ].includes(action);
}

export function isLspToolAction(action: ToolAction): action is Extract<ToolAction, { type: `lsp.${string}` }> {
  return isLspActionType(action.type);
}

export function normalizeLspAction(
  action: Extract<ToolAction, { type: `lsp.${string}` }>["type"],
  inputs: Record<string, unknown>
): ToolAction {
  const common = {
    provider: optionalStringInput(inputs.provider ?? inputs.lspProvider ?? inputs.lsp_provider),
    root: optionalStringInput(inputs.root ?? inputs.cwd),
    timeoutMs: numberInput(inputs.timeoutMs ?? inputs.timeout_ms ?? inputs.timeout),
    maxResults: numberInput(inputs.maxResults ?? inputs.max_results ?? inputs.maxItems ?? inputs.max_items ?? inputs.limit)
  };
  const fileInput = () => requiredStringInput(inputs.file ?? inputs.file_path ?? inputs.filePath ?? inputs.path, `${action} requires file`);
  const document = () => ({
    ...common,
    path: fileInput(),
    file: fileInput()
  });
  const lineInput = () => {
    const line = numberInput(inputs.line);
    if (line !== undefined) {
      return line;
    }
    const zeroBased = numberInput(inputs.lineZeroBased ?? inputs.line_zero_based ?? inputs.line0 ?? inputs.lspLine ?? inputs.lsp_line);
    return zeroBased === undefined ? 1 : zeroBased + 1;
  };
  const columnInput = () => {
    const column = numberInput(inputs.column);
    if (column !== undefined) {
      return column;
    }
    const character = numberInput(inputs.character ?? inputs.ch);
    return character === undefined ? 1 : character + 1;
  };
  const position = () => ({
    ...document(),
    line: lineInput(),
    character: Math.max(0, columnInput() - 1),
    column: columnInput()
  });
  if (action === "lsp.diagnostics") {
    return {
      type: action,
      ...document(),
      contextLines: numberInput(inputs.contextLines ?? inputs.context_lines),
      diagnosticsTimeoutMs: numberInput(inputs.diagnosticsTimeoutMs ?? inputs.diagnostics_timeout_ms)
    };
  }
  if (action === "lsp.hover") {
    return { type: action, ...position() };
  }
  if (action === "lsp.definition") {
    return { type: action, ...position(), contextLines: numberInput(inputs.contextLines ?? inputs.context_lines) };
  }
  if (action === "lsp.references") {
    return {
      type: action,
      ...position(),
      includeDeclaration: inputs.includeDeclaration === false || inputs.include_declaration === false ? false : undefined,
      contextLines: numberInput(inputs.contextLines ?? inputs.context_lines)
    };
  }
  if (action === "lsp.document_symbols") {
    return { type: action, ...document() };
  }
  if (action === "lsp.workspace_symbols") {
    return {
      type: action,
      ...common,
      query: requiredStringInput(inputs.query, "lsp.workspace_symbols requires query")
    };
  }
  if (action === "lsp.completion") {
    return {
      type: action,
      ...position(),
      triggerCharacter: optionalStringInput(inputs.triggerCharacter ?? inputs.trigger_character),
      prefix: optionalStringInput(inputs.prefix)
    };
  }
  if (action === "lsp.code_actions") {
    const range = lspRangeInput(inputs);
    return {
      type: action,
      ...document(),
      line: numberInput(inputs.line),
      character: Math.max(0, columnInput() - 1),
      column: columnInput(),
      range,
      startLine: range?.start.line,
      startCharacter: range ? Math.max(0, range.start.column - 1) : undefined,
      endLine: range?.end.line,
      endCharacter: range ? Math.max(0, range.end.column - 1) : undefined
    };
  }
  if (action === "lsp.rename_preview") {
    return {
      type: action,
      ...position(),
      newName: requiredStringInput(inputs.newName ?? inputs.new_name, "lsp.rename_preview requires newName"),
      contextLines: numberInput(inputs.contextLines ?? inputs.context_lines)
    };
  }
  return {
    type: "lsp.format",
    ...document(),
    tabSize: numberInput(inputs.tabSize ?? inputs.tab_size),
    insertSpaces: booleanInput(inputs.insertSpaces ?? inputs.insert_spaces)
  };
}

function lspRangeInput(inputs: Record<string, unknown>): { start: { line: number; column: number }; end: { line: number; column: number } } | undefined {
  const rawRange = inputs.range;
  if (isRecord(rawRange) && isRecord(rawRange.start) && isRecord(rawRange.end)) {
    return {
      start: {
        line: numberInput(rawRange.start.line) ?? 1,
        column: lspColumnInput(rawRange.start.column, rawRange.start.character)
      },
      end: {
        line: numberInput(rawRange.end.line) ?? 1,
        column: lspColumnInput(rawRange.end.column, rawRange.end.character)
      }
    };
  }
  const startLine = numberInput(inputs.startLine ?? inputs.start_line);
  const endLine = numberInput(inputs.endLine ?? inputs.end_line);
  if (startLine === undefined && endLine === undefined) {
    return undefined;
  }
  return {
    start: {
      line: startLine ?? endLine ?? 1,
      column: lspColumnInput(inputs.startColumn ?? inputs.start_column, inputs.startCharacter ?? inputs.start_character)
    },
    end: {
      line: endLine ?? startLine ?? 1,
      column: lspColumnInput(inputs.endColumn ?? inputs.end_column, inputs.endCharacter ?? inputs.end_character)
    }
  };
}

function lspColumnInput(column: unknown, character: unknown): number {
  const oneBased = numberInput(column);
  if (oneBased !== undefined) {
    return oneBased;
  }
  const zeroBased = numberInput(character);
  return zeroBased === undefined ? 1 : zeroBased + 1;
}

export function patchHunksInput(value: unknown): Array<{ oldText: string; newText: string }> {
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        const record = isRecord(item) ? item : {};
        return {
          oldText: stringInput(record.oldText ?? record.old_text ?? record.oldString ?? record.old_string),
          newText: stringInput(record.newText ?? record.new_text ?? record.newString ?? record.new_string)
        };
      })
      .filter((hunk) => hunk.oldText);
  }
  if (isRecord(value)) {
    return patchHunksInput([value]);
  }
  return [];
}

export function jsonEditOperationInput(value: unknown): "set" | "delete" | "merge" {
  return value === "delete" || value === "merge" ? value : "set";
}

export function notebookCellTypeInput(value: unknown): "code" | "markdown" | undefined {
  return value === "code" || value === "markdown" ? value : undefined;
}

export function notebookEditModeInput(value: unknown): "replace" | "insert" | "delete" | undefined {
  return value === "insert" || value === "delete" || value === "replace" ? value : undefined;
}

export function blackboardEntryTypeInput(value: unknown): BlackboardEntry["type"] {
  const normalized = optionalBlackboardEntryTypeInput(value);
  if (!normalized) {
    throw new Error("Blackboard entry type must be one of plan, observation, evidence, result, critique, decision, artifact");
  }
  return normalized;
}

export function optionalBlackboardEntryTypeInput(value: unknown): BlackboardEntry["type"] | undefined {
  if (
    value === "plan" ||
    value === "observation" ||
    value === "evidence" ||
    value === "result" ||
    value === "critique" ||
    value === "decision" ||
    value === "artifact"
  ) {
    return value;
  }
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  return undefined;
}

export function blackboardVisibilityInput(value: unknown): BlackboardEntry["visibility"] | undefined {
  return value === "private" || value === "team" || value === "public" ? value : undefined;
}

export function stringInput(value: unknown): string {
  return value === undefined || value === null ? "" : String(value);
}

export function requiredStringInput(value: unknown, message: string): string {
  const text = stringInput(value).trim();
  if (!text) {
    throw new Error(message);
  }
  return text;
}

export function optionalStringInput(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  return String(value);
}

export function stringListInput(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value === "string") {
    return value.split(",").map((item) => item.trim()).filter(Boolean);
  }
  return undefined;
}

export function stringArrayInput(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value.map((item) => String(item)).filter((item) => item.trim());
}

export function agentInvocationModeInput(value: unknown): "call_subagent" | "handoff" | "parallel" | undefined {
  if (value === "call_subagent" || value === "handoff" || value === "parallel") {
    return value;
  }
  if (value === "background" || value === "async" || value === "async_launched") {
    return "parallel";
  }
  return undefined;
}

export function agentWorkerStatusInput(value: unknown): "pending" | "running" | "completed" | "failed" | "stopped" | undefined {
  if (value === "pending" || value === "running" || value === "completed" || value === "failed" || value === "stopped") {
    return value;
  }
  return undefined;
}

export function todoListInput(value: unknown): Array<{ content: string; activeForm?: string; status: "pending" | "in_progress" | "completed" }> {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((item) => {
      const record: Record<string, unknown> = item && typeof item === "object" ? item as Record<string, unknown> : { content: item };
      const rawStatus = String(record.status ?? "pending");
      const status: "pending" | "in_progress" | "completed" =
        rawStatus === "completed" || rawStatus === "in_progress" ? rawStatus : "pending";
      return {
        content: String(record.content ?? record.task ?? record.text ?? "").trim(),
        activeForm: optionalStringInput(record.activeForm ?? record.active_form),
        status
      };
    })
    .filter((todo) => todo.content);
}

export function numberInput(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

export function booleanInput(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (value === true || value === false) {
    return value;
  }
  const normalized = String(value).trim().toLowerCase();
  if (["true", "1", "yes", "y"].includes(normalized)) {
    return true;
  }
  if (["false", "0", "no", "n"].includes(normalized)) {
    return false;
  }
  return undefined;
}

export function processStatusInput(value: unknown): Extract<ToolAction, { type: "process.list" }>["status"] {
  if (value === "running" || value === "completed" || value === "failed" || value === "stopped" || value === "unknown") {
    return value;
  }
  return undefined;
}
