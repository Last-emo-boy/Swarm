import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { HarnessKindId } from "./kinds.js";

export const exec = promisify(execFile);

export const CHECK_TIMEOUT_MS = 30_000;

/** How long a stopped turn's process may take to exit before it is killed. */
export const STOP_GRACE_MS = 10_000;

export const TAIL_CHARS = 4000;

/** A string as TOML, for `codex -c key=value`: JSON's escapes are TOML's, and TOML also escapes DEL. */
export const tomlString = (text: string): string => JSON.stringify(text).replace(/\u007f/g, "\\u007f");

export const kimiHome = (env: NodeJS.ProcessEnv): string => env.KIMI_CODE_HOME || join(homedir(), ".kimi-code");

/** Kimi Code's tools for a read-only session: reading, searching and the web, without edits, commands or subagents. */
export const KIMI_READ_ONLY_TOOLS = ["Read", "Grep", "Glob", "ReadMediaFile", "TodoList", "WebSearch", "FetchURL"];

export const GIT_READ_COMMANDS = Object.fromEntries(["status", "diff", "log", "show"].flatMap((command) => [[`git ${command}`, "allow"], [`git ${command} *`, "allow"]]));

/**
 * Swarm's permission modes for a turn, which each kind maps to its own sandbox, approval and tool flags: a ticket's worker
 * runs full-auto or yolo, and a delegated subagent whose agent spec only reads runs read-only.
 */
export type HarnessPermission = "full-auto" | "yolo" | "read-only";

/** Swarm's ticket tools as a stdio MCP server: the program, its arguments and the variables it needs. */
export interface ToolsServer { command: string; args: string[]; env: Record<string, string> }

/** One turn as a kind turns it into arguments; the prompt goes on standard input unless the kind takes it as an argument. */
export interface TurnRequest {
  /** The ticket's directory or the delegating session's workspace, where the harness works. */
  directory: string;
  /** Swarm's instructions: a ticket's worker instructions, or a delegated subagent's role and output contract. */
  instructions: string;
  /** The harness session to resume; a new session starts without one. */
  session?: string;
  /** Swarm's ticket tools, for a ticket's worker; a delegated subagent runs without them. */
  tools?: ToolsServer;
  permission: HarnessPermission;
  /** Commands the worker may not run. */
  blockedCommands: readonly string[];
  /** Names of the variables the harness runs with, which the ticket tools' server inherits as it would under Swarm. */
  variables: readonly string[];
  model?: string;
  /** The profile's own arguments, such as a Codex configuration profile. */
  extra: readonly string[];
  /** The turn's prompt, for a kind that takes it as an argument. */
  prompt?: string;
  /** A private directory, outside the work directory, for the files only this turn reads; removed when the turn ends. */
  scratch?: string;
  /** The profile's own variables and key values, for a kind whose user settings would otherwise override them. */
  own?: Readonly<Record<string, string>>;
}

/** What a kind wrote for a turn besides its arguments: variables to set for it, and how to put things back afterwards. */
export interface Prepared { env?: Record<string, string>; undo?(): void }

/** What a kind reads once a turn's process exited, to fill in what its events did not say. */
export interface SettleContext { command: string; env: NodeJS.ProcessEnv; directory: string; started: number }

/** Tokens one turn used, as the harness reports them, with its own estimate of the cost when it gives one. */
export interface HarnessUsage {
  /** Input tokens as the harness's API counts them: without cached tokens for Claude, with them for Codex. */
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  cacheCreationInputTokens: number;
  reasoningOutputTokens?: number;
  costUsd?: number;
  /** Summed from the turn's messages because the turn ended before the harness reported its total, which counts more output. */
  partial?: boolean;
}

