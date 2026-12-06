import { resolve } from "node:path";
import process from "node:process";
import type { AgentResultPayload, BlackboardEntry, SwarmEnvelope } from "@swarm/protocol";
import { createEnvelope } from "@swarm/protocol";
import { OpenAIProvider, type ProviderUsageReport } from "@swarm/providers";
import { getSwarmPaths } from "@swarm/config";
import type { AgentDelegateAction, BlackboardListAction, BlackboardReadAction, BlackboardSearchAction, BlackboardToolContext, BlackboardWriteAction, ToolResult } from "@swarm/protocol";
import { getDebugLogger, type DebugLogger } from "../../debug-logger.js";
import { errorMessageFromEnvelope, filterBlackboardEntries, parseAgentSpec, routeableDelegateCapability } from "./helpers.js";

export const spec = parseAgentSpec();

export const provider = new OpenAIProvider({ onUsage: (usage) => sendProviderUsage(usage) });

export const workspace = resolve(process.env.SWARM_WORKSPACE ?? process.cwd());

export const debug: DebugLogger | null = getDebugLogger(getSwarmPaths().logsDir);

function sendProviderUsage(usage: ProviderUsageReport): void {
  process.send?.({
    type: "provider_usage",
    usage
  });
}

export async function delegateToAgent(
  delegateAction: AgentDelegateAction,
  parentEnvelope: SwarmEnvelope
): Promise<ToolResult> {
  const capability = routeableDelegateCapability(delegateAction.capability);
  if (!capability) {
    return {
      action: "agent.delegate",
      status: "failed",
      summary: "agent.delegate failed: missing delegate capability.",
      errors: ["Missing required input: capability"],
      errorCode: "DELEGATE_CAPABILITY_MISSING",
      recoverable: true,
      retryable: false,
      recoverySuggestion: "Retry agent.delegate with a concrete routeable capability such as design.reason, code.inspect, research.summarize, or review.general.",
      data: { capability: delegateAction.capability, task: delegateAction.task }
    };
  }
  const delegateId = `delegate_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const taskId = `subtask_${delegateId}`;

  const delegateEnvelope = createEnvelope({
    swarm_id: parentEnvelope.swarm_id,
    session_id: parentEnvelope.session_id,
    task_id: taskId,
    from: { agent_id: spec.agent_id, role: spec.role },
    to: { capability },
    type: "task.assign",
    intent: capability,
    payload: {
      task: {
        task_id: taskId,
        title: `Delegated: ${delegateAction.task.slice(0, 80)}`,
        description: delegateAction.task,
        context: delegateAction.context
      },
      inputs: { task: delegateAction.task, context: delegateAction.context }
    },
    correlation_id: delegateId,
    routing: { mode: "capability" }
  });

  const responsePromise = waitForReply(delegateId, 120_000);
  process.send?.(delegateEnvelope);
  const response = await responsePromise;

  if (!response) {
    return {
      action: "agent.delegate",
      status: "failed",
      summary: `delegation to ${capability} timed out`,
      errors: ["delegation timed out"],
      data: { capability, requested_capability: delegateAction.capability, task: delegateAction.task, timedOut: true }
    };
  }

  if (response.type === "error") {
    const errorPayload = response.payload as { message?: string };
    return {
      action: "agent.delegate",
      status: "failed",
      summary: `delegation to ${capability} failed: ${errorPayload.message ?? "unknown error"}`,
      errors: [errorPayload.message ?? "unknown error"],
      data: { capability, requested_capability: delegateAction.capability, task: delegateAction.task, error: errorPayload.message ?? "unknown error" }
    };
  }

  const resultPayload = response.payload as AgentResultPayload;
  return {
    action: "agent.delegate",
    status: resultPayload?.status === "failed" ? "failed" : "success",
    summary: `delegated to ${capability}: ${resultPayload?.summary ?? "completed"}`,
    content: resultPayload?.content ?? JSON.stringify(resultPayload),
    outputRef: resultPayload?.outputRef,
    errors: resultPayload?.errors,
    data: {
      capability,
      requested_capability: delegateAction.capability,
      task: delegateAction.task,
      status: resultPayload?.status,
      summary: resultPayload?.summary
    }
  };
}

export function childBlackboardTools(parentEnvelope: SwarmEnvelope): {
  write: (action: BlackboardWriteAction, context: BlackboardToolContext) => Promise<BlackboardEntry>;
  read: (action: BlackboardReadAction, context: BlackboardToolContext) => Promise<BlackboardEntry[]>;
  search: (action: BlackboardSearchAction, context: BlackboardToolContext) => Promise<BlackboardEntry[]>;
  list: (action: BlackboardListAction, context: BlackboardToolContext) => Promise<BlackboardEntry[]>;
} {
  return {
    write: (action, context) => childBlackboardWrite(action, parentEnvelope, context),
    read: (action, context) => childBlackboardRead(action, parentEnvelope, context),
    search: (action, context) => childBlackboardSearch(action, parentEnvelope, context),
    list: (action, context) => childBlackboardList(action, parentEnvelope, context)
  };
}

async function childBlackboardWrite(
  action: BlackboardWriteAction,
  parentEnvelope: SwarmEnvelope,
  context: BlackboardToolContext
): Promise<BlackboardEntry> {
  const correlationId = `bb_write_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const sessionId = action.sessionId ?? context.blackboardSessionId ?? context.sessionId ?? parentEnvelope.session_id;
  const envelope = createEnvelope({
    swarm_id: parentEnvelope.swarm_id,
    session_id: sessionId,
    task_id: action.taskId ?? context.taskId ?? parentEnvelope.task_id,
    attempt: context.attempt ?? parentEnvelope.attempt,
    from: { agent_id: spec.agent_id, role: spec.role },
    to: { agent_id: "blackboard", role: "blackboard" },
    type: "blackboard.write",
    intent: "blackboard.write",
    payload: {
      key: action.key,
      type: action.entryType,
      value: action.value,
      visibility: action.visibility,
      tags: action.tags,
      task_id: action.taskId ?? context.taskId ?? parentEnvelope.task_id
    },
    correlation_id: correlationId
  });
  const responsePromise = waitForReply(correlationId, 30_000);
  process.send?.(envelope);
  const response = await responsePromise;
  if (!response) {
    throw new Error("BlackboardWrite timed out waiting for runtime ack");
  }
  if (response.type === "error") {
    throw new Error(errorMessageFromEnvelope(response));
  }
  const payload = response.payload as { entry?: BlackboardEntry };
  if (!payload.entry) {
    throw new Error("BlackboardWrite ack did not include an entry");
  }
  return payload.entry;
}

