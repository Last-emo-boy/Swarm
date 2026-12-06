import type { SymphonySchedulerHost } from "./scheduler/types.js";
import { dispatchItemImpl, syncParticipantImpl, dispatchProtocolEnvelopeImpl, scheduleRetryImpl, runDispatchedWorkImpl } from "./scheduler/dispatch.js";
import { recoverFromKernelImpl, reconcileSourceStateImpl, cancelRecoveredSessionImpl, reconcileFinishedSessionsImpl } from "./scheduler/reconcile.js";
import type { AgentCard, SwarmEnvelope, WorkItem } from "@swarm/protocol";
import type { SwarmRuntime } from "@swarm/runtime";
import { loadWorkflow, normalizeWorkflowConfig, type WorkflowDefinition, type WorkflowRuntimeConfig } from "./workflow.js";
import { workSourceIdentity, type LocalWorkRecord, type WorkSource } from "./work-source.js";
import { workItemKey, workItemLabel } from "./work-item.js";
import { persistSymphonyPreflight, runSymphonyPreflight } from "./preflight.js";
import type { SymphonyRunner } from "./runner.js";
import { type RetryRecord, type RunningRecord, SymphonyDispatchError, type SymphonyDispatchRecord, type SymphonySchedulerSnapshot, type SymphonyTickResult } from "./scheduler/types.js";
import { createSchedulerWorkSource, currentWorkflowPath, isActiveItem, sortWorkItems } from "./scheduler/helpers.js";

export type { SymphonyDispatchStatus, SymphonyDispatchRecord, SymphonyTickResult, SymphonySchedulerSnapshot } from "./scheduler/types.js";

