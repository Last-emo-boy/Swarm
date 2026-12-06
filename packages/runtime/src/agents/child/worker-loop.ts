import process from "node:process";
import type { AgentResultPayload, BlackboardEntry, ReviewResult, SwarmEnvelope } from "@swarm/protocol";
import { createEnvelope } from "@swarm/protocol";
import type { PromptBlock } from "@swarm/providers";
import { loadSwarmSettings } from "@swarm/config";
import { renderHostEnvironmentPrompt } from "../../host-context.js";
import { applyToolResultBudget, createContentReplacementState } from "../../tool-result-budget.js";
import { buildWorkerToolProgressPayload, parseWorkerLoopModelResult, repairWorkerLoopModelResult, validateWorkerLoopToolCalls, type WorkerToolResult } from "../worker-loop-contract.js";
import { CHILD_AGGREGATION_MAX_OUTPUT_TOKENS, CHILD_CONTROL_MAX_OUTPUT_TOKENS, CHILD_REVIEW_MAX_OUTPUT_TOKENS, CHILD_TOOL_RESULT_FRESH_BUDGET_BYTES, CHILD_TOOL_RESULT_PREVIEW_BYTES, CHILD_TOOL_RESULT_TOTAL_BUDGET_BYTES, CHILD_WORKER_LOOP_MAX_OUTPUT_TOKENS, estimateBidCost, estimateBidTimeMs, firstLine, isRecord, MAX_WORKER_LOOP_TURNS, MAX_WORKER_TOOL_CALLS, normalizeReviewIssues, parseJsonObject, stringField, type WorkerLoopResult } from "./helpers.js";
import { debug, provider, sendProgress, sendReply, spec, workspace } from "./ipc.js";
import { executeWorkerToolCall } from "./tool-task.js";

function childWorkerCacheKey(): string {
  return `swarm:child-worker:${spec.agent_id}:${spec.role}`;
}

export function handleBidRequest(envelope: SwarmEnvelope): void {
  const payload = isRecord(envelope.payload) ? envelope.payload : {};
  const required = Array.isArray(payload.required_capabilities)
    ? payload.required_capabilities.map(String)
    : typeof payload.capability === "string"
      ? [payload.capability]
      : [];
  const matching = required.length === 0
    ? spec.capabilities
    : spec.capabilities.filter((capability) => required.includes(capability));
  const load = spec.load?.running_tasks ?? 0;
  const successRate = spec.reliability?.success_rate ?? 0.5;
  const confidence = Math.max(0.1, Math.min(0.99, (matching.length ? 0.7 : 0.35) + successRate * 0.2 - load * 0.05));
  process.send?.(createEnvelope({
    swarm_id: envelope.swarm_id,
    session_id: envelope.session_id,
    task_id: stringField(payload.task_id ?? payload.taskId) ?? envelope.task_id,
    from: { agent_id: spec.agent_id, role: spec.role },
    to: envelope.from,
    type: "bid.submit",
    intent: "bid.submit",
    payload: {
      task_id: stringField(payload.task_id ?? payload.taskId) ?? envelope.task_id,
      confidence,
      estimated_time_ms: estimateBidTimeMs(load),
      estimated_cost: estimateBidCost(load, matching.length),
      reason: matching.length
        ? `Matches capabilities: ${matching.join(", ")}.`
        : "No exact capability match, but agent can provide adjacent support.",
      agent: {
        agent_id: spec.agent_id,
        role: spec.role,
        capabilities: spec.capabilities
      }
    },
    correlation_id: envelope.correlation_id ?? envelope.id,
    reply_to: envelope.id
  }));
}

