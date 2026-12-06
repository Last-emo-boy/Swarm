import { randomUUID } from "node:crypto";
import type { AgentDelegateAction, CapabilityDescriptor, ToolResult } from "@swarm/protocol";
import { codingLoopThinking } from "@swarm/config";
import type { RuntimeAgentIdentity, SessionOutcome } from "./events.js";
import type { ExecutionResult } from "./orchestrator.js";
import { listAgentSpecs } from "@swarm/tooling/extensions";
import { delegatedToolStatus, workerStatusFromExecutionStatus } from "./execution-status.js";
import { applyToolResultBudget, createContentReplacementState } from "./tool-result-budget.js";
import { type CodingLoopModelResult, type CodingLoopOptions, type CodingLoopToolCall, type CodingLoopToolResult, type CodingLoopTurnRequest, type ControlDecision, type LiveUserMessage, type LoopActivityPhase, MAX_DELEGATE_DEPTH, MAX_LOOP_TURNS, MAX_TOOL_CALLS, MAX_UNUSABLE_REPLIES, MODEL_OUTPUT_TOKENS_CONTROL, MODEL_OUTPUT_TOKENS_MAIN_LOOP, MODEL_OUTPUT_TOKENS_WORKER_LOOP, TOOL_RESULT_FRESH_BUDGET_BYTES, TOOL_RESULT_PER_TURN_BUDGET_BYTES, TOOL_RESULT_PERSIST_PREVIEW_BYTES, UNUSABLE_REPLY_INSTRUCTION } from "./coding-loop/types.js";
import { allowedToolNames, dynamicCapabilityToolSchemas, partitionToolCalls, renderDeferredToolCatalog } from "./coding-loop/tool-policy.js";
import { collectOutcome, compactToolResultHistory, finalActivityMessage, finalActivityPhase, firstLine, hasUnresolvedToolFailure, parseJsonObject, summarizeCodingLoopFinalStatus, summarizeToolBatch } from "./coding-loop/helpers.js";
import { codingLoopCacheKey, codingLoopSystemPrompt, codingLoopUserPrompt } from "./coding-loop/prompt-builder.js";
import { parseCodingLoopModelResultWithRepair, unusableReplyResult, verificationCompletionGapResult, workspaceCompletionGapResult, workspaceTransactionConflictResult } from "./coding-loop/turn-validation.js";
import { executeCodingLoopToolCall, type CodingLoopToolHost } from "./coding-loop/tool-dispatch.js";

export type { ToolConcurrencyClass, CodingLoopFinalStatusInput, ToolFailureRecoveryStateInput, CodingLoopFinalStatus, CodingLoopOutcomeSignals, CodingLoopCacheLabQualityVerdict, CodingLoopCacheLabReplay, CodingLoopCacheLabResult, CodingLoopCacheLabReport, ControlDecision, CodingLoopSwarm } from "./coding-loop/types.js";
export { finalActivityPhase, finalActivityMessage, collectCodingLoopOutcomeSignals, summarizeCodingLoopFinalStatus, hasUnresolvedToolFailure, formatToolFailureContent } from "./coding-loop/helpers.js";
export { evaluateCodingLoopCacheLab, selectBestCodingLoopCacheLabResult, selectTopHitCodingLoopCacheLabResult, formatCodingLoopCacheLabReport } from "./coding-loop/cache-lab.js";

export class CodingAgentLoop {
  private readonly liveMessages: LiveUserMessage[] = [];
  private readonly controlDecisions: ControlDecision[] = [];
  private readonly discoveredDynamicToolNames = new Set<string>();
  private nextLiveSeq = 1;
  private sessionId = "";
  private currentPhase = "idle";
  private lastResultSummary = "";
  private interruptRequested = false;
  private stopRequested = false;
  private stopReason = "";

  constructor(private readonly options: CodingLoopOptions) {}

  private activityAgentIdentity(): RuntimeAgentIdentity | undefined {
    if (!this.options.workerId) {
      return undefined;
    }
    const worker = this.options.workerStore?.get(this.options.workerId);
    return {
      worker_id: this.options.workerId,
      agent_id: worker?.agent_spec_id ?? worker?.capability ?? this.options.workerId,
      role: this.options.role ?? "worker",
      capability: worker?.capability,
      display_name: worker?.display_name,
      role_title: worker?.role_title,
      agent_spec_id: worker?.agent_spec_id,
      invocation_mode: worker?.invocation_mode
    };
  }

