import type { AgentResultPayload, BlackboardEntry, GeneratedPlan, ReviewResult, SwarmError, SwarmSession, SwarmTask } from "@swarm/protocol";
import { createEnvelope, nowIso } from "@swarm/protocol";
import { ArtifactStore } from "@swarm/storage";
import { BlackboardStore } from "@swarm/storage";
import { SessionStore } from "@swarm/storage";
import { TaskStateStore } from "@swarm/storage";
import { type SwarmSettings } from "@swarm/config";
import { RuntimeEvents } from "./events.js";
import type { SessionOutcome } from "./events.js";
import { EnvelopeRouter } from "./router.js";
import { PlanGenerator } from "./plan-generator.js";
import type { ToolAction, ToolApprovalRequest } from "@swarm/protocol";
import { TaskScheduler } from "./scheduler.js";
import type { ResultCard } from "./result-card.js";
import { sandboxDecisionFromUnknown } from "@swarm/tooling/tools";
import { sandboxedToolTaskInputs } from "@swarm/tooling/tools";
import type { CheckpointSummary } from "./checkpoints.js";
import { createSession, isLiveDirectiveEntry, isRecord, isRetryableTaskError, mergeBlackboardEntries, normalizeTaskErrorCode, resolveIssueTaskIds, routeableTaskCapability, taskRuntimeMetadata } from "./orchestrator/helpers.js";
import { applyOrchestratorReviewGuards, collectOrchestratorSessionOutcome, ensureOrchestratorToolApproval, type OrchestratorGateHost, runOrchestratorAggregate, runOrchestratorReview, tryNormalizeOrchestratorToolAction, writeOrchestratorFinalArtifact } from "./orchestrator/review-gate.js";

export { sandboxedToolTaskInputs } from "@swarm/tooling/tools";

export type PlannedSession = {
  session: SwarmSession;
  plan: GeneratedPlan;
};

export type ExecutionResult = {
  session_id: string;
  content: string;
  artifact_path?: string;
  outcome?: SessionOutcome;
  status?: "completed" | "failed" | "stopped";
  result_card?: ResultCard;
};

export type ToolApprovalHandler = (request: ToolApprovalRequest) => Promise<boolean>;

export class Orchestrator {
  constructor(
    private readonly router: EnvelopeRouter,
    private readonly sessions: SessionStore,
    private readonly blackboard: BlackboardStore,
    private readonly artifacts: ArtifactStore,
    private readonly taskStates: TaskStateStore,
    private readonly planGenerator: PlanGenerator,
    private readonly events: RuntimeEvents,
    private readonly settings: SwarmSettings,
    private readonly workspace: string,
    private readonly approvalHandler?: ToolApprovalHandler,
    private readonly checkpoint?: () => CheckpointSummary | undefined
  ) {}

  private taskTotal = 0;
  private taskCompleted = 0;
  private taskAttempts = new Map<string, number>();
  private stopRequests = new Map<string, string>();

