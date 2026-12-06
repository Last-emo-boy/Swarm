import { normalizeToolAction } from "@swarm/tooling/tools";
import { LOCAL_TOOL_SCHEMAS, localToolSchemaForModel } from "@swarm/tooling/tools";
import type { ToolAction } from "@swarm/protocol";
import type { AgentSpec } from "@swarm/tooling/extensions";
import { SKILL_ACTIVATE_CAPABILITY_ID, SKILL_ACTIVATE_TOOL_NAME } from "@swarm/tooling/extensions";
import type { CapabilityDescriptor } from "@swarm/protocol";
import { isReadOnlySandboxAction, type SandboxWritePolicy } from "@swarm/tooling/tools";
import { type CodingLoopToolCall, DEFAULT_TOOL_NAMES, type DeferredToolCatalogSummary, SWARM_TOOL_NAMES, TOOL_SEARCH_TOOL_NAME, type ToolConcurrencyClass, type ToolSearchMatch } from "./types.js";
import { previewActivityValue } from "./helpers.js";

export function allowedToolNames(
  allowedTools: string[] | undefined,
  disallowedTools: string[] | undefined,
  delegateAvailable: boolean,
  capabilities: CapabilityDescriptor[] = [],
  discoveredDynamicToolNames: Set<string> = new Set<string>(),
  writePolicy?: SandboxWritePolicy,
  swarm = false
): string[] {
  const hasAllowList = Boolean(allowedTools?.length);
  const tools = (hasAllowList ? [...allowedTools!] : [...DEFAULT_TOOL_NAMES, ...swarm ? SWARM_TOOL_NAMES : []])
    .filter((tool) => swarm || !isSwarmToolName(tool));
  const withDelegate = !hasAllowList && delegateAvailable && !tools.includes("Agent")
    ? [...tools, "Agent"]
    : tools.filter((tool) => delegateAvailable || (tool !== "Agent" && tool !== "agent.delegate"));
  const sandboxVisibleTools = withDelegate.filter((tool) => isToolVisibleInSandboxPrompt(tool, writePolicy));
  const alwaysLoadedDynamicTools = capabilities
    .filter((capability) => isVisibleActiveCapability(capability) && capability.alwaysLoad && isCapabilityAllowedByRunToolPolicy(capability, allowedTools, disallowedTools) && isCapabilityVisibleInSandboxPrompt(capability, writePolicy))
    .sort(compareCapabilitiesForPrompt)
    .map((capability) => capability.name);
  const discoveredDynamicTools = capabilities
    .filter((capability) => isVisibleMcpCapability(capability) && discoveredDynamicToolNames.has(capability.name) && isCapabilityAllowedByRunToolPolicy(capability, allowedTools, disallowedTools) && isCapabilityVisibleInSandboxPrompt(capability, writePolicy))
    .sort(compareCapabilitiesForPrompt)
    .map((capability) => capability.name);
  let result = [...sandboxVisibleTools, ...alwaysLoadedDynamicTools, ...discoveredDynamicTools]
    .filter((tool) => !isToolDeniedByPolicy(tool, disallowedTools));
  if (!hasAllowList && !result.includes(TOOL_SEARCH_TOOL_NAME) && !isToolDeniedByPolicy(TOOL_SEARCH_TOOL_NAME, disallowedTools)) {
    result.push(TOOL_SEARCH_TOOL_NAME);
  } else if (hasAllowList && allowedTools!.some((tool) => toolNameMatches(tool, TOOL_SEARCH_TOOL_NAME)) && !result.includes(TOOL_SEARCH_TOOL_NAME) && !isToolDeniedByPolicy(TOOL_SEARCH_TOOL_NAME, disallowedTools)) {
    result.push(TOOL_SEARCH_TOOL_NAME);
  }
  return sortToolNamesForPrompt([...new Set(result)]);
}

function isSwarmToolName(tool: string): boolean {
  return SWARM_TOOL_NAMES.some((name) => toolNameMatches(name, tool));
}

function sortToolNamesForPrompt(tools: string[]): string[] {
  return [...tools].sort(compareToolNamesForPrompt);
}

