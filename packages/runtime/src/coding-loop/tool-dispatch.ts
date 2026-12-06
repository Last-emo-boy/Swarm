import { randomUUID } from "node:crypto";
import { attachApprovalGovernance, recoveryAdviceFromToolFailure, shouldRecordGovernanceEvidence, type AgentDelegateAction, type CapabilityDescriptor, type LocalToolContext, type ToolResult } from "@swarm/protocol";
import { assertCapabilityAllowedBySandbox, assertToolActionAllowedBySandbox, createToolApprovalRequest, decideToolPermission, normalizeToolAction, renderToolResultDetail, runLocalTool, sandboxDecisionFromError, sandboxFailureSummary, taskContractForToolAction } from "@swarm/tooling/tools";
import type { RuntimeAgentIdentity } from "../events.js";
import { MAX_DELEGATE_DEPTH, TOOL_SEARCH_TOOL_NAME, type CodingLoopOptions, type CodingLoopToolCall, type CodingLoopToolResult, type LoopActivityPhase } from "./types.js";
import { assertDynamicCapabilityAllowedByToolPolicy, assertRawToolAllowedByPolicy, dynamicCapabilityMatchesAction, isDynamicCapabilityAction, isDynamicCapabilityLoaded, isToolAllowedForPersona, isToolDeniedByPolicy, isToolSearchAction, localCapabilityIdForAction, parseToolSearchInputs, renderToolSearchDetail, searchDeferredCapabilities } from "./tool-policy.js";
import { classifyToolError, codingLoopResultFromTool, describeToolAction, formatToolFailureContent, prepareToolOutput, previewActivityValue, recoveryAdviceForRawToolResult, recoverySuggestionForToolError } from "./helpers.js";

export type CodingLoopToolHost = {
  options: CodingLoopOptions;
  discoveredDynamicToolNames: Set<string>;
  activityAgentIdentity(): RuntimeAgentIdentity | undefined;
  emitActivity(
    sessionId: string,
    phase: LoopActivityPhase,
    message: string,
    options?: { turn?: number; maxTurns?: number; tool?: string; taskId?: string }
  ): void;
  delegateWorker(action: AgentDelegateAction, sessionId: string, parentTaskId: string): Promise<ToolResult>;
};

