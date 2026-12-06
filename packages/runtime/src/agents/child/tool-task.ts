import type { AgentResultPayload, BlackboardEntry, SwarmEnvelope } from "@swarm/protocol";
import { loadSwarmSettings } from "@swarm/config";
import { normalizeToolAction, renderToolResultDetail, runLocalTool } from "@swarm/tooling/tools";
import type { AgentDelegateAction, ToolAction, WebSearchAction } from "@swarm/protocol";
import { formatToolFailureContent } from "../../coding-agent-loop.js";
import { assertToolActionAllowedBySandbox, sandboxDecisionFromError, sandboxDecisionFromUnknown, sandboxFailureSummary } from "@swarm/tooling/tools";
import type { WorkerToolCall, WorkerToolResult } from "../worker-loop-contract.js";
import { classifyToolError, isRetryableToolError, isWorkerLoopToolAllowed, parseToolTaskSandboxSettings, prepareToolOutput, recoverySuggestionForChildToolError, selectFallbackGrepRoot, selectFallbackReadPaths, toolTaskActionName, workerToolActionName } from "./helpers.js";
import { childBlackboardTools, debug, delegateToAgent, provider, sendReply, spec, workspace } from "./ipc.js";

export async function executeWorkerToolCall(call: WorkerToolCall, envelope: SwarmEnvelope): Promise<WorkerToolResult> {
  const id = call.id ?? `tool_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    const inputs = { ...(call.inputs ?? {}), action: call.action ?? call.inputs?.action };
    const action = normalizeToolAction(inputs);
    if (!isWorkerLoopToolAllowed(action)) {
      return {
        id,
        action: action.type,
        status: "failed",
        summary: `${action.type} is not allowed inside the worker loop`,
        errorCode: "PERMISSION_DENIED",
        recoverable: true,
        content: "Mutating, shell, install, verification, branch, compile, and delegation tools must be planned as normal Swarm tasks so approvals and scheduling stay enforced."
      };
    }

    const toolContext = {
      workspace,
      settings: loadSwarmSettings(workspace),
      sessionId: envelope.session_id,
      taskId: envelope.task_id,
      attempt: envelope.attempt,
      serverWebSearch: (searchAction: WebSearchAction) => provider.webSearch(searchAction),
      blackboard: childBlackboardTools(envelope),
      agent: { agent_id: spec.agent_id, role: spec.role },
      delegate: (delegateAction: AgentDelegateAction) => delegateToAgent(delegateAction, envelope)
    };
    const result = await runLocalTool(action, toolContext);
    const prepared = await prepareToolOutput(envelope, result, renderToolResultDetail(result));
    const sandbox = sandboxDecisionFromUnknown(result.metadata?.sandbox ?? result.data);
    return {
      id,
      action: action.type,
      reason: call.reason,
      status: result.status ?? "success",
      summary: result.summary,
      content: prepared.content,
      outputRef: prepared.outputRef,
      data: prepared.data,
      errors: result.errors,
      errorCode: result.errorCode,
      retryable: result.retryable,
      recoverable: result.recoverable,
      recoverySuggestion: result.recoverySuggestion,
      sandbox
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const errorCode = classifyToolError(error);
    const sandbox = sandboxDecisionFromError(error);
    const actionName = workerToolActionName(call);
    const summary = sandbox ? sandboxFailureSummary(sandbox) : reason;
    const recoverySuggestion = recoverySuggestionForChildToolError(errorCode, reason, sandbox);
    return {
      id,
      action: actionName,
      status: "failed",
      summary,
      content: formatToolFailureContent(actionName, summary, errorCode, recoverySuggestion, sandbox),
      data: { error: reason, action: actionName, ...(sandbox ? { sandbox } : {}) },
      errors: [reason],
      errorCode,
      retryable: isRetryableToolError(errorCode),
      recoverable: true,
      recoverySuggestion,
      sandbox
    };
  }
}

export async function handleToolTask(envelope: SwarmEnvelope): Promise<void> {
  sendReply(envelope, "task.accept", "task.accepted", { task_id: envelope.task_id });
  sendReply(envelope, "task.start", "task.started", { task_id: envelope.task_id });

  try {
    const payload = envelope.payload as {
      inputs?: Record<string, unknown>;
      task?: { required_capabilities?: string[] };
      context?: BlackboardEntry[];
      attempt?: number;
    };
    const inputs = payload.inputs ?? {};
    const action = normalizeToolAction(inputs, payload.task?.required_capabilities?.[0] ?? envelope.intent);
    const sandboxSettings = parseToolTaskSandboxSettings(inputs);
    assertToolActionAllowedBySandbox(action, {
      writePolicy: sandboxSettings.writePolicy,
      workspace,
      fileScope: sandboxSettings.fileScope
    });
    const toolContext = {
      workspace,
      settings: loadSwarmSettings(workspace),
      sessionId: envelope.session_id,
      taskId: envelope.task_id,
      attempt: envelope.attempt,
      serverWebSearch: (searchAction: WebSearchAction) => provider.webSearch(searchAction),
      blackboard: childBlackboardTools(envelope),
      agent: { agent_id: spec.agent_id, role: spec.role },
      delegate: (delegateAction: AgentDelegateAction) => delegateToAgent(delegateAction, envelope)
    };
    const stopTimer = debug?.time("tool", `${action.type} ${envelope.task_id ?? "?"}`);
    debug?.debug("tool", `executing ${action.type}`, { input: inputs });
    let result = await runLocalTool(action, toolContext);

    if (action.type === "file.read" && result.status === "failed") {
      const fallbackPaths = selectFallbackReadPaths(payload.context ?? []);
      if (fallbackPaths.length > 0) {
        const fallbackAction: Extract<ToolAction, { type: "file.read" }> = {
          type: "file.read",
          paths: fallbackPaths,
          startLine: action.startLine,
          endLine: action.endLine ?? 240,
          maxBytes: Math.min(action.maxBytes ?? 200_000, 80_000)
        };
        debug?.warn("tool", `file.read failed; retrying with ${fallbackPaths.length} discovered path(s)`);
        const fallbackResult = await runLocalTool(fallbackAction, toolContext);
        result = {
          ...fallbackResult,
          summary: `adaptive read fallback: ${fallbackResult.summary}`,
          data: {
            requested: action.paths ?? action.path,
            fallbackPaths,
            fallback: fallbackResult.data,
            originalErrors: result.errors
          },
          metadata: {
            ...(fallbackResult.metadata ?? {}),
            adaptiveFallback: true,
            originalSummary: result.summary
          }
        };
      }
    }

    if (action.type === "file.grep" && result.status === "failed" && result.recoverable) {
      const fallbackRoot = selectFallbackGrepRoot(payload.context ?? [], action.root);
      if (fallbackRoot && fallbackRoot !== action.root) {
        const fallbackAction: Extract<ToolAction, { type: "file.grep" }> = {
          ...action,
          root: fallbackRoot
        };
        debug?.warn("tool", `file.grep failed for root=${action.root}; retrying with root=${fallbackRoot}`);
        const fallbackResult = await runLocalTool(fallbackAction, toolContext);
        result = {
          ...fallbackResult,
          summary: `adaptive grep fallback (${action.root} -> ${fallbackRoot}): ${fallbackResult.summary}`,
          data: {
            requestedRoot: action.root,
            fallbackRoot,
            fallback: fallbackResult.data,
            originalErrors: result.errors
          },
          metadata: {
            ...(fallbackResult.metadata ?? {}),
            adaptiveFallback: true,
            originalSummary: result.summary,
            requestedRoot: action.root,
            fallbackRoot
          }
        };
      }
    }

    debug?.debug("tool", `result: ${result.summary}`);
    const detail = renderToolResultDetail(result);
    const prepared = await prepareToolOutput(envelope, result, detail);
    const sandbox = sandboxDecisionFromUnknown(result.metadata?.sandbox ?? result.data);
    sendReply(envelope, "task.result", "tool.completed", {
      status: result.status === "failed" ? "failed" : "completed",
      summary: result.summary,
      data: prepared.data,
      content: prepared.content,
      outputRef: prepared.outputRef,
      toolStatus: result.status ?? (result.metadata?.error ? "failed" : "success"),
      errors: result.errors,
      errorCode: result.errorCode,
      retryable: result.retryable,
      recoverable: result.recoverable,
      toolRecoverySuggestion: result.recoverySuggestion,
      sandbox
    } satisfies AgentResultPayload);
    stopTimer?.();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const errorCode = classifyToolError(error);
    const sandbox = sandboxDecisionFromError(error);
    const summary = sandbox ? sandboxFailureSummary(sandbox) : reason;
    const toolRecoverySuggestion = recoverySuggestionForChildToolError(errorCode, reason, sandbox);
    const detail = formatToolFailureContent(toolTaskActionName(envelope), summary, errorCode, toolRecoverySuggestion, sandbox);
    debug?.error("tool", `failed: ${reason}`, { stack: error instanceof Error ? error.stack : undefined });
    sendReply(envelope, "task.result", "tool.failed", {
      status: "failed",
      summary,
      content: detail,
      toolStatus: "failed",
      errors: [reason],
      errorCode,
      retryable: isRetryableToolError(errorCode),
      data: { error: reason, action: toolTaskActionName(envelope), ...(sandbox ? { sandbox } : {}) },
      toolRecoverySuggestion,
      sandbox
    } satisfies AgentResultPayload);
  }
}