function compareToolNamesForPrompt(left: string, right: string): number {
  return toolPromptOrder(left) - toolPromptOrder(right) || left.localeCompare(right);
}

function toolPromptOrder(tool: string): number {
  const index = DEFAULT_TOOL_NAMES.findIndex((candidate) => toolNameMatches(candidate, tool));
  return index >= 0 ? index : DEFAULT_TOOL_NAMES.length;
}

function isToolVisibleInSandboxPrompt(tool: string, writePolicy?: SandboxWritePolicy): boolean {
  if (writePolicy !== "read_only" || tool === TOOL_SEARCH_TOOL_NAME || tool === "tool.search") {
    return true;
  }
  try {
    return isReadOnlySandboxAction(normalizeToolAction({ action: tool }));
  } catch {
    return false;
  }
}

function isCapabilityVisibleInSandboxPrompt(capability: CapabilityDescriptor, writePolicy?: SandboxWritePolicy): boolean {
  return writePolicy !== "read_only" || capability.readOnly === true || capability.id === SKILL_ACTIVATE_CAPABILITY_ID;
}

export function isToolAllowedForPersona(action: ToolAction["type"], allowedTools: string[]): boolean {
  return allowedTools.some((tool) => {
    if (tool === action) {
      return true;
    }
    try {
      return normalizeToolAction({ action: tool }).type === action;
    } catch {
      return false;
    }
  });
}

export function assertRawToolAllowedByPolicy(rawAction: unknown, allowedTools?: string[], disallowedTools?: string[]): void {
  if (typeof rawAction !== "string" || !rawAction.trim()) {
    return;
  }
  if (allowedTools?.length && !isToolNameAllowedByPolicy(rawAction, allowedTools)) {
    throw new Error(`Tool action denied by run tool policy: ${rawAction}`);
  }
  if (isToolDeniedByPolicy(rawAction, disallowedTools)) {
    throw new Error(`Tool action denied by run tool policy: ${rawAction}`);
  }
}

export function assertDynamicCapabilityAllowedByToolPolicy(
  capability: CapabilityDescriptor,
  allowedTools?: string[],
  disallowedTools?: string[]
): void {
  if (!isCapabilityAllowedByRunToolPolicy(capability, allowedTools, disallowedTools)) {
    throw new Error(`Tool action denied by run tool policy: ${capability.name}`);
  }
}

function isCapabilityAllowedByRunToolPolicy(
  capability: CapabilityDescriptor,
  allowedTools?: string[],
  disallowedTools?: string[]
): boolean {
  if (allowedTools?.length && !capabilityToolNames(capability).some((name) => isToolNameAllowedByPolicy(name, allowedTools))) {
    return false;
  }
  if (capabilityToolNames(capability).some((name) => isToolDeniedByPolicy(name, disallowedTools))) {
    return false;
  }
  return true;
}

function capabilityToolNames(capability: CapabilityDescriptor): string[] {
  return [
    capability.name,
    capability.id,
    capability.permissionName,
    capability.title ?? "",
    capability.providerId
  ].filter(Boolean);
}

function isToolNameAllowedByPolicy(toolName: string, allowedTools: string[]): boolean {
  return allowedTools.some((allowed) => toolNameMatches(allowed, toolName));
}

export function isToolDeniedByPolicy(toolName: string, disallowedTools: string[] | undefined): boolean {
  // Dispatch starts a worker that runs shell commands as the owner, so a run without shell has no Dispatch either.
  const dispatch = toolNameMatches(toolName, "Dispatch");
  return Boolean(disallowedTools?.some((denied) => toolNameMatches(denied, toolName) || (dispatch && toolNameMatches(denied, "Bash"))));
}

function toolNameMatches(pattern: string, toolName: string): boolean {
  const left = pattern.trim();
  const right = toolName.trim();
  if (!left || !right) {
    return false;
  }
  if (left === right || left.toLowerCase() === right.toLowerCase()) {
    return true;
  }
  try {
    const leftAction = normalizeToolAction({ action: left }).type;
    const rightAction = normalizeToolAction({ action: right }).type;
    return leftAction === rightAction;
  } catch {
    return false;
  }
}