export async function executeCodingLoopToolCall(
  host: CodingLoopToolHost,
  call: CodingLoopToolCall,
  sessionId: string,
  turn: number | undefined,
  modelCapabilities: CapabilityDescriptor[],
  turnDiscoveredToolNames: Set<string>
): Promise<{ result: CodingLoopToolResult }> {
  const id = call.id ?? `tool_${randomUUID()}`;
  let actionName = typeof call.action === "string"
    ? call.action
    : typeof call.inputs?.action === "string"
      ? call.inputs.action
      : "unknown";
  let taskContract: ReturnType<typeof taskContractForToolAction> | undefined;
  try {
    assertRawToolAllowedByPolicy(call.action ?? call.inputs?.action, host.options.allowedTools, host.options.disallowedTools);
    const toolSearchResult = await tryExecuteToolSearch(host, call, id, sessionId, turn, modelCapabilities, turnDiscoveredToolNames);
    if (toolSearchResult) {
      return toolSearchResult;
    }
    const capabilityResult = await tryExecuteDynamicCapability(host, call, id, sessionId, turn, modelCapabilities);
    if (capabilityResult) {
      return capabilityResult;
    }
    const action = normalizeToolAction({ ...(call.inputs ?? {}), action: call.action ?? call.inputs?.action });
    actionName = action.type;
    taskContract = taskContractForToolAction(action, {
      writePolicy: host.options.writePolicy,
      fileScope: host.options.fileScope
    });
    if (host.options.allowedTools && !isToolAllowedForPersona(action.type, host.options.allowedTools)) {
      throw new Error(`Tool action denied by run tool policy: ${action.type}`);
    }
    if (host.options.disallowedTools && isToolDeniedByPolicy(action.type, host.options.disallowedTools)) {
      throw new Error(`Tool action denied by run tool policy: ${action.type}`);
    }
    // The swarm tools are the main session's: a worker does not place work on other nodes or read the host for it.
    if (action.type.startsWith("swarm.") && ((host.options.role ?? "main") !== "main" || !host.options.swarm)) {
      throw new Error(`${action.type} is only available in the main Swarm session`);
    }
    assertToolActionAllowedBySandbox(action, {
      writePolicy: host.options.writePolicy,
      workspace: host.options.workspace,
      fileScope: host.options.fileScope
    });
    host.emitActivity(sessionId, "running_tool", `Running ${describeToolAction(action)}`, { turn, tool: action.type, taskId: id });
    if (host.options.invokeCapability) {
      const capabilityId = localCapabilityIdForAction(action.type);
      const rawResult = await host.options.invokeCapability(
        capabilityId,
        { ...(call.inputs ?? {}), action: call.action ?? action.type },
        sessionId,
        {
          taskId: id,
          title: call.reason ?? action.type,
          allowDelegate: (host.options.delegateDepth ?? MAX_DELEGATE_DEPTH) > 0,
          source: "coding_loop",
          writePolicy: host.options.writePolicy,
          fileScope: host.options.fileScope
        }
      );
      return { result: codingLoopResultFromTool(id, action.type, rawResult) };
    }
    const permissionDecision = decideToolPermission(action, host.options.settings, { workspace: host.options.workspace });
    if (permissionDecision.decision === "deny") {
      throw new Error(`Tool action denied by ~/.swarm/settings.json permissions: ${describeToolAction(action)}`);
    }
    if (permissionDecision.decision === "ask") {
      if (!host.options.approvalHandler) {
        throw new Error(`Tool action requires approval but no approval handler is available: ${action.type}`);
      }
      const request = createToolApprovalRequest(action, permissionDecision);
      request.session_id = sessionId;
      request.task_id = id;
      attachApprovalGovernance(request, {
        status: "requested",
        decision_source: "tool.permission",
        actor_id: host.options.workerId ?? "main_swarm"
      });
      host.emitActivity(sessionId, "waiting_approval", `Waiting for approval: ${describeToolAction(action)}`, { turn, tool: action.type, taskId: id });
      host.options.events.emitEvent({ type: "approval", request, status: "pending" });
      const approved = await host.options.approvalHandler(request);
      host.options.events.emitEvent({ type: "approval", request, status: approved ? "approved" : "denied" });
      if (!approved) {
        throw new Error(`Tool action denied: ${action.type}`);
      }
    } else {
      const request = createToolApprovalRequest(action, permissionDecision);
      request.session_id = sessionId;
      request.task_id = id;
      attachApprovalGovernance(request, {
        status: "evidence",
        decision_source: "tool.permission",
        actor_id: host.options.workerId ?? "main_swarm"
      });
      if (request.governance && shouldRecordGovernanceEvidence(request)) {
        host.options.events.emitEvent({ type: "governance", governance: request.governance });
      }
    }

    const toolContext: LocalToolContext = {
      workspace: host.options.workspace,
      settings: host.options.settings,
      sessionId,
      taskId: id,
      attempt: 0,
      serverWebSearch: (searchAction) => host.options.provider.webSearch(searchAction),
      onWorkspaceChange: host.options.onWorkspaceChange,
      onFileLock: host.options.onFileLock,
      agentControl: host.options.agentControl,
      swarm: host.options.swarm,
      delegate: (host.options.delegateDepth ?? MAX_DELEGATE_DEPTH) > 0
        ? (action) => host.delegateWorker(action, sessionId, id)
        : undefined
    };
    const rawResult = await runLocalTool(action, toolContext);
    const prepared = await prepareToolOutput(sessionId, id, rawResult, renderToolResultDetail(rawResult));
    const recovery = rawResult.recovery ?? recoveryAdviceForRawToolResult(action.type, rawResult);
    const result: CodingLoopToolResult = {
      id,
      action: action.type,
      status: rawResult.status ?? "success",
      summary: rawResult.summary,
      content: prepared.content,
      outputRef: prepared.outputRef,
      data: prepared.data,
      errors: rawResult.errors,
      errorCode: rawResult.errorCode,
      recoverySuggestion: rawResult.recoverySuggestion,
      recovery,
      metadata: rawResult.metadata
    };
    host.options.events.emitEvent({
      type: "tool_result",
      session_id: sessionId,
      task_id: id,
      title: call.reason ?? action.type,
      action: action.type,
      summary: rawResult.summary,
      content: prepared.content,
      status: result.status,
      outputRef: prepared.outputRef,
      errorCode: rawResult.errorCode,
      recoverySuggestion: rawResult.recoverySuggestion,
      recovery,
      metadata: rawResult.metadata,
      write_policy: taskContract.write_policy,
      file_scope: taskContract.file_scope,
      sandbox: result.sandbox,
      agent: host.activityAgentIdentity()
    });
    return { result };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const errorCode = classifyToolError(error);
    const sandbox = sandboxDecisionFromError(error);
    const summary = sandbox ? sandboxFailureSummary(sandbox) : reason;
    const recoverySuggestion = recoverySuggestionForToolError(errorCode, reason, sandbox);
    const recovery = recoveryAdviceFromToolFailure({
      action: actionName,
      reason,
      errorCode,
      recoverySuggestion,
      sandbox
    });
    const result: CodingLoopToolResult = {
      id,
      action: actionName,
      status: "failed",
      summary,
      content: formatToolFailureContent(actionName, summary, errorCode, recoverySuggestion, sandbox, recovery),
      errors: [reason],
      errorCode,
      recoverySuggestion,
      recovery,
      sandbox
    };
    host.options.events.emitEvent({
      type: "tool_result",
      session_id: sessionId,
      task_id: id,
      title: call.reason ?? String(result.action),
      action: String(result.action),
      summary,
      content: result.content,
      status: "failed",
      errorCode: result.errorCode,
      recoverySuggestion: result.recoverySuggestion,
      recovery: result.recovery,
      write_policy: taskContract?.write_policy,
      file_scope: taskContract?.file_scope,
      sandbox: result.sandbox,
      agent: host.activityAgentIdentity()
    });
    return { result };
  }
}

