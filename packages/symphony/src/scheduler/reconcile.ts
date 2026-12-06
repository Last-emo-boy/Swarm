import type { SymphonySchedulerHost } from "./types.js";
import type { WorkItem } from "@swarm/protocol";
import type { WorkflowRuntimeConfig } from "../workflow.js";
import { isTerminalWorkSourceItem, workSourceIdentity } from "../work-source.js";
import { SYMPHONY_SESSION_SOURCES, workItemKey, workItemLabel } from "../work-item.js";
import type { RunningRecord } from "./types.js";
import { isActiveItem, isActiveSession, isTerminalAttempt, latestAttempt, parseWorkItem, retryAttemptNumber, retryStateFromAttempt, sanitizeAttemptId, uniqueWorkItems, workspacePathForSession } from "./helpers.js";

  export function recoverFromKernelImpl(host: SymphonySchedulerHost, config: WorkflowRuntimeConfig, workflowPath: string): void {
    const rows = host.input.runtime.sessionStore.listBySources([...SYMPHONY_SESSION_SOURCES], 1_000);
    const seen = new Set<string>();
    for (const row of rows) {
      const item = parseWorkItem(row.source_json);
      if (!item) {
        continue;
      }
      const attempts = host.input.runtime.runAttemptStore.list(row.session_id);
      const dispatch = latestAttempt(attempts, (attempt) => attempt.task_id === "symphony.dispatch");
      const retry = latestAttempt(attempts, (attempt) => attempt.task_id === "symphony.retry");
      const runner = latestAttempt(attempts, (attempt) => attempt.task_id === "symphony.runner");
      const hook = latestAttempt(attempts, (attempt) => attempt.task_id?.startsWith("symphony.hook.") === true);
      const anchor = dispatch ?? retry ?? hook ?? runner;
      if (!anchor) {
        continue;
      }
      const key = workItemKey(item);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      if (!isActiveItem(item, config)) {
        const recovered = host.running.get(key);
        if (recovered) {
          host.cancelRecoveredSession(recovered, item, "work_item_state_inactive");
        } else {
          host.running.delete(key);
          host.retrying.delete(key);
          host.claimed.delete(key);
        }
        continue;
      }
      const workspacePath = workspacePathForSession(host.input.runtime, row, anchor);

      if (row.status === "completed" && runner?.status !== "failed") {
        host.completed.add(key);
        host.running.delete(key);
        host.retrying.delete(key);
        host.claimed.delete(key);
        continue;
      }

      if (runner?.status === "completed") {
        host.completed.add(key);
        host.running.delete(key);
        host.retrying.delete(key);
        host.claimed.delete(key);
        continue;
      }

      const recoveredRetry = retryStateFromAttempt(item, retry);
      if (recoveredRetry.state === "pending") {
        host.retrying.set(key, recoveredRetry);
        host.running.delete(key);
        host.claimed.delete(key);
        continue;
      }

      if (recoveredRetry.state === "due") {
        host.retrying.set(key, recoveredRetry);
        host.running.delete(key);
        host.claimed.delete(key);
        continue;
      }

      if (row.status === "failed" || row.status === "cancelled" || isTerminalAttempt(runner)) {
        const attempt = retryAttemptNumber(attempts);
        const dueAtMs = Date.now() + Math.min(config.agent.max_retry_backoff_ms, 1_000 * (2 ** Math.max(0, attempt - 1)));
        host.retrying.set(key, {
          key,
          work_item: item,
          attempt,
          due_at_ms: dueAtMs,
          error: runner?.terminal_reason ?? row.status
        });
        host.running.delete(key);
        host.claimed.delete(key);
        continue;
      }

      if (isActiveSession(row.status)) {
        host.running.set(key, {
          key,
          session_id: row.session_id,
          work_item: item,
          workspace_path: workspacePath,
          workflow_path: typeof anchor.metadata.workflow_path === "string" ? anchor.metadata.workflow_path : workflowPath,
          started_at: anchor.started_at,
          status: row.status
        });
        host.claimed.add(key);
      }
    }
  }

  export async function reconcileSourceStateImpl(host: SymphonySchedulerHost, config: WorkflowRuntimeConfig): Promise<void> {
    const tracked = uniqueWorkItems([
      ...[...host.running.values()].map((record) => record.work_item),
      ...[...host.retrying.values()].map((record) => record.work_item)
    ]);
    if (tracked.length === 0) {
      return;
    }
    try {
      const refreshed = await host.source.refreshItems(tracked);
      for (const item of tracked) {
        const key = workItemKey(item);
        const current = refreshed.get(workSourceIdentity(item));
        const running = host.running.get(key);
        if (!current) {
          if (running) {
            host.cancelRecoveredSession(running, item, "work_item_missing_from_source");
          } else {
            host.retrying.delete(key);
            host.claimed.delete(key);
          }
          continue;
        }
        if (!isActiveItem(current, config)) {
          if (running) {
            host.cancelRecoveredSession(
              running,
              current,
              isTerminalWorkSourceItem(current, { active: config.work_source.active_states, terminal: config.work_source.terminal_states })
                ? "work_item_terminal"
                : "work_item_state_inactive"
            );
          } else {
            host.retrying.delete(key);
            host.claimed.delete(key);
          }
          continue;
        }
        const refreshedKey = workItemKey(current);
        if (running) {
          running.work_item = current;
        }
        const retry = host.retrying.get(key);
        if (retry) {
          host.retrying.delete(key);
          host.retrying.set(refreshedKey, {
            ...retry,
            key: refreshedKey,
            work_item: current
          });
        }
      }
    } catch (error) {
      host.input.runtime.events.emitEvent({
        type: "log",
        level: "warn",
        message: `Symphony work source refresh failed: ${error instanceof Error ? error.message : String(error)}`
      });
    }
  }

  export function cancelRecoveredSessionImpl(host: SymphonySchedulerHost, record: RunningRecord, item: WorkItem, reason: string): void {
    const liveStopRequested = host.input.runtime.interruptWorkSession(record.session_id, reason);
    host.input.runtime.sessionStore.setStatus(record.session_id, "cancelled");
    host.running.delete(record.key);
    host.retrying.delete(record.key);
    host.claimed.delete(record.key);
    host.input.runtime.symphonyClaimStore.mark({
      work_item_key: record.key,
      workflow_path: record.workflow_path,
      status: "cancelled",
      session_id: record.session_id,
      owner_id: host.ownerId,
      allow_owner_takeover: true,
      expires_at: new Date().toISOString(),
      metadata: { reason, work_item: item }
    });
    host.input.runtime.runAttemptStore.upsert({
      session_id: record.session_id,
      task_id: "symphony.reconcile",
      runner_id: "symphony.scheduler",
      kind: "swarm_task",
      status: "cancelled",
      attempt: 0,
      attempt_id: `attempt_${sanitizeAttemptId(record.session_id)}_symphony.reconcile_0`,
      title: `Reconcile ${workItemLabel(item)}`,
      terminal_reason: reason,
      workspace_path: record.workspace_path,
      metadata: {
        work_item_key: record.key,
        work_item: item,
        reason,
        live_stop_requested: liveStopRequested
      }
    });
    const row = host.input.runtime.sessionStore.get(record.session_id);
    if (row) {
      const entry = host.input.runtime.blackboardStore.write({
        swarm_id: row.swarm_id,
        session_id: row.session_id,
        task_id: "symphony.reconcile",
        key: "symphony.reconcile.cancelled",
        type: "decision",
        value: {
          work_item: item,
          reason,
          live_stop_requested: liveStopRequested
        },
        created_by: { agent_id: "symphony", role: "scheduler" },
        tags: ["symphony", "reconcile", "cancelled", "work-kernel"]
      });
      host.input.runtime.events.emitEvent({ type: "blackboard", entry });
      host.input.runtime.events.emitEvent({
        type: "session",
        session_id: row.session_id,
        status: "cancelled",
        objective: row.objective
      });
    }
  }

  export function reconcileFinishedSessionsImpl(host: SymphonySchedulerHost): void {
    for (const [key, record] of host.running) {
      const row = host.input.runtime.sessionStore.get(record.session_id);
      if (!row || row.status === "completed" || row.status === "failed" || row.status === "cancelled") {
        host.running.delete(key);
        host.claimed.delete(key);
        host.input.runtime.symphonyClaimStore.mark({
          work_item_key: key,
          workflow_path: record.workflow_path,
          status: row?.status === "completed" ? "completed" : row?.status === "cancelled" ? "cancelled" : "failed",
          session_id: record.session_id,
          owner_id: host.ownerId,
          allow_owner_takeover: true,
          metadata: { reconciled_session_status: row?.status ?? "missing_session" }
        });
        continue;
      }
      record.status = row.status;
    }
  }
