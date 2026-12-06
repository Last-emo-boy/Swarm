import { createHash } from "node:crypto";
import type { PromptBlock } from "@swarm/providers";
import type { SwarmSettings } from "@swarm/config";
import { listAgentSpecs, type AgentSpec, type AgentSpecSource } from "@swarm/tooling/extensions";
import { renderHostEnvironmentPrompt } from "../host-context.js";
import type { WorkspaceIndex } from "@swarm/tooling/tools";
import { workspaceIndexSummary } from "@swarm/tooling/tools";
import type { LspRange } from "@swarm/protocol";
import { expectsWorkspaceModification } from "./turn-validation.js";
import { type CodingLoopToolResult, type ControlDecision, type DeferredToolCatalogSummary, type LiveUserMessage, type SemanticEvidencePromptItem, TOOL_CONCURRENCY_POLICY, WORKSPACE_CONTEXT_BLOCK_LIMIT, WORKSPACE_CONTEXT_TOKEN_BUDGET, type WorkspacePromptContextBlock } from "./types.js";
import { renderToolSchemas } from "./tool-policy.js";
import { estimateTokenCount, isRecord, nonEmptyPromptBlocks, normalizeWorkspacePath, stableJsonStringify } from "./helpers.js";
import { stablePrefixIdentityFromText } from "./cache-lab.js";