async function tryExecuteDynamicCapability(
  host: CodingLoopToolHost,
  call: CodingLoopToolCall,
  id: string,
  sessionId: string,
  turn: number | undefined,
  capabilities: CapabilityDescriptor[]
): Promise<{ result: CodingLoopToolResult } | undefined> {
  if (!host.options.invokeCapability || !isDynamicCapabilityAction(call.action)) {
    return undefined;
  }
  const action = call.action;
  const capability = capabilities.find((item) => dynamicCapabilityMatchesAction(item, action));
  if (!capability) {
    return undefined;
  }
  assertDynamicCapabilityAllowedByToolPolicy(capability, host.options.allowedTools, host.options.disallowedTools);
  assertCapabilityAllowedBySandbox(capability, host.options.writePolicy);
  if (!isDynamicCapabilityLoaded(capability, host.discoveredDynamicToolNames)) {
    const recoverySuggestion = capability.kind === "mcp_tool"
      ? `Use ToolSearch with a focused query such as ${JSON.stringify(capability.title ?? capability.name)} or ${JSON.stringify(capability.searchHint ?? capability.providerId)} first, then retry on the next turn.`
      : "Use ToolSearch to discover the relevant capability first.";
    const summary = `Tool ${capability.name} is deferred and not yet loaded.`;
    const recovery = recoveryAdviceFromToolFailure({
      action: capability.name,
      reason: summary,
      errorCode: "TOOL_DEFERRED",
      recoverySuggestion
    });
    const rawResult: ToolResult = {
      action: capability.name,
      status: "failed",
      summary,
      content: formatToolFailureContent(capability.name, summary, "TOOL_DEFERRED", recoverySuggestion, undefined, recovery),
      errorCode: "TOOL_DEFERRED",
      recoverySuggestion,
      recovery,
      data: {
        capability_id: capability.id,
        provider_id: capability.providerId,
        should_defer: capability.shouldDefer ?? false,
        search_hint: capability.searchHint
      }
    };
    const prepared = await prepareToolOutput(sessionId, id, rawResult, rawResult.content ?? rawResult.summary);
    const result: CodingLoopToolResult = {
      id,
      action: capability.name,
      status: "failed",
      summary,
      content: prepared.content,
      outputRef: prepared.outputRef,
      data: prepared.data,
      errors: [summary],
      errorCode: "TOOL_DEFERRED",
      recoverySuggestion,
      recovery
    };
    host.options.events.emitEvent({
      type: "tool_result",
      session_id: sessionId,
      task_id: id,
      title: call.reason ?? capability.name,
      action: capability.name,
      summary,
      content: result.content,
      status: "failed",
      outputRef: prepared.outputRef,
      errorCode: result.errorCode,
      recoverySuggestion: result.recoverySuggestion,
      recovery: result.recovery,
      write_policy: host.options.writePolicy ?? (capability.readOnly ? "read_only" : undefined),
      file_scope: host.options.fileScope,
      sandbox: result.sandbox,
      agent: host.activityAgentIdentity()
    });
    return { result };
  }
  host.emitActivity(sessionId, "running_tool", `Running ${capability.name}`, { turn, tool: capability.name, taskId: id });
  const rawResult = await host.options.invokeCapability(capability.id, call.inputs ?? {}, sessionId, {
    taskId: id,
    title: call.reason ?? capability.name,
    source: "coding_loop",
    writePolicy: host.options.writePolicy,
    fileScope: host.options.fileScope
  });
  const result = codingLoopResultFromTool(id, capability.name, rawResult);
  return { result };
}

