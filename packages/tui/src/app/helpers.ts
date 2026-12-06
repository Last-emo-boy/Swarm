import { randomUUID } from "node:crypto";
import React from "react";
import { Text } from "@swarm/tui-renderer";
import { loadSwarmSettings } from "@swarm/config";
import { SwarmRuntime } from "@swarm/runtime";
import type { RuntimeEvent } from "@swarm/runtime";
import { buildWorkspaceWorkBoard } from "@swarm/runtime";
import type { ProtocolTimelineCategory, ProtocolTimelineFilter } from "@swarm/runtime";
import type { RunMode } from "@swarm/runtime";
import { formatToolFailureContent } from "@swarm/runtime";
import { sandboxDecisionFromError, sandboxFailureSummary, sandboxRecoverySuggestion } from "@swarm/tooling/tools";
import { renderToolResultDetail, runLocalTool } from "@swarm/tooling/tools";
import type { ToolApprovalRequest, ToolResult } from "@swarm/protocol";
import type { PermissionMode } from "@swarm/config";
import { writeTaskOutput } from "@swarm/storage";
import type { BlackboardEntry, WorkspaceLease } from "@swarm/protocol";
import { workerDisplayLabel, type WorkerRecord } from "@swarm/storage";
import { commandOutputPreview, indentPreview, parseSlashCommandLine, rawSlashArgsAfter, type SlashCommandSpec } from "@swarm/tooling/extensions";
import type { SemanticTextSpan } from "../components/SemanticTextLine.js";
import { policyBadge, policyTone, routeBadge, statusBadge, visualTokenColor, type TuiColorRef, type TuiResolvedColor } from "../theme.js";
import type { ConversationMessage } from "../conversation-layout.js";
import type { McpServerRecord } from "@swarm/tooling/extensions";
import type { PluginContributionRecord, PluginRecord } from "@swarm/tooling/extensions";
import type { CustomCommandRecord } from "@swarm/tooling/extensions";
import { mcpSettingsSnapshot } from "@swarm/tooling/extensions";
import { skillSettingsSnapshot } from "@swarm/tooling/extensions";
import { buildSwarmSurfaceProjection, type SwarmSurfaceMode, type SwarmSurfaceProjection } from "../swarm-surface.js";
import { ADVANCED_SURFACE_FLAGS, type ChatMessage, type ControllerEvent, type LoopActivityState, MESSAGE_OUTPUT_PREVIEW_CHARS, MESSAGE_OUTPUT_PREVIEW_LINES, type OnboardField, type OnboardState, type PluginSlashCommandRecord, ROUTE_LABELS, type RouteState, SLASH_OUTPUT_INLINE_BYTES, SLASH_OUTPUT_PREVIEW_BYTES } from "./types.js";

export function createChatSessionId(): string {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `chat-${timestamp}-${randomUUID().slice(0, 8)}`;
}

export async function prepareSlashToolOutput(
  sessionId: string,
  taskId: string,
  result: ReturnType<typeof runLocalTool> extends Promise<infer T> ? T : never
): Promise<{ detail: string; content?: string; outputRef?: string }> {
  const detail = renderToolResultDetail(result);
  const existingRef = result.outputRef;
  const bytes = Buffer.byteLength(detail, "utf8");
  if (existingRef || bytes <= SLASH_OUTPUT_INLINE_BYTES) {
    return {
      detail,
      content: "content" in result && typeof result.content === "string" ? result.content : detail,
      outputRef: existingRef
    };
  }
  const ref = await writeTaskOutput({
    sessionId,
    taskId,
    attempt: Date.now(),
    content: detail
  });
  return {
    detail,
    content: truncateSlashOutput(detail, SLASH_OUTPUT_PREVIEW_BYTES, ref.path, ref.bytes, ref.lines),
    outputRef: ref.path
  };
}

function truncateSlashOutput(value: string, maxBytes: number, path: string, totalBytes: number, totalLines: number): string {
  const buffer = Buffer.from(value, "utf8");
  if (buffer.length <= maxBytes) {
    return value;
  }
  const headBytes = Math.max(1000, Math.floor(maxBytes * 0.7));
  const tailBytes = Math.max(1000, maxBytes - headBytes);
  const head = buffer.subarray(0, headBytes).toString("utf8").replace(/\uFFFD$/u, "");
  const tail = buffer.subarray(Math.max(headBytes, buffer.length - tailBytes)).toString("utf8").replace(/^\uFFFD/u, "");
  return [
    head.trimEnd(),
    "",
    `[... ${totalBytes - Buffer.byteLength(head, "utf8") - Buffer.byteLength(tail, "utf8")} bytes omitted from ${totalLines} lines. Full output: ${path}]`,
    "",
    tail.trimStart()
  ].join("\n");
}