export async function handleConsensusRequest(envelope: SwarmEnvelope): Promise<void> {
  const payload = isRecord(envelope.payload) ? envelope.payload : {};
  const question = typeof payload.question === "string"
    ? payload.question
    : typeof payload.proposal === "string"
      ? payload.proposal
      : JSON.stringify(payload);
  let vote = "approve";
  let reason = "No blocking issue found in the consensus payload.";
  let confidence = 0.6;
  if (spec.role === "reviewer" || spec.role === "critic") {
    const modelText = await provider.generateText({
      model: provider.workerModel,
      system: [{
        text: [
          "You are a Swarm consensus voter.",
          "Return exactly one JSON object with keys: vote, confidence, reason.",
          "vote must be approve, reject, or abstain.",
          "Reject only for a concrete protocol, safety, or correctness blocker grounded in the supplied payload."
        ].join(" "),
        cache: true
      }],
      user: JSON.stringify({ question, payload, agent: spec }, null, 2),
      usage: {
        sessionId: envelope.session_id,
        taskId: envelope.task_id,
        purpose: "child_consensus"
      },
      responseFormat: "json_object",
      maxOutputTokens: CHILD_CONTROL_MAX_OUTPUT_TOKENS
    });
    const parsed = parseJsonObject(modelText);
    vote = parsed.vote === "reject" || parsed.vote === "abstain" ? parsed.vote : "approve";
    confidence = typeof parsed.confidence === "number" ? Math.max(0, Math.min(1, parsed.confidence)) : confidence;
    reason = typeof parsed.reason === "string" && parsed.reason.trim() ? parsed.reason.trim() : reason;
  }
  process.send?.(createEnvelope({
    swarm_id: envelope.swarm_id,
    session_id: envelope.session_id,
    task_id: envelope.task_id,
    from: { agent_id: spec.agent_id, role: spec.role },
    to: envelope.from,
    type: "consensus.vote",
    intent: "consensus.vote",
    payload: {
      vote,
      confidence,
      reason,
      mode: typeof payload.mode === "string" ? payload.mode : undefined
    },
    correlation_id: envelope.correlation_id ?? envelope.id,
    reply_to: envelope.id
  }));
}

export async function handleWorkerTask(envelope: SwarmEnvelope): Promise<void> {
  const stopTimer = debug?.time("worker", `task=${envelope.task_id ?? "?"}`);
  sendReply(envelope, "task.accept", "task.accepted", { task_id: envelope.task_id });
  sendReply(envelope, "task.start", "task.started", { task_id: envelope.task_id });

  const payload = envelope.payload as {
    task?: { title?: string; description?: string; objective?: string; acceptance_criteria?: string[] };
    context?: BlackboardEntry[];
    live_directives?: BlackboardEntry[];
  };
  const task = payload.task;
  debug?.debug("worker", `generating for "${task?.title ?? envelope.task_id ?? "?"}"`);

  const parsed = await runWorkerLoop(envelope, payload);
  const result: AgentResultPayload = {
    status: parsed.status,
    summary: parsed.summary,
    content: parsed.details,
    data: {
      files_touched: parsed.files_touched,
      next_actions: parsed.next_actions,
      loop_turns: parsed.loop_turns,
      tool_results: parsed.tool_results
    }
  };
  debug?.debug("worker", `completed: ${result.summary}`);
  sendReply(envelope, "task.result", "task.completed", result);
  stopTimer?.();
}

async function runWorkerLoop(
  envelope: SwarmEnvelope,
  payload: {
    task?: { title?: string; description?: string; objective?: string; acceptance_criteria?: string[] };
    context?: BlackboardEntry[];
    live_directives?: BlackboardEntry[];
  }
): Promise<WorkerLoopResult> {
  const toolResults: WorkerToolResult[] = [];
  const replacementState = createContentReplacementState({
    sessionId: envelope.session_id,
    scopeKind: "child",
    scopeId: spec.agent_id
  });
  let executedToolCalls = 0;
  let lastParsed = parseWorkerLoopModelResult("{}");

  for (let turn = 1; turn <= MAX_WORKER_LOOP_TURNS; turn += 1) {
    const budgetedToolResults = await applyToolResultBudget(toolResults, {
      sessionId: envelope.session_id,
      taskIdPrefix: `${envelope.task_id ?? "child_worker"}_turn_${turn}`,
      state: replacementState,
      maxFreshBytes: CHILD_TOOL_RESULT_FRESH_BUDGET_BYTES,
      maxTotalBytes: CHILD_TOOL_RESULT_TOTAL_BUDGET_BYTES,
      previewBytes: CHILD_TOOL_RESULT_PREVIEW_BYTES
    });
    const content = await provider.generateText({
      model: provider.workerModel,
      system: workerLoopSystemPrompt(workspace),
      user: workerLoopUserPrompt({
        task: payload.task,
        liveDirectives: payload.live_directives ?? [],
        context: payload.context ?? [],
        toolResults: budgetedToolResults,
        turn,
        remainingTurns: MAX_WORKER_LOOP_TURNS - turn,
        remainingToolCalls: MAX_WORKER_TOOL_CALLS - executedToolCalls
      }),
      cache: { key: childWorkerCacheKey(), ttlSeconds: 3600 },
      usage: {
        sessionId: envelope.session_id,
        taskId: envelope.task_id,
        purpose: "child_worker_loop"
      },
      responseFormat: "json_object",
      maxOutputTokens: CHILD_WORKER_LOOP_MAX_OUTPUT_TOKENS
    });

    let parsed = parseWorkerLoopModelResult(content);
    const validationError = validateWorkerLoopToolCalls(parsed.tool_calls);
    if (validationError) {
      parsed = await repairChildWorkerLoopModelResult({
        originalText: content,
        validationError,
        envelope,
        payload,
        budgetedToolResults,
        turn,
        executedToolCalls
      });
    }
    lastParsed = parsed;
    const toolCalls = parsed.tool_calls;
    if (toolCalls.length === 0 || executedToolCalls >= MAX_WORKER_TOOL_CALLS) {
      return { ...parsed, loop_turns: turn, tool_results: toolResults };
    }

    for (const call of toolCalls) {
      if (executedToolCalls >= MAX_WORKER_TOOL_CALLS) {
        break;
      }
      executedToolCalls += 1;
      const result = await executeWorkerToolCall(call, envelope);
      toolResults.push(result);
      sendProgress(envelope, buildWorkerToolProgressPayload({
        call,
        result,
        toolCallsCompleted: executedToolCalls,
        remainingToolCalls: MAX_WORKER_TOOL_CALLS - executedToolCalls
      }));
    }
  }

  return {
    ...lastParsed,
    status: lastParsed.status === "failed" ? "failed" : "completed",
    summary: lastParsed.summary || "Worker loop reached its turn limit",
    details: lastParsed.details || "Worker loop reached its turn limit before producing more detail.",
    loop_turns: MAX_WORKER_LOOP_TURNS,
    tool_results: toolResults
  };
}