export function localCapabilityIdForAction(action: ToolAction["type"]): string {
  const visibleNameByAction: Partial<Record<ToolAction["type"], string>> = {
    "file.read": "Read",
    "file.list": "LS",
    "file.glob": "Glob",
    "file.grep": "Grep",
    "file.write": "Write",
    "file.edit": "Edit",
    "file.delete": "file.delete",
    "notebook.edit": "NotebookEdit",
    "shell.exec": "Bash",
    "process.start": "ProcessStart",
    "process.status": "ProcessStatus",
    "process.list": "ProcessList",
    "process.tail": "ProcessTail",
    "process.grep": "ProcessGrep",
    "process.stop": "ProcessStop",
    "web.search": "WebSearch",
    "web.fetch": "WebFetch",
    "todo.write": "TodoWrite",
    "blackboard.write": "BlackboardWrite",
    "blackboard.search": "BlackboardSearch",
    "blackboard.read": "BlackboardRead",
    "blackboard.list": "BlackboardList",
    "agent.list": "AgentList",
    "agent.status": "AgentStatus",
    "agent.stop": "AgentStop",
    "agent.continue": "AgentContinue",
    "lsp.diagnostics": "lsp_diagnostics",
    "lsp.hover": "lsp_hover",
    "lsp.definition": "lsp_definition",
    "lsp.references": "lsp_references",
    "lsp.document_symbols": "lsp_document_symbols",
    "lsp.workspace_symbols": "lsp_workspace_symbols",
    "lsp.completion": "lsp_completion",
    "lsp.code_actions": "lsp_code_actions",
    "lsp.rename_preview": "lsp_rename_preview",
    "lsp.format": "lsp_format",
    "agent.delegate": "Agent",
    "swarm.directory": "SwarmDirectory",
    "swarm.read": "SwarmRead",
    "swarm.dispatch": "Dispatch"
  };
  return `local_tool.${visibleNameByAction[action] ?? action}`;
}

export function isDynamicCapabilityAction(action: string | undefined): action is string {
  return typeof action === "string" && (action.startsWith("mcp__") || action === SKILL_ACTIVATE_TOOL_NAME);
}

function isVisibleCapability(capability: CapabilityDescriptor): boolean {
  return capability.modelVisible && capability.status !== "disabled";
}

function isVisibleMcpCapability(capability: CapabilityDescriptor): boolean {
  return capability.kind === "mcp_tool" && isVisibleCapability(capability);
}

function isVisibleActiveCapability(capability: CapabilityDescriptor): boolean {
  return (capability.kind === "mcp_tool" || capability.id === SKILL_ACTIVATE_CAPABILITY_ID) && isVisibleCapability(capability);
}

export function isDynamicCapabilityLoaded(capability: CapabilityDescriptor, discoveredDynamicToolNames: Set<string>): boolean {
  if (!isVisibleActiveCapability(capability)) {
    return false;
  }
  if (capability.alwaysLoad) {
    return true;
  }
  if (capability.kind === "mcp_tool") {
    return discoveredDynamicToolNames.has(capability.name);
  }
  return false;
}

export function dynamicCapabilityMatchesAction(capability: CapabilityDescriptor, action: string): boolean {
  if (capability.kind === "mcp_tool") {
    return capability.name === action;
  }
  return capability.id === SKILL_ACTIVATE_CAPABILITY_ID && capability.name === action;
}

export function dynamicCapabilityToolSchemas(
  capabilities: CapabilityDescriptor[],
  discoveredDynamicToolNames: Set<string> = new Set<string>()
): Record<string, Record<string, unknown>> {
  return Object.fromEntries(
    capabilities
      .filter((capability) => isVisibleActiveCapability(capability) && (capability.alwaysLoad || discoveredDynamicToolNames.has(capability.name)))
      .sort(compareCapabilitiesForPrompt)
      .map((capability) => [
        capability.name,
        {
          action: capability.name,
          description: capability.description,
          inputs: capability.inputSchema ?? { type: "object" },
          input_schema: capability.inputSchema ?? { type: "object" },
          output: capability.outputSchema,
          risk_class: capability.riskClass,
          read_only: capability.readOnly === true,
          concurrency_class: capability.concurrencyClass,
          permission: capability.permissionName,
          provider: capability.providerId
        }
      ])
  );
}