  async submitUserMessage(content: string, options: { requestId?: string } = {}): Promise<ControlDecision> {
    const message: LiveUserMessage = {
      id: options.requestId ?? `live_${randomUUID()}`,
      seq: this.nextLiveSeq,
      content,
      createdAt: new Date().toISOString()
    };
    this.nextLiveSeq += 1;
    this.liveMessages.push(message);
    this.options.events.emitEvent({ type: "live_message", id: message.id, session_id: this.sessionId || undefined, content, status: "received" });
    this.options.events.emitEvent({ type: "live_message", id: message.id, session_id: this.sessionId || undefined, content, status: "processing" });
    const decision = await this.decideControl(message).catch((error: unknown): ControlDecision => ({
      message_id: message.id,
      action: "inject_next_turn",
      reason: `Control decision failed: ${error instanceof Error ? error.message : String(error)}`,
      instruction: content
    }));
    this.controlDecisions.push(decision);
    if (decision.action === "interrupt_and_redirect" || decision.action === "ask_clarification") {
      this.interruptRequested = true;
    }
    this.options.events.emitEvent({ type: "control", ...decision });
    this.options.events.emitEvent({ type: "live_message", id: message.id, session_id: this.sessionId || undefined, content, status: "applied" });
    return decision;
  }

  requestInterrupt(instruction: string, options: { requestId?: string } = {}): ControlDecision {
    const message: LiveUserMessage = {
      id: options.requestId ?? `live_${randomUUID()}`,
      seq: this.nextLiveSeq,
      content: instruction,
      createdAt: new Date().toISOString()
    };
    this.nextLiveSeq += 1;
    this.liveMessages.push(message);
    const decision: ControlDecision = {
      message_id: message.id,
      action: "interrupt_and_redirect",
      reason: "Explicit user interrupt.",
      instruction
    };
    this.controlDecisions.push(decision);
    this.interruptRequested = true;
    this.options.events.emitEvent({ type: "live_message", id: message.id, session_id: this.sessionId || undefined, content: instruction, status: "applied" });
    this.options.events.emitEvent({ type: "control", ...decision });
    return decision;
  }

  requestStop(reason: string): void {
    this.stopRequested = true;
    this.stopReason = reason;
    this.requestInterrupt(reason);
  }

  isSession(sessionId: string): boolean {
    return this.sessionId === sessionId || this.options.sessionId === sessionId;
  }