export function codingLoopSystemPrompt(input: {
  role: "main" | "worker";
  workspace: string;
  delegateAvailable: boolean;
  systemPrompt?: string;
  appendSystemPrompt?: string;
  agentInstructions?: string;
  availableTools: string[];
  writePolicy?: "read_only" | "scoped_write" | "workspace_write";
  expectedSideEffects?: string;
  additionalReadDirectories?: string[];
  swarmDirectory?: boolean;
}): PromptBlock[] {
  const tools = input.availableTools.join(", ");
  const defaultBehaviorInstructions = [
    input.role === "worker"
      ? "You are a Swarm worker agent running inside the main Swarm controller."
      : "You are Swarm's default coding agent, a local coding CLI agent.",
    input.role === "worker"
      ? "You are not user-facing. Produce internal findings, edits, or verification for the main Swarm to synthesize."
      : "You are user-facing through the main Swarm conversation.",
    "Work efficiently in a loop: inspect files, edit when needed, verify when useful, then answer concisely."
  ].filter(Boolean).join(" ");
  const behaviorInstructions = input.systemPrompt !== undefined ? input.systemPrompt : defaultBehaviorInstructions;
  const runtimeProtocolInstructions = [
    "You are running inside Swarm's local coding-loop protocol. These protocol rules keep the CLI tool bridge working even when the behavioral system prompt is customized.",
    "Return exactly one JSON object with keys: status, summary, message, files_touched, next_actions, tool_calls.",
    "status must be continue, completed, or failed.",
    "files_touched means files you read, inspected, or changed; it is not by itself proof of a workspace modification.",
    "Use tool_calls when you need to act. Use [] when done.",
    "status=continue must include at least one executable tool_call; when no tool is needed, use status=completed or status=failed.",
    "A failed tool result is feedback, not a global stop. Read the error, adjust inputs or command, and continue unless the task is truly blocked.",
    "If a shell command times out, retry with a narrower command or a larger timeoutMs when the command is still necessary.",
    "Use status=failed only when you cannot recover or continue after inspecting the latest tool results.",
    input.role === "worker"
      ? "When you cannot continue without one concrete decision from the user, add the key human_action with that single question and return status=completed with the work done so far; the main Swarm asks it. Never use human_action for routine choices you can make yourself."
      : undefined,
    `Allowed tools: ${tools}.`,
    "Some MCP tools are deferred to reduce prompt churn. Use ToolSearch to discover them first; discovered MCP schemas become available on the next turn.",
    renderHostEnvironmentPrompt(input.workspace, input.additionalReadDirectories),
    input.expectedSideEffects ? `Expected side effects: ${input.expectedSideEffects}.` : undefined,
    expectsWorkspaceModification(input.expectedSideEffects) ? "This objective is expected to modify the workspace. Do not return completed until a write/edit tool result proves the requested change was made." : undefined,
    input.writePolicy ? `Write policy: ${input.writePolicy}. Never use tools outside this policy.` : undefined,
    input.writePolicy === "read_only" ? "In read_only policy, code.test and code.lint are allowed verification commands; do not use write/edit tools or commands that intentionally modify source files." : undefined,
    "Read existing files before editing them. For edits, read the full file first.",
    "Prefer file.edit for existing files and file.write for new files. Do not write final reports unless requested.",
    "Use file.delete for deleting workspace files or cleanup artifacts; do not use shell deletion commands such as rm, del, or Remove-Item for workspace cleanup.",
    "Use code.test for npm test and CLI smoke verification. When running commands on Windows, prefer the cwd input instead of cd/&& shell chaining, and use PowerShell syntax unless explicitly invoking another shell.",
    "Keep long verification commands to one or two tool_calls per turn so failures can be inspected before continuing.",
    "Do not append cleanup deletion to shell or test commands; leave temporary smoke artifacts or delete them later with file.delete.",
    "For tool_calls, each item is {id, action, inputs, reason}. The action must match an allowed tool, and inputs must match the tool_schemas in the user payload.",
    "A tool call exists only as an item of tool_calls in that one JSON object: never write one as XML or function-call tags, a shell transcript or a bare script. A script goes into a tool call's inputs, such as file.write content.",
    input.delegateAvailable
      ? "You may dynamically upgrade the coding loop into an internal swarm by using Agent when the task naturally splits into independent roles, workstreams, or expert checks. The main Swarm remains responsible for user-facing synthesis and final decisions."
      : "Do not use Agent in this loop.",
    input.delegateAvailable && input.role === "main"
      ? `When delegating, choose from available_agent_specs and pass structured inputs: capability, task, context, preferred_agent_spec_id, preferred_mode, run_in_background, and file_scope when known. Use run_in_background=true or preferred_mode=parallel for independent side work that should not block the main agent. For explicit swarm or team-role requests, spawn the relevant architect/researcher/reviewer/verifier/coder workers early instead of doing all reasoning alone. Prefer read-only researcher/reviewer/critic/verifier subagents before write delegation. Use handoff only for focused deep work across multiple turns. Pass harness (an agent harness profile such as claude, codex, kimi or opencode) to run the subagent on that agent CLI when the user asks for it, or on your own when a ready harness fits the task better than Swarm's own loop${input.swarmDirectory ? " (swarm_directory lists the harnesses ready here)" : ""}; it spends that harness account's budget.`
      : undefined,
    input.swarmDirectory
      ? "swarm_directory in the user payload says which nodes, harnesses and lent tools are ready now: choose nodes for Dispatch, harnesses for Agent and Dispatch, and lent mcp__<node>__<tool> names for ToolSearch from it, and call SwarmDirectory for detail. Its commands for a person (pairing, grants, lending, placement, pause, settings, keys and sign-ins) are never yours to run: name the exact line to the person instead."
      : undefined,
    "Keep message grounded in actual tool results. Mention verification commands that were run.",
    input.role === "main"
      ? "Live user messages are part of the main Swarm conversation, not side-channel chat."
      : "Live user messages are controller context; do not treat them as direct worker chat.",
    "Always obey the newest live user messages and control_decisions. If they redirect the task, stop pursuing the old target after the current safe boundary."
  ].filter(Boolean).join(" ");
  return [
    { text: behaviorInstructions, cache: true, section: "system" },
    { text: runtimeProtocolInstructions, cache: true, section: "system" },
    ...(input.appendSystemPrompt !== undefined ? [{ text: input.appendSystemPrompt, cache: true, section: "system" as const }] : []),
    ...(input.agentInstructions ? [{ text: input.agentInstructions, cache: false, section: "context" as const }] : [])
  ];
}

