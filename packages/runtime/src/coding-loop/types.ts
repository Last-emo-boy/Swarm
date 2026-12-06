import type { FileLockEvent, LocalToolContext, SwarmToolsContext, ToolAction, ToolResult, WorkspaceChangeMetadata } from "@swarm/protocol";
import { ToolContentReplacementStore } from "@swarm/storage";
import { OpenAIProvider, type PromptBlock } from "@swarm/providers";
import type { SwarmSettings } from "@swarm/config";
import { RuntimeEvents } from "../events.js";
import type { CheckpointSummary } from "../checkpoints.js";
import type { ExecutionResult, ToolApprovalHandler } from "../orchestrator.js";
import { WorkerStateStore } from "@swarm/storage";
import type { AgentInvocationRequest } from "@swarm/tooling/extensions";
import type { CapabilityDescriptor } from "@swarm/protocol";
import type { ContentReplacementState } from "../tool-result-budget.js";
import type { WorkspaceIndex } from "@swarm/tooling/tools";
import type { RecoveryAdvice } from "@swarm/protocol";
import type { SandboxDecision, SandboxWritePolicy } from "@swarm/tooling/tools";
import type { LspRange } from "@swarm/protocol";

export type CodingLoopToolCall = {
  id?: string;
  action?: string;
  inputs?: Record<string, unknown>;
  reason?: string;
};

export type CodingLoopModelResult = {
  status: "continue" | "completed" | "failed";
  message: string;
  summary: string;
  tool_calls: CodingLoopToolCall[];
  files_touched: string[];
  next_actions: string[];
  /** A worker's one concrete question for the user (see the worker protocol line); ignored for the main role. */
  human_action?: string;
};

export type CodingLoopToolResult = {
  id: string;
  action: ToolAction["type"] | string;
  status: "success" | "partial" | "failed";
  summary: string;
  content?: string;
  outputRef?: string;
  data?: unknown;
  errors?: string[];
  errorCode?: string;
  recoverySuggestion?: string;
  recovery?: RecoveryAdvice;
  metadata?: Record<string, unknown>;
  sandbox?: SandboxDecision;
};

export type SemanticEvidencePromptItem = {
  evidence_id: string;
  source: string;
  action: string;
  status: string;
  lsp_status?: string;
  symbol?: string;
  range?: LspRange;
  confidence?: number;
  staleness?: string;
  stale_reason?: string;
  fallback_used?: boolean;
  fallback_reason?: string;
  fallback_tools?: string[];
  next_action?: string;
  summary?: string;
  result_keys?: string[];
  primary_refs?: string[];
  changed_files?: string[];
  tool_result_id: string;
  tool_status: string;
};

export type DeferredToolCatalogSummary = {
  deferred_mcp_tools: number;
  searchable_skills: number;
  providers: Array<{ provider_id: string; count: number }>;
  hint: string;
};

export type ToolSearchMatch = {
  action: string;
  capabilityId: string;
  kind: string;
  name: string;
  title?: string;
  description: string;
  providerId: string;
  permissionName: string;
  searchHint?: string;
  readOnly?: boolean;
  concurrencyClass?: ToolConcurrencyClass;
  loadNextTurn: boolean;
  activationName?: string;
  score?: number;
};

export type ToolConcurrencyClass =
  | "read_parallel"
  | "delegate_parallel"
  | "write_exclusive"
  | "verify_exclusive"
  | "background_process"
  | "network_limited";

export type CodingLoopFinalStatusInput = {
  stopRequested: boolean;
  modelStatus: CodingLoopModelResult["status"];
  toolResults: Array<Pick<CodingLoopToolResult, "status" | "summary">>;
  content: string;
  budgetExhausted?: boolean;
  unresolvedFailure?: boolean;
};

export type ToolFailureRecoveryStateInput = {
  toolResults: Array<{ status: "success" | "partial" | "failed"; summary: string }>;
  finalText?: string;
};

export type CodingLoopFinalStatus = {
  status: ExecutionResult["status"];
  summary: string;
};

export type CodingLoopOutcomeSignals = {
  changed_files: string[];
  intermediate_artifacts: string[];
};

export type CodingLoopCacheLabQualityVerdict = "pass" | "warning" | "fail";

export type CodingLoopCacheLabReplay = {
  label: string;
  cacheKey?: string;
  system: PromptBlock[];
  user: PromptBlock[];
  cachedInputTokens?: number;
  totalInputWithCacheTokens?: number;
  qualityVerdict?: CodingLoopCacheLabQualityVerdict;
  qualityReason?: string;
};

