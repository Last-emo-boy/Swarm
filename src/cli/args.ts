import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve as resolvePath } from "node:path";
import type { HeadlessMcpConfig, HeadlessRunBudget, HeadlessPermissionMode, HeadlessPromptCustomization, HeadlessToolPolicy } from "@swarm/runtime";
import type { RunSandboxMode } from "@swarm/runtime";
import type { RuntimeMcpConfigOptions } from "@swarm/tooling/extensions";
import { normalizeSkillName } from "@swarm/tooling/extensions";

const MCP_CONFIG_OPTION_SEPARATOR = "\u001f";

export function parseRunArgs(values: string[]): { options: Record<string, string>; objective: string } {
  const options: Record<string, string> = {};
  const objectiveParts: string[] = [];
  const valueFlags = new Set(["mode", "workspace", "report", "telemetry", "trajectory", "timeout-ms", "output-format", "permission-mode", "approval-mode", "approval-timeout-ms", "sandbox", "resume", "max-turns", "max-tool-calls", "allowed-tools", "disallowed-tools", "tools", "add-dir", "add-dirs", "skill", "skills", "mcp-config", "system-prompt", "system-prompt-file", "append-system-prompt", "append-system-prompt-file"]);
  const listValueFlags = new Set(["allowed-tools", "disallowed-tools", "tools", "add-dir", "add-dirs", "skill", "skills", "mcp-config"]);
  const booleanFlags = new Set(["json", "stream-json", "continue", "read-only", "strict-mcp-config", "yolo", "debug", "verbose", "debug-trace", "help"]);
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (value.startsWith("--")) {
      const key = value.slice(2);
      if (valueFlags.has(key)) {
        const next = values[index + 1];
        if (!next || next.startsWith("--")) {
          throw new Error(`${value} requires a value.`);
        }
        setParsedOptionValue(options, key, next, listValueFlags.has(key));
        index += 1;
      } else if (booleanFlags.has(key)) {
        options[key] = "true";
      } else {
        throw new Error(`Unknown swarm run option: --${key}. Use swarm run --help for supported options.`);
      }
      continue;
    }
    objectiveParts.push(value);
  }
  return { options, objective: objectiveParts.join(" ").trim() };
}

function setParsedOptionValue(options: Record<string, string>, key: string, value: string, append: boolean): void {
  if (append && options[key]) {
    const separator = key === "mcp-config" ? MCP_CONFIG_OPTION_SEPARATOR : ",";
    options[key] = `${options[key]}${separator}${value}`;
    return;
  }
  options[key] = value;
}

export function parseRunMode(value: string | undefined): "auto" | "chat" | "coding_loop" | "full_swarm" {
  if (!value || value === "auto") {
    return "auto";
  }
  if (value === "chat") {
    return "chat";
  }
  if (value === "coding" || value === "fast" || value === "coding_loop") {
    return "coding_loop";
  }
  if (value === "swarm" || value === "full" || value === "full_swarm") {
    return "full_swarm";
  }
  throw new Error(`Invalid --mode: ${value}. Expected auto, chat, coding_loop, or full_swarm.`);
}

export function parseHeadlessOutputFormat(value: string | undefined): "text" | "json" | "stream-json" {
  if (!value || value === "text") {
    return "text";
  }
  if (value === "json" || value === "stream-json") {
    return value;
  }
  throw new Error(`Invalid --output-format: ${value}. Expected text, json, or stream-json.`);
}

export function parseHeadlessApprovalMode(value: string | undefined): HeadlessApprovalMode {
  const normalized = value?.trim().toLowerCase();
  if (!normalized || normalized === "fail" || normalized === "fail-closed") {
    return "fail";
  }
  if (normalized === "wait" || normalized === "local" || normalized === "queue") {
    return "wait";
  }
  throw new Error(`Invalid --approval-mode: ${value}. Expected fail or wait.`);
}

export function parseHeadlessPermissionModeOption(value: string | undefined): HeadlessPermissionMode | undefined {
  if (!value) {
    return undefined;
  }
  if (value === "ask" || value === "auto-edit" || value === "full-auto" || value === "yolo") {
    return value;
  }
  throw new Error(`Invalid --permission-mode: ${value}. Expected ask, auto-edit, full-auto, or yolo.`);
}