  async run(objective: string): Promise<ExecutionResult> {
    const role = this.options.role ?? "main";
    const maxTurns = this.options.maxTurns ?? MAX_LOOP_TURNS;
    const maxToolCalls = this.options.maxToolCalls ?? MAX_TOOL_CALLS;
    const sessionId = this.options.sessionId ?? (role === "worker" ? `worker_loop_${randomUUID()}` : `loop_${randomUUID()}`);
    this.sessionId = sessionId;
    this.options.onSessionStart?.(sessionId, this.options.sessionObjective ?? objective);
    const toolResults: CodingLoopToolResult[] = [];
    const replacementState = this.options.initialContentReplacementState
      ?? createContentReplacementState({
        sessionId,
        scopeKind: role === "worker" ? "worker" : "session",
        scopeId: role === "worker" ? this.options.workerId ?? sessionId : sessionId,
        records: this.options.toolReplacementStore?.listForScope(
          role === "worker" ? "worker" : "session",
          role === "worker" ? this.options.workerId ?? sessionId : sessionId
        )
      });
    const changedFiles = new Set<string>();
    const testsRun = new Set<string>();
    const intermediateArtifacts = new Set<string>();
    let toolCallCount = 0;
    /** Replies in a row the loop could not use, even repaired. */
    let unusableReplies = 0;
    let lastResult: CodingLoopModelResult = {
      status: "continue",
      message: "",
      summary: "Starting coding loop",
      tool_calls: [],
      files_touched: [],
      next_actions: []
    };

    this.options.events.emitEvent({ type: "log", level: "info", message: `${role === "worker" ? "Worker" : "Coding"} loop started: ${sessionId}` });
    if (this.options.emitProgress !== false) {
      this.options.events.emitEvent({ type: "progress", completed: 0, total: maxTurns });
    }

    for (let turn = 1; turn <= maxTurns; turn += 1) {
      if (this.isStopRequested()) {
        lastResult = {
          status: "failed",
          summary: this.stopReason || "Worker stopped by main Swarm",
          message: this.stopReason || "Worker stopped before completion.",
          tool_calls: [],
          files_touched: [],
          next_actions: []
        };
        break;
      }
      this.currentPhase = `turn_${turn}:thinking`;
      const turnTaskId = `${role === "worker" ? sessionId : "coding"}_turn_${turn}`;
      this.emitActivity(sessionId, "thinking", `${role === "worker" ? "Worker" : "Swarm"} is thinking`, { turn, maxTurns, taskId: turnTaskId });
      this.options.events.emitEvent({
        type: "task_attempt",
        session_id: sessionId,
        task_id: turnTaskId,
        title: role === "worker" ? "Worker loop turn" : "Coding loop turn",
        attempt: turn,
        status: "started"
      });
      let modelCapabilities: CapabilityDescriptor[] = [];
      let unusableReply: string | undefined;
      try {
        const delegateAvailable = (this.options.delegateDepth ?? MAX_DELEGATE_DEPTH) > 0;
        modelCapabilities = await this.options.listModelCapabilities?.() ?? [];
        const durableContext = await this.options.durableContext?.(sessionId) ?? "";
        const agentMemoryContext = await this.options.agentMemoryContext?.(sessionId) ?? "";
        const swarm = role === "main" ? this.options.swarm : undefined;
        const availableTools = allowedToolNames(
          this.options.allowedTools,
          this.options.disallowedTools,
          delegateAvailable,
          modelCapabilities,
          this.discoveredDynamicToolNames,
          this.options.writePolicy,
          !!swarm
        );
        const swarmDirectory = swarm ? await swarm.summary() : undefined;
        const dynamicToolSchemas = dynamicCapabilityToolSchemas(modelCapabilities, this.discoveredDynamicToolNames);
        const deferredToolCatalog = renderDeferredToolCatalog(modelCapabilities, this.discoveredDynamicToolNames);
        const budgetedToolResults = await applyToolResultBudget(compactToolResultHistory(toolResults), {
          sessionId,
          taskIdPrefix: turnTaskId,
          state: replacementState,
          store: this.options.toolReplacementStore,
          maxFreshBytes: TOOL_RESULT_FRESH_BUDGET_BYTES,
          maxTotalBytes: TOOL_RESULT_PER_TURN_BUDGET_BYTES,
          previewBytes: TOOL_RESULT_PERSIST_PREVIEW_BYTES
        });
        const systemPrompt = codingLoopSystemPrompt({
          role,
          workspace: this.options.workspace,
          delegateAvailable,
          systemPrompt: this.options.systemPrompt,
          appendSystemPrompt: this.options.appendSystemPrompt,
          agentInstructions: this.options.agentInstructions,
          availableTools,
          writePolicy: this.options.writePolicy,
          expectedSideEffects: this.options.expectedSideEffects,
          additionalReadDirectories: this.options.settings.permissions.additionalDirectories,
          swarmDirectory: !!swarm
        });
        const userPrompt = codingLoopUserPrompt({
          objective,
          role,
          parentSessionId: this.options.parentSessionId,
          availableTools,
          dynamicToolSchemas,
          deferredToolCatalog,
          settings: this.options.settings,
          workspace: this.options.workspace,
          durableContext,
          agentMemoryContext,
          swarmDirectory,
          workspaceIndex: this.options.workspaceIndex,
          delegateAvailable,
          toolResults: budgetedToolResults,
          liveMessages: this.liveMessages,
          controlDecisions: this.controlDecisions,
          turn,
          remainingTurns: maxTurns - turn,
          remainingToolCalls: maxToolCalls - toolCallCount
        });
        const turnRequest: CodingLoopTurnRequest = {
          model: this.options.provider.workerModel,
          system: systemPrompt,
          user: userPrompt,
          cache: {
            key: codingLoopCacheKey({
              role,
              sessionId,
              workerId: this.options.workerId,
              systemPrompt,
              userPrompt
            }),
            ttlSeconds: 3600
          },
          usage: {
            sessionId,
            taskId: turnTaskId,
            purpose: `${role}_coding_loop`
          },
          responseFormat: "json_object",
          maxOutputTokens: role === "worker" ? MODEL_OUTPUT_TOKENS_WORKER_LOOP : MODEL_OUTPUT_TOKENS_MAIN_LOOP,
          ...(codingLoopThinking(this.options.settings) ? {} : { reasoning: "off" as const })
        };
        const modelText = await this.options.provider.generateText(turnRequest);
        const reply = await parseCodingLoopModelResultWithRepair(modelText, turnRequest, this.options.provider);
        lastResult = reply.result;
        unusableReply = reply.unusable;
      } catch (error) {
        this.options.events.emitEvent({
          type: "task_attempt",
          session_id: sessionId,
          task_id: turnTaskId,
          title: error instanceof Error ? error.message : String(error),
          attempt: turn,
          status: "failed"
        });
        throw error;
      }
      this.lastResultSummary = lastResult.summary;
      unusableReplies = unusableReply ? unusableReplies + 1 : 0;
      if (unusableReply && unusableReplies < MAX_UNUSABLE_REPLIES && turn < maxTurns) {
        const feedback = unusableReplyResult(unusableReply);
        toolResults.push(feedback);
        this.options.events.emitEvent({
          type: "tool_result",
          session_id: sessionId,
          task_id: feedback.id,
          title: "Use the model reply",
          action: feedback.action,
          summary: feedback.summary,
          content: feedback.content,
          status: feedback.status,
          errorCode: feedback.errorCode,
          recoverySuggestion: feedback.recoverySuggestion,
          attempt: turn,
          agent: this.activityAgentIdentity()
        });
        lastResult = {
          status: "continue",
          summary: feedback.summary,
          message: feedback.content ?? feedback.summary,
          tool_calls: [],
          files_touched: [...changedFiles],
          next_actions: [feedback.recoverySuggestion ?? UNUSABLE_REPLY_INSTRUCTION]
        };
        this.emitActivity(sessionId, "turn_complete", `Unusable model reply: ${unusableReply}`, { turn, maxTurns, taskId: turnTaskId });
        this.options.events.emitEvent({
          type: "task_attempt",
          session_id: sessionId,
          task_id: turnTaskId,
          title: role === "worker" ? "Worker loop turn" : "Coding loop turn",
          attempt: turn,
          status: "completed"
        });
        if (this.options.emitProgress !== false) {
          this.options.events.emitEvent({ type: "progress", completed: turn, total: maxTurns });
        }
        continue;
      }
      const workspaceCompletionGap = workspaceCompletionGapResult(lastResult, changedFiles, {
        expectedSideEffects: this.options.expectedSideEffects,
        writePolicy: this.options.writePolicy
      });
      if (workspaceCompletionGap) {
        toolResults.push(workspaceCompletionGap);
        this.options.events.emitEvent({
          type: "tool_result",
          session_id: sessionId,
          task_id: workspaceCompletionGap.id,
          title: "Verify workspace completion claim",
          action: workspaceCompletionGap.action,
          summary: workspaceCompletionGap.summary,
          content: workspaceCompletionGap.content,
          status: workspaceCompletionGap.status,
          errorCode: workspaceCompletionGap.errorCode,
          recoverySuggestion: workspaceCompletionGap.recoverySuggestion,
          attempt: turn,
          agent: this.activityAgentIdentity()
        });
        if (turn < maxTurns) {
          lastResult = {
            status: "continue",
            summary: workspaceCompletionGap.summary,
            message: workspaceCompletionGap.content ?? workspaceCompletionGap.summary,
            tool_calls: [],
            files_touched: [],
            next_actions: ["Use file.write or file.edit to make the requested workspace change, then report only verified changes."]
          };
          this.emitActivity(sessionId, "turn_complete", `Needs workspace evidence: ${workspaceCompletionGap.summary}`, { turn, maxTurns, taskId: turnTaskId });
          this.options.events.emitEvent({
            type: "task_attempt",
            session_id: sessionId,
            task_id: turnTaskId,
            title: role === "worker" ? "Worker loop turn" : "Coding loop turn",
            attempt: turn,
            status: "completed"
          });
          if (this.options.emitProgress !== false) {
            this.options.events.emitEvent({ type: "progress", completed: turn, total: maxTurns });
          }
          continue;
        }
        lastResult = {
          status: "failed",
          summary: workspaceCompletionGap.summary,
          message: workspaceCompletionGap.content ?? workspaceCompletionGap.summary,
          tool_calls: [],
          files_touched: [],
          next_actions: ["Retry with enough turns to perform the requested write through file.write or file.edit."]
        };
      }

      const verificationCompletionGap = verificationCompletionGapResult(objective, lastResult, testsRun, toolResults);
      if (verificationCompletionGap) {
        toolResults.push(verificationCompletionGap);
        this.options.events.emitEvent({
          type: "tool_result",
          session_id: sessionId,
          task_id: verificationCompletionGap.id,
          title: "Verify completion evidence",
          action: verificationCompletionGap.action,
          summary: verificationCompletionGap.summary,
          content: verificationCompletionGap.content,
          status: verificationCompletionGap.status,
          errorCode: verificationCompletionGap.errorCode,
          recoverySuggestion: verificationCompletionGap.recoverySuggestion,
          attempt: turn,
          agent: this.activityAgentIdentity()
        });
        if (turn < maxTurns) {
          lastResult = {
            status: "continue",
            summary: verificationCompletionGap.summary,
            message: verificationCompletionGap.content ?? verificationCompletionGap.summary,
            tool_calls: [],
            files_touched: [...changedFiles],
            next_actions: [verificationCompletionGap.recoverySuggestion ?? "Run the required verification command or report a concrete blocker."]
          };
          this.emitActivity(sessionId, "turn_complete", `Needs verification evidence: ${verificationCompletionGap.summary}`, { turn, maxTurns, taskId: turnTaskId });
          this.options.events.emitEvent({
            type: "task_attempt",
            session_id: sessionId,
            task_id: turnTaskId,
            title: role === "worker" ? "Worker loop turn" : "Coding loop turn",
            attempt: turn,
            status: "completed"
          });
          if (this.options.emitProgress !== false) {
            this.options.events.emitEvent({ type: "progress", completed: turn, total: maxTurns });
          }
          continue;
        }
        lastResult = {
          status: "failed",
          summary: verificationCompletionGap.summary,
          message: verificationCompletionGap.content ?? verificationCompletionGap.summary,
          tool_calls: [],
          files_touched: [...changedFiles],
          next_actions: [verificationCompletionGap.recoverySuggestion ?? "Retry with enough turns to run verification."]
        };
      }

      const workspaceTransactionConflict = lastResult.status === "completed"
        ? await workspaceTransactionConflictResult(this.options.workspace, changedFiles)
        : undefined;
      if (workspaceTransactionConflict) {
        toolResults.push(workspaceTransactionConflict);
        this.options.events.emitEvent({
          type: "tool_result",
          session_id: sessionId,
          task_id: workspaceTransactionConflict.id,
          title: "Inspect workspace transaction",
          action: workspaceTransactionConflict.action,
          summary: workspaceTransactionConflict.summary,
          content: workspaceTransactionConflict.content,
          status: workspaceTransactionConflict.status,
          errorCode: workspaceTransactionConflict.errorCode,
          recoverySuggestion: workspaceTransactionConflict.recoverySuggestion,
          attempt: turn,
          agent: this.activityAgentIdentity()
        });
        if (turn < maxTurns) {
          lastResult = {
            status: "continue",
            summary: workspaceTransactionConflict.summary,
            message: workspaceTransactionConflict.content ?? workspaceTransactionConflict.summary,
            tool_calls: [],
            files_touched: [...changedFiles],
            next_actions: [workspaceTransactionConflict.recoverySuggestion ?? "Repair the detected workspace conflict before returning completed."]
          };
          this.emitActivity(sessionId, "turn_complete", `Needs transaction repair: ${workspaceTransactionConflict.summary}`, { turn, maxTurns, taskId: turnTaskId });
          this.options.events.emitEvent({
            type: "task_attempt",
            session_id: sessionId,
            task_id: turnTaskId,
            title: role === "worker" ? "Worker loop turn" : "Coding loop turn",
            attempt: turn,
            status: "completed"
          });
          if (this.options.emitProgress !== false) {
            this.options.events.emitEvent({ type: "progress", completed: turn, total: maxTurns });
          }
          continue;
        }
        lastResult = {
          status: "failed",
          summary: workspaceTransactionConflict.summary,
          message: workspaceTransactionConflict.content ?? workspaceTransactionConflict.summary,
          tool_calls: [],
          files_touched: [...changedFiles],
          next_actions: [workspaceTransactionConflict.recoverySuggestion ?? "Repair the detected workspace conflict and retry."]
        };
      }

      if (lastResult.status !== "continue" || lastResult.tool_calls.length === 0 || toolCallCount >= maxToolCalls) {
        if (lastResult.status === "continue" && lastResult.tool_calls.length > 0 && toolCallCount >= maxToolCalls) {
          lastResult = {
            status: "failed",
            summary: `Tool budget exhausted after ${toolCallCount}/${maxToolCalls} tool calls.`,
            message: `Tool budget exhausted before Swarm could run the next requested tool. Last request: ${summarizeToolBatch(lastResult.tool_calls.slice(0, 3))}`,
            tool_calls: [],
            files_touched: [...changedFiles],
            next_actions: ["Increase maxToolCalls or continue with a narrower objective."]
          };
        }
        this.emitActivity(sessionId, "turn_complete", `Step complete: ${firstLine(lastResult.summary) || "no tools requested"}`, { turn, maxTurns, taskId: turnTaskId });
        this.options.events.emitEvent({
          type: "task_attempt",
          session_id: sessionId,
          task_id: turnTaskId,
          title: role === "worker" ? "Worker loop turn" : "Coding loop turn",
          attempt: turn,
          status: lastResult.status === "failed" ? "failed" : "completed"
        });
        if (this.options.emitProgress !== false) {
          this.options.events.emitEvent({ type: "progress", completed: turn, total: maxTurns });
        }
        break;
      }

      const turnDiscoveredToolNames = new Set<string>();
      const batches = partitionToolCalls(lastResult.tool_calls, {
        agentSpecs: listAgentSpecs({ settings: this.options.settings, workspace: this.options.workspace }),
        maxParallel: this.options.settings.runtime.maxParallelTasks
      });
      let stopToolExecutionForFeedback = false;
      for (const batch of batches) {
        if (toolCallCount >= maxToolCalls) {
          lastResult = {
            status: "failed",
            summary: `Tool budget exhausted after ${toolCallCount}/${maxToolCalls} tool calls.`,
            message: "Tool budget exhausted before Swarm could finish the requested tool batch.",
            tool_calls: [],
            files_touched: [...changedFiles],
            next_actions: ["Increase maxToolCalls or continue with a narrower objective."]
          };
          break;
        }
        if (this.isStopRequested()) {
          lastResult = {
            status: "failed",
            summary: this.stopReason || "Worker stopped by main Swarm",
            message: this.stopReason || "Worker stopped before starting the next tool batch.",
            tool_calls: [],
            files_touched: [...changedFiles],
            next_actions: []
          };
          break;
        }
        if (this.interruptRequested) {
          this.interruptRequested = false;
          break;
        }
        this.currentPhase = batch.concurrent ? "running read-only tool batch" : "running tool";
        if (batch.concurrent) {
          const calls = batch.calls.slice(0, maxToolCalls - toolCallCount);
          this.emitActivity(sessionId, "running_tools", `Running ${calls.length} read-only tools: ${summarizeToolBatch(calls)}`, { turn, taskId: turnTaskId });
          const executed = await Promise.all(
            calls.map((call) => this.executeToolCall(call, sessionId, turn, modelCapabilities, turnDiscoveredToolNames))
          );
          toolCallCount += executed.length;
          for (const item of executed) {
            toolResults.push(item.result);
            collectOutcome(item.result, changedFiles, testsRun, intermediateArtifacts);
          }
        } else {
          for (const call of batch.calls) {
            if (toolCallCount >= maxToolCalls) {
              lastResult = {
                status: "failed",
                summary: `Tool budget exhausted after ${toolCallCount}/${maxToolCalls} tool calls.`,
                message: "Tool budget exhausted before Swarm could finish the requested tool batch.",
                tool_calls: [],
                files_touched: [...changedFiles],
                next_actions: ["Increase maxToolCalls or continue with a narrower objective."]
              };
              break;
            }
            if (this.isStopRequested()) {
              lastResult = {
                status: "failed",
                summary: this.stopReason || "Worker stopped by main Swarm",
                message: this.stopReason || "Worker stopped before starting the next tool.",
                tool_calls: [],
                files_touched: [...changedFiles],
                next_actions: []
              };
              break;
            }
            const item = await this.executeToolCall(call, sessionId, turn, modelCapabilities, turnDiscoveredToolNames);
            toolCallCount += 1;
            toolResults.push(item.result);
            collectOutcome(item.result, changedFiles, testsRun, intermediateArtifacts);
            if (item.result.status === "failed") {
              stopToolExecutionForFeedback = true;
              break;
            }
          }
        }
        if (stopToolExecutionForFeedback) {
          break;
        }
        if (this.interruptRequested) {
          this.interruptRequested = false;
          break;
        }
      }

      for (const toolName of turnDiscoveredToolNames) {
        this.discoveredDynamicToolNames.add(toolName);
      }

      if (lastResult.status === "continue" && toolCallCount >= maxToolCalls) {
        lastResult = {
          status: "failed",
          summary: `Tool budget exhausted after ${toolCallCount}/${maxToolCalls} tool calls.`,
          message: "Tool budget exhausted before Swarm could complete another model turn.",
          tool_calls: [],
          files_touched: [...changedFiles],
          next_actions: ["Increase maxToolCalls or continue with a narrower objective."]
        };
      }
      this.options.events.emitEvent({
        type: "task_attempt",
        session_id: sessionId,
        task_id: turnTaskId,
        title: role === "worker" ? "Worker loop turn" : "Coding loop turn",
        attempt: turn,
        status: lastResult.status === "failed" ? "failed" : "completed"
      });
      this.emitActivity(sessionId, "turn_complete", `Step complete: ${firstLine(lastResult.summary) || "tools finished"}`, { turn, maxTurns, taskId: turnTaskId });
      if (this.options.emitProgress !== false) {
        this.options.events.emitEvent({ type: "progress", completed: turn, total: maxTurns });
      }
    }

    const content = lastResult.message || lastResult.summary || "Coding loop completed.";
    const finalStatus = summarizeCodingLoopFinalStatus({
      stopRequested: this.stopRequested,
      modelStatus: lastResult.status,
      toolResults,
      content,
      budgetExhausted: lastResult.status === "continue" && lastResult.tool_calls.length > 0,
      unresolvedFailure: hasUnresolvedToolFailure({
        toolResults,
        finalText: `${lastResult.summary}\n${lastResult.message}`
      })
    });
    const outcome: SessionOutcome = {
      changed_files: [...changedFiles],
      intermediate_artifacts: [...intermediateArtifacts],
      tests_run: [...testsRun],
      final_summary: finalStatus.summary,
      ...(this.options.role === "worker" && lastResult.human_action ? { human_action: lastResult.human_action } : {})
    };
    if (this.options.emitFinal !== false) {
      this.options.events.emitEvent({ type: "final", session_id: sessionId, content, outcome, status: finalStatus.status, checkpoint: this.options.checkpoint });
    }
    this.emitActivity(
      sessionId,
      finalActivityPhase(finalStatus),
      finalActivityMessage(finalStatus, this.stopReason),
      { taskId: "final" }
    );
    this.currentPhase = "idle";
    return { session_id: sessionId, content, outcome, status: finalStatus.status };
  }