function compareCapabilitiesForPrompt(left: CapabilityDescriptor, right: CapabilityDescriptor): number {
  return left.kind.localeCompare(right.kind) ||
    left.providerId.localeCompare(right.providerId) ||
    left.name.localeCompare(right.name) ||
    left.id.localeCompare(right.id);
}

export function renderToolSchemas(allowedTools: string[], dynamicSchemas: Record<string, Record<string, unknown>> = {}): Array<Record<string, unknown>> {
  return allowedTools.map((tool) => {
    const dynamicSchema = dynamicSchemas[tool];
    if (dynamicSchema) {
      return dynamicSchema;
    }
    const localSchema = LOCAL_TOOL_SCHEMAS[tool];
    if (localSchema) {
      return localToolSchemaForModel(localSchema);
    }
    return {
      action: tool,
      inputs: { action: tool },
      input_schema: {
        type: "object",
        properties: { action: { type: "string", description: tool } },
        additionalProperties: true
      },
      notes: "No detailed schema is registered for this tool."
    };
  });
}

export function renderDeferredToolCatalog(capabilities: CapabilityDescriptor[], discoveredDynamicToolNames: Set<string>): DeferredToolCatalogSummary | undefined {
  const deferredMcpTools = capabilities.filter((capability) => isVisibleMcpCapability(capability) && !discoveredDynamicToolNames.has(capability.name));
  const searchableSkills = capabilities.filter((capability) => capability.kind === "skill" && capability.id !== SKILL_ACTIVATE_CAPABILITY_ID && capability.modelVisible && capability.status !== "disabled");
  if (!deferredMcpTools.length && !searchableSkills.length) {
    return undefined;
  }
  const providerCounts = new Map<string, number>();
  for (const capability of deferredMcpTools) {
    providerCounts.set(capability.providerId, (providerCounts.get(capability.providerId) ?? 0) + 1);
  }
  return {
    deferred_mcp_tools: deferredMcpTools.length,
    searchable_skills: searchableSkills.length,
    providers: [...providerCounts.entries()]
      .map(([provider_id, count]) => ({ provider_id, count }))
      .sort((a, b) => b.count - a.count || a.provider_id.localeCompare(b.provider_id))
      .slice(0, 12),
    hint: "Use ToolSearch(query, limit) to discover deferred MCP tools or skill names. Deferred MCP schemas are loaded on the next turn after discovery."
  };
}

export function isToolSearchAction(action: string | undefined): action is string {
  return typeof action === "string" && (action === TOOL_SEARCH_TOOL_NAME || action === "tool.search");
}

export function parseToolSearchInputs(inputs: Record<string, unknown>): { query?: string; limit: number; kind?: string; provider?: string } {
  const query = normalizeSearchText(inputs.query ?? inputs.search ?? inputs.q);
  const limit = clampToolSearchLimit(inputs.limit ?? inputs.max_results ?? inputs.maxResults);
  const kind = normalizeSearchText(inputs.kind);
  const provider = normalizeSearchText(inputs.provider ?? inputs.provider_id ?? inputs.providerId);
  return {
    query: query || undefined,
    limit,
    kind: kind || undefined,
    provider: provider || undefined
  };
}