  requestStop(sessionId: string, reason: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return false;
    }
    const normalized = reason.trim() || "Stop requested. Finish the current safe boundary and return a stopped result.";
    this.stopRequests.set(sessionId, normalized);
    this.events.emitEvent({ type: "log", level: "warn", message: `Stop requested for ${sessionId}: ${normalized}` });
    return true;
  }

  async createPlan(objective: string): Promise<PlannedSession> {
    const session = createSession(objective, this.settings);
    this.sessions.create(session);
    this.router.receive(createEnvelope({
      swarm_id: session.swarm_id,
      session_id: session.session_id,
      from: { agent_id: "gateway", role: "gateway" },
      to: { agent_id: "orchestrator", role: "coordinator" },
      type: "swarm.init",
      intent: "swarm.init",
      payload: { objective, policy: session.policy }
    }));
    this.sessions.setStatus(session.session_id, "planning");
    this.events.emitEvent({ type: "log", level: "info", message: `Planning session ${session.session_id}` });

    const normalizedPlan = await this.planGenerator.generate(objective);
    this.sessions.setPlan(session.session_id, normalizedPlan);
    const entry = this.blackboard.write({
      swarm_id: session.swarm_id,
      session_id: session.session_id,
      key: "swarm.plan",
      type: "plan",
      value: normalizedPlan,
      created_by: { agent_id: "orchestrator", role: "coordinator" },
      tags: ["plan"]
    });
    this.events.emitEvent({ type: "blackboard", entry });
    this.events.emitEvent({ type: "plan", session_id: session.session_id, plan: normalizedPlan });

    return { session, plan: normalizedPlan };
  }

  recordLiveMessage(
    session: SwarmSession,
    input: {
      message_id: string;
      content: string;
      decision?: {
        action: string;
        reason: string;
        instruction: string;
      };
    }
  ): void {
    const entry = this.blackboard.write({
      swarm_id: session.swarm_id,
      session_id: session.session_id,
      key: `user.live_message.${input.message_id}`,
      type: "decision",
      value: {
        content: input.content,
        decision: input.decision,
        created_at: nowIso()
      },
      created_by: { agent_id: "user", role: "user" },
      tags: ["user", "live-message"]
    });
    this.events.emitEvent({ type: "blackboard", entry });
  }

  private taskContext(session: SwarmSession, task: SwarmTask): { context: BlackboardEntry[]; liveDirectives: BlackboardEntry[] } {
    const baseContext = task.dependencies?.length
      ? this.blackboard.listForTasks(session.session_id, task.dependencies)
      : this.blackboard.list(session.session_id);
    const liveDirectives = this.blackboard.list(session.session_id).filter(isLiveDirectiveEntry);
    return {
      context: mergeBlackboardEntries(baseContext, liveDirectives),
      liveDirectives
    };
  }

  async execute(planned: PlannedSession): Promise<ExecutionResult> {
    const { session, plan } = planned;
    this.taskTotal = plan.tasks.length;
    this.taskCompleted = 0;
    this.taskAttempts.clear();
    try {
      this.sessions.setStatus(session.session_id, "running");
      this.events.emitEvent({ type: "log", level: "info", message: `Executing ${plan.tasks.length} swarm tasks` });

      const completed = new Set(
        this.taskStates.list(session.session_id)
          .filter((state) => state.status === "completed")
          .map((state) => state.task_id)
      );
      this.taskCompleted = completed.size;
      if (this.taskCompleted > 0) {
        this.events.emitEvent({ type: "progress", completed: this.taskCompleted, total: this.taskTotal });
      }
      const pending = new Map(plan.tasks.filter((task) => !completed.has(task.task_id)).map((task) => [task.task_id, task]));
      const scheduler = new TaskScheduler(session.policy.max_parallel_tasks);

      while (pending.size > 0) {
        const stopReason = this.consumeStopRequest(session.session_id);
        if (stopReason) {
          return this.finishStoppedSession(session, plan, pending, stopReason);
        }

        const ready = scheduler.selectReadyTasks(pending, completed);

        if (ready.length === 0) {
          throw new Error(`Task dependency deadlock: ${[...pending.keys()].join(", ")}`);
        }

        await Promise.all(
          ready.map(async (task) => {
            await this.runTask(session, task);
            completed.add(task.task_id);
            pending.delete(task.task_id);
          })
        );

        {
          const stopReason = this.consumeStopRequest(session.session_id);
          if (stopReason) {
            return this.finishStoppedSession(session, plan, pending, stopReason);
          }
        }
      }

      {
        const stopReason = this.consumeStopRequest(session.session_id);
        if (stopReason) {
          return this.finishStoppedSession(session, plan, pending, stopReason);
        }
      }

      this.sessions.setStatus(session.session_id, "reviewing");
      const reviewResult = this.applyReviewGuards(await this.review(session), plan, session);
      {
        const stopReason = this.consumeStopRequest(session.session_id);
        if (stopReason) {
          return this.finishStoppedSession(session, plan, pending, stopReason);
        }
      }

      if (reviewResult.verdict === "reject") {
        this.events.emitEvent({ type: "log", level: "warn", message: `Review rejected with score ${reviewResult.score}. Re-running tasks with new agents.` });
        const issueTasks = resolveIssueTaskIds(reviewResult, plan);
        this.taskTotal += issueTasks.size || plan.tasks.length;
        for (const task of plan.tasks) {
          if (issueTasks.size === 0 || issueTasks.has(task.task_id)) {
            completed.delete(task.task_id);
            pending.set(task.task_id, task);
          }
        }
        while (pending.size > 0) {
          const stopReason = this.consumeStopRequest(session.session_id);
          if (stopReason) {
            return this.finishStoppedSession(session, plan, pending, stopReason);
          }
          const ready = scheduler.selectReadyTasks(pending, completed);
          if (ready.length === 0) break;
          await Promise.all(
            ready.map(async (task) => {
              await this.runTask(session, task);
              completed.add(task.task_id);
              pending.delete(task.task_id);
            })
          );
          {
            const stopReason = this.consumeStopRequest(session.session_id);
            if (stopReason) {
              return this.finishStoppedSession(session, plan, pending, stopReason);
            }
          }
        }
        const secondReview = this.applyReviewGuards(await this.review(session), plan, session);
        {
          const stopReason = this.consumeStopRequest(session.session_id);
          if (stopReason) {
            return this.finishStoppedSession(session, plan, pending, stopReason);
          }
        }
        if (secondReview.verdict !== "approve") {
          throw new Error(`Review rejected twice. Final verdict: ${secondReview.summary}`);
        }
      } else if (reviewResult.verdict === "needs_revision") {
        this.events.emitEvent({ type: "log", level: "info", message: `Review requested revisions. Feeding back to agents.` });
        const issueTasks = resolveIssueTaskIds(reviewResult, plan);
        this.taskTotal += issueTasks.size || plan.tasks.length;
        for (const task of plan.tasks) {
          if (issueTasks.size === 0 || issueTasks.has(task.task_id)) {
            const revisionNote = (reviewResult.issues ?? [])
              .filter((i) => i.task_id === task.task_id || i.message === task.title || issueTasks.size === 0)
              .map((i) => i.suggested_fix ?? i.message)
              .join("; ");
            if (revisionNote) {
              task.inputs = { ...task.inputs, revision_feedback: revisionNote };
            }
            completed.delete(task.task_id);
            pending.set(task.task_id, task);
          }
        }
        while (pending.size > 0) {
          const stopReason = this.consumeStopRequest(session.session_id);
          if (stopReason) {
            return this.finishStoppedSession(session, plan, pending, stopReason);
          }
          const ready = scheduler.selectReadyTasks(pending, completed);
          if (ready.length === 0) break;
          await Promise.all(
            ready.map(async (task) => {
              await this.runTask(session, task);
              completed.add(task.task_id);
              pending.delete(task.task_id);
            })
          );
          {
            const stopReason = this.consumeStopRequest(session.session_id);
            if (stopReason) {
              return this.finishStoppedSession(session, plan, pending, stopReason);
            }
          }
        }
        const followUpReview = this.applyReviewGuards(await this.review(session), plan, session);
        {
          const stopReason = this.consumeStopRequest(session.session_id);
          if (stopReason) {
            return this.finishStoppedSession(session, plan, pending, stopReason);
          }
        }
        if (followUpReview.verdict !== "approve") {
          throw new Error(`Revision was not approved: ${followUpReview.summary}`);
        }
      }

      this.sessions.setStatus(session.session_id, "aggregating");
      const preAggregateOutcome = this.collectSessionOutcome(session.session_id, "");
      const finalContent = await this.aggregate(session, plan.objective, preAggregateOutcome);
      const outcome = this.collectSessionOutcome(session.session_id, finalContent);
      const artifactPath = await this.writeFinalArtifactIfRequested(session, plan, finalContent, outcome);
      this.sessions.setFinalOutput(session.session_id, finalContent);
      this.sessions.setStatus(session.session_id, "completed");
      this.router.receive(createEnvelope({
        swarm_id: session.swarm_id,
        session_id: session.session_id,
        from: { agent_id: "orchestrator", role: "coordinator" },
        to: { agent_id: "runtime", role: "runtime" },
        type: "consensus.result",
        intent: "consensus.reviewer_approval",
        payload: {
          mode: session.policy.consensus,
          decision: "approve",
          outcome
        }
      }));
      this.router.receive(createEnvelope({
        swarm_id: session.swarm_id,
        session_id: session.session_id,
        from: { agent_id: "orchestrator", role: "coordinator" },
        to: { agent_id: "runtime", role: "runtime" },
        type: "swarm.shutdown",
        intent: "swarm.completed",
        payload: { status: "completed" }
      }));

      this.events.emitEvent({
        type: "final",
        session_id: session.session_id,
        content: finalContent,
        artifact_path: artifactPath,
        outcome,
        checkpoint: this.checkpoint?.()
      });
      return { session_id: session.session_id, content: finalContent, artifact_path: artifactPath, outcome };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.sessions.setStatus(session.session_id, "failed");
      this.stopRequests.delete(session.session_id);
      this.router.receive(createEnvelope({
        swarm_id: session.swarm_id,
        session_id: session.session_id,
        from: { agent_id: "orchestrator", role: "coordinator" },
        to: { agent_id: "runtime", role: "runtime" },
        type: "swarm.shutdown",
        intent: "swarm.failed",
        payload: { status: "failed", error: message }
      }));
      this.events.emitEvent({ type: "log", level: "error", message: `Session ${session.session_id} failed: ${message}` });
      throw error;
    }
  }

  private async finishStoppedSession(
    session: SwarmSession,
    plan: GeneratedPlan,
    pending: Map<string, SwarmTask>,
    reason: string
  ): Promise<ExecutionResult> {
    this.stopRequests.delete(session.session_id);
    for (const task of pending.values()) {
      const taskEventMeta = taskRuntimeMetadata(
        session.session_id,
        routeableTaskCapability(task),
        sandboxedToolTaskInputs(task.inputs, routeableTaskCapability(task))
      );
      this.persistTaskState(session, task, "cancelled", this.taskAttempts.get(`${session.session_id}:${task.task_id}`) ?? 0, reason, taskEventMeta);
      this.events.emitEvent({ type: "task", task_id: task.task_id, title: task.title, status: "cancelled", ...taskEventMeta });
    }
    this.sessions.setStatus(session.session_id, "cancelled");
    const preAggregateOutcome = this.collectSessionOutcome(session.session_id, "");
    let summary = "";
    try {
      summary = await this.aggregate(
        session,
        `${plan.objective}\n\nThe run was interrupted before completion. Summarize the completed work, note unfinished tasks, and explain that execution stopped at a safe boundary.`,
        {
          ...preAggregateOutcome,
          final_summary: reason
        }
      );
    } catch {
      summary = "Swarm stopped before it could produce a final aggregate summary.";
    }
    const finalContent = [`Stopped: ${reason}`, summary].filter(Boolean).join("\n\n");
    const outcome = this.collectSessionOutcome(session.session_id, finalContent);
    const artifactPath = await this.writeFinalArtifactIfRequested(session, plan, finalContent, outcome);
    this.sessions.setFinalOutput(session.session_id, finalContent, "cancelled");
    this.router.receive(createEnvelope({
      swarm_id: session.swarm_id,
      session_id: session.session_id,
      from: { agent_id: "orchestrator", role: "coordinator" },
      to: { agent_id: "runtime", role: "runtime" },
      type: "swarm.shutdown",
      intent: "swarm.cancelled",
      payload: { status: "cancelled", reason }
    }));
    this.events.emitEvent({
      type: "final",
      session_id: session.session_id,
      content: finalContent,
      artifact_path: artifactPath,
      outcome,
      status: "stopped",
      checkpoint: this.checkpoint?.()
    });
    return {
      session_id: session.session_id,
      content: finalContent,
      artifact_path: artifactPath,
      outcome,
      status: "stopped"
    };
  }

  private consumeStopRequest(sessionId: string): string | undefined {
    const reason = this.stopRequests.get(sessionId);
    if (!reason) {
      return undefined;
    }
    this.stopRequests.delete(sessionId);
    return reason;
  }

  private async runTask(session: SwarmSession, task: SwarmTask, attempt = 0): Promise<void> {
    const capability = routeableTaskCapability(task);
    const toolInputs = sandboxedToolTaskInputs(task.inputs, capability);
    const taskEventMeta = taskRuntimeMetadata(session.session_id, capability, toolInputs);
    const runAttempt = this.nextTaskAttempt(session, task);
    this.persistTaskState(session, task, "assigned", runAttempt, undefined, taskEventMeta);
    this.events.emitEvent({ type: "task", task_id: task.task_id, title: task.title, status: "assigned", ...taskEventMeta });
    await this.ensureToolApproval(toolInputs, capability, session, task.task_id);

    const { context, liveDirectives } = this.taskContext(session, task);

    const envelope = createEnvelope({
      swarm_id: session.swarm_id,
      session_id: session.session_id,
      task_id: task.task_id,
      attempt: runAttempt,
      from: { agent_id: "orchestrator", role: "coordinator" },
      to: { capability },
      type: "task.assign",
      intent: capability,
      payload: {
        task,
        inputs: toolInputs,
        context,
        live_directives: liveDirectives,
        attempt: runAttempt
      },
      trace: {
        trace_id: session.session_id,
        span_id: `task_${task.task_id}_${runAttempt}`
      }
    });
    this.persistTaskState(session, task, "running", runAttempt, undefined, taskEventMeta);
    this.events.emitEvent({ type: "task_attempt", session_id: session.session_id, task_id: task.task_id, title: task.title, attempt: runAttempt, status: "started" });

    // Listen for task.accept / task.start to emit running status
    let runningEmitted = false;
    const unsubRunning = this.events.onEvent((event) => {
      if (
        event.type === "envelope" &&
        event.envelope.task_id === task.task_id &&
        (event.envelope.attempt ?? runAttempt) === runAttempt &&
        (event.envelope.type === "task.accept" || event.envelope.type === "task.start") &&
        !runningEmitted
      ) {
        runningEmitted = true;
        this.events.emitEvent({ type: "task", task_id: task.task_id, title: task.title, status: "running", ...taskEventMeta });
      }
    });

    let response;
    try {
      response = await this.router.request<AgentResultPayload>(envelope, {
        expect: ["task.result", "task.fail", "error"],
        timeout_ms: session.policy.timeout_ms
      });
    } finally {
      unsubRunning();
    }

    if (response.type === "task.result" && response.payload.status === "completed") {
      const payload = response.payload as AgentResultPayload;
      const entryType = task.type === "tool_call" ? "evidence" : "result";
      const entry = this.blackboard.write({
        swarm_id: session.swarm_id,
        session_id: session.session_id,
        task_id: task.task_id,
        key: `task.${task.task_id}.attempt.${runAttempt}.result`,
        type: entryType,
        value: payload,
        created_by: response.from,
        tags: [task.type, capability, `attempt:${runAttempt}`]
      });
      this.events.emitEvent({ type: "task_attempt", session_id: session.session_id, task_id: task.task_id, title: task.title, attempt: runAttempt, status: "completed" });
      this.persistTaskState(session, task, "completed", runAttempt, undefined, taskEventMeta);
      this.events.emitEvent({ type: "task", task_id: task.task_id, title: task.title, status: "completed", ...taskEventMeta });
      this.events.emitEvent({ type: "blackboard", entry });
      if (task.type === "tool_call") {
        this.events.emitEvent({
          type: "tool_result",
          session_id: session.session_id,
          task_id: task.task_id,
          title: task.title,
          action: String(task.inputs?.action ?? capability),
          summary: payload.summary ?? "",
          content: payload.content,
          status: payload.toolStatus,
          outputRef: payload.outputRef,
          attempt: runAttempt,
          errorCode: payload.errorCode,
          recoverySuggestion: payload.toolRecoverySuggestion,
          sandbox: sandboxDecisionFromUnknown(payload.sandbox)
        });
      }
      this.taskCompleted += 1;
      this.events.emitEvent({ type: "progress", completed: this.taskCompleted, total: this.taskTotal });
      return;
    }

    if (response.type === "task.result" && task.type === "tool_call") {
      const payload = response.payload as AgentResultPayload;
      this.events.emitEvent({
        type: "tool_result",
        session_id: session.session_id,
        task_id: task.task_id,
        title: task.title,
        action: String(task.inputs?.action ?? capability),
        summary: payload.summary ?? "Tool task failed",
        content: payload.content,
        status: payload.toolStatus,
        outputRef: payload.outputRef,
        attempt: runAttempt,
        errorCode: payload.errorCode,
        recoverySuggestion: payload.toolRecoverySuggestion,
        sandbox: sandboxDecisionFromUnknown(payload.sandbox)
      });
    }

    const failedPayload = response.type === "task.result" ? response.payload as AgentResultPayload : undefined;
    const errorPayload = response.type === "task.result"
      ? {
          error_code: normalizeTaskErrorCode(failedPayload?.errorCode),
          message: failedPayload?.summary,
          retryable: failedPayload?.retryable ?? isRetryableTaskError(failedPayload?.errorCode),
          failed_task_id: task.task_id,
          recovery_suggestion: failedPayload?.recoverySuggestion ?? (failedPayload?.retryable === false ? undefined : "retry_same_agent" as const)
        }
      : response.payload as unknown as SwarmError & { message?: string };
    const recovery = errorPayload.recovery_suggestion ?? (response.type === "error" ? "retry_same_agent" : undefined);

    if (recovery === "retry_same_agent" && errorPayload.retryable !== false && attempt < session.policy.retry.max_attempts) {
      this.events.emitEvent({ type: "task_attempt", session_id: session.session_id, task_id: task.task_id, title: task.title, attempt: runAttempt, status: "failed" });
      this.persistTaskState(session, task, "failed", runAttempt, errorPayload.message, taskEventMeta);
      this.events.emitEvent({ type: "log", level: "warn", message: `Retrying task ${task.task_id} (attempt ${attempt + 1})` });
      return this.runTask(session, task, attempt + 1);
    }

    if (recovery === "retry_different_agent") {
      const alternates = task.required_capabilities.map((item) => item.trim()).filter((item) => item && item !== capability);
      if (alternates.length > 0 && attempt < session.policy.retry.max_attempts) {
        this.events.emitEvent({ type: "task_attempt", session_id: session.session_id, task_id: task.task_id, title: task.title, attempt: runAttempt, status: "failed" });
        this.persistTaskState(session, task, "failed", runAttempt, errorPayload.message, taskEventMeta);
        this.events.emitEvent({ type: "log", level: "warn", message: `Retrying task ${task.task_id} with alternate capability ${alternates[0]}` });
        task.required_capabilities = [alternates[0], ...alternates.slice(1)];
        return this.runTask(session, task, attempt + 1);
      }
    }

    if (recovery === "ask_human") {
      this.events.emitEvent({ type: "task_attempt", session_id: session.session_id, task_id: task.task_id, title: task.title, attempt: runAttempt, status: "failed" });
      this.persistTaskState(session, task, "failed", runAttempt, errorPayload.message, taskEventMeta);
      this.events.emitEvent({ type: "task", task_id: task.task_id, title: task.title, status: "failed", ...taskEventMeta });
      this.taskCompleted += 1;
      this.events.emitEvent({ type: "progress", completed: this.taskCompleted, total: this.taskTotal });
      this.events.emitEvent({ type: "log", level: "error", message: `Task ${task.task_id} requires human intervention: ${errorPayload.message ?? "no details"}` });
      throw new Error(`Human intervention required for task "${task.title}": ${errorPayload.message ?? "unknown error"}`);
    }

    if (recovery === "abort_swarm") {
      this.events.emitEvent({ type: "task_attempt", session_id: session.session_id, task_id: task.task_id, title: task.title, attempt: runAttempt, status: "failed" });
      this.persistTaskState(session, task, "failed", runAttempt, errorPayload.message, taskEventMeta);
      this.events.emitEvent({ type: "task", task_id: task.task_id, title: task.title, status: "failed", ...taskEventMeta });
      this.taskCompleted += 1;
      this.events.emitEvent({ type: "progress", completed: this.taskCompleted, total: this.taskTotal });
      this.sessions.setStatus(session.session_id, "cancelled");
      throw new Error(`Swarm aborted by agent recovery suggestion: ${errorPayload.message ?? task.task_id}`);
    }

    this.events.emitEvent({ type: "task_attempt", session_id: session.session_id, task_id: task.task_id, title: task.title, attempt: runAttempt, status: "failed" });
    this.persistTaskState(session, task, "failed", runAttempt, errorPayload.message, taskEventMeta);
    this.events.emitEvent({ type: "task", task_id: task.task_id, title: task.title, status: "failed", ...taskEventMeta });
    this.taskCompleted += 1;
    this.events.emitEvent({ type: "progress", completed: this.taskCompleted, total: this.taskTotal });
    throw new Error(`Task failed: ${task.task_id}${errorPayload.message ? `: ${errorPayload.message}` : ""}`);
  }

  private nextTaskAttempt(session: SwarmSession, task: SwarmTask): number {
    const key = `${session.session_id}:${task.task_id}`;
    const next = (this.taskAttempts.get(key) ?? 0) + 1;
    this.taskAttempts.set(key, next);
    return next;
  }

  private persistTaskState(
    session: SwarmSession,
    task: SwarmTask,
    status: SwarmTask["status"],
    attempt: number,
    lastError?: string,
    metadata?: {
      capability?: string;
      write_policy?: "read_only" | "scoped_write" | "workspace_write";
      file_scope?: string[];
    }
  ): void {
    this.taskStates.upsert({
      session_id: session.session_id,
      swarm_id: session.swarm_id,
      task,
      status,
      attempt,
      capability: metadata?.capability,
      write_policy: metadata?.write_policy,
      file_scope: metadata?.file_scope,
      last_error: lastError
    });
  }

  private gateHost(): OrchestratorGateHost {
    return {
      router: this.router,
      blackboard: this.blackboard,
      events: this.events,
      workspace: this.workspace,
      approvalHandler: this.approvalHandler
    };
  }

  private applyReviewGuards(reviewResult: ReviewResult, plan: GeneratedPlan, session: SwarmSession): ReviewResult {
    return applyOrchestratorReviewGuards(this.gateHost(), reviewResult, plan, session);
  }

  private review(session: SwarmSession): Promise<ReviewResult> {
    return runOrchestratorReview(this.gateHost(), session);
  }

  private aggregate(session: SwarmSession, objective: string, outcome: SessionOutcome): Promise<string> {
    return runOrchestratorAggregate(this.gateHost(), session, objective, outcome);
  }

  private writeFinalArtifactIfRequested(session: SwarmSession, plan: GeneratedPlan, content: string, outcome: SessionOutcome): Promise<string | undefined> {
    return writeOrchestratorFinalArtifact(this.gateHost(), session, plan, content, outcome);
  }

  private collectSessionOutcome(sessionId: string, finalSummary: string): SessionOutcome {
    return collectOrchestratorSessionOutcome(this.gateHost(), sessionId, finalSummary);
  }

  private ensureToolApproval(inputs: Record<string, unknown>, capability: string, session?: SwarmSession, taskId?: string): Promise<void> {
    return ensureOrchestratorToolApproval(this.gateHost(), inputs, capability, session, taskId);
  }

  private tryNormalizeToolAction(inputs: Record<string, unknown>, capability: string): ToolAction | undefined {
    return tryNormalizeOrchestratorToolAction(inputs, capability);
  }
}