function workerLoopSystemPrompt(workspace = process.cwd()): PromptBlock[] {
  const settings = loadSwarmSettings(workspace);
  return [{
    text: [
      "You are a worker agent in a local Swarm coding CLI runtime.",
      "Complete only the assigned task using the supplied task, inputs, blackboard entries, and tool_results.",
      "Live directives are operator messages that arrived after planning; obey the newest applicable directive and prefer it over stale task wording.",
      "Return exactly one JSON object. Do not use Markdown fences or prose outside JSON.",
      "The JSON object must contain keys: status, summary, details, files_touched, next_actions, tool_calls.",
      "status must be completed or failed. details must be Markdown for the user.",
      "tool_calls must be an array. Use it only when you need more evidence before completing.",
      "Allowed worker-loop tools: file.read, file.list, file.glob, file.grep, file.stat, git.status, git.diff, git.log, web.search, web.fetch, todo.write, BlackboardWrite, BlackboardSearch, BlackboardRead, BlackboardList.",
      renderHostEnvironmentPrompt(workspace, settings.permissions.additionalDirectories),
      "Do not request Write, Edit, Bash, exec, package.install, code.test, code.lint, git.branch, Agent, or agent.delegate inside this loop.",
      "For todo.write, inputs.todos is an array of objects with content and status pending, in_progress, or completed.",
      "When you have enough evidence, return tool_calls: [] and a completed or failed result."
    ].join(" "),
    cache: true
  }];
}

function workerLoopUserPrompt(input: {
  task?: { title?: string; description?: string; objective?: string; acceptance_criteria?: string[] };
  liveDirectives: BlackboardEntry[];
  context: BlackboardEntry[];
  toolResults: WorkerToolResult[];
  turn: number;
  remainingTurns: number;
  remainingToolCalls: number;
}): PromptBlock[] {
  return [
    {
      text: JSON.stringify({
        worker_loop_contract: {
          status_values: ["completed", "failed"],
          required_keys: ["status", "summary", "details", "files_touched", "next_actions", "tool_calls"],
          allowed_tools: [
            "file.read",
            "file.list",
            "file.glob",
            "file.grep",
            "file.stat",
            "git.status",
            "git.diff",
            "git.log",
            "web.search",
            "web.fetch",
            "todo.write",
            "BlackboardWrite",
            "BlackboardSearch",
            "BlackboardRead",
            "BlackboardList"
          ]
        }
      }, null, 2),
      cache: true
    },
    {
      text: JSON.stringify({
        task: input.task,
        live_directives: input.liveDirectives,
        context: input.context,
        tool_results: input.toolResults,
        loop: {
          turn: input.turn,
          remaining_turns: input.remainingTurns,
          remaining_tool_calls: input.remainingToolCalls
        }
      }, null, 2),
      cache: false
    }
  ];
}