export function detailPreview(detail: string | undefined): string | undefined {
  return commandOutputPreview(detail, MESSAGE_OUTPUT_PREVIEW_LINES, MESSAGE_OUTPUT_PREVIEW_CHARS);
}

export function createOnboardState(enabled: boolean): OnboardState {
  const settings = loadSwarmSettings();
  const provider = settings.models.defaultProvider;
  return {
    enabled,
    custom: false,
    field: "provider",
    values: {
      provider,
      apiKey: "",
      planner: settings.models.planner,
      worker: settings.models.worker,
      aggregator: settings.models.aggregator,
      customName: "",
      customBaseURL: "",
      customModel: ""
    }
  };
}

export function isCustomProviderInput(provider: string): boolean {
  return provider.startsWith("custom:") || provider.startsWith("custom-openai:") || provider.startsWith("custom-claude:");
}

export function parseCustomProviderInput(provider: string): {
  id: string;
  protocol: "openai-chat-completions" | "anthropic-messages";
} {
  if (provider.startsWith("custom-claude:")) {
    return { id: provider.slice("custom-claude:".length).trim(), protocol: "anthropic-messages" };
  }
  if (provider.startsWith("custom-openai:")) {
    return { id: provider.slice("custom-openai:".length).trim(), protocol: "openai-chat-completions" };
  }
  return { id: provider.slice("custom:".length).trim(), protocol: "openai-chat-completions" };
}

/** A workspace path as the header shows it, with the home directory as `~`. */
export function displayWorkspace(path: string): string {
  const home = process.env.HOME;
  return home && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path;
}

export function approvalSessionRuleKey(request: ToolApprovalRequest, runtime?: SwarmRuntime): string {
  const scope = request.session_id
    ? runtime?.sessionFamilyRootSessionId(request.session_id) ?? request.session_id
    : "sessionless";
  return `${scope}\0${request.action}\0${request.target}`;
}

export function renderConversationMessageDetail(index: number, message: ConversationMessage): string {
  return [
    `Message ${index}`,
    `role=${message.role}`,
    message.kind ? `kind=${message.kind}` : undefined,
    message.status ? `status=${message.status}` : undefined,
    message.title ? `title=${message.title}` : undefined,
    "",
    "Brief",
    message.brief || "(empty)",
    message.preview ? ["", "Preview", message.preview].join("\n") : undefined,
    message.detail ? ["", "Detail", message.detail].join("\n") : undefined
  ].filter((line): line is string => typeof line === "string").join("\n");
}

/** Ctrl+R while busy: the running workers, at most five, and how many more. */
export function workerListLines(workers: readonly WorkerRecord[]): string[] {
  const shown = workers.slice(0, 5).map((worker) => `○ ${workerDisplayLabel(worker)}  ${firstLine(worker.objective, 100)}`);
  return workers.length > shown.length ? [...shown, `+${workers.length - shown.length} more`] : shown;
}

export function formatConversationActivityLine(activity: LoopActivityState): string {
  const message = firstLine(activity.message, 120);
  const agent = activityAgentLabel(activity);
  const withAgent = (value: string): string => agent ? `${agent}: ${value}` : value;
  if (activity.phase === "thinking") {
    return withAgent(message || "Thinking");
  }
  if (activity.phase === "running_tool" || activity.phase === "running_tools") {
    return withAgent(activity.tool ? `${activity.tool}: ${message}` : message || "Running tools");
  }
  if (activity.phase === "waiting_approval") {
    return withAgent(message || "Waiting for approval");
  }
  if (activity.phase === "turn_complete") {
    return withAgent(message || "Working");
  }
  if (activity.phase === "completed") {
    return withAgent(message || "Completed");
  }
  if (activity.phase === "failed") {
    return withAgent(message || "Failed");
  }
  if (activity.phase === "stopped") {
    return withAgent(message || "Stopped");
  }
  return withAgent(message || "Working");
}

function activityAgentLabel(activity: LoopActivityState): string | undefined {
  const agent = activity.agent;
  return agent ? runtimeAgentLabel(agent) : undefined;
}

