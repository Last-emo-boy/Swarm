import type { SymphonySchedulerHost } from "./types.js";
import type { AgentCard, SwarmEnvelope, SwarmTask, WorkItem } from "@swarm/protocol";
import { createEnvelope } from "@swarm/protocol";
import { workItemSourceAdapterMetadata } from "@swarm/runtime";
import { renderWorkflowPrompt, type WorkflowDefinition, type WorkflowRuntimeConfig } from "../workflow.js";
import { workSourceIdentity } from "../work-source.js";
import { createSymphonyWorkSession, workItemToTemplateIssue } from "../kernel.js";
import { workItemKey, workItemLabel } from "../work-item.js";
import { prepareWorkItemWorkspace } from "../workspace.js";
import { isFatalHookResult, runSymphonyHook } from "../hooks.js";
import { type RetryRecord, SYMPHONY_SCHEDULER_AGENT_ID, SYMPHONY_SCHEDULER_CARD, SymphonyDispatchError, type SymphonyDispatchRecord, type SymphonyTickResult } from "./types.js";
import { firstLine, priorityForItem, sanitizeAttemptId } from "./helpers.js";

  export async function dispatchItemImpl(host: SymphonySchedulerHost, item: WorkItem, config: WorkflowRuntimeConfig, workflow: WorkflowDefinition, retryAttempt: number): Promise<SymphonyDispatchRecord> {
    const issue = workItemToTemplateIssue(item);
    const prompt = renderWorkflowPrompt({
      workflow,
      issue,
      attempt: retryAttempt > 0 ? retryAttempt : null
    });
    const session = createSymphonyWorkSession({
      item,
      maxAgents: config.agent.max_concurrent_agents,
      timeoutMs: host.input.runtime.settings.runtime.taskTimeoutMs,
      status: "running"
    });
    const prepared = prepareWorkItemWorkspace({
      item,
      session_id: session.session_id,
      workspace_root: config.workspace.root,
      create: host.input.createWorkspace ?? true
    });
    const lease = host.input.runtime.workspaceLeaseStore.create(prepared.lease);
    session.workspace_lease_id = lease.lease_id;
    host.input.runtime.sessionStore.createIfMissing(session);
    host.input.runtime.sessionStore.updateMetadata(session.session_id, {
      source: item,
      workspace_lease_id: lease.lease_id
    });

    if (prepared.created_now) {
      const hook = await runSymphonyHook("after_create", {
        runtime: host.input.runtime,
        session,
        work_item: item,
        workspace_path: prepared.workspace_path,
        workspace_created_now: prepared.created_now,
        config
      });
      if (isFatalHookResult("after_create", hook)) {
        host.input.runtime.sessionStore.setStatus(session.session_id, "failed");
        host.input.runtime.events.emitEvent({
          type: "session",
          session_id: session.session_id,
          status: "failed",
          objective: session.objective
        });
        throw new SymphonyDispatchError(hook.reason ?? "Symphony after_create hook failed.", {
          session_id: session.session_id,
          swarm_id: session.swarm_id,
          workspace_path: prepared.workspace_path
        });
      }
    }

    const symphonyTask: SwarmTask = {
      task_id: "symphony.dispatch",
      title: `Dispatch ${workItemLabel(item)}`,
      description: "Symphony scheduler created a Work Kernel session for a local work item.",
      objective: prompt,
      type: "planning",
      status: "assigned",
      required_capabilities: ["code.implement", "code.review"],
      inputs: {
        work_item: item,
        workflow_path: workflow.path,
        workspace_path: prepared.workspace_path
      },
      expected_output: { format: "markdown" },
      dependencies: [],
      assigned_to: { agent_id: SYMPHONY_SCHEDULER_AGENT_ID, role: "scheduler" }
    };

    const task = host.input.runtime.taskStateStore.upsert({
      session_id: session.session_id,
      swarm_id: session.swarm_id,
      task: symphonyTask,
      status: "assigned",
      attempt: retryAttempt,
      assigned_to: { agent_id: SYMPHONY_SCHEDULER_AGENT_ID, role: "scheduler" }
    });

    const attempt = host.input.runtime.runAttemptStore.upsert({
      session_id: session.session_id,
      task_id: task.task_id,
      runner_id: "symphony.scheduler",
      kind: "swarm_task",
      status: "completed",
      attempt: retryAttempt,
      title: task.title,
      terminal_reason: "Dispatched to Work Kernel.",
      workspace_path: prepared.workspace_path,
      metadata: {
        work_item_key: workItemKey(item),
        workflow_path: workflow.path,
        workspace_created_now: prepared.created_now,
        prompt_preview: firstLine(prompt)
      }
    });

    const workKey = workItemKey(item);
    const claimKey = `symphony:${workKey}`;
    const sourceIdentity = workSourceIdentity(item);
    const sourceAdapter = {
      schema_version: "swarm.source_adapter.event.v1",
      source: "symphony",
      source_id: sourceIdentity,
      trust_level: "local",
      dedupe_key: `${workflow.path}:${workKey}:${retryAttempt}`,
      route: "symphony.intake",
      metadata: workItemSourceAdapterMetadata(item)
    };
    const taskCreateEnvelope = createEnvelope({
      swarm_id: session.swarm_id,
      session_id: session.session_id,
      task_id: task.task_id,
      attempt: retryAttempt,
      from: { agent_id: SYMPHONY_SCHEDULER_AGENT_ID, role: "scheduler" },
      to: { agent_id: "router", role: "router" },
      type: "task.create",
      intent: "symphony.task.create",
      idempotency_key: `${session.swarm_id}:${task.task_id}:symphony.task.create:${retryAttempt}`,
      payload: {
        source_adapter: sourceAdapter,
        task: symphonyTask,
        source: "symphony",
        source_id: sourceIdentity,
        trust_level: sourceAdapter.trust_level,
        dedupe_key: sourceAdapter.dedupe_key,
        source_identity: sourceIdentity,
        work_item_key: workKey,
        claim_key: claimKey,
        workflow_path: workflow.path,
        owner_id: SYMPHONY_SCHEDULER_AGENT_ID
      },
      trace: {
        trace_id: session.session_id,
        span_id: `span_symphony_task_create_${sanitizeAttemptId(task.task_id)}_${retryAttempt}`
      }
    });
    await host.dispatchProtocolEnvelope(taskCreateEnvelope);

    const envelope = createEnvelope({
      swarm_id: session.swarm_id,
      session_id: session.session_id,
      task_id: task.task_id,
      attempt: retryAttempt,
      from: { agent_id: "main_swarm", role: "controller" },
      to: { agent_id: SYMPHONY_SCHEDULER_AGENT_ID, role: "scheduler" },
      type: "task.assign",
      intent: "symphony.dispatch",
      priority: priorityForItem(item),
      idempotency_key: `${session.swarm_id}:${task.task_id}:symphony.dispatch:${retryAttempt}`,
      payload: {
        source_adapter: sourceAdapter,
        source: "symphony",
        source_id: sourceIdentity,
        trust_level: sourceAdapter.trust_level,
        dedupe_key: sourceAdapter.dedupe_key,
        source_identity: sourceIdentity,
        work_item_key: workKey,
        claim_key: claimKey,
        owner_id: SYMPHONY_SCHEDULER_AGENT_ID,
        work_item: item,
        workflow_path: workflow.path,
        workspace_path: prepared.workspace_path,
        prompt,
        runner: "pending",
        task: symphonyTask,
        protocol: "symphony_source_adapter"
      },
      routing: {
        mode: "direct",
        require_ack: true
      },
      trace: {
        trace_id: session.session_id,
        span_id: `span_symphony_dispatch_${sanitizeAttemptId(task.task_id)}_${retryAttempt}`,
        parent_span_id: taskCreateEnvelope.trace?.span_id
      }
    });
    await host.dispatchProtocolEnvelope(envelope);

    const blackboardEntry = host.input.runtime.blackboardStore.write({
      swarm_id: session.swarm_id,
      session_id: session.session_id,
      task_id: task.task_id,
      key: "symphony.dispatch",
      type: "decision",
      value: {
        workflow_path: workflow.path,
        source: "symphony",
        source_identity: sourceIdentity,
        work_item_key: workKey,
        claim_key: claimKey,
        owner_id: SYMPHONY_SCHEDULER_AGENT_ID,
        status: "running",
        work_item: item,
        workspace_path: prepared.workspace_path,
        workspace_created_now: prepared.created_now,
        prompt,
        attempt: retryAttempt,
        task_create_envelope_id: taskCreateEnvelope.id,
        assignment_envelope_id: envelope.id
      },
      created_by: { agent_id: SYMPHONY_SCHEDULER_AGENT_ID, role: "scheduler" },
      tags: ["symphony", "dispatch", "workflow", "work-kernel", "claim"],
      metadata: {
        kind: "decision",
        source_envelope_id: envelope.id,
        source_envelope_ids: [taskCreateEnvelope.id, envelope.id],
        claim_key: claimKey,
        owner_agent_id: SYMPHONY_SCHEDULER_AGENT_ID,
        source_agent_id: SYMPHONY_SCHEDULER_AGENT_ID
      }
    });

    host.input.runtime.events.emitEvent({ type: "blackboard", entry: blackboardEntry });
    host.input.runtime.events.emitEvent({
      type: "session",
      session_id: session.session_id,
      status: "running",
      objective: session.objective
    });

    return {
      status: "dispatched",
      work_item: item,
      session,
      workspace_path: prepared.workspace_path,
      prompt,
      blackboard_entry: blackboardEntry,
      attempt,
      task_create_envelope: taskCreateEnvelope,
      assignment_envelope: envelope,
      snapshot: host.input.runtime.getWorkSnapshot(session.session_id)
    };
  }

  export function syncParticipantImpl(host: SymphonySchedulerHost, status: AgentCard["status"], metadata: Record<string, unknown>): void {
    host.input.runtime.registry?.register({
      ...SYMPHONY_SCHEDULER_CARD,
      status,
      load: {
        ...SYMPHONY_SCHEDULER_CARD.load,
        running_tasks: status === "busy" ? 1 : 0
      },
      metadata: {
        ...(SYMPHONY_SCHEDULER_CARD.metadata ?? {}),
        ...metadata
      }
    });
    host.input.runtime.agentActorStore?.registerSystemActor({
      actor_id: SYMPHONY_SCHEDULER_AGENT_ID,
      kind: "symphony",
      name: "Symphony Scheduler",
      role: "scheduler",
      capabilities: SYMPHONY_SCHEDULER_CARD.capabilities,
      status,
      metadata
    });
    host.input.runtime.agentActorStore?.heartbeat(SYMPHONY_SCHEDULER_AGENT_ID, {
      status,
      metadata
    });
  }

  export async function dispatchProtocolEnvelopeImpl(host: SymphonySchedulerHost, envelope: SwarmEnvelope): Promise<void> {
    if (host.input.runtime.router) {
      try {
        await host.input.runtime.router.dispatch(envelope);
        return;
      } catch (error) {
        host.input.runtime.events.emitEvent({
          type: "log",
          level: "warn",
          message: `Symphony protocol dispatch failed for ${envelope.type}: ${error instanceof Error ? error.message : String(error)}`
        });
      }
    }
    host.input.runtime.traceStore.append(envelope);
    host.input.runtime.events.emitEvent({ type: "envelope", envelope });
  }

  export function scheduleRetryImpl(host: SymphonySchedulerHost, item: WorkItem, previous: RetryRecord | undefined, config: WorkflowRuntimeConfig, error: unknown, context: { session_id?: string; swarm_id?: string; workspace_path?: string } = {}): RetryRecord {
    const key = workItemKey(item);
    const attempt = (previous?.attempt ?? 0) + 1;
    const backoff = Math.min(config.agent.max_retry_backoff_ms, 1_000 * (2 ** Math.max(0, attempt - 1)));
    const dueAtMs = Date.now() + backoff;
    const errorMessage = error instanceof Error ? error.message : String(error);
    const retry: RetryRecord = {
      key,
      work_item: item,
      attempt,
      due_at_ms: dueAtMs,
      error: errorMessage
    };
    host.retrying.set(key, retry);
    host.claimed.delete(key);
    host.running.delete(key);
    if (context.session_id) {
      host.input.runtime.runAttemptStore.upsert({
        session_id: context.session_id,
        task_id: "symphony.retry",
        runner_id: "symphony.scheduler",
        kind: "swarm_task",
        status: "started",
        attempt,
        attempt_id: `attempt_${sanitizeAttemptId(context.session_id)}_symphony.retry_${attempt}`,
        title: `Retry ${workItemLabel(item)}`,
        terminal_reason: errorMessage,
        workspace_path: context.workspace_path,
        error_code: "SYMPHONY_RETRY_SCHEDULED",
        recovery_suggestion: "retry_same_agent",
        metadata: {
          work_item_key: key,
          due_at: new Date(dueAtMs).toISOString(),
          error: errorMessage
        }
      });
      const entry = host.input.runtime.blackboardStore.write({
        swarm_id: context.swarm_id ?? `swarm_${context.session_id}`,
        session_id: context.session_id,
        task_id: "symphony.retry",
        key: "symphony.retry.scheduled",
        type: "decision",
        value: {
          work_item: item,
          work_item_key: key,
          attempt,
          due_at: new Date(dueAtMs).toISOString(),
          error: errorMessage
        },
        created_by: { agent_id: "symphony", role: "scheduler" },
        tags: ["symphony", "retry", "scheduler", "work-kernel"]
      });
      host.input.runtime.events.emitEvent({ type: "blackboard", entry });
    }
    return retry;
  }

  export async function runDispatchedWorkImpl(host: SymphonySchedulerHost, dispatched: SymphonyDispatchRecord[], config: WorkflowRuntimeConfig): Promise<NonNullable<SymphonyTickResult["runs"]>> {
    const { runDispatchedSymphonyWork } = await import("../runner.js");
    const executable: SymphonyDispatchRecord[] = [];
    const skippedByHook: Awaited<ReturnType<typeof runDispatchedSymphonyWork>> = [];
    for (const dispatch of dispatched) {
      if (!dispatch.session) {
        skippedByHook.push({ dispatch, status: "skipped", error: "dispatch_missing_session" });
        continue;
      }
      const hook = await runSymphonyHook("before_run", {
        runtime: host.input.runtime,
        session: dispatch.session,
        work_item: dispatch.work_item,
        workspace_path: dispatch.workspace_path ?? "",
        config
      });
      if (isFatalHookResult("before_run", hook)) {
        host.input.runtime.sessionStore.setStatus(dispatch.session.session_id, "failed");
        host.input.runtime.events.emitEvent({
          type: "session",
          session_id: dispatch.session.session_id,
          status: "failed",
          objective: dispatch.session.objective
        });
        skippedByHook.push({
          dispatch,
          status: "failed",
          error: hook.reason ?? "Symphony before_run hook failed."
        });
        continue;
      }
      executable.push(dispatch);
    }

    const runRecords = await runDispatchedSymphonyWork({
      runtime: host.input.runtime,
      dispatches: executable,
      maxTurns: host.input.maxRunnerTurns,
      maxToolCalls: host.input.maxRunnerToolCalls,
      runner: host.input.runner
    });
    const records = [...skippedByHook, ...runRecords];
    for (const record of records) {
      const key = workItemKey(record.dispatch.work_item);
      if (record.dispatch.session) {
        await runSymphonyHook("after_run", {
          runtime: host.input.runtime,
          session: record.dispatch.session,
          work_item: record.dispatch.work_item,
          workspace_path: record.dispatch.workspace_path ?? "",
          config,
          result: {
            status: record.status,
            error: record.error,
            summary: record.result?.outcome?.final_summary
          }
        });
      }
      if (record.status === "completed" || record.status === "failed" || record.status === "skipped" || record.status === "cancelled") {
        host.running.delete(key);
        host.claimed.delete(key);
        host.input.runtime.symphonyClaimStore.mark({
          work_item_key: key,
          workflow_path: host.workflowPathForDispatch(record.dispatch),
          status: record.status === "completed" ? "completed" : record.status === "cancelled" ? "cancelled" : record.status === "failed" ? "failed" : "released",
          session_id: record.dispatch.session?.session_id,
          owner_id: host.ownerId,
          allow_owner_takeover: true,
          metadata: {
            runner_status: record.status,
            runner_error: record.error
          }
        });
      }
      if (record.status === "completed") {
        host.completed.add(key);
      }
      if (record.status === "failed") {
        host.scheduleRetry(record.dispatch.work_item, undefined, config, record.error ?? "runner_failed", {
          session_id: record.dispatch.session?.session_id,
          swarm_id: record.dispatch.session?.swarm_id,
          workspace_path: record.dispatch.workspace_path
        });
      }
    }
    return records.map((record) => ({
      session_id: record.dispatch.session?.session_id,
      status: record.status,
      error: record.error
    }));
  }