/** What a turn's events said so far. */
export interface TurnEvents {
  session?: string;
  /** The harness's last message: its final words when the turn completed. */
  text: string;
  model?: string;
  usage?: HarnessUsage;
  /** The harness said the turn completed. */
  done: boolean;
  /** Why the turn failed, or the last error the harness reported. */
  error?: string;
  /** Model messages and tool calls, against the turn's budget. */
  steps: number;
  toolCalls: number;
  /** How the ticket tools' server is, when the harness says it did not connect. */
  toolsDown?: string;
  /** The last model message's id: a message comes in several events, and counts as one step. */
  message?: string;
  /** Each model message's usage by id, as its latest event gave it, for a turn stopped before the harness reports its total. */
  messages?: Record<string, HarnessUsage>;
  /** The API protocol of the model the turn used, when the harness names its provider, as OpenCode does. */
  protocol?: UsageProtocol;
}

export type Event = Record<string, unknown>;

/** API protocols as Swarm's provider usage records name them. */
export type UsageProtocol = "anthropic-messages" | "openai-responses" | "openai-chat-completions";

export interface HarnessKind {
  /** The harness's name for people, such as "Claude Code". */
  label: string;
  /** Its program name on PATH. */
  program: string;
  /** The API protocol its usage counts follow, unless a turn's events name another. */
  protocol: UsageProtocol;
  /** Its input token counts include the cached tokens, as Codex's do; the others count cached tokens apart. */
  cachedInInput?: boolean;
  /** How it names one of the ticket tools' server's tools to the model, such as `mcp__ticket__report`. */
  tool(name: string): string;
  /** It takes the prompt as an argument (TurnRequest.prompt) instead of on standard input. */
  promptArgument?: boolean;
  args(request: TurnRequest): string[];
  /** Writes what a turn reads besides its arguments, in its scratch directory or where the harness looks for it. */
  prepare?(request: TurnRequest, env: NodeJS.ProcessEnv): Prepared;
  /** Reads one JSON event of a turn into what the turn said. */
  read(event: Event, turn: TurnEvents): void;
  /** The arguments of its sign-in status command, how to read the answer, and the arguments that sign in. */
  signedIn: { args: string[]; check(code: number, stdout: string, env: NodeJS.ProcessEnv): boolean; login: string };
  /** Variables it must not inherit: those an enclosing session of the same harness sets for its own tools. */
  unset: readonly string[];
  /** Whether a resumed turn failed because the harness no longer has the session. */
  lost(output: string): boolean;
  /** Why a turn failed, from what it wrote to standard error, where its events give only a generic error. */
  detail?(stderr: string): string | undefined;
  /** What a read-only turn enforces on this harness and what it does not; a kind without it cannot run one. */
  readOnly?: string;
  /** Its arguments that set permissions, a sandbox or tools: Swarm cannot keep a profile that passes one read-only. */
  permissionFlags: readonly string[];
  /** Fills in what its events do not say, once the turn's process exited. */
  settle?(turn: TurnEvents, context: SettleContext): void | Promise<void>;
}

export const str = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;

export const num = (value: unknown): number => typeof value === "number" && Number.isFinite(value) ? value : 0;

export const obj = (value: unknown): Event => value && typeof value === "object" && !Array.isArray(value) ? value as Event : {};

export const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

export const toml = (value: string | number | boolean | readonly string[]): string =>
  typeof value === "string" ? tomlString(value) : Array.isArray(value) ? `[${value.map(tomlString).join(",")}]` : String(value);

export const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Claude's usage counts: input without the cached tokens, which are counted apart. */
export const claudeUsage = (usage: Event): HarnessUsage => ({
  inputTokens: num(usage.input_tokens), outputTokens: num(usage.output_tokens),
  cachedInputTokens: num(usage.cache_read_input_tokens), cacheCreationInputTokens: num(usage.cache_creation_input_tokens),
  reasoningOutputTokens: num(obj(usage.output_tokens_details).thinking_tokens)
});

/**
 * Claude Code's `attribution` setting with every part empty: no Co-Authored-By trailer in commits, no "Generated with"
 * line in pull requests and no session link (2.1.285 marks the older `includeCoAuthoredBy` deprecated). Given with
 * `--settings` it overrides the user's, project and local settings; only a managed policy is above it.
 */