  private isStopRequested(): boolean {
    if (this.stopRequested) {
      return true;
    }
    if (!this.options.workerId || !this.options.workerStore) {
      return false;
    }
    return this.options.workerStore.get(this.options.workerId)?.status === "stopped";
  }

  private async decideControl(message: LiveUserMessage): Promise<ControlDecision> {
    const content = await this.options.provider.generateText({
      model: this.options.provider.workerModel,
      system: [{
        text: [
          "You are Swarm's live control plane for a local coding CLI.",
          "The user is always talking to the main Swarm, even while work is running.",
          "Decide how the active run should react to the newest user message.",
          "Return exactly one JSON object with keys: action, reason, instruction.",
          "action must be one of: continue_current, inject_next_turn, interrupt_and_redirect, ask_clarification.",
          "continue_current: the current work can continue; still apply the message in a later turn if relevant.",
          "inject_next_turn: do not interrupt an active tool, but the next model turn must process this message.",
          "interrupt_and_redirect: stop unstarted tool calls and redirect to the user's newest instruction.",
          "ask_clarification: pause because the new message conflicts with the current objective and cannot be safely inferred.",
          "Do not include Markdown fences or prose outside JSON."
        ].join(" "),
        cache: true
      }],
      user: JSON.stringify({
        live_message: message,
        current_phase: this.currentPhase,
        last_result_summary: this.lastResultSummary,
        recent_live_messages: this.liveMessages.slice(-6),
        recent_control_decisions: this.controlDecisions.slice(-6)
      }, null, 2),
      usage: {
        sessionId: this.sessionId,
        taskId: `control_${message.id}`,
        purpose: "coding_loop_control"
      },
      responseFormat: "json_object",
      maxOutputTokens: MODEL_OUTPUT_TOKENS_CONTROL
    });
    const parsed = parseJsonObject(content);
    const action = parsed.action === "continue_current" ||
      parsed.action === "inject_next_turn" ||
      parsed.action === "interrupt_and_redirect" ||
      parsed.action === "ask_clarification"
      ? parsed.action
      : "inject_next_turn";
    return {
      message_id: message.id,
      action,
      reason: typeof parsed.reason === "string" && parsed.reason.trim() ? parsed.reason.trim().slice(0, 500) : "Swarm control decision.",
      instruction: typeof parsed.instruction === "string" && parsed.instruction.trim() ? parsed.instruction.trim() : message.content
    };
  }