export function parseHeadlessSandboxModeOption(value: string | undefined, readOnly: boolean): RunSandboxMode {
  const normalized = value?.trim().replace(/_/g, "-");
  let sandboxMode: RunSandboxMode;
  if (!normalized) {
    sandboxMode = readOnly ? "read-only" : "workspace-write";
  } else if (normalized === "workspace-write" || normalized === "workspace") {
    sandboxMode = "workspace-write";
  } else if (normalized === "read-only" || normalized === "readonly") {
    sandboxMode = "read-only";
  } else {
    throw new Error(`Invalid --sandbox: ${value}. Expected workspace-write or read-only.`);
  }
  if (readOnly && sandboxMode !== "read-only") {
    throw new Error("Use either --read-only or --sandbox workspace-write, not both.");
  }
  return sandboxMode;
}

export function parseHeadlessBudgetOptions(options: Record<string, string>): HeadlessRunBudget | undefined {
  const maxTurns = parsePositiveIntegerOption(options, "max-turns");
  const maxToolCalls = parsePositiveIntegerOption(options, "max-tool-calls");
  return maxTurns || maxToolCalls
    ? {
        max_turns: maxTurns,
        max_tool_calls: maxToolCalls
      }
    : undefined;
}

export function parseHeadlessToolPolicyOptions(options: Record<string, string>): HeadlessToolPolicy | undefined {
  const allowedTools = parseToolListOption(options["allowed-tools"] ?? options.tools);
  const disallowedTools = parseToolListOption(options["disallowed-tools"]);
  if (!allowedTools?.length && !disallowedTools?.length) {
    return undefined;
  }
  return {
    allowed_tools: allowedTools,
    disallowed_tools: disallowedTools
  };
}

function parseToolListOption(value: string | undefined): string[] | undefined {
  if (!value || value === "true") {
    return undefined;
  }
  const tools = value.split(/[,\s]+/).map((item) => item.trim()).filter(Boolean);
  return tools.length ? [...new Set(tools)] : undefined;
}

export function parseHeadlessAdditionalReadDirectories(options: Record<string, string>): string[] | undefined {
  const directories = [
    ...parsePathListOption(options["add-dir"]),
    ...parsePathListOption(options["add-dirs"])
  ];
  if (!directories.length) {
    return undefined;
  }
  const resolved = directories.map((path) => resolveReadableDirectoryOption(path));
  return [...new Set(resolved)].sort();
}

export function parseHeadlessSkillOptions(options: Record<string, string>): string[] | undefined {
  const requested = [
    ...(parseToolListOption(options.skill) ?? []),
    ...(parseToolListOption(options.skills) ?? [])
  ];
  if (!requested.length) {
    return undefined;
  }
  const normalized = requested.map((name) => {
    const value = normalizeSkillName(name);
    if (!value) {
      throw new Error(`Invalid --skill value: ${name}`);
    }
    return value;
  });
  return [...new Set(normalized)];
}

export type ParsedHeadlessPromptOptions = {
  systemPrompt?: string;
  appendSystemPrompt?: string;
  customization?: HeadlessPromptCustomization;
};

export type HeadlessApprovalMode = import("@swarm/gateway/approvals").HeadlessApprovalMode;

export function parseHeadlessPromptOptions(options: Record<string, string>): ParsedHeadlessPromptOptions | undefined {
  const systemPrompt = normalizePromptOptionValue(options["system-prompt"]);
  const systemPromptFile = normalizePromptOptionValue(options["system-prompt-file"]);
  const appendSystemPrompt = normalizePromptOptionValue(options["append-system-prompt"]);
  const appendSystemPromptFile = normalizePromptOptionValue(options["append-system-prompt-file"]);
  if (systemPrompt !== undefined && systemPromptFile !== undefined) {
    throw new Error("Use either --system-prompt or --system-prompt-file, not both.");
  }
  if (appendSystemPrompt !== undefined && appendSystemPromptFile !== undefined) {
    throw new Error("Use either --append-system-prompt or --append-system-prompt-file, not both.");
  }

  const parsed: ParsedHeadlessPromptOptions = {};
  const customization: HeadlessPromptCustomization = {};
  if (systemPrompt !== undefined) {
    parsed.systemPrompt = systemPrompt;
    customization.system_prompt = { source: "inline", bytes: byteLength(systemPrompt) };
  } else if (systemPromptFile !== undefined) {
    parsed.systemPrompt = readHeadlessPromptFileOption("--system-prompt-file", systemPromptFile);
    customization.system_prompt = { source: "file", bytes: byteLength(parsed.systemPrompt) };
  }
  if (appendSystemPrompt !== undefined) {
    parsed.appendSystemPrompt = appendSystemPrompt;
    customization.append_system_prompt = { source: "inline", bytes: byteLength(appendSystemPrompt) };
  } else if (appendSystemPromptFile !== undefined) {
    parsed.appendSystemPrompt = readHeadlessPromptFileOption("--append-system-prompt-file", appendSystemPromptFile);
    customization.append_system_prompt = { source: "file", bytes: byteLength(parsed.appendSystemPrompt) };
  }
  if (!customization.system_prompt && !customization.append_system_prompt) {
    return undefined;
  }
  parsed.customization = customization;
  return parsed;
}

