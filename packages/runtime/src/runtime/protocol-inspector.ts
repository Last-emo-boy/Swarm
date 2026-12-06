import type { RuntimeHost } from "./types.js";
import type { BlackboardEntry, ReviewResult, SwarmEnvelope, TaskContractRecord, WorkItem, WorkSnapshot } from "@swarm/protocol";
import { AuditStore } from "@swarm/storage";
import { TaskGraphStore } from "@swarm/storage";
import { UsageStore } from "@swarm/storage";
import { RunAttemptStore } from "@swarm/storage";
import { auditLegacyDirectPaths } from "../legacy-direct-path-audit.js";
import type { PlannedSession } from "../orchestrator.js";
import type { ApprovalRecord } from "@swarm/storage";
import { buildTaskContractSnapshot, buildWorkContractSnapshot } from "../work-contracts.js";
import { buildResumeHealth, formatResumeHandoffContract, formatResumeHealth, formatResumeWorkContracts, formatResumeWorkerContract } from "../resume-report.js";
import { isRecord, uniqueStrings } from "../common-utilities.js";
import { isLiveControlDirectiveEntry, formatLiveControlDirective } from "../blackboard-live-control.js";
import { actorBelongsToReplaySession, formatReplayProtocolActor, formatReplayProtocolMailboxMessage } from "./types.js";

  export function sessionFamilyRootSessionIdImpl(host: RuntimeHost, sessionId: string): string {
    let current = sessionId.trim();
    if (!current) {
      return sessionId;
    }
    const seen = new Set<string>();
    while (current && !seen.has(current)) {
      seen.add(current);
      const parent = host.sessionStore.get(current)?.parent_session_id?.trim();
      if (!parent) {
        return current;
      }
      current = parent;
    }
    return current || sessionId;
  }

  export function listSessionFamilySessionIdsImpl(host: RuntimeHost, sessionId: string, limit = 500): string[] {
    const normalized = sessionId.trim();
    if (!normalized) {
      return [];
    }
    const root = host.sessionFamilyRootSessionId(normalized);
    const seen = new Set<string>();
    const queue = [root];
    const resolvedLimit = Math.max(1, limit);
    while (queue.length > 0 && seen.size < resolvedLimit) {
      const current = queue.shift();
      if (!current || seen.has(current)) {
        continue;
      }
      seen.add(current);
      for (const child of host.sessionStore.listByParentSession(current, Math.max(resolvedLimit * 2, resolvedLimit))) {
        if (!seen.has(child.session_id)) {
          queue.push(child.session_id);
        }
      }
    }
    return [...seen];
  }

  export function listApprovalsForSessionFamilyImpl(host: RuntimeHost, sessionId: string, limit = 100): ApprovalRecord[] {
    const sessionIds = host.listSessionFamilySessionIds(sessionId, Math.max(limit * 4, limit));
    const rows = sessionIds
      .flatMap((id) => host.approvalStore.list(id, Math.max(limit * 2, limit)))
      .sort((left, right) => right.updated_at.localeCompare(left.updated_at) || right.approval_id.localeCompare(left.approval_id));
    const deduped: ApprovalRecord[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      if (seen.has(row.approval_id)) {
        continue;
      }
      seen.add(row.approval_id);
      deduped.push(row);
      if (deduped.length >= limit) {
        break;
      }
    }
    return deduped;
  }

  export function getTaskDetailImpl(host: RuntimeHost, sessionId: string, taskId: string): {
    task?: ReturnType<TaskGraphStore["get"]>["tasks"][number];
    task_contract?: TaskContractRecord;
    attempts: ReturnType<RunAttemptStore["listByTask"]>;
    blackboard: BlackboardEntry[];
    trace: SwarmEnvelope[];
    audit: ReturnType<AuditStore["list"]>;
    usage: ReturnType<UsageStore["list"]>;
  } {
    return {
      task: host.taskGraphStore.get(sessionId).tasks.find((task) => task.task_id === taskId),
      task_contract: host.getTaskContract(sessionId, taskId),
      attempts: host.runAttemptStore.listByTask(sessionId, taskId),
      blackboard: host.blackboardStore.query(sessionId, { taskId }),
      trace: host.traceStore.list(sessionId).filter((envelope) => envelope.task_id === taskId),
      audit: host.auditStore.list(sessionId, 200).filter((record) => record.task_id === taskId),
      usage: host.usageStore.list(sessionId, 200).filter((record) => record.task_id === taskId)
    };
  }

  export function getWorkSnapshotImpl(host: RuntimeHost, sessionId: string): WorkSnapshot {
    const row = host.sessionStore.get(sessionId);
    if (!row) {
      throw new Error(`Unknown session: ${sessionId}`);
    }
    const graph = host.getTaskGraph(sessionId);
    const blackboard = host.blackboardStore.list(sessionId);
    const attempts = host.runAttemptStore.list(sessionId);
    const workspace = row.workspace_lease_id
      ? host.workspaceLeaseStore.get(row.workspace_lease_id)
      : host.workspaceLeaseStore.getBySession(sessionId);
    const workers = host.workerStateStore.listByParent(sessionId);
    const handoffs = host.handoffStore.listByParent(sessionId);
    const finalOutcome = row.final_outcome_json
      ? JSON.parse(row.final_outcome_json) as WorkSnapshot["final_outcome"]
      : undefined;
    const reviewEntry = [...blackboard].reverse().find((entry) => entry.type === "critique" && (entry.tags ?? []).includes("review"));
    const verificationEntry = [...blackboard].reverse().find((entry) => entry.type === "evidence" && (entry.tags ?? []).includes("verify"));
    const contextEntries = host.sessionContextStore.list(sessionId, 10_000);
    const compactions = host.sessionContextStore.listCompactions(sessionId, 100);
    const latestCompaction = compactions[0];
    const lastContextEntry = contextEntries.at(-1);
    const changedFiles = finalOutcome?.changed_files ?? uniqueStrings(
      blackboard
        .filter((entry) => (entry.tags ?? []).includes("workspace-change"))
        .map((entry) => isRecord(entry.value) && typeof entry.value.path === "string" ? entry.value.path : undefined)
    );
    const checks = finalOutcome?.tests_run ?? uniqueStrings([
      ...attempts
        .filter((attempt) => attempt.kind === "verification" || attempt.kind === "tool_call")
        .map((attempt) => typeof attempt.metadata.summary === "string" ? attempt.metadata.summary : undefined),
      ...blackboard
        .filter((entry) => (entry.tags ?? []).some((tag) => ["verify", "code.test", "code.lint", "git.diff"].includes(tag)))
        .map((entry) => isRecord(entry.value) && typeof entry.value.summary === "string" ? entry.value.summary : undefined)
    ]);
    const counts: Record<string, number> = {};
    for (const entry of blackboard) {
      counts[entry.type] = (counts[entry.type] ?? 0) + 1;
    }
    return {
      session: {
        session_id: row.session_id,
        swarm_id: row.swarm_id,
        objective: row.objective,
        status: row.status,
        source: row.source_json ? JSON.parse(row.source_json) as WorkItem : undefined,
        parent_session_id: row.parent_session_id ?? undefined,
        workspace_lease_id: row.workspace_lease_id ?? workspace?.lease_id,
        created_at: row.created_at,
        updated_at: row.updated_at
      },
      workspace,
      attempts,
      workers,
      graph,
      blackboard_counts: counts,
      changed_files: changedFiles,
      checks,
      review: reviewEntry?.value as ReviewResult | undefined,
      verification: verificationEntry?.value,
      usage_summary: host.usageStore.summarize(sessionId),
      task_contracts: buildTaskContractSnapshot(graph.tasks),
      work_contracts: buildWorkContractSnapshot({ workers, handoffs }),
      context_summary: {
        entries: contextEntries.length,
        compactions: compactions.length,
        health: contextEntries.length === 0 ? "empty" : compactions.length > 0 ? "compacted" : "active",
        last_learned: lastContextEntry
          ? {
              entry_id: lastContextEntry.entry_id,
              kind: lastContextEntry.kind,
              role: lastContextEntry.role,
              created_at: lastContextEntry.created_at
            }
          : undefined,
        last_compacted_at: latestCompaction?.created_at,
        latest_compaction: latestCompaction
          ? {
              compaction_id: latestCompaction.compaction_id,
              pre_tokens: latestCompaction.pre_tokens,
              post_tokens: latestCompaction.post_tokens,
              strategy: latestCompaction.strategy,
              created_at: latestCompaction.created_at
            }
          : undefined
      },
      final_outcome: finalOutcome
    };
  }

  export function liveControlDirectivesImpl(host: RuntimeHost, sessionId: string, limit = 8): string[] {
    const entries = host.blackboardStore.list(sessionId)
      .filter(isLiveControlDirectiveEntry)
      .slice(-limit);
    return entries.length ? entries.map(formatLiveControlDirective) : ["(none)"];
  }

  export function replayProtocolSectionImpl(host: RuntimeHost, sessionId: string): string[] {
    const actors = host.agentActorStore
      .list()
      .filter((actor) => actorBelongsToReplaySession(host.agentActorStore, actor, sessionId));
    const recentMessages = actors.flatMap((actor) => [
      ...host.agentActorStore.listMailboxMessages(actor.actor_id, "inbox", { limit: 10 }),
      ...host.agentActorStore.listMailboxMessages(actor.actor_id, "outbox", { limit: 10 })
    ])
      .filter((message) => message.session_id === sessionId)
      .sort((left, right) => left.queued_at.localeCompare(right.queued_at))
      .slice(-20);
    const audit = auditLegacyDirectPaths();
    return [
      `Swarm Protocol Actors: ${actors.length}`,
      ...(actors.length ? actors.map((actor) => formatReplayProtocolActor(actor, host.agentActorStore.mailbox(actor.actor_id))) : ["(none)"]),
      "",
      `Swarm Protocol Mailbox Messages: ${recentMessages.length}`,
      ...(recentMessages.length ? recentMessages.map(formatReplayProtocolMailboxMessage) : ["(none)"]),
      "",
      `Swarm Protocol Legacy Audit: ${audit.status} exceptions=${audit.summary.exceptions} adapters=${audit.summary.adapters} warnings=${audit.summary.warnings}`,
      ...(audit.exceptions.length ? audit.exceptions.map((entry) => `${entry.id} [${entry.status}] ${entry.area} -> ${entry.migration_task}`) : ["(none)"])
    ];
  }

  export function replaySessionImpl(host: RuntimeHost, sessionId: string): string {
    const snapshot = host.getWorkSnapshot(sessionId);
    const approvals = host.listApprovalsForSessionFamily(sessionId, 100);
    const audit = host.auditStore.list(sessionId, 100);
    const trace = host.traceStore.list(sessionId);
    const resumeHealth = buildResumeHealth(snapshot.attempts);
    const workerContracts = [...snapshot.work_contracts.active_workers, ...snapshot.work_contracts.resumable_workers];
    const handoffContracts = snapshot.work_contracts.active_handoffs;
    const liveControlDirectives = host.liveControlDirectives(sessionId);
    return [
      `Source: ${snapshot.session.source?.source ?? "user"}${snapshot.session.source?.human_id ? ` ${snapshot.session.source.human_id}` : ""}`,
      `${snapshot.session.session_id} [${snapshot.session.status}]`,
      snapshot.session.objective,
      "",
      "Resume Health",
      ...formatResumeHealth(resumeHealth),
      "",
      "Resume Work Contracts",
      ...formatResumeWorkContracts(snapshot.work_contracts),
      "",
      "Live Control Directives",
      ...liveControlDirectives,
      "",
      ...host.replayProtocolSection(sessionId),
      "",
      "Workspace",
      snapshot.workspace ? `${snapshot.workspace.workspace_path} boundary=${snapshot.workspace.write_boundary}` : "(none)",
      "",
      `Attempts: ${snapshot.attempts.length}`,
      ...snapshot.attempts.map((attempt) => `${attempt.started_at} ${attempt.kind} ${attempt.task_id ?? attempt.runner_id ?? "-"} [${attempt.status}] #${attempt.attempt} ${attempt.title ?? ""}${attempt.terminal_reason ? ` - ${attempt.terminal_reason}` : ""}`),
      "",
      `Tasks: ${snapshot.graph.tasks.length}`,
      ...snapshot.graph.tasks.map((task) => `${task.task_id} [${task.status}] #${task.attempt} ${task.title}`),
      "",
      `Workers: ${workerContracts.length}`,
      ...(workerContracts.length ? workerContracts.map(formatResumeWorkerContract) : ["(none)"]),
      "",
      `Handoffs: ${handoffContracts.length}`,
      ...(handoffContracts.length ? handoffContracts.map(formatResumeHandoffContract) : ["(none)"]),
      "",
      `Changes: ${snapshot.changed_files.length}`,
      ...(snapshot.changed_files.length ? snapshot.changed_files : ["(none)"]),
      "",
      `Verification: ${snapshot.checks.length}`,
      ...(snapshot.checks.length ? snapshot.checks : ["(none)"]),
      "",
      `Review: ${snapshot.review ? `${snapshot.review.verdict} ${snapshot.review.score} - ${snapshot.review.summary}` : "(none)"}`,
      "",
      `Approvals: ${approvals.length}`,
      ...approvals.slice(0, 20).map((approval) => `${approval.approval_id} [${approval.status}/${approval.risk_class}] ${approval.summary}`),
      "",
      `Audit: ${audit.length}`,
      ...audit.slice(0, 30).map((record) => `${record.created_at} ${record.decision} ${record.action} ${record.task_id ?? ""}`),
      "",
      `Trace envelopes: ${trace.length}`,
      ...trace.slice(-30).map((env) => `${env.created_at} ${env.type} ${env.task_id ?? ""} ${env.intent}`),
      "",
      "Context memory",
      snapshot.context_summary
        ? `entries=${snapshot.context_summary.entries} compactions=${snapshot.context_summary.compactions}${snapshot.context_summary.latest_compaction ? ` latest=${snapshot.context_summary.latest_compaction.compaction_id} ${snapshot.context_summary.latest_compaction.pre_tokens}->${snapshot.context_summary.latest_compaction.post_tokens}` : ""}`
        : "(none)",
      "",
      `Usage: ${JSON.stringify(snapshot.usage_summary)}`,
      "",
      `Final: ${snapshot.final_outcome?.final_summary ?? "(none)"}`
    ].join("\n");
  }

  export async function forkSessionImpl(host: RuntimeHost, sessionId: string, message?: string): Promise<PlannedSession> {
    const row = host.sessionStore.get(sessionId);
    if (!row) {
      throw new Error(`Unknown session: ${sessionId}`);
    }
    const objective = [
      `Fork of ${sessionId}: ${row.objective}`,
      message ? `New instruction: ${message}` : undefined,
      "",
      "Use the previous session as context, but create a fresh plan and do not assume previous side effects should be repeated."
    ].filter(Boolean).join("\n");
    const planned = await host.createPlan(objective);
    host.writeBlackboardEvidence(planned.session.session_id, {
      key: `fork.source.${sessionId}`,
      type: "decision",
      value: {
        source_session_id: sessionId,
        source_status: row.status,
        message,
        source_final_output: row.final_output?.slice(0, 4000)
      },
      tags: ["fork", sessionId],
      created_by: { agent_id: "main_swarm", role: "controller" }
    });
    return planned;
  }