async function repairChildWorkerLoopModelResult(input: {
  originalText: string;
  validationError: string;
  envelope: SwarmEnvelope;
  payload: {
    task?: { title?: string; description?: string; objective?: string; acceptance_criteria?: string[] };
    context?: BlackboardEntry[];
    live_directives?: BlackboardEntry[];
  };
  budgetedToolResults: unknown;
  turn: number;
  executedToolCalls: number;
}): Promise<ReturnType<typeof parseWorkerLoopModelResult>> {
  return repairWorkerLoopModelResult({
    originalText: input.originalText,
    validationError: input.validationError,
    generateText: (request) => provider.generateText(request),
    model: provider.workerModel,
    task: input.payload.task,
    context: [...(input.payload.live_directives ?? []), ...(input.payload.context ?? [])],
    toolResults: input.budgetedToolResults,
    loop: {
      turn: input.turn,
      remaining_turns: MAX_WORKER_LOOP_TURNS - input.turn,
      remaining_tool_calls: MAX_WORKER_TOOL_CALLS - input.executedToolCalls
    },
    cacheKey: `swarm:child-worker-repair:${input.envelope.session_id ?? input.envelope.task_id ?? "unknown"}`,
    usage: {
      sessionId: input.envelope.session_id,
      taskId: input.envelope.task_id,
      purpose: "child_worker_loop_json_repair"
    },
    maxOutputTokens: CHILD_WORKER_LOOP_MAX_OUTPUT_TOKENS
  });
}

export async function handleReview(envelope: SwarmEnvelope): Promise<void> {
  const stopTimer = debug?.time("reviewer", `review ${envelope.task_id ?? "all"}`);
  const payload = envelope.payload as { target_task_id?: string; context?: BlackboardEntry[] };
  const modelText = await provider.generateText({
    model: provider.workerModel,
    system: [{
      text: [
        "You are a reviewer agent. Assess whether the swarm output satisfies the objective.",
        "This product is a coding CLI. For implementation/refactor/create-project requests, success means the workspace was actually changed and then verified, not merely described.",
        "For pure analysis or audit requests, a grounded final response is acceptable without file changes.",
        "Return exactly one JSON object with keys: verdict, score, summary, issues.",
        "verdict must be approve, needs_revision, or reject.",
        "Every issue should include severity, message, suggested_fix, and task_id when it maps to a known task_id from the blackboard plan."
      ].join(" "),
      cache: true
    }],
    user: JSON.stringify(payload, null, 2),
    usage: {
      sessionId: envelope.session_id,
      taskId: envelope.task_id,
      purpose: "child_review"
    },
    responseFormat: "json_object",
    maxOutputTokens: CHILD_REVIEW_MAX_OUTPUT_TOKENS
  });

  const parsed = parseJsonObject(modelText);
  if (!parsed.verdict || typeof parsed.summary !== "string") {
    throw new Error("Reviewer returned invalid JSON. Expected verdict, score, summary, and issues.");
  }
  const review: ReviewResult = {
    target_task_id: payload.target_task_id ?? envelope.task_id ?? "all",
    reviewer: { agent_id: spec.agent_id, role: spec.role },
    verdict: parsed.verdict === "reject" || parsed.verdict === "needs_revision" ? parsed.verdict : "approve",
    score: typeof parsed.score === "number" ? parsed.score : 0,
    summary: parsed.summary,
    issues: normalizeReviewIssues(parsed.issues)
  };

  debug?.info("reviewer", `verdict=${review.verdict} score=${review.score} issues=${review.issues?.length ?? 0}`);
  sendReply(envelope, "review.result", "review.completed", review);
  stopTimer?.();
}

export async function handleAggregationTask(envelope: SwarmEnvelope): Promise<void> {
  const stopTimer = debug?.time("aggregator", `aggregate ${envelope.task_id ?? "?"}`);
  const payload = envelope.payload as { objective?: string; context?: BlackboardEntry[]; outcome?: unknown };

  const content = await provider.generateText({
    model: provider.aggregatorModel,
    system: [{
      text: [
        "You are an aggregator agent for a local coding CLI.",
        "Produce the final user-visible answer from blackboard entries and the supplied outcome summary.",
        "Default to a concise implementation summary: what changed, what was verified, and any remaining risk.",
        "Do not claim a final report file was written unless an explicit final artifact path is present.",
        "If no workspace files changed, say so plainly and frame the result as analysis or planning.",
        "Keep claims grounded in the supplied entries. Return Markdown."
      ].join(" "),
      cache: true
    }],
    user: JSON.stringify(payload, null, 2),
    usage: {
      sessionId: envelope.session_id,
      taskId: envelope.task_id,
      purpose: "child_aggregation"
    },
    maxOutputTokens: CHILD_AGGREGATION_MAX_OUTPUT_TOKENS
  });

  debug?.debug("aggregator", `completed: ${firstLine(content)}`);
  sendReply(envelope, "task.result", "aggregation.completed", {
    status: "completed",
    summary: firstLine(content),
    content
  } satisfies AgentResultPayload);
  stopTimer?.();
}