  private toolHost(): CodingLoopToolHost {
    return {
      options: this.options,
      discoveredDynamicToolNames: this.discoveredDynamicToolNames,
      activityAgentIdentity: () => this.activityAgentIdentity(),
      emitActivity: (sessionId, phase, message, options) => this.emitActivity(sessionId, phase, message, options),
      delegateWorker: (action, sessionId, parentTaskId) => this.delegateWorker(action, sessionId, parentTaskId)
    };
  }

  private executeToolCall(
    call: CodingLoopToolCall,
    sessionId: string,
    turn: number | undefined,
    modelCapabilities: CapabilityDescriptor[],
    turnDiscoveredToolNames: Set<string>
  ): Promise<{ result: CodingLoopToolResult }> {
    return executeCodingLoopToolCall(this.toolHost(), call, sessionId, turn, modelCapabilities, turnDiscoveredToolNames);
  }

  private emitActivity(
    sessionId: string,
    phase: LoopActivityPhase,
    message: string,
    options: { turn?: number; maxTurns?: number; tool?: string; taskId?: string } = {}
  ): void {
    this.options.events.emitEvent({
      type: "loop_activity",
      session_id: sessionId,
      phase,
      message,
      turn: options.turn,
      max_turns: options.maxTurns,
      tool: options.tool,
      task_id: options.taskId,
      agent: this.activityAgentIdentity()
    });
  }

