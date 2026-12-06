import process from "node:process";
import type { AgentResultPayload, SwarmEnvelope } from "@swarm/protocol";
import { debug, sendReply, spec } from "./child/ipc.js";
import { handleToolTask } from "./child/tool-task.js";
import { handleAggregationTask, handleBidRequest, handleConsensusRequest, handleReview, handleWorkerTask } from "./child/worker-loop.js";

debug?.info("child-entry", `${spec.agent_id} started. role=${spec.role} pid=${process.pid} capabilities=${spec.capabilities.join(", ")}`);

process.on("message", (message: unknown) => {
  const env = message as SwarmEnvelope;
  debug?.debug("child-entry", `recv ${env.type} intent=${env.intent} task_id=${env.task_id ?? "-"} from=${env.from.agent_id ?? env.from.capability ?? "?"}`, { id: env.id });
  handleEnvelope(env).catch((error: unknown) => {
    const incoming = message as SwarmEnvelope;
    const reason = error instanceof Error ? error.message : String(error);
    const detail = error instanceof Error ? error.stack : undefined;
    debug?.error("child-entry", `unhandled error handling ${incoming.type}: ${reason}`, { stack: detail });
    // Last-resort safety net — handler-specific catches should have already returned a proper result.
    if (incoming.type === "task.assign") {
      sendReply(incoming, "task.result", "agent.error", {
        status: "failed",
        summary: reason,
        content: detail,
        data: { error: reason, stack: detail }
      } satisfies AgentResultPayload);
    } else {
      sendReply(incoming, "error", "agent.error", {
        error_code: "TASK_FAILED",
        message: reason,
        retryable: false,
        failed_agent: { agent_id: spec.agent_id, role: spec.role },
        failed_task_id: incoming.task_id,
        recovery_suggestion: "retry_different_agent"
      });
    }
  });
});

async function handleEnvelope(envelope: SwarmEnvelope): Promise<void> {
  if (envelope.type === "task.assign" && spec.role === "tool") {
    await handleToolTask(envelope);
    return;
  }

  if (envelope.type === "task.assign" && spec.role === "aggregator") {
    await handleAggregationTask(envelope);
    return;
  }

  if (envelope.type === "review.request" && spec.role === "reviewer") {
    await handleReview(envelope);
    return;
  }

  if (envelope.type === "bid.request") {
    handleBidRequest(envelope);
    return;
  }

  if (envelope.type === "bid.award") {
    sendReply(envelope, "ack", "bid.award.ack", { accepted: true, task_id: envelope.task_id });
    return;
  }

  if (envelope.type === "consensus.request") {
    await handleConsensusRequest(envelope);
    return;
  }

  if (envelope.type === "task.assign") {
    await handleWorkerTask(envelope);
    return;
  }

  debug?.debug("child-entry", `ignored ${envelope.type} intent=${envelope.intent}`);
}