export type CodingLoopCacheLabResult = {
  label: string;
  cacheKey?: string;
  stablePrefixIdentity?: string;
  stableSectionHashes: Record<string, string>;
  stablePrefixTokensEstimate: number;
  volatileTailTokensEstimate: number;
  hitRate?: number;
  cachedInputTokens?: number;
  totalInputWithCacheTokens?: number;
  prefixDrift: boolean;
  changedSections: string[];
  missReason?: "cold_start" | "prefix_drift" | "provider_omitted_usage" | "unknown";
  qualityVerdict: CodingLoopCacheLabQualityVerdict;
  qualityReason?: string;
};

export type CodingLoopCacheLabReport = {
  baseline?: CodingLoopCacheLabResult;
  replays: CodingLoopCacheLabResult[];
  stablePrefixSections: string[];
  volatileTailSections: string[];
};

export type LoopActivityPhase = Extract<Parameters<RuntimeEvents["emitEvent"]>[0], { type: "loop_activity" }>["phase"];

export type LiveUserMessage = {
  id: string;
  seq: number;
  content: string;
  createdAt: string;
};

export type ControlDecision = {
  message_id: string;
  action: "continue_current" | "inject_next_turn" | "interrupt_and_redirect" | "ask_clarification";
  reason: string;
  instruction: string;
};

/** The main session's swarm tools, and the `swarm_directory` block of its prompt. */
export type CodingLoopSwarm = SwarmToolsContext & { summary: () => Promise<string> };

export type CodingLoopOptions = {
  workspace: string;
  settings: SwarmSettings;
  provider: OpenAIProvider;
  events: RuntimeEvents;
  checkpoint?: CheckpointSummary;
  approvalHandler?: ToolApprovalHandler;
  role?: "main" | "worker";
  parentSessionId?: string;
  delegateDepth?: number;
  maxTurns?: number;
  maxToolCalls?: number;
  sessionId?: string;
  sessionObjective?: string;
  emitFinal?: boolean;
  emitProgress?: boolean;
  workerId?: string;
  workerStore?: WorkerStateStore;
  toolReplacementStore?: ToolContentReplacementStore;
  initialContentReplacementState?: ContentReplacementState;
  workspaceIndex?: WorkspaceIndex;
  invokeAgent?: (request: AgentInvocationRequest) => Promise<ToolResult>;
  agentControl?: LocalToolContext["agentControl"];
  /**
   * The swarm as the main session sees it (src/directory/session.ts): its `summary` is the `swarm_directory` block of each
   * turn's user payload, and the SwarmDirectory, SwarmRead and Dispatch tools run through it. Only the main role uses it.
   */
  swarm?: CodingLoopSwarm;
  listModelCapabilities?: () => Promise<CapabilityDescriptor[]>;
  invokeCapability?: (
    capabilityId: string,
    args: Record<string, unknown>,
    sessionId?: string,
    options?: {
      taskId?: string;
      title?: string;
      allowDelegate?: boolean;
      source?: "coding_loop" | "gateway" | "runtime";
      writePolicy?: SandboxWritePolicy;
      fileScope?: string[];
    }
  ) => Promise<ToolResult>;
  durableContext?: (sessionId: string) => string | Promise<string>;
  agentMemoryContext?: (sessionId: string) => string | Promise<string>;
  systemPrompt?: string;
  appendSystemPrompt?: string;
  agentInstructions?: string;
  allowedTools?: string[];
  disallowedTools?: string[];
  writePolicy?: SandboxWritePolicy;
  fileScope?: string[];
  expectedSideEffects?: string;
  onWorkspaceChange?: (change: WorkspaceChangeMetadata) => void;
  onFileLock?: (event: FileLockEvent) => void;
  onSessionStart?: (sessionId: string, objective: string) => void;
};

export const MAX_LOOP_TURNS = 12;

export const MAX_TOOL_CALLS = 50;

export const MAX_DELEGATE_DEPTH = 1;

export const TOOL_RESULT_FULL_HISTORY_LIMIT = 6;

export const TOOL_RESULT_SUMMARY_PREVIEW_BYTES = 1_500;

export const TOOL_RESULT_PERSIST_PREVIEW_BYTES = 2_000;

export const TOOL_RESULT_PERSIST_THRESHOLD_BYTES = 8_000;

export const WORKSPACE_CONTEXT_BLOCK_LIMIT = 20;

export const WORKSPACE_CONTEXT_TOKEN_BUDGET = 4_000;

export const TOOL_RESULT_PER_TURN_BUDGET_BYTES = 24_000;

export const TOOL_RESULT_FRESH_BUDGET_BYTES = 8_000;

export const MODEL_OUTPUT_TOKENS_MAIN_LOOP = 8_000;

export const MODEL_OUTPUT_TOKENS_WORKER_LOOP = 6_000;

export const MODEL_OUTPUT_TOKENS_CONTROL = 1_200;