async function tryExecuteToolSearch(
  host: CodingLoopToolHost,
  call: CodingLoopToolCall,
  id: string,
  sessionId: string,
  turn: number | undefined,
  capabilities: CapabilityDescriptor[],
  turnDiscoveredToolNames: Set<string>
): Promise<{ result: CodingLoopToolResult } | undefined> {
  if (!isToolSearchAction(call.action)) {
    return undefined;
  }
  const search = parseToolSearchInputs(call.inputs ?? {});
  host.emitActivity(sessionId, "running_tool", `Searching deferred tools: ${previewActivityValue(search.query ?? "all")}`, { turn, tool: TOOL_SEARCH_TOOL_NAME, taskId: id });
  const matches = searchDeferredCapabilities(capabilities, search, host.discoveredDynamicToolNames);
  const loadedToolNames = matches
    .filter((match) => match.kind === "mcp_tool" && match.loadNextTurn)
    .map((match) => match.name);
  for (const toolName of loadedToolNames) {
    turnDiscoveredToolNames.add(toolName);
  }
  const rawResult: ToolResult = {
    action: TOOL_SEARCH_TOOL_NAME,
    status: "success",
    summary: matches.length
      ? `ToolSearch found ${matches.length} matching capabilities and loaded ${loadedToolNames.length} MCP tools for the next turn.`
      : "ToolSearch found no matching deferred capabilities.",
    content: renderToolSearchDetail(search, matches, loadedToolNames),
    data: {
      query: search.query ?? "",
      limit: search.limit,
      match_count: matches.length,
      loaded_tool_names: loadedToolNames,
      matches
    }
  };
  const prepared = await prepareToolOutput(sessionId, id, rawResult, rawResult.content ?? rawResult.summary);
  const result: CodingLoopToolResult = {
    id,
    action: TOOL_SEARCH_TOOL_NAME,
    status: "success",
    summary: rawResult.summary,
    content: prepared.content,
    outputRef: prepared.outputRef,
    data: prepared.data
  };
  host.options.events.emitEvent({
    type: "tool_result",
    session_id: sessionId,
    task_id: id,
    title: call.reason ?? TOOL_SEARCH_TOOL_NAME,
    action: TOOL_SEARCH_TOOL_NAME,
    summary: rawResult.summary,
    content: result.content,
    status: "success",
    outputRef: prepared.outputRef,
    write_policy: "read_only",
    agent: host.activityAgentIdentity()
  });
  return { result };
}