export class SymphonyScheduler {
  private readonly ownerId = `symphony_scheduler_${process.pid}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  private readonly claimed = new Set<string>();
  private readonly running = new Map<string, RunningRecord>();
  private readonly retrying = new Map<string, RetryRecord>();
  private readonly completed = new Set<string>();
  private tickChain: Promise<unknown> = Promise.resolve();
  private readonly source: WorkSource;

  constructor(
    private readonly input: {
      runtime: SwarmRuntime;
      workflowPath?: string;
      source?: WorkSource;
      records?: LocalWorkRecord[];
      createWorkspace?: boolean;
      execute?: boolean;
      maxRunnerTurns?: number;
      maxRunnerToolCalls?: number;
      runner?: SymphonyRunner;
    }
  ) {
    this.source = input.source ?? createSchedulerWorkSource(input.workflowPath, input.records);
  }

  recover(): void {
    const workflow = loadWorkflow(this.input.workflowPath);
    if (!workflow.ok) {
      return;
    }
    this.recoverFromKernel(normalizeWorkflowConfig(workflow.workflow), workflow.workflow.path);
    this.reconcileFinishedSessions();
  }

  async tick(): Promise<SymphonyTickResult> {
    // Serialize overlapping tick() calls on this scheduler instance: two
    // concurrent operator submits must not both clear the max_concurrent gate
    // before either records its running session (which would over-provision
    // agents). Each caller awaits its own runTick result; the chain tail only
    // swallows rejections so one failure can't poison later ticks.
    const run = this.tickChain.then(() => this.runTick());
    this.tickChain = run.catch(() => undefined);
    return run;
  }

  private async runTick(): Promise<SymphonyTickResult> {
    const workflow = loadWorkflow(this.input.workflowPath);
    this.syncParticipant(workflow.ok ? "busy" : "degraded", {
      workflow_path: workflow.ok ? workflow.workflow.path : this.input.workflowPath,
      owner_id: this.ownerId,
      phase: "tick"
    });
    if (!workflow.ok) {
      const snapshot = this.snapshot(undefined);
      return { workflow, candidates: [], dispatched: [], skipped: [], failed: [], snapshot };
    }

    const config = normalizeWorkflowConfig(workflow.workflow);
    this.recoverFromKernel(config, workflow.workflow.path);
    this.reconcileFinishedSessions();
    await this.reconcileSourceState(config);
    const candidates = await this.source.fetchCandidateItems();
    const dispatched: SymphonyDispatchRecord[] = [];
    const skipped: SymphonyDispatchRecord[] = [];
    const failed: SymphonyDispatchRecord[] = [];
    const preflight = runSymphonyPreflight({
      runtime: this.input.runtime,
      workflow: workflow.workflow,
      config,
      candidates
    });
    if (!preflight.ok) {
      persistSymphonyPreflight({
        runtime: this.input.runtime,
        workflow: workflow.workflow,
        result: preflight
      });
      return {
        workflow,
        candidates,
        dispatched,
        skipped,
        failed: candidates.map((item) => ({
          status: "failed",
          reason: "preflight_failed",
          work_item: item,
          error: preflight.issues.find((issue) => issue.severity === "error")?.message ?? "Symphony preflight failed."
        })),
        preflight,
        snapshot: this.snapshot(config)
      };
    }
    if (preflight.issues.length > 0) {
      persistSymphonyPreflight({
        runtime: this.input.runtime,
        workflow: workflow.workflow,
        result: preflight
      });
    }

    for (const item of sortWorkItems(candidates)) {
      const key = workItemKey(item);
      if (!isActiveItem(item, config)) {
        const recovered = this.running.get(key);
        if (recovered) {
          this.cancelRecoveredSession(recovered, item, "work_item_state_inactive");
        }
        skipped.push({ status: "skipped", reason: "not_active_state", work_item: item });
        continue;
      }
      const retry = this.retrying.get(key);
      if (retry && retry.due_at_ms <= Date.now()) {
        this.retrying.delete(key);
      }
      if (this.claimed.has(key)) {
        skipped.push({ status: "skipped", reason: "already_claimed", work_item: item });
        continue;
      }
      if (this.completed.has(key)) {
        skipped.push({ status: "skipped", reason: "already_completed", work_item: item });
        continue;
      }
      if (retry && retry.due_at_ms > Date.now()) {
        skipped.push({ status: "skipped", reason: "retry_not_due", work_item: item });
        continue;
      }
      if (this.running.size >= config.agent.max_concurrent_agents) {
        skipped.push({ status: "skipped", reason: "capacity_full", work_item: item });
        continue;
      }

      const claim = this.input.runtime.symphonyClaimStore.tryClaim({
        work_item_key: key,
        source_identity: workSourceIdentity(item),
        workflow_path: workflow.workflow.path,
        owner_id: this.ownerId,
        ttl_ms: Math.max(30_000, this.input.runtime.settings.runtime.taskTimeoutMs * 2),
        attempt: retry?.attempt ?? 0,
        metadata: {
          work_item: item,
          source: item.source,
          human_id: item.human_id,
          source_id: item.source_id
        }
      });
      if (!claim.claimed) {
        skipped.push({ status: "skipped", reason: claim.reason, work_item: item });
        continue;
      }
      this.claimed.add(key);
      try {
        const record = await this.dispatchItem(item, config, workflow.workflow, retry?.attempt ?? 0);
        this.input.runtime.symphonyClaimStore.mark({
          claim_key: claim.record.claim_key,
          status: "running",
          session_id: record.session?.session_id,
          owner_id: this.ownerId,
          metadata: {
            workspace_path: record.workspace_path,
            dispatch_attempt_id: record.attempt?.attempt_id
          }
        });
        this.running.set(key, {
          key,
          session_id: record.session?.session_id ?? "",
          work_item: item,
          workspace_path: record.workspace_path ?? "",
          workflow_path: workflow.workflow.path,
          started_at: new Date().toISOString(),
          status: record.session?.status ?? "created"
        });
        this.retrying.delete(key);
        dispatched.push(record);
      } catch (error) {
        const context = error instanceof SymphonyDispatchError ? error.context : {};
        const retryRecord = this.scheduleRetry(item, retry, config, error, context);
        this.input.runtime.symphonyClaimStore.mark({
          claim_key: claim.record.claim_key,
          status: "retrying",
          owner_id: this.ownerId,
          metadata: {
            retry_attempt: retryRecord.attempt,
            retry_due_at: new Date(retryRecord.due_at_ms).toISOString(),
            error: error instanceof Error ? error.message : String(error)
          }
        });
        failed.push({
          status: "failed",
          reason: "dispatch_failed",
          work_item: item,
          error: error instanceof Error ? error.message : String(error)
        });
        this.input.runtime.events.emitEvent({
          type: "log",
          level: "warn",
          message: `Symphony dispatch failed for ${workItemLabel(item)}; retry ${retryRecord.attempt} scheduled.`
        });
      }
    }

    const runs = this.input.execute
      ? await this.runDispatchedWork(dispatched, config)
      : undefined;

    const snapshot = this.snapshot(config);
    this.syncParticipant(snapshot.running.length > 0 ? "busy" : "idle", {
      workflow_path: workflow.workflow.path,
      owner_id: this.ownerId,
      phase: "tick_complete",
      running: snapshot.running.length,
      dispatched: dispatched.length,
      failed: failed.length,
      skipped: skipped.length
    });

    return {
      workflow,
      candidates,
      dispatched,
      skipped,
      failed,
      preflight,
      runs,
      snapshot
    };
  }

  snapshot(config?: WorkflowRuntimeConfig): SymphonySchedulerSnapshot {
    const maxConcurrent = config?.agent.max_concurrent_agents ?? this.input.runtime.settings.runtime.maxAgents;
    return {
      claimed: [...this.claimed].sort(),
      completed: [...this.completed].sort(),
      running: [...this.running.values()].sort((a, b) => a.started_at.localeCompare(b.started_at)),
      retrying: [...this.retrying.values()]
        .sort((a, b) => a.due_at_ms - b.due_at_ms)
        .map((item) => ({
          key: item.key,
          work_item: item.work_item,
          attempt: item.attempt,
          due_at: new Date(item.due_at_ms).toISOString(),
          error: item.error
        })),
      capacity: {
        max_concurrent: maxConcurrent,
        running: this.running.size,
        available: Math.max(0, maxConcurrent - this.running.size)
      }
    };
  }

  private dispatchItem(item: WorkItem, config: WorkflowRuntimeConfig, workflow: WorkflowDefinition, retryAttempt: number): Promise<SymphonyDispatchRecord> {
    return dispatchItemImpl(this as unknown as SymphonySchedulerHost, item, config, workflow, retryAttempt);
  }

  private syncParticipant(status: AgentCard["status"], metadata: Record<string, unknown>): void {
    return syncParticipantImpl(this as unknown as SymphonySchedulerHost, status, metadata);
  }

  private dispatchProtocolEnvelope(envelope: SwarmEnvelope): Promise<void> {
    return dispatchProtocolEnvelopeImpl(this as unknown as SymphonySchedulerHost, envelope);
  }

  private scheduleRetry(item: WorkItem, previous: RetryRecord | undefined, config: WorkflowRuntimeConfig, error: unknown, context: { session_id?: string; swarm_id?: string; workspace_path?: string } = {}): RetryRecord {
    return scheduleRetryImpl(this as unknown as SymphonySchedulerHost, item, previous, config, error, context);
  }

  private recoverFromKernel(config: WorkflowRuntimeConfig, workflowPath: string): void {
    return recoverFromKernelImpl(this as unknown as SymphonySchedulerHost, config, workflowPath);
  }

  private reconcileSourceState(config: WorkflowRuntimeConfig): Promise<void> {
    return reconcileSourceStateImpl(this as unknown as SymphonySchedulerHost, config);
  }

  private cancelRecoveredSession(record: RunningRecord, item: WorkItem, reason: string): void {
    return cancelRecoveredSessionImpl(this as unknown as SymphonySchedulerHost, record, item, reason);
  }

  private reconcileFinishedSessions(): void {
    return reconcileFinishedSessionsImpl(this as unknown as SymphonySchedulerHost);
  }

  private runDispatchedWork(dispatched: SymphonyDispatchRecord[], config: WorkflowRuntimeConfig): Promise<NonNullable<SymphonyTickResult["runs"]>> {
    return runDispatchedWorkImpl(this as unknown as SymphonySchedulerHost, dispatched, config);
  }

  private workflowPathForDispatch(dispatch: SymphonyDispatchRecord): string {
    if (dispatch.attempt && typeof dispatch.attempt.metadata.workflow_path === "string") {
      return dispatch.attempt.metadata.workflow_path;
    }
    return currentWorkflowPath(this.input.workflowPath);
  }
}

export async function runSymphonyTick(input: {
  runtime: SwarmRuntime;
  workflowPath?: string;
  source?: WorkSource;
  records?: LocalWorkRecord[];
  createWorkspace?: boolean;
  execute?: boolean;
  maxRunnerTurns?: number;
  maxRunnerToolCalls?: number;
  runner?: SymphonyRunner;
}): Promise<SymphonyTickResult> {
  const scheduler = new SymphonyScheduler(input);
  return scheduler.tick();
}