export type ParsedHeadlessMcpConfigOptions = {
  runtime: RuntimeMcpConfigOptions;
  metadata: HeadlessMcpConfig;
};

export function parseHeadlessMcpConfigOptions(
  options: Record<string, string>,
  loadSources: (values: string[], baseDirectory?: string) => RuntimeMcpConfigOptions["sources"]
): ParsedHeadlessMcpConfigOptions | undefined {
  const values = parseMcpConfigListOption(options["mcp-config"]);
  const strict = parseBooleanOption(options["strict-mcp-config"]);
  if (!values.length && !strict) {
    return undefined;
  }
  const sources = loadSources(values, process.cwd());
  return {
    runtime: {
      sources,
      strict
    },
    metadata: {
      strict,
      sources: sources.map((source) => ({
        source: source.source,
        path: source.path,
        bytes: source.bytes,
        server_ids: source.serverIds
      }))
    }
  };
}

function parseMcpConfigListOption(value: string | undefined): string[] {
  if (!value || value === "true") {
    return [];
  }
  return value.split(MCP_CONFIG_OPTION_SEPARATOR).map((item) => item.trim()).filter(Boolean);
}

function normalizePromptOptionValue(value: string | undefined): string | undefined {
  return value === undefined || value === "true" ? undefined : value;
}

function readHeadlessPromptFileOption(flag: string, value: string): string {
  const path = resolvePath(expandUserPath(value));
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid ${flag}: ${value}. ${message}`);
  }
}

function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

function parsePathListOption(value: string | undefined): string[] {
  if (!value || value === "true") {
    return [];
  }
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

function resolveReadableDirectoryOption(value: string): string {
  const expanded = expandUserPath(value);
  const resolved = resolvePath(expanded);
  let info: ReturnType<typeof statSync>;
  try {
    info = statSync(resolved);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid --add-dir: ${value}. ${message}`);
  }
  if (!info.isDirectory()) {
    throw new Error(`Invalid --add-dir: ${value}. Expected an existing directory.`);
  }
  return resolved;
}

function expandUserPath(value: string): string {
  if (value === "~") {
    return homedir();
  }
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return resolvePath(homedir(), value.slice(2));
  }
  return value;
}

export function normalizeHeadlessPermissionMode(value: string | undefined): HeadlessPermissionMode {
  if (value === "auto-edit" || value === "full-auto" || value === "yolo") {
    return value;
  }
  if (value === "auto") {
    return "full-auto";
  }
  return "ask";
}

