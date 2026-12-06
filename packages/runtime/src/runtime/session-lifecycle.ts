import type { RuntimeHost } from "./types.js";
import { getSwarmPaths } from "@swarm/config";
import type { ExecutionResult, PlannedSession } from "../orchestrator.js";
import type { RunOptions } from "../execution-router.js";
import { createSelfReview, type SelfReviewResult } from "../self-review.js";
import { buildResultCard } from "../result-card.js";
import { disposeGlobalLspManager } from "@swarm/tooling/lsp";

  export async function createPlanImpl(host: RuntimeHost, objective: string): Promise<PlannedSession> {
    const planned = await host.orchestrator.createPlan(objective);
    const lease = host.workspaceLeaseStore.createForLocalSession({
      session_id: planned.session.session_id,
      workspace: host.workspace
    });
    host.sessionStore.updateMetadata(planned.session.session_id, {
      source: planned.session.source,
      workspace_lease_id: lease.lease_id
    });
    host.events.emitEvent({
      type: "session",
      session_id: planned.session.session_id,
      status: host.sessionStore.get(planned.session.session_id)?.status ?? planned.session.status,
      objective: planned.session.objective
    });
    return planned;
  }

  export async function executeImpl(host: RuntimeHost, planned: PlannedSession): Promise<ExecutionResult> {
    const previousActiveSwarmSession = host.activeSwarmSession;
    host.activeSwarmSession = planned.session;
    try {
      const result = await host.orchestrator.execute(planned);
      return {
        ...result,
        result_card: buildResultCard({
          result,
          route: "team",
          snapshot: host.getWorkSnapshot(result.session_id),
          checkpoint: host.lastCheckpoint,
          cache: host.latestPromptCache
        })
      };
    } finally {
      if (host.activeSwarmSession?.session_id === planned.session.session_id) {
        host.activeSwarmSession = previousActiveSwarmSession;
      }
    }
  }

  export async function runImpl(host: RuntimeHost, objective: string, options: RunOptions = {}): Promise<ExecutionResult> {
    const restoreAdditionalReadDirectories = host.applyRuntimeAdditionalReadDirectories(options.additionalReadDirectories);
    try {
      host.emitReadRootPreflight(objective, options.sandboxMode);
      host.systemLoop.wake("before_user_run");
      const sourceEnvelope = await host.recordSourceUserMessage(objective, {
        source: "cli",
        route: "runtime.run",
        mode: options.mode ?? "auto",
        sourceId: "headless"
      });
      const result = await host.controller.run(objective, options);
      if (sourceEnvelope && result.session_id !== sourceEnvelope.session_id) {
        host.events.emitEvent({
          type: "log",
          level: "info",
          message: `Source adapter recorded CLI user.message ${sourceEnvelope.id} before session ${result.session_id} was created.`
        });
      }
      host.systemLoop.wake("after_user_run");
      return result;
    } finally {
      restoreAdditionalReadDirectories();
    }
  }

  export function ensureTuiChatSessionImpl(host: RuntimeHost, sessionId: string): void {
    const row = host.sessionStore.get(sessionId);
    if (row) {
      const existingLease = row.workspace_lease_id
        ? host.workspaceLeaseStore.get(row.workspace_lease_id)
        : host.workspaceLeaseStore.getBySession(sessionId);
      if (!existingLease) {
        const lease = host.workspaceLeaseStore.createForLocalSession({
          session_id: sessionId,
          workspace: host.workspace
        });
        host.sessionStore.updateMetadata(sessionId, { workspace_lease_id: lease.lease_id });
      }
      return;
    }
    host.ensureLoopSession(sessionId, "Interactive TUI chat session", undefined, {
      labels: ["interactive", "tui"],
      mode: "tui_chat"
    });
  }

  export function interruptWorkSessionImpl(host: RuntimeHost, sessionId: string, reason = "Work session cancellation requested. Stop at the next safe boundary."): boolean {
    if (host.activeCodingLoop && host.activeCodingLoop.isSession(sessionId)) {
      host.activeCodingLoop.requestStop(reason);
      host.events.emitEvent({ type: "log", level: "warn", message: `Cancellation requested for active WorkSession ${sessionId}: ${reason}` });
      return true;
    }
    if (host.activeCodingLoopSessionId === sessionId && host.activeCodingLoop) {
      host.activeCodingLoop.requestStop(reason);
      host.events.emitEvent({ type: "log", level: "warn", message: `Cancellation requested for active WorkSession ${sessionId}: ${reason}` });
      return true;
    }
    host.events.emitEvent({ type: "log", level: "warn", message: `No active coding loop found for WorkSession ${sessionId} cancellation.` });
    return false;
  }

  export function stopWorkerImpl(host: RuntimeHost, workerId: string): void {
    const existing = host.workerStateStore.get(workerId);
    const worker = host.workerStateStore.requestStop(workerId);
    if (existing?.status === "pending") {
      host.events.emitEvent({
        type: "queue",
        queue: "worker_slots",
        operation: "dequeue",
        id: workerId,
        size: host.listActiveWorkers(worker.parent_session_id).filter((item) => item.status === "pending").length,
        session_id: worker.parent_session_id,
        message: "Worker removed from the pending queue."
      });
    }
    host.events.emitEvent({ type: "worker", worker, status: worker.status, message: "Stop requested." });
  }

  export async function selfReviewImpl(host: RuntimeHost): Promise<SelfReviewResult> {
    const result = await createSelfReview({
      paths: getSwarmPaths(),
      sessions: host.sessionStore.listRecent(20)
    });
    host.events.emitEvent({ type: "self_review", ...result });
    return result;
  }

  export async function improveSelfImpl(host: RuntimeHost): Promise<ExecutionResult> {
    const review = await host.selfReview();
    const objective = [
      "Improve Swarm itself based on the following self-review evidence.",
      "Keep changes focused, verify with npm run check, npm run build, and npm run evals when feasible.",
      "Do not modify Swarm.md unless the user explicitly asks.",
      "",
      JSON.stringify(review, null, 2)
    ].join("\n");
    return host.executeRoute(
      objective,
      { mode: "coding_loop", confidence: 1, reason: "self-improvement command" },
      {},
      {
        labels: ["self-improvement", "review"],
        mode: "self_improvement",
        source: "self"
      }
    );
  }

  export function disposeImpl(host: RuntimeHost): void {
    if (host.disposed) {
      return;
    }
    const reason = "Runtime disposed before active work completed.";
    try {
      host.activeCodingLoop?.requestStop(reason);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      host.debug?.warn("runtime", `failed to request active work stop during dispose: ${message}`);
    }
    host.systemLoop.stop();
    host.disposed = true;
    host.unsubscribeRuntimeEventPersister?.();
    host.unsubscribeRuntimeEventPersister = undefined;
    host.unsubscribeRuntimeEventLogger?.();
    host.unsubscribeRuntimeEventLogger = undefined;
    host.markActiveWorkStopped(reason);
    for (const child of host.children) {
      child.removeAllListeners("message");
      child.kill();
    }
    void host.capabilityPlane.dispose();
    void disposeGlobalLspManager(host.workspace);
    host.database.close();
  }