export function runtimeAgentLabel(agent: NonNullable<LoopActivityState["agent"]>): string {
  const name = agent.display_name?.trim() || agent.agent_id || agent.worker_id || agent.agent_spec_id || agent.capability || agent.role || "agent";
  const role = agent.role_title?.trim();
  return role ? `${name} / ${role}` : name;
}

export function normalizeActionLogControlCharacter(character: string | undefined): string {
  if (!character) {
    return "";
  }
  if (character === "\x03") {
    return "c";
  }
  if (character === "\x0f") {
    return "o";
  }
  if (character === "\x02") {
    return "b";
  }
  if (character === "\x06") {
    return "f";
  }
  return character.toLowerCase();
}

export function tuiKeyEventForInput(
  character: string | undefined,
  key: { ctrl?: boolean; return?: boolean; escape?: boolean }
): Extract<RuntimeEvent, { type: "tui_focus" }>["key_event"] {
  const normalized = normalizeActionLogControlCharacter(character);
  if (key.return) {
    return "return";
  }
  if (key.escape) {
    return "escape";
  }
  if (key.ctrl && normalized === "o") {
    return "ctrl+o";
  }
  if (!key.ctrl && normalized === "o") {
    return "o";
  }
  if (!key.ctrl && normalized === "q") {
    return "q";
  }
  return "other";
}

/**
 * The header's right side: only modes that are not the default, such as a run mode picked with /mode, a permission
 * mode that skips approvals, or a read-only sandbox.
 */
export function headerModeSpans(input: { runMode: string; permissionMode: string; sandboxMode: string }): SemanticTextSpan[] {
  const spans: SemanticTextSpan[] = [];
  const add = (text: string, color: TuiColorRef): void => {
    spans.push(...(spans.length ? [{ text: "  " }] : []), { text, color });
  };
  if (input.runMode !== "auto") {
    add(routeBadge(input.runMode).toLowerCase(), "brand.focus");
  }
  if (input.permissionMode !== "ask") {
    const tone = policyTone(input.permissionMode);
    add(policyBadge(input.permissionMode).toLowerCase(), tone === "danger" ? "status.danger" : tone === "warning" ? "status.warning" : "status.pending");
  }
  if (input.sandboxMode !== "workspace-write") {
    add(input.sandboxMode, input.sandboxMode === "read-only" ? "status.pending" : "status.warning");
  }
  return spans;
}

export function sessionSourceKind(sourceJson: string | null | undefined): string | undefined {
  if (!sourceJson) {
    return undefined;
  }
  try {
    const source = JSON.parse(sourceJson) as { source?: unknown };
    return typeof source.source === "string" ? source.source : undefined;
  } catch {
    return undefined;
  }
}

export function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

export function routeStateFromControllerEvent(event: ControllerEvent): RouteState | undefined {
  const route = event.details?.route;
  if (typeof route !== "object" || route === null) {
    return {
      mode: canonicalRouteMode(event.action.replace(/^run_/, "")),
      reason: event.reason
    };
  }
  const value = route as Record<string, unknown>;
  const mode = canonicalRouteMode(typeof value.mode === "string" ? value.mode : event.action.replace(/^run_/, ""));
  return {
    mode,
    confidence: typeof value.confidence === "number" && Number.isFinite(value.confidence) ? value.confidence : undefined,
    reason: typeof value.reason === "string" && value.reason.trim() ? value.reason : event.reason,
    requiresWorkspace: typeof value.requires_workspace === "boolean" ? value.requires_workspace : undefined,
    needsParallelism: typeof value.needs_parallelism === "boolean" ? value.needs_parallelism : undefined,
    fallbackMode: typeof value.fallback_mode === "string" ? value.fallback_mode : undefined
  };
}

export function formatRouteState(route: RouteState): string {
  return [
    `${routeDisplayLabel(route.mode)}${typeof route.confidence === "number" ? `/${Math.round(route.confidence * 100)}%` : ""}`,
    route.requiresWorkspace === undefined ? undefined : `workspace=${route.requiresWorkspace}`,
    route.needsParallelism === undefined ? undefined : `parallel=${route.needsParallelism}`,
    route.fallbackMode ? `fallback=${route.fallbackMode}` : undefined,
    `reason=${route.reason}`
  ].filter(Boolean).join(" ");
}

function canonicalRouteMode(mode: string): string {
  if (mode === "coding" || mode === "fast") {
    return "coding_loop";
  }
  if (mode === "swarm") {
    return "full_swarm";
  }
  return mode;
}