async function childBlackboardRead(
  action: BlackboardReadAction,
  parentEnvelope: SwarmEnvelope,
  context: BlackboardToolContext
): Promise<BlackboardEntry[]> {
  return childBlackboardReadEnvelope({
    parentEnvelope,
    context,
    intent: "blackboard.read",
    payload: {
      entry_id: action.entryId,
      key: action.key,
      session_id: action.sessionId,
      limit: action.limit
    }
  });
}

async function childBlackboardSearch(
  action: BlackboardSearchAction,
  parentEnvelope: SwarmEnvelope,
  context: BlackboardToolContext
): Promise<BlackboardEntry[]> {
  const entries = await childBlackboardReadEnvelope({
    parentEnvelope,
    context,
    intent: "blackboard.search",
    payload: {
      session_id: action.sessionId,
      type: action.entryType,
      tag: action.tag,
      key_prefix: action.keyPrefix,
      task_id: action.taskId,
      agent_id: action.agentId,
      limit: action.limit
    }
  });
  return filterBlackboardEntries(entries, action.query);
}

async function childBlackboardList(
  action: BlackboardListAction,
  parentEnvelope: SwarmEnvelope,
  context: BlackboardToolContext
): Promise<BlackboardEntry[]> {
  return childBlackboardReadEnvelope({
    parentEnvelope,
    context,
    intent: "blackboard.list",
    payload: {
      session_id: action.sessionId,
      type: action.entryType,
      tag: action.tag,
      key_prefix: action.keyPrefix,
      task_id: action.taskId,
      agent_id: action.agentId,
      limit: action.limit
    }
  });
}

async function childBlackboardReadEnvelope(input: {
  parentEnvelope: SwarmEnvelope;
  context: BlackboardToolContext;
  intent: string;
  payload: Record<string, unknown>;
}): Promise<BlackboardEntry[]> {
  const correlationId = `bb_read_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const sessionId = typeof input.payload.session_id === "string" && input.payload.session_id
    ? input.payload.session_id
    : input.context.blackboardSessionId ?? input.context.sessionId ?? input.parentEnvelope.session_id;
  const envelope = createEnvelope({
    swarm_id: input.parentEnvelope.swarm_id,
    session_id: sessionId,
    task_id: input.context.taskId ?? input.parentEnvelope.task_id,
    attempt: input.context.attempt ?? input.parentEnvelope.attempt,
    from: { agent_id: spec.agent_id, role: spec.role },
    to: { agent_id: "blackboard", role: "blackboard" },
    type: "blackboard.read",
    intent: input.intent,
    payload: input.payload,
    correlation_id: correlationId
  });
  const responsePromise = waitForReply(correlationId, 30_000);
  process.send?.(envelope);
  const response = await responsePromise;
  if (!response) {
    throw new Error(`${input.intent} timed out waiting for runtime ack`);
  }
  if (response.type === "error") {
    throw new Error(errorMessageFromEnvelope(response));
  }
  const payload = response.payload as { entries?: BlackboardEntry[] };
  return payload.entries ?? [];
}

function waitForReply(correlationId: string, timeoutMs: number): Promise<SwarmEnvelope | null> {
  return new Promise((resolvePromise) => {
    const timer = setTimeout(() => {
      process.off("message", handler);
      resolvePromise(null);
    }, timeoutMs);

    function handler(message: unknown) {
      const env = message as SwarmEnvelope;
      if (env.correlation_id === correlationId && (env.type === "task.result" || env.type === "task.fail" || env.type === "error" || env.type === "ack")) {
        clearTimeout(timer);
        process.off("message", handler);
        resolvePromise(env);
      }
    }

    process.on("message", handler);
  });
}

export function sendReply<T>(
  incoming: SwarmEnvelope,
  type: SwarmEnvelope<T>["type"],
  intent: string,
  payload: T
): void {
  process.send?.(
    createEnvelope({
      swarm_id: incoming.swarm_id,
      session_id: incoming.session_id,
      task_id: incoming.task_id,
      from: { agent_id: spec.agent_id, role: spec.role },
      to: incoming.from,
      type,
      intent,
      payload,
      correlation_id: incoming.correlation_id ?? incoming.id,
      reply_to: incoming.id,
      attempt: incoming.attempt
    })
  );
}

export function sendProgress(incoming: SwarmEnvelope, payload: Record<string, unknown>): void {
  process.send?.(
    createEnvelope({
      swarm_id: incoming.swarm_id,
      session_id: incoming.session_id,
      task_id: incoming.task_id,
      from: { agent_id: spec.agent_id, role: spec.role },
      to: { agent_id: "runtime", role: "runtime" },
      type: "task.progress",
      intent: "task.progress",
      payload,
      correlation_id: incoming.correlation_id ?? incoming.id,
      reply_to: incoming.id,
      attempt: incoming.attempt
    })
  );
}