export function searchDeferredCapabilities(
  capabilities: CapabilityDescriptor[],
  search: { query?: string; limit: number; kind?: string; provider?: string },
  discoveredDynamicToolNames: Set<string>
): ToolSearchMatch[] {
  // An exact tool name, as the swarm directory lists a lent tool, selects that one tool in one step; already loaded, it says so.
  const exact = search.query
    ? capabilities.find((capability) => capability.kind === "mcp_tool" && isVisibleCapability(capability) && capability.name === search.query)
    : undefined;
  const candidates = (exact ? [exact] : capabilities.filter((capability) => shouldIncludeInToolSearch(capability, search, discoveredDynamicToolNames)))
    .map((capability): ToolSearchMatch | undefined => {
      const score = scoreToolSearchCapability(capability, search.query);
      if (search.query && score === undefined) {
        return undefined;
      }
      return {
        action: capability.kind === "skill" ? SKILL_ACTIVATE_TOOL_NAME : capability.name,
        capabilityId: capability.id,
        kind: capability.kind,
        name: capability.name,
        title: capability.title,
        description: capability.description,
        providerId: capability.providerId,
        permissionName: capability.permissionName,
        searchHint: capability.searchHint,
        readOnly: capability.readOnly,
        concurrencyClass: capability.concurrencyClass,
        loadNextTurn: capability.kind === "mcp_tool" && !discoveredDynamicToolNames.has(capability.name),
        activationName: capability.kind === "skill" ? capability.name : undefined,
        score
      };
    })
    .filter((match): match is ToolSearchMatch => match !== undefined);
  return candidates
    .sort((a, b) => {
      const scoreA = a.score ?? Number.POSITIVE_INFINITY;
      const scoreB = b.score ?? Number.POSITIVE_INFINITY;
      return scoreA - scoreB ||
        kindPriorityForToolSearch(a.kind) - kindPriorityForToolSearch(b.kind) ||
        a.providerId.localeCompare(b.providerId) ||
        a.name.localeCompare(b.name);
    })
    .slice(0, search.limit);
}

function shouldIncludeInToolSearch(
  capability: CapabilityDescriptor,
  search: { query?: string; kind?: string; provider?: string },
  discoveredDynamicToolNames: Set<string>
): boolean {
  if (!isVisibleCapability(capability)) {
    return false;
  }
  if (capability.kind === "local_tool" || capability.id === SKILL_ACTIVATE_CAPABILITY_ID) {
    return false;
  }
  if (search.kind && capability.kind !== search.kind) {
    return false;
  }
  if (search.provider) {
    const provider = search.provider.toLowerCase();
    const providerId = capability.providerId.toLowerCase();
    const providerName = String(capability.metadata?.server_id ?? "").toLowerCase();
    if (!providerId.includes(provider) && !providerName.includes(provider)) {
      return false;
    }
  }
  if (capability.kind === "mcp_tool" && discoveredDynamicToolNames.has(capability.name)) {
    return false;
  }
  if (capability.kind !== "mcp_tool" && capability.kind !== "skill") {
    return false;
  }
  return true;
}

function scoreToolSearchCapability(capability: CapabilityDescriptor, query?: string): number | undefined {
  if (!query) {
    return 0;
  }
  const normalizedQuery = query.toLowerCase();
  const fields = [
    capability.name,
    capability.title ?? "",
    capability.permissionName,
    capability.description,
    capability.providerId,
    capability.searchHint ?? "",
    JSON.stringify(capability.metadata ?? {})
  ].map((field) => field.toLowerCase());
  if (fields.some((field) => field === normalizedQuery)) {
    return 0;
  }
  if (fields.some((field) => field.startsWith(normalizedQuery))) {
    return 1;
  }
  if (fields.some((field) => field.includes(normalizedQuery))) {
    return 2;
  }
  return undefined;
}

function kindPriorityForToolSearch(kind: string): number {
  if (kind === "mcp_tool") {
    return 0;
  }
  if (kind === "skill") {
    return 1;
  }
  return 2;
}