export function codingLoopUserPrompt(input: {
  objective: string;
  role: "main" | "worker";
  parentSessionId?: string;
  availableTools: string[];
  dynamicToolSchemas: Record<string, Record<string, unknown>>;
  deferredToolCatalog?: DeferredToolCatalogSummary;
  settings: SwarmSettings;
  workspace: string;
  durableContext?: string;
  agentMemoryContext?: string;
  /** The main session's view of the swarm (src/directory/render.ts `mainSummary`); in the context block, not the cached prefix. */
  swarmDirectory?: string;
  workspaceIndex?: WorkspaceIndex;
  delegateAvailable: boolean;
  toolResults: CodingLoopToolResult[];
  liveMessages: LiveUserMessage[];
  controlDecisions: ControlDecision[];
  turn: number;
  remainingTurns: number;
  remainingToolCalls: number;
}): PromptBlock[] {
  const stableSystemPayload = {
    role: input.role
  };
  const stableWorkspacePayload = {
    workspace_index: input.workspaceIndex ? renderStableWorkspaceIndexForPrompt(input.workspaceIndex) : undefined
  };
  const stableToolPayload = {
    role: input.role,
    tool_schemas: renderToolSchemas(input.availableTools, input.dynamicToolSchemas),
    tool_concurrency_classes: TOOL_CONCURRENCY_POLICY,
    available_agent_specs: input.role === "main" && input.delegateAvailable
      ? renderAvailableAgentSpecs({ settings: input.settings, workspace: input.workspace })
      : undefined,
    delegation_policy: input.role === "main" && input.delegateAvailable
      ? codingLoopDelegationPolicy()
      : undefined
  };
  const taskPayload = {
    objective: input.objective,
    role: input.role,
    parent_session_id: input.parentSessionId
  };
  const contextPayload = {
    durable_session_context: input.durableContext ? `Durable session context:\n${input.durableContext}` : undefined,
    agent_memory_context: input.agentMemoryContext ? `Agent memory continuity:\n${input.agentMemoryContext}` : undefined,
    swarm_directory: input.swarmDirectory,
    workspace_state: input.workspaceIndex ? renderDynamicWorkspaceStateForPrompt(input.workspaceIndex) : undefined,
    semantic_evidence: semanticEvidencePrompt(input.toolResults),
    deferred_tool_catalog: input.deferredToolCatalog
  };
  const volatilePayload = {
    swarm_runtime_state: input.role === "main" && input.delegateAvailable
      ? swarmRuntimeState(input.toolResults, input.turn)
      : undefined,
    live_user_messages: input.liveMessages,
    control_decisions: input.controlDecisions,
    tool_results: input.toolResults,
    loop: {
      turn: input.turn,
      remaining_turns: input.remainingTurns,
      remaining_tool_calls: input.remainingToolCalls
    }
  };
  return nonEmptyPromptBlocks([
    { text: stableJsonStringify(stableSystemPayload), cache: true, section: "system" },
    { text: stableJsonStringify(stableToolPayload), cache: true, section: "tools" },
    { text: stableJsonStringify(stableWorkspacePayload), cache: true, section: "workspace" },
    { text: stableJsonStringify(taskPayload), cache: false, section: "task" },
    { text: stableJsonStringify(contextPayload), cache: false, section: "context" },
    { text: stableJsonStringify(volatilePayload), cache: false, section: "volatile_footer" }
  ]);
}

function renderStableWorkspaceIndexForPrompt(index: WorkspaceIndex): Record<string, unknown> {
  const scripts = Object.fromEntries(
    Object.entries(index.scripts)
      .sort(([left], [right]) => left.localeCompare(right))
      .slice(0, 20)
  );
  return {
    summary: stableWorkspaceIndexSummary(index),
    detected: [...index.detected].sort((left, right) => left.localeCompare(right)),
    package_manager: index.packageManager,
    scripts,
    counts: index.counts
  };
}