export function parsePositiveIntegerOption(options: Record<string, string>, key: string): number | undefined {
  const value = options[key];
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid --${key}: ${value}. Expected a positive integer.`);
  }
  return parsed;
}

export function parseBooleanOption(value: string | undefined): boolean {
  return value === "true" || value === "1" || value === "yes" || value === "on";
}

export function normalizeOptionalPath(value: string | undefined): string | undefined {
  return value && value !== "true" ? value : undefined;
}

export function normalizeOptionalValue(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed !== "true" ? trimmed : undefined;
}

export function defaultSessionSelectorArgs(values: string[]): string[] {
  return values[0]?.startsWith("-") || !values[0]
    ? ["latest", ...values]
    : values;
}

export function firstLine(value: string): string {
  return value.split(/\r?\n/).find((line) => line.trim())?.trim().slice(0, 180) ?? "";
}

export function workItemDisplayName(item: { human_id?: string; source_id?: string; external_id?: string; title?: string } | undefined): string {
  if (!item) {
    return "-";
  }
  return item.human_id ?? item.source_id ?? item.external_id ?? item.title ?? "-";
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function parseOptions(values: string[]): Record<string, string> {
  const options: Record<string, string> = {};
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (!value.startsWith("--")) {
      continue;
    }
    const key = value.slice(2);
    const next = values[index + 1];
    if (!next || next.startsWith("--")) {
      options[key] = "true";
    } else {
      options[key] = next;
      index += 1;
    }
  }
  return options;
}

export function firstPositionalArg(values: string[], valueFlags: Set<string>): string | undefined {
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (!value || value.startsWith("--")) {
      continue;
    }
    const previous = values[index - 1];
    if (previous?.startsWith("--") && valueFlags.has(previous.slice(2))) {
      continue;
    }
    return value;
  }
  return undefined;
}

export function collectPositionals(values: string[]): string[] {
  const positionals: string[] = [];
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (!value.startsWith("--")) {
      positionals.push(value);
      continue;
    }
    const next = values[index + 1];
    if (next && !next.startsWith("--")) {
      index += 1;
    }
  }
  return positionals;
}

export function collectPositionalsWithValueFlags(values: string[], valueFlags: Set<string>): string[] {
  const positionals: string[] = [];
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (!value.startsWith("--")) {
      positionals.push(value);
      continue;
    }
    const key = value.slice(2);
    if (valueFlags.has(key)) {
      const next = values[index + 1];
      if (next && !next.startsWith("--")) {
        index += 1;
      }
    }
  }
  return positionals;
}

export function parseKeyValueArgs(tokens: string[]): Record<string, string> {
  return Object.fromEntries(tokens
    .map((token) => {
      const index = token.indexOf("=");
      return index > 0 ? [token.slice(0, index), token.slice(index + 1)] as const : undefined;
    })
    .filter((entry): entry is readonly [string, string] => entry !== undefined));
}

export function parseStructuredKeyValueArgs(tokens: string[]): Record<string, unknown> {
  return Object.fromEntries(tokens
    .map((token) => {
      const index = token.indexOf("=");
      return index > 0 ? [token.slice(0, index), parseStructuredArgValue(token.slice(index + 1))] as const : undefined;
    })
    .filter((entry): entry is readonly [string, unknown] => entry !== undefined));
}

function parseStructuredArgValue(value: string): unknown {
  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }
  if (trimmed === "true") {
    return true;
  }
  if (trimmed === "false") {
    return false;
  }
  if (trimmed === "null") {
    return null;
  }
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return value;
    }
  }
  return value;
}

export function parseCapabilityCliFilter(tokens: string[], options: Record<string, string>): { kind?: string; providerId?: string; query?: string } {
  const filter: { kind?: string; providerId?: string; query?: string } = {};
  const optionKind = normalizeOptionalValue(options.kind);
  const optionProvider = normalizeOptionalValue(options.provider ?? options["provider-id"]);
  const optionQuery = normalizeOptionalValue(options.query);
  if (optionKind) {
    filter.kind = optionKind;
  }
  if (optionProvider) {
    filter.providerId = optionProvider;
  }
  const queryTokens = optionQuery ? [optionQuery] : [];
  for (const token of tokens) {
    if (!token || token === "all") {
      continue;
    }
    if (token.startsWith("kind:")) {
      filter.kind = token.slice("kind:".length);
      continue;
    }
    if (token.startsWith("provider:")) {
      filter.providerId = token.slice("provider:".length);
      continue;
    }
    if (isCapabilityCliKind(token)) {
      filter.kind = token;
      continue;
    }
    queryTokens.push(token);
  }
  if (queryTokens.length) {
    filter.query = queryTokens.join(" ");
  }
  return filter;
}

export function parseCapabilityWritePolicy(
  value: string | undefined,
  readOnly = false
): "read_only" | "scoped_write" | "workspace_write" | undefined {
  if (readOnly) {
    return "read_only";
  }
  const normalized = normalizeOptionalValue(value)?.toLowerCase();
  if (!normalized) {
    return undefined;
  }
  if (normalized === "workspace_write" || normalized === "workspace-write") {
    return "workspace_write";
  }
  if (normalized === "scoped_write" || normalized === "scoped-write") {
    return "scoped_write";
  }
  if (normalized === "read_only" || normalized === "read-only" || normalized === "readonly") {
    return "read_only";
  }
  throw new Error("Capability invoke write policy must be workspace_write, scoped_write, or read_only.");
}

export function parseCommaSeparatedOption(value: string | undefined): string[] | undefined {
  const normalized = normalizeOptionalValue(value);
  if (!normalized) {
    return undefined;
  }
  const values = normalized
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return values.length ? values : undefined;
}

export function looksLikeCapabilityFilterToken(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return normalized === "all"
    || normalized.startsWith("kind:")
    || normalized.startsWith("provider:")
    || isCapabilityCliKind(normalized);
}

function isCapabilityCliKind(value: string): boolean {
  return [
    "local_tool",
    "lsp_tool",
    "mcp_tool",
    "mcp_resource",
    "mcp_prompt",
    "skill",
    "slash_command",
    "agent_spec",
    "plugin"
  ].includes(value.toLowerCase());
}