function routeDisplayLabel(mode: string): string {
  return ROUTE_LABELS[mode] ?? mode;
}

export function safeWorkSnapshot(runtime: SwarmRuntime, sessionId: string): ReturnType<SwarmRuntime["getWorkSnapshot"]> | undefined {
  try {
    return runtime.getWorkSnapshot(sessionId);
  } catch {
    return undefined;
  }
}

export function safeWorkspaceWorkBoard(runtime: SwarmRuntime, limit: number): ReturnType<typeof buildWorkspaceWorkBoard> | undefined {
  try {
    return buildWorkspaceWorkBoard(runtime, { limit });
  } catch {
    return undefined;
  }
}

export function buildTuiSwarmSurface(runtime: SwarmRuntime, limit = 30): SwarmSurfaceProjection {
  return buildSwarmSurfaceProjection({
    runtime,
    workBoard: safeWorkspaceWorkBoard(runtime, Math.min(limit, 12)),
    limit
  });
}

export function safeSwarmSurface(runtime: SwarmRuntime, limit = 12): SwarmSurfaceProjection | undefined {
  try {
    return buildTuiSwarmSurface(runtime, limit);
  } catch {
    return undefined;
  }
}

export function leaseRowsForTarget(runtime: SwarmRuntime, target: string): WorkspaceLease[] {
  const byId = runtime.workspaceLeaseStore.get(target);
  if (byId) {
    return [byId];
  }
  return runtime.workspaceLeaseStore.listBySession(target, 20);
}

export function buildResumePrompt(runtime: SwarmRuntime, sessionId: string, instruction: string): string {
  return runtime.buildResumePrompt(sessionId, instruction);
}

export function parseResumeTarget(
  runtime: SwarmRuntime,
  lastSessionId: string | undefined,
  parsed: ReturnType<typeof parseSlashCommandLine>,
  args: string[],
  command: "resume" | "continue"
): { sessionId?: string; instruction: string } {
  const latestSessionId = lastSessionId ?? runtime.listRecentSessionsForWorkspace(1)[0]?.session_id;
  if (command === "continue") {
    return {
      sessionId: latestSessionId,
      instruction: parsed ? parsed.rawArgs : args.join(" ").trim()
    };
  }
  const first = args[0];
  const firstIsExistingSession = first ? Boolean(runtime.sessionStore.get(first)) : false;
  if (firstIsExistingSession) {
    return {
      sessionId: first,
      instruction: parsed ? rawSlashArgsAfter(parsed, 1) : args.slice(1).join(" ").trim()
    };
  }
  return {
    sessionId: latestSessionId,
    instruction: parsed ? parsed.rawArgs : args.join(" ").trim()
  };
}

export function parseSymphonyTickArgs(args: string[]): {
  workflowPath?: string;
  createWorkspace?: boolean;
  maxRunnerTurns?: number;
  maxRunnerToolCalls?: number;
} {
  const workflowPath = args.find((arg, index) => !arg.startsWith("--") && !isOptionValue(args, index));
  return {
    workflowPath,
    createWorkspace: !args.includes("--no-create"),
    maxRunnerTurns: parsePositiveSlashInteger(args, "--max-turns"),
    maxRunnerToolCalls: parsePositiveSlashInteger(args, "--max-tool-calls")
  };
}

export function parseSymphonyDaemonStartArgs(args: string[]): {
  workflowPath?: string;
  createWorkspace?: boolean;
  execute?: boolean;
  maxRunnerTurns?: number;
  maxRunnerToolCalls?: number;
  maxTicks?: number;
} {
  const workflowPath = args.find((arg, index) => !arg.startsWith("--") && !isOptionValue(args, index));
  return {
    workflowPath,
    createWorkspace: !args.includes("--no-create"),
    execute: args.includes("--execute") || args.includes("--run"),
    maxRunnerTurns: parsePositiveSlashInteger(args, "--max-turns"),
    maxRunnerToolCalls: parsePositiveSlashInteger(args, "--max-tool-calls"),
    maxTicks: parsePositiveSlashInteger(args, "--max-ticks")
  };
}

export function parseSymphonyDaemonStopArgs(args: string[]): {
  daemonId?: string;
  reason?: string;
  cancelRunning?: boolean;
} {
  const target = args.find((arg, index) => !arg.startsWith("--") && !isOptionValue(args, index));
  return {
    daemonId: target && target !== "all" ? target : undefined,
    reason: slashOptionValue(args, "--reason") ?? "tui_stop",
    cancelRunning: args.includes("--cancel-running")
  };
}