function renderDynamicWorkspaceStateForPrompt(index: WorkspaceIndex): Record<string, unknown> {
  const packed = packWorkspaceContextBlocks(workspaceContextBlocks(index));
  return {
    summary: workspaceIndexSummary(index),
    prompt_packing: {
      stable_prefix_sections: ["system", "tools", "workspace"],
      dynamic_sections: ["task", "context", "volatile_footer"],
      context_order: "source,path,relevance_desc",
      included_context_blocks: packed.included.length,
      dropped_context_blocks: packed.dropped,
      context_block_limit: WORKSPACE_CONTEXT_BLOCK_LIMIT,
      stable_prefix_budget_tokens: estimateTokenCount(stableWorkspaceIndexSummary(index)),
      volatile_tail_budget_tokens: packed.tokenBudget,
      included_context_tokens_estimate: packed.includedTokensEstimate,
      dropped_context_tokens_estimate: packed.droppedTokensEstimate,
      overflow_reason: packed.overflowReason,
      prefix_identity_hint: stablePrefixIdentityFromText(stableWorkspaceIndexSummary(index))
    },
    context_blocks: packed.included,
    recent_files: packed.included
      .filter((block) => block.source === "recent_file")
      .map((block) => block.path),
    git: index.git
      ? {
          branch: index.git.branch,
          head: index.git.head?.slice(0, 12),
          status: index.git.statusSummary,
          dirty_files: [...index.git.dirtyFiles]
            .map((item) => normalizeWorkspacePath(index, item))
            .sort((left, right) => left.localeCompare(right))
            .slice(0, WORKSPACE_CONTEXT_BLOCK_LIMIT)
        }
      : undefined
  };
}

function stableWorkspaceIndexSummary(index: WorkspaceIndex): string {
  const detectedList = [...index.detected].sort((left, right) => left.localeCompare(right));
  const detected = detectedList.length ? detectedList.join(", ") : "unknown";
  const scripts = Object.keys(index.scripts).sort((left, right) => left.localeCompare(right)).slice(0, 4);
  return [
    `detected=${detected}`,
    `files=${index.counts.files}`,
    `scripts=${scripts.length ? scripts.join(", ") : "(none)"}`
  ].join(" | ");
}

function workspaceContextBlocks(index: WorkspaceIndex): WorkspacePromptContextBlock[] {
  const recentByMtime = [...index.recentFiles]
    .map((file) => ({
      file,
      path: normalizeWorkspacePath(index, file.path)
    }))
    .sort((left, right) => right.file.mtimeMs - left.file.mtimeMs || left.path.localeCompare(right.path))
    .slice(0, WORKSPACE_CONTEXT_BLOCK_LIMIT);
  const recentBlocks = recentByMtime.map((item, rank): WorkspacePromptContextBlock => ({
    source: "recent_file",
    path: item.path,
    relevance: WORKSPACE_CONTEXT_BLOCK_LIMIT - rank,
    reason: "recent_workspace_file",
    size: item.file.size
  }));
  const dirtyBlocks = (index.git?.dirtyFiles ?? []).map((path): WorkspacePromptContextBlock => ({
    source: "git_dirty",
    path: normalizeWorkspacePath(index, path),
    relevance: WORKSPACE_CONTEXT_BLOCK_LIMIT + 1,
    reason: "git_dirty_file"
  }));
  return [...dirtyBlocks, ...recentBlocks];
}

function packWorkspaceContextBlocks(blocks: WorkspacePromptContextBlock[]): {
  included: WorkspacePromptContextBlock[];
  dropped: number;
  tokenBudget: number;
  includedTokensEstimate: number;
  droppedTokensEstimate: number;
  overflowReason?: "context_block_limit" | "volatile_tail_budget";
} {
  const byKey = new Map<string, WorkspacePromptContextBlock>();
  for (const block of blocks) {
    const key = `${block.source}:${block.path}`;
    const previous = byKey.get(key);
    if (!previous || block.relevance > previous.relevance) {
      byKey.set(key, block);
    }
  }
  const sorted = [...byKey.values()].sort(compareWorkspaceContextBlocks);
  const included: WorkspacePromptContextBlock[] = [];
  const droppedBlocks: WorkspacePromptContextBlock[] = [];
  let includedTokensEstimate = 0;
  let overflowReason: "context_block_limit" | "volatile_tail_budget" | undefined;
  for (const block of sorted) {
    const tokenEstimate = workspaceContextBlockTokenEstimate(block);
    if (included.length >= WORKSPACE_CONTEXT_BLOCK_LIMIT) {
      overflowReason ??= "context_block_limit";
      droppedBlocks.push(block);
      continue;
    }
    if (included.length > 0 && includedTokensEstimate + tokenEstimate > WORKSPACE_CONTEXT_TOKEN_BUDGET) {
      overflowReason ??= "volatile_tail_budget";
      droppedBlocks.push(block);
      continue;
    }
    included.push(block);
    includedTokensEstimate += tokenEstimate;
  }
  const droppedTokensEstimate = droppedBlocks.reduce((total, block) => total + workspaceContextBlockTokenEstimate(block), 0);
  return {
    included,
    dropped: droppedBlocks.length,
    tokenBudget: WORKSPACE_CONTEXT_TOKEN_BUDGET,
    includedTokensEstimate,
    droppedTokensEstimate,
    overflowReason
  };
}

