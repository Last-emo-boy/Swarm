import type { PermissionMode } from "@swarm/config";
import type { BlackboardEntry } from "@swarm/protocol";
import type { ProtocolTimelineCategory, ProtocolTimelineFilter, RunMode, SwarmRuntime } from "@swarm/runtime";
import { parseSlashCommandLine, rawSlashArgsAfter } from "@swarm/tooling/extensions";
import type { SwarmSurfaceMode } from "../swarm-surface.js";
import { ADVANCED_SURFACE_FLAGS } from "./types.js";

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