function parsePositiveSlashInteger(args: string[], flag: string): number | undefined {
  const value = slashOptionValue(args, flag);
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${flag} must be a positive integer.`);
  }
  return Math.floor(parsed);
}

function slashOptionValue(args: string[], flag: string): string | undefined {
  const prefixed = args.find((arg) => arg.startsWith(`${flag}=`));
  if (prefixed) {
    return prefixed.slice(flag.length + 1);
  }
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

export function isOptionValue(args: string[], index: number): boolean {
  const previous = args[index - 1];
  return previous === "--max-turns"
    || previous === "--max-tool-calls"
    || previous === "--max-ticks"
    || previous === "--reason";
}

export function currentModelBrief(settings: ReturnType<typeof loadSwarmSettings>): string {
  const planner = settings.models.planner || "not set";
  const worker = settings.models.worker || "not set";
  const aggregator = settings.models.aggregator || "not set";
  return `planner=${planner} worker=${worker} aggregator=${aggregator}`;
}

export function customSlashCommandCandidates(commands: CustomCommandRecord[]): SlashCommandSpec[] {
  return commands
    .filter((command) => !command.shadowedBy && command.trust !== "disabled" && command.trust !== "untrusted")
    .map((command): SlashCommandSpec => ({
      name: command.name,
      group: "Config",
      usage: `/${command.name}${command.argumentHint ? ` ${command.argumentHint}` : ""}`,
      description: command.description,
      completionPriority: 120
    }));
}

export function pluginSlashCommandCandidates(plugins: PluginRecord[]): SlashCommandSpec[] {
  return listTrustedPluginSlashCommands(plugins)
    .map(({ contribution }): SlashCommandSpec => ({
      name: contribution.id,
      group: "Config",
      usage: stringMetadata(contribution.metadata.usage) || `/${contribution.id}`,
      description: contribution.description,
      completionPriority: 130
    }));
}

export function listTrustedPluginSlashCommands(plugins: PluginRecord[]): PluginSlashCommandRecord[] {
  return plugins
    .filter((plugin) => plugin.trust === "trusted")
    .flatMap((plugin) =>
      plugin.contributions
        .filter((contribution): contribution is PluginContributionRecord => contribution.kind === "slash_command")
        .map((contribution) => ({ plugin, contribution }))
    )
    .sort((left, right) => left.plugin.id.localeCompare(right.plugin.id) || left.contribution.id.localeCompare(right.contribution.id));
}

export function defaultSkillSettingsSnapshot(): ReturnType<typeof skillSettingsSnapshot> {
  return {
    enabled: true,
    load_project_skills: "trustedWorkspaces",
    configured_roots: [],
    max_skills: 100
  };
}

export function defaultMcpSettingsSnapshot(servers: McpServerRecord[]): ReturnType<typeof mcpSettingsSnapshot> {
  return {
    enabled: servers.length > 0,
    expose_gateway_server: false,
    configured_servers: servers.length,
    runtime_config: "unknown"
  };
}

export function hasAdvancedSurfaceFlag(args: string[]): boolean {
  return args.some((arg) => ADVANCED_SURFACE_FLAGS.has(arg.toLowerCase()));
}

export function stripAdvancedSurfaceFlags(args: string[]): string[] {
  return args.filter((arg) => !ADVANCED_SURFACE_FLAGS.has(arg.toLowerCase()));
}

export function hasCapabilityCommandFilter(filter: { kind?: string; providerId?: string; query?: string }): boolean {
  return Boolean(filter.kind || filter.providerId || filter.query);
}

export function stringMetadata(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function findPluginSlashCommand(plugins: PluginRecord[], command: string): { plugin: PluginRecord; contribution: PluginRecord["contributions"][number] } | undefined {
  const normalized = command.trim().toLowerCase();
  for (const plugin of plugins) {
    if (plugin.trust !== "trusted") {
      continue;
    }
    const contribution = plugin.contributions.find((item) => item.kind === "slash_command" && item.id === normalized);
    if (contribution) {
      return { plugin, contribution };
    }
  }
  return undefined;
}

export function parseBlackboardQuery(tokens: string[]): { type?: BlackboardEntry["type"]; tag?: string; keyPrefix?: string; taskId?: string; agentId?: string } {
  const query: { type?: BlackboardEntry["type"]; tag?: string; keyPrefix?: string; taskId?: string; agentId?: string } = {};
  for (const token of tokens) {
    if (token.startsWith("tag:")) {
      query.tag = token.slice("tag:".length);
    } else if (token.startsWith("key:")) {
      query.keyPrefix = token.slice("key:".length);
    } else if (token.startsWith("task:")) {
      query.taskId = token.slice("task:".length);
    } else if (token.startsWith("agent:")) {
      query.agentId = token.slice("agent:".length);
    } else if (token.startsWith("type:")) {
      const type = token.slice("type:".length);
      if (isBlackboardType(type)) {
        query.type = type;
      }
    } else if (token.trim()) {
      query.keyPrefix = token.trim();
    }
  }
  return query;
}

export function parseCapabilityCommandFilter(tokens: string[]): { kind?: string; providerId?: string; query?: string } {
  const filter: { kind?: string; providerId?: string; query?: string } = {};
  const query: string[] = [];
  const knownKinds = new Set(["local_tool", "lsp_tool", "mcp_tool", "mcp_resource", "mcp_prompt", "skill", "slash_command", "agent_spec", "plugin"]);
  for (const token of tokens) {
    if (token.startsWith("kind:")) {
      filter.kind = token.slice("kind:".length);
    } else if (token.startsWith("provider:")) {
      filter.providerId = token.slice("provider:".length);
    } else if (knownKinds.has(token)) {
      filter.kind = token;
    } else if (token.trim()) {
      query.push(token);
    }
  }
  if (query.length > 0) {
    filter.query = query.join(" ");
  }
  return filter;
}

export function parseProtocolTimelineFilter(tokens: string[]): ProtocolTimelineFilter {
  const filter: ProtocolTimelineFilter = {};
  const text: string[] = [];
  for (const token of tokens) {
    const separator = token.indexOf(":");
    if (separator < 0) {
      if (token.trim()) text.push(token.trim());
      continue;
    }
    const key = token.slice(0, separator).toLowerCase();
    const value = token.slice(separator + 1).trim();
    if (!value) {
      continue;
    }
    if (key === "actor" || key === "actor_id") {
      filter.actorId = value;
    } else if (key === "task" || key === "task_id") {
      filter.taskId = value;
    } else if (key === "corr" || key === "correlation" || key === "correlation_id") {
      filter.correlationId = value;
    } else if (key === "category" || key === "kind") {
      if (isProtocolTimelineCategory(value)) {
        filter.category = value;
      } else {
        text.push(token);
      }
    } else if (key === "text" || key === "q") {
      text.push(value);
    } else if (key === "limit") {
      const limit = Number(value);
      if (Number.isFinite(limit) && limit > 0) {
        filter.limit = Math.floor(limit);
      }
    } else {
      text.push(token);
    }
  }
  if (text.length) {
    filter.text = text.join(" ");
  }
  return filter;
}

function isProtocolTimelineCategory(value: string): value is ProtocolTimelineCategory {
  return value === "envelope" ||
    value === "ownership" ||
    value === "blackboard" ||
    value === "capability" ||
    value === "cache";
}

export function formatProtocolTimelineFilter(filter: ProtocolTimelineFilter): string {
  return [
    filter.actorId ? `actor=${filter.actorId}` : undefined,
    filter.taskId ? `task=${filter.taskId}` : undefined,
    filter.correlationId ? `correlation=${filter.correlationId}` : undefined,
    filter.category ? `category=${filter.category}` : undefined,
    filter.text ? `text=${filter.text}` : undefined,
    filter.limit ? `limit=${filter.limit}` : undefined
  ].filter(Boolean).join(" ");
}

export function parseSwarmWorkbenchSelection(args: string[]): { mode: SwarmSurfaceMode; actorId?: string } {
  const [rawMode, rawActor] = args;
  const mode = rawMode?.trim().toLowerCase();
  if (!mode || mode === "summary" || mode === "topology" || mode === "overview") {
    return { mode: "summary" };
  }
  if (mode === "ownership" || mode === "owners" || mode === "leases") {
    return { mode: "ownership" };
  }
  if (mode === "mailbox" || mode === "inbox" || mode === "outbox") {
    if (!rawActor?.trim()) {
      throw new Error("Usage: /swarm mailbox <actor_id>");
    }
    return { mode: "mailbox", actorId: rawActor.trim() };
  }
  if (mode === "agent" || mode === "actor" || mode === "participant") {
    if (!rawActor?.trim()) {
      throw new Error("Usage: /swarm agent <actor_id>");
    }
    return { mode: "agent", actorId: rawActor.trim() };
  }
  throw new Error("Usage: /swarm [summary|ownership|mailbox <actor_id>|agent <actor_id>]");
}

export function parseKeyValueArgs(tokens: string[]): Record<string, string> {
  return Object.fromEntries(tokens
    .map((token) => {
      const index = token.indexOf("=");
      return index > 0 ? [token.slice(0, index), token.slice(index + 1)] as const : undefined;
    })
    .filter((entry): entry is readonly [string, string] => entry !== undefined));
}

function isBlackboardType(value: string): value is BlackboardEntry["type"] {
  return ["plan", "observation", "evidence", "result", "critique", "decision", "artifact"].includes(value);
}

export function parseWebCommandArgs(tokens: string[]): { query: string; allowed_domains?: string[]; blocked_domains?: string[] } {
  const query: string[] = [];
  const allowed: string[] = [];
  const blocked: string[] = [];
  for (const token of tokens) {
    if (token.startsWith("allow:")) {
      allowed.push(token.slice("allow:".length));
    } else if (token.startsWith("allowed:")) {
      allowed.push(token.slice("allowed:".length));
    } else if (token.startsWith("site:")) {
      allowed.push(token.slice("site:".length));
    } else if (token.startsWith("block:")) {
      blocked.push(token.slice("block:".length));
    } else if (token.startsWith("blocked:")) {
      blocked.push(token.slice("blocked:".length));
    } else {
      query.push(token);
    }
  }
  return {
    query: query.join(" ").trim(),
    allowed_domains: allowed.filter(Boolean),
    blocked_domains: blocked.filter(Boolean)
  };
}

export function slashRawRemainderOrSingleQuotedArg(
  parsed: ReturnType<typeof parseSlashCommandLine>,
  args: string[],
  consumedArgs: number
): string {
  if (!parsed) {
    return args.slice(consumedArgs).join(" ").trim();
  }
  const raw = rawSlashArgsAfter(parsed, consumedArgs);
  const remainingArgs = args.slice(consumedArgs);
  if (remainingArgs.length === 1 && isSingleQuotedToken(raw)) {
    return remainingArgs[0];
  }
  return raw;
}

function isSingleQuotedToken(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length < 2) {
    return false;
  }
  const quote = trimmed[0];
  if (quote !== "\"" && quote !== "'") {
    return false;
  }
  if (trimmed[trimmed.length - 1] !== quote) {
    return false;
  }
  let escaped = false;
  for (let index = 1; index < trimmed.length - 1; index += 1) {
    const character = trimmed[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (character === quote) {
      return false;
    }
  }
  return true;
}

export function slashToolFailureResult(action: string, error: unknown): ToolResult {
  const message = error instanceof Error ? error.message : String(error);
  const errorCode = slashToolErrorCode(error, message);
  const sandbox = sandboxDecisionFromError(error);
  const summary = sandbox ? sandboxFailureSummary(sandbox) : message;
  const recoverySuggestion = sandbox ? sandboxRecoverySuggestion(sandbox) : slashToolRecoverySuggestion(action, errorCode, message);
  return {
    action: action as ToolResult["action"],
    status: "failed",
    summary,
    content: formatToolFailureContent(action, summary, errorCode, recoverySuggestion, sandbox),
    errors: [message],
    errorCode,
    retryable: errorCode !== "INVALID_INPUT" && errorCode !== "PERMISSION_DENIED",
    recoverable: true,
    recoverySuggestion,
    metadata: { action, error: message, ...(sandbox ? { sandbox } : {}) }
  };
}

function slashToolErrorCode(error: unknown, message: string): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = String((error as { code?: unknown }).code ?? "");
    if (code === "ENOENT") return "FS_NOT_FOUND";
    if (code === "EACCES" || code === "EPERM") return "PERMISSION_DENIED";
    if (code === "ENOTDIR" || code === "EISDIR") return "INVALID_INPUT";
  }
  if (/permission|denied|approval/i.test(message)) return "PERMISSION_DENIED";
  if (/requires|invalid|unsupported/i.test(message)) return "INVALID_INPUT";
  if (/not found|ENOENT/i.test(message)) return "FS_NOT_FOUND";
  return "TOOL_FAILED";
}

function slashToolRecoverySuggestion(action: string, errorCode: string, message: string): string {
  if (errorCode === "PERMISSION_DENIED") {
    return "Inspect the approval or permission mode, then retry with a narrower command or explicitly allow it.";
  }
  if (errorCode === "FS_NOT_FOUND") {
    return "Use /glob, /grep, /read, or /shell pwd to confirm the path or command, then retry with the resolved value.";
  }
  if (errorCode === "INVALID_INPUT") {
    return "Fix the slash command arguments and retry; use /help for the command shape.";
  }
  if (/timeout/i.test(message)) {
    return "Retry with a narrower command or a longer timeout argument where supported.";
  }
  if (action === "file.edit") {
    return "Re-read the target region and retry with a unique oldText or precise insert line.";
  }
  return "Inspect the error, adjust the command or inputs, and retry from the current workspace state.";
}

export function parseLineRange(value: string | undefined): { startLine?: number; endLine?: number } {
  if (!value) {
    return {};
  }
  const [start, end] = value.split(":");
  const startLine = start ? Number(start) : undefined;
  const endLine = end ? Number(end) : undefined;
  return {
    startLine: Number.isFinite(startLine) ? startLine : undefined,
    endLine: Number.isFinite(endLine) ? endLine : undefined
  };
}

export function isPermissionMode(value: string): value is PermissionMode {
  return value === "ask" || value === "auto-edit" || value === "full-auto" || value === "yolo";
}

export function normalizeRunMode(value: string): RunMode {
  if (value === "auto") {
    return "auto";
  }
  if (value === "fast" || value === "coding" || value === "coding_loop") {
    return "coding_loop";
  }
  if (value === "swarm" || value === "full" || value === "full_swarm") {
    return "full_swarm";
  }
  if (value === "chat") {
    return "chat";
  }
  throw new Error("Usage: /mode auto|fast|swarm|chat");
}

export function roleColor(role: ChatMessage["role"]): TuiResolvedColor {
  if (role === "assistant") {
    return visualTokenColor("text.primary");
  }
  if (role === "system") {
    return visualTokenColor("text.muted");
  }
  return visualTokenColor("role.user");
}

export function fieldLabel(field: OnboardField): string {
  return {
    provider: "Provider id",
    apiKey: "Plaintext API key",
    planner: "Planner model",
    worker: "Worker model",
    aggregator: "Aggregator model",
    customName: "Custom endpoint name",
    customBaseURL: "Custom base URL",
    customModel: "Custom model"
  }[field];
}

export function maskField(field: OnboardField, value: string): string {
  if (field === "apiKey" && value) {
    return "*".repeat(Math.min(12, value.length));
  }
  return value;
}

export function mergeWorkerRecords(live: Map<string, WorkerRecord>, persisted: WorkerRecord[], limit: number): WorkerRecord[] {
  const records = [...live.values(), ...persisted].reduce((next, worker) => {
    const existing = next.get(worker.worker_id);
    if (!existing || existing.updated_at < worker.updated_at) {
      next.set(worker.worker_id, worker);
    }
    return next;
  }, new Map<string, WorkerRecord>());
  return Array.from(records.values())
    .sort((left, right) => right.updated_at.localeCompare(left.updated_at))
    .slice(0, limit);
}

export function shouldOfferAiDetail(detail: string): boolean {
  const lineCount = detail.split(/\r?\n/).length;
  const bytes = Buffer.byteLength(detail, "utf8");
  return lineCount > 18 || bytes > 2_200;
}

export function stripCommandDetailHint(value: string): string {
  return value
    .replace(/\s*Ctrl\+O[^.]*\.?/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function mutedColor(): TuiResolvedColor {
  return visualTokenColor("text.muted");
}

export function pendingColor(): TuiResolvedColor {
  return visualTokenColor("status.pending");
}

export function successColor(): TuiResolvedColor {
  return visualTokenColor("status.success");
}

export function dangerColor(): TuiResolvedColor {
  return visualTokenColor("status.danger");
}

export function shortId(value: string): string {
  return value.length > 10 ? value.slice(0, 10) : value;
}

export function shortPath(value: string): string {
  const normalized = value.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  return parts.length > 3 ? `.../${parts.slice(-3).join("/")}` : normalized;
}

export function firstLine(value: string, maxLength: number): string {
  const line = value.split(/\r?\n/).find((item) => item.trim())?.trim() ?? "";
  return line.length > maxLength ? `${line.slice(0, Math.max(0, maxLength - 1))}…` : line;
}

export function statusIcon(status: string): string {
  return statusBadge(status);
}