export function renderToolSearchDetail(
  search: { query?: string; limit: number; kind?: string; provider?: string },
  matches: ToolSearchMatch[],
  loadedToolNames: string[]
): string {
  const lines = [
    `ToolSearch query=${JSON.stringify(search.query ?? "")} limit=${search.limit}${search.kind ? ` kind=${search.kind}` : ""}${search.provider ? ` provider=${search.provider}` : ""}`,
    matches.length ? `Matches: ${matches.length}` : "Matches: none"
  ];
  if (loadedToolNames.length) {
    lines.push(`Loaded for next turn: ${loadedToolNames.join(", ")}`);
  }
  for (const [index, match] of matches.entries()) {
    lines.push(`${index + 1}. ${match.action}${match.loadNextTurn ? " (load next turn)" : ""}`);
    lines.push(`   kind: ${match.kind}`);
    lines.push(`   provider: ${match.providerId}`);
    lines.push(`   title: ${previewActivityValue(match.title ?? match.name)}`);
    lines.push(`   description: ${previewActivityValue(match.description)}`);
    if (match.searchHint) {
      lines.push(`   hint: ${previewActivityValue(match.searchHint)}`);
    }
    if (match.activationName) {
      lines.push(`   activate with: skill.activate { name: ${JSON.stringify(match.activationName)} }`);
    }
  }
  return lines.join("\n");
}

function normalizeSearchText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function clampToolSearchLimit(value: unknown): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return 8;
  }
  return Math.min(Math.floor(parsed), 12);
}

export function partitionToolCalls(
  calls: CodingLoopToolCall[],
  options: { agentSpecs?: AgentSpec[]; maxParallel?: number } = {}
): Array<{ concurrent: boolean; concurrencyClass: ToolConcurrencyClass; calls: CodingLoopToolCall[] }> {
  const batches: Array<{ concurrent: boolean; concurrencyClass: ToolConcurrencyClass; calls: CodingLoopToolCall[] }> = [];
  const maxParallel = Math.max(1, options.maxParallel ?? calls.length);
  for (const call of calls) {
    let concurrencyClass: ToolConcurrencyClass = "write_exclusive";
    try {
      if (call.action === TOOL_SEARCH_TOOL_NAME || call.action === "tool.search") {
        concurrencyClass = "read_parallel";
      } else if (call.action?.startsWith("mcp__")) {
        concurrencyClass = "network_limited";
      } else if (call.action === SKILL_ACTIVATE_TOOL_NAME) {
        concurrencyClass = "write_exclusive";
      } else {
        concurrencyClass = classifyToolCallConcurrency(call, options.agentSpecs);
      }
    } catch {
      concurrencyClass = "write_exclusive";
    }
    const concurrent = concurrencyClass === "read_parallel" || concurrencyClass === "delegate_parallel";
    const last = batches[batches.length - 1];
    if (concurrent && canShareConcurrentBatch(last, call, concurrencyClass, options.agentSpecs ?? [], maxParallel)) {
      last.calls.push(call);
    } else {
      batches.push({ concurrent, concurrencyClass, calls: [call] });
    }
  }
  return batches;
}

function classifyToolCallConcurrency(call: CodingLoopToolCall, agentSpecs: AgentSpec[] = []): ToolConcurrencyClass {
  const action = normalizeToolAction({ ...(call.inputs ?? {}), action: call.action ?? call.inputs?.action });
  if (isParallelReadOnlyDelegateAction(action, agentSpecs)) {
    return "read_parallel";
  }
  if (isParallelScopedWriteDelegateAction(action, agentSpecs)) {
    return "delegate_parallel";
  }
  return classifyToolConcurrency(action);
}

function canShareConcurrentBatch(
  last: { concurrent: boolean; concurrencyClass: ToolConcurrencyClass; calls: CodingLoopToolCall[] } | undefined,
  call: CodingLoopToolCall,
  concurrencyClass: ToolConcurrencyClass,
  agentSpecs: AgentSpec[],
  maxParallel: number
): boolean {
  if (!last?.concurrent || last.concurrencyClass !== concurrencyClass || last.calls.length >= maxParallel) {
    return false;
  }
  if (concurrencyClass !== "delegate_parallel") {
    return true;
  }
  return canBatchParallelScopedWriteDelegate(last.calls, call, agentSpecs);
}

function isParallelReadOnlyDelegateAction(action: ToolAction, agentSpecs: AgentSpec[]): boolean {
  if (action.type !== "agent.delegate" || action.preferred_mode !== "parallel") {
    return false;
  }
  const spec = findDelegateAgentSpec(action, agentSpecs);
  return spec?.write_policy === "read_only";
}