function compareWorkspaceContextBlocks(left: WorkspacePromptContextBlock, right: WorkspacePromptContextBlock): number {
  return left.source.localeCompare(right.source)
    || left.path.localeCompare(right.path)
    || right.relevance - left.relevance
    || left.reason.localeCompare(right.reason);
}

function workspaceContextBlockTokenEstimate(block: WorkspacePromptContextBlock): number {
  return estimateTokenCount([
    block.source,
    block.path,
    block.reason,
    typeof block.size === "number" ? String(block.size) : ""
  ].join(" "));
}

export function codingLoopCacheKey(input: {
  role: "main" | "worker";
  sessionId: string;
  workerId?: string;
  systemPrompt: PromptBlock[];
  userPrompt: PromptBlock[];
}): string {
  const stablePrompt = [...input.systemPrompt, ...input.userPrompt]
    .filter((block) => block.cache)
    .map((block) => block.text)
    .join("\n\n");
  const stableHash = createHash("sha256").update(stablePrompt).digest("hex").slice(0, 16);
  return `swarm:${input.role}:stable:${stableHash}`;
}

function renderAvailableAgentSpecs(source: AgentSpecSource): Array<Record<string, unknown>> {
  return [...listAgentSpecs(source)].sort(compareAgentSpecsForPrompt).map((spec) => ({
    id: spec.id,
    role: spec.role,
    description: spec.description,
    when_to_use: spec.when_to_use,
    capabilities: [...spec.capabilities].sort((left, right) => left.localeCompare(right)),
    write_policy: spec.write_policy,
    budget: spec.default_budget,
    output_contract: spec.output_contract
  }));
}

function compareAgentSpecsForPrompt(left: AgentSpec, right: AgentSpec): number {
  return left.id.localeCompare(right.id) ||
    left.role.localeCompare(right.role) ||
    left.name.localeCompare(right.name);
}

function codingLoopDelegationPolicy(): Record<string, unknown> {
  return {
    main_swarm_owns_user_facing_answer: true,
    dynamic_escalation: {
      enabled: true,
      principle: "The run may move from single-agent coding_loop into an internal swarm when new task shape, risk, or user instruction justifies it.",
      strong_triggers: [
        "The user explicitly asks to use Agent Swarm, subagents, a team, or multiple named roles.",
        "The task includes separable architecture, frontend, backend, data, security, review, or verification tracks.",
        "A design decision would benefit from independent critique before edits.",
        "Implementation has finished and fresh review or verification would reduce regression risk."
      ]
    },
    delegate_when: [
      "A bounded read-only exploration can run independently while the main Swarm plans or implements another part.",
      "An explicit swarm/team-role request names independent workstreams such as architecture, frontend, backend, database, review, or verification.",
      "A fresh reviewer, critic, or verifier can catch defects after edits or before risky changes.",
      "A focused specialist can own a clearly scoped implementation or deep-work segment."
    ],
    avoid_delegate_when: [
      "The next step is on the critical path and delegation would only add latency.",
      "The task is small enough for the main coding loop.",
      "The subagent would need broad unsupervised write access without a clear file scope."
    ],
    preferred_patterns: [
      "architect/call_subagent for upfront system architecture and module boundaries.",
      "researcher/call_subagent for parallel repo exploration and evidence gathering.",
      "reviewer or critic/call_subagent for independent checks.",
      "verifier/call_subagent after workspace changes.",
      "coder/scoped_write only with file_scope, and parallel only when sibling file_scope values are concrete and non-overlapping.",
      "handoff only when a focused specialist should preserve context across several turns."
    ]
  };
}