export const NO_ATTRIBUTION = { attribution: { commit: "", pr: "", sessionUrl: false } };

/** The settings file a turn of a profile with its own variables passes, in the turn's scratch directory. */
export const CLAUDE_SETTINGS = "claude-settings.json";

/** Claude Code's built-in tools and permission rules for a read-only turn: reading, searching and git's read-only commands. */
export const CLAUDE_READ_ONLY_TOOLS = ["Read", "Grep", "Glob", "Bash"];

export const CLAUDE_READ_ONLY_RULES = ["Read", "Grep", "Glob",
  ...["status", "diff", "log", "show"].flatMap((command) => [`Bash(git ${command})`, `Bash(git ${command} *)`])];

/** The ticket tools for a harness that names an MCP server's tools as `mcp__<server>__<tool>`. */
export const mcpTool = (name: string): string => `mcp__ticket__${name}`;

/** The agent file a new Kimi Code session starts with, in the turn's scratch directory. */
export const KIMI_AGENT = "kimi-agent.md";

/**
 * Kimi Code's agent file for a new session: Kimi's own system prompt (`${base_prompt}`, which Kimi fills in) followed by
 * Swarm's instructions, and for a read-only session only the reading tools.
 */
export const kimiAgent = (request: TurnRequest): string => [
  "---",
  "name: swarm",
  "description: Swarm's worker for this session",
  ...(request.permission === "read-only" ? [`tools: ${[...KIMI_READ_ONLY_TOOLS, ...(request.tools ? ["mcp__ticket__*"] : [])].join(", ")}`] : []),
  "---",
  "${base_prompt}",
  "",
  request.instructions,
  ""
].join("\n");

/** The agent and instructions file OpenCode turns run with, the latter in the turn's scratch directory. */
export const OPENCODE_AGENT = "swarm";

export const OPENCODE_INSTRUCTIONS = "opencode-instructions.md";

/** OpenCode's permissions for a read-only turn: its reading and searching tools, the web, and git's read-only commands. */
export const OPENCODE_READ_ONLY = {
  "*": "deny", read: "allow", glob: "allow", grep: "allow", list: "allow", lsp: "allow", todoread: "allow", todowrite: "allow",
  webfetch: "allow", websearch: "allow", bash: { "*": "deny", ...GIT_READ_COMMANDS }
};

/** The API protocol of an OpenCode provider, as its id names it. */
export const providerProtocol = (provider: string): UsageProtocol =>
  provider === "anthropic" ? "anthropic-messages" : provider === "openai" ? "openai-responses" : "openai-chat-completions";

export const stripAnsi = (text: string): string => text.replace(/\u001b\[[0-9;]*m/g, "");

/** A harness that cannot run here, with what to do about it. */
export class HarnessSetupError extends Error {}

/** A resumed turn found that the harness no longer has its session, such as after its files were removed. */
export class SessionLost extends Error {}

/** A harness profile as this machine has it, for `swarm harness`: what it runs and whether it can. */
export interface HarnessStatus {
  id: string;
  kind: HarnessKindId;
  label: string;
  /** The command it runs, resolved on PATH when it is installed. */
  command: string;
  model?: string;
  installed: boolean;
  /** Whether someone is signed in, when that was checked. */
  signedIn?: boolean;
  /** The variables its keys come from, and whether each is set: names only. */
  keys: { name: string; from: string; present: boolean }[];
  /** What stops it from running here, with what to do. */
  problem?: string;
}

/** A turn's limits: model messages and tool calls, after which the turn is stopped as one that ran out of budget. */
export interface TurnLimits { steps: number; toolCalls: number }

/** How a turn ended: what its events said, whether it completed, and what it wrote to standard error. */
export interface TurnOutcome extends TurnEvents {
  status: "completed" | "failed";
  /** The turn resumed a session the harness no longer has. */
  lost: boolean;
  durationMs: number;
  stderr: string;
}