function isParallelScopedWriteDelegateAction(
  action: ToolAction,
  agentSpecs: AgentSpec[]
): action is Extract<ToolAction, { type: "agent.delegate" }> {
  if (action.type !== "agent.delegate" || action.preferred_mode !== "parallel") {
    return false;
  }
  const spec = findDelegateAgentSpec(action, agentSpecs);
  return spec?.write_policy === "scoped_write" && parallelScopedWriteScope(action.file_scope) !== undefined;
}

function findDelegateAgentSpec(action: Extract<ToolAction, { type: "agent.delegate" }>, agentSpecs: AgentSpec[]): AgentSpec | undefined {
  const preferredId = action.preferred_agent_spec_id?.trim();
  if (preferredId) {
    return agentSpecs.find((spec) => spec.id === preferredId);
  }
  const capability = action.capability.trim();
  return agentSpecs.find((spec) => spec.id === capability);
}

function canBatchParallelScopedWriteDelegate(
  existingCalls: CodingLoopToolCall[],
  nextCall: CodingLoopToolCall,
  agentSpecs: AgentSpec[]
): boolean {
  const nextScope = parallelScopedWriteScopeForCall(nextCall, agentSpecs);
  if (!nextScope) {
    return false;
  }
  for (const call of existingCalls) {
    const existingScope = parallelScopedWriteScopeForCall(call, agentSpecs);
    if (!existingScope || scopesOverlap(existingScope, nextScope)) {
      return false;
    }
  }
  return true;
}

function parallelScopedWriteScopeForCall(call: CodingLoopToolCall, agentSpecs: AgentSpec[]): string[] | undefined {
  const action = normalizeToolAction({ ...(call.inputs ?? {}), action: call.action ?? call.inputs?.action });
  if (!isParallelScopedWriteDelegateAction(action, agentSpecs)) {
    return undefined;
  }
  return parallelScopedWriteScope(action.file_scope);
}

function parallelScopedWriteScope(fileScope: string[] | undefined): string[] | undefined {
  if (!fileScope?.length) {
    return undefined;
  }
  const normalized: string[] = [];
  for (const item of fileScope) {
    const candidate = normalizeParallelScopePath(item);
    if (!candidate) {
      return undefined;
    }
    normalized.push(candidate);
  }
  return [...new Set(normalized)];
}

function normalizeParallelScopePath(path: string): string | undefined {
  const normalized = path.trim().replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+/g, "/").replace(/\/$/, "");
  if (!normalized || normalized === "." || /[*?[\]{}!]/.test(normalized)) {
    return undefined;
  }
  return normalized;
}

function scopesOverlap(left: string[], right: string[]): boolean {
  return left.some((leftPath) => right.some((rightPath) => pathScopesOverlap(leftPath, rightPath)));
}

function pathScopesOverlap(left: string, right: string): boolean {
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

function classifyToolConcurrency(action: ToolAction): ToolConcurrencyClass {
  if ([
    "file.read",
    "file.list",
    "file.glob",
    "file.grep",
    "file.stat",
    "file.resolve",
    "json.read",
    "package.info",
    "project.detect",
    "git.status",
    "git.diff",
    "git.log",
    "blackboard.read",
    "blackboard.search",
    "blackboard.list",
    "agent.list",
    "agent.status",
    "swarm.directory",
    "swarm.read",
    "process.status",
    "process.list",
    "process.tail",
    "process.grep",
    "ToolSearch",
    "tool.search"
  ].includes(action.type)) {
    return "read_parallel";
  }
  if (action.type === "process.start") {
    return "background_process";
  }
  if (action.type === "web.search" || action.type === "web.fetch") {
    return "network_limited";
  }
  if (action.type === "code.test" || action.type === "code.lint" || action.type === "code.build" || action.type === "shell.exec" || action.type === "exec" || action.type === "package.install") {
    return "verify_exclusive";
  }
  return "write_exclusive";
}