function swarmRuntimeState(toolResults: CodingLoopToolResult[], turn: number): Record<string, unknown> {
  const delegationResults = toolResults.filter((result) => result.action === "agent.delegate");
  return {
    turn,
    internal_swarm_available: true,
    delegated_workers_started: delegationResults.length,
    no_workers_started_yet: delegationResults.length === 0,
    escalation_hint: delegationResults.length === 0
      ? "If the objective has separable roles or explicitly requests swarm/team execution, consider spawning appropriate Agent workers before continuing alone."
      : "Use existing worker results to coordinate, fill gaps, review, or verify before final synthesis."
  };
}

function semanticEvidencePrompt(toolResults: CodingLoopToolResult[]): Record<string, unknown> | undefined {
  const items = toolResults
    .slice(-20)
    .flatMap((result) => semanticEvidencePromptItems(result))
    .slice(-12);
  if (!items.length) {
    return undefined;
  }
  return {
    schema_version: "swarm.semantic_evidence.prompt.v1",
    guidance: "Use these semantic_evidence ids when planning edits. Treat staleness values other than fresh as refresh/fallback evidence, and if fallback_used=true prefer the listed fallback_tools before editing.",
    items
  };
}

function semanticEvidencePromptItems(result: CodingLoopToolResult): SemanticEvidencePromptItem[] {
  const evidence = semanticEvidenceRecord(result.metadata?.semantic_evidence) ?? semanticEvidenceRecord(result.data);
  if (!evidence) {
    return [];
  }
  return [{
    evidence_id: semanticString(evidence.evidence_id) ?? `${result.id}:${result.action}`,
    source: semanticString(evidence.source) ?? "unknown",
    action: semanticString(evidence.action) ?? String(result.action),
    status: semanticString(evidence.status) ?? result.status,
    lsp_status: semanticString(evidence.lsp_status),
    symbol: semanticString(evidence.symbol),
    range: semanticRange(evidence.range),
    confidence: semanticNumber(evidence.confidence),
    staleness: semanticString(evidence.staleness),
    stale_reason: semanticString(evidence.stale_reason),
    fallback_used: semanticBoolean(evidence.fallback_used),
    fallback_reason: semanticString(evidence.fallback_reason),
    fallback_tools: semanticStringArray(evidence.fallback_tools),
    next_action: semanticString(evidence.next_action),
    summary: semanticString(evidence.summary) ?? result.summary,
    result_keys: semanticStringArray(evidence.result_keys),
    primary_refs: semanticStringArray(evidence.primary_refs),
    changed_files: semanticStringArray(evidence.changed_files),
    tool_result_id: result.id,
    tool_status: result.status
  }];
}

function semanticEvidenceRecord(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  if (value.schema_version === "swarm.semantic_evidence.v1") {
    return value;
  }
  const nested = value.semantic_evidence;
  return isRecord(nested) && nested.schema_version === "swarm.semantic_evidence.v1" ? nested : undefined;
}

function semanticString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function semanticNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function semanticBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function semanticRange(value: unknown): LspRange | undefined {
  if (!isRecord(value) || !isRecord(value.start) || !isRecord(value.end)) {
    return undefined;
  }
  const startLine = semanticNumber(value.start.line);
  const startColumn = semanticNumber(value.start.column);
  const endLine = semanticNumber(value.end.line);
  const endColumn = semanticNumber(value.end.column);
  if (startLine === undefined || startColumn === undefined || endLine === undefined || endColumn === undefined) {
    return undefined;
  }
  return {
    start: { line: startLine, column: startColumn },
    end: { line: endLine, column: endColumn }
  };
}

function semanticStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items = value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  return items.length ? items : undefined;
}