/**
 * How many replies in a row the loop may fail to use before the turn fails. A reply it cannot use is given back to the model
 * as feedback, as a failed tool result is: on long tasks DeepSeek now and then answers with its own tool-call markup or a bare
 * script instead of the JSON contract (a ticket on OVH), and goes on once told.
 */
export const MAX_UNUSABLE_REPLIES = 3;

export const UNUSABLE_REPLY_PREVIEW_BYTES = 4_000;

export const ACTIVITY_PREVIEW_LENGTH = 80;

export const TOOL_SEARCH_TOOL_NAME = "ToolSearch";

/** The main session's swarm tools, listed only when it has the swarm (`CodingLoopOptions.swarm`). */
export const SWARM_TOOL_NAMES = ["SwarmDirectory", "SwarmRead", "Dispatch"] as const;

export const DEFAULT_TOOL_NAMES = [
  "Read",
  "Glob",
  "Grep",
  "lsp.diagnostics",
  "lsp.hover",
  "lsp.definition",
  "lsp.references",
  "lsp.document_symbols",
  "lsp.workspace_symbols",
  "lsp.completion",
  "lsp.code_actions",
  "lsp.rename_preview",
  "lsp.format",
  "Write",
  "Edit",
  "file.delete",
  "NotebookEdit",
  "Bash",
  "code.test",
  "code.lint",
  "ProcessStart",
  "ProcessStatus",
  "ProcessList",
  "ProcessTail",
  "ProcessGrep",
  "ProcessStop",
  "WebSearch",
  "WebFetch",
  "TodoWrite",
  "BlackboardWrite",
  "BlackboardSearch",
  "BlackboardRead",
  "BlackboardList",
  "AgentList",
  "AgentStatus",
  "AgentStop",
  "AgentContinue"
] as const;

export type WorkspacePromptContextBlock = {
  source: "git_dirty" | "recent_file";
  path: string;
  relevance: number;
  reason: string;
  size?: number;
};

/** A turn's model call; a repair asks it again with the reply the loop could not use. */
export type CodingLoopTurnRequest = Parameters<OpenAIProvider["generateText"]>[0] & { system: PromptBlock[]; user: PromptBlock[] };

/** A turn's reply as the loop uses it, and why not when even its repair was unusable. */
export type CodingLoopReply = { result: CodingLoopModelResult; unusable?: string };

export const UNUSABLE_REPLY_INSTRUCTION = [
  "Swarm could not use that reply, so nothing ran.",
  "Reply again with exactly one JSON object with keys status, summary, message, files_touched, next_actions, tool_calls.",
  "Put each tool call into tool_calls as {id, action, inputs, reason}. Every tool call must include a non-empty action string that matches an allowed tool, and a script you meant to write or run goes into that call's inputs.",
  "Never write a tool call as XML or function-call tags, a shell transcript or a bare script.",
  "Keep the reply within the output limit, which your reasoning shares: write a long file in parts over several turns."
].join(" ");

export type WorkspaceTransactionIssue = {
  kind: "semantic_conflict" | "formatting_risk";
  file: string;
  source: string;
  selector: string;
  firstLine: number;
  secondLine: number;
  overlappingProperties: string[];
  summary: string;
  detail: string;
};

export type CssRuleRecord = {
  selector: string;
  normalizedSelector: string;
  properties: Set<string>;
  source: string;
  line: number;
};

export const CSS_TRANSACTION_EXTENSIONS = new Set([".css", ".html", ".htm"]);

export const CSS_TRANSACTION_PROPERTIES = new Set([
  "animation",
  "background",
  "border-radius",
  "content",
  "filter",
  "height",
  "inset",
  "left",
  "opacity",
  "position",
  "right",
  "top",
  "transform",
  "width",
  "z-index"
]);

export const CONTINUE_WITHOUT_TOOL_CALLS_ERROR = "status=continue requires at least one executable tool_call. Use status=completed or status=failed when no tool is needed.";

export const TOOL_CONCURRENCY_POLICY: Record<ToolConcurrencyClass, string[]> = {
  read_parallel: ["Read", "Glob", "Grep", "file.stat", "package.info", "project.detect", "git.status", "git.diff", "ToolSearch", "tool.search", "Agent with preferred_mode=parallel and a read_only agent spec"],
  delegate_parallel: ["Agent with preferred_mode=parallel and a scoped_write agent spec whose file_scope is concrete and non-overlapping with sibling delegates"],
  write_exclusive: ["Write", "Edit", "NotebookEdit", "json.edit", "todo.write", "blackboard.write", "agent.delegate"],
  verify_exclusive: ["Bash", "exec", "code.test", "code.lint", "code.build", "package.install"],
  background_process: ["ProcessStart"],
  network_limited: ["WebSearch", "WebFetch", "mcp__*"]
};