  private async delegateWorker(action: AgentDelegateAction, sessionId: string, parentTaskId: string): Promise<ToolResult> {
    if (this.options.invokeAgent) {
      return this.options.invokeAgent({
        parent_session_id: sessionId,
        requested_by: this.options.workerId ?? "main_swarm",
        capability: action.capability,
        task: action.task,
        context: action.context,
        preferred_agent_spec_id: action.preferred_agent_spec_id,
        preferred_mode: action.run_in_background ? "parallel" : action.preferred_mode,
        file_scope: action.file_scope,
        spawn_reason: `agent.delegate from ${parentTaskId}`,
        harness: action.harness
      });
    }

    const workerId = `worker_${randomUUID()}`;
    const toolBudget = { max_turns: 6, max_tool_calls: 20 };
    const workerRecord = this.options.workerStore?.create({
      worker_id: workerId,
      parent_session_id: sessionId,
      capability: action.capability,
      objective: action.task,
      tool_budget: toolBudget
    });
    this.options.events.emitEvent({
      type: "controller",
      id: workerId,
      action: "spawn_worker",
      reason: action.capability,
      instruction: action.task
    });
    if (workerRecord) {
      this.options.events.emitEvent({ type: "worker", worker: workerRecord, status: workerRecord.status, message: action.task });
    }
    const worker = new CodingAgentLoop({
      workspace: this.options.workspace,
      settings: this.options.settings,
      provider: this.options.provider,
      events: this.options.events,
      approvalHandler: this.options.approvalHandler,
      role: "worker",
      parentSessionId: sessionId,
      workerId,
      workerStore: this.options.workerStore,
      delegateDepth: Math.max(0, (this.options.delegateDepth ?? MAX_DELEGATE_DEPTH) - 1),
      maxTurns: toolBudget.max_turns,
      maxToolCalls: toolBudget.max_tool_calls,
      emitFinal: false,
      emitProgress: false,
      disallowedTools: this.options.disallowedTools,
      fileScope: action.file_scope,
      onSessionStart: (workerSessionId) => {
        const startedRecord = this.options.workerStore?.setResult({
          worker_id: workerId,
          status: "running",
          worker_session_id: workerSessionId
        });
        if (startedRecord) {
          this.options.events.emitEvent({
            type: "worker",
            worker: startedRecord,
            status: startedRecord.status,
            message: `Worker session ${workerSessionId} started.`
          });
        }
      }
    });
    try {
      const result = await worker.run([
        `Delegated capability: ${action.capability}`,
        `Delegated task: ${action.task}`,
        action.context ? `Context:\n${action.context}` : undefined,
        "Return internal findings for the main Swarm to synthesize. Do not address the user directly."
      ].filter(Boolean).join("\n\n"));
      const stopped = this.options.workerStore?.get(workerId)?.status === "stopped";
      const status = workerStatusFromExecutionStatus(result.status, stopped);
      const content = result.content;
      const finalRecord = this.options.workerStore?.setResult({
        worker_id: workerId,
        status,
        worker_session_id: result.session_id,
        last_result: content,
        outcome: result.outcome
      });
      if (finalRecord) {
        this.options.events.emitEvent({ type: "worker", worker: finalRecord, status: finalRecord.status, message: firstLine(content) });
      }
      this.options.events.emitEvent({
        type: "controller",
        id: workerId,
        action: "worker_notification",
        reason: `Worker ${workerId} ${status}`,
        instruction: content
      });
      return {
        action: "agent.delegate",
        status: delegatedToolStatus(status),
        summary: `Worker ${workerId} ${status}: ${firstLine(content)}`,
        content,
        data: {
          worker_id: workerId,
          worker_session_id: result.session_id,
          capability: action.capability,
          task: action.task,
          outcome: result.outcome,
          worker_status: status
        }
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failedRecord = this.options.workerStore?.setResult({
        worker_id: workerId,
        status: "failed",
        last_result: message
      });
      if (failedRecord) {
        this.options.events.emitEvent({ type: "worker", worker: failedRecord, status: failedRecord.status, message });
      }
      throw error;
    }
  }
}
