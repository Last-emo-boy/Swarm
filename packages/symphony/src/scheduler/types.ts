import type { SwarmRuntime } from "@swarm/runtime";
import type { WorkflowDefinition, WorkflowRuntimeConfig } from "../workflow.js";
import type { LocalWorkRecord, WorkSource } from "../work-source.js";
import type { SymphonyRunner } from "../runner.js";
import type { AgentCard, BlackboardEntry, RunAttempt, SwarmEnvelope, SwarmSession, WorkItem, WorkSnapshot } from "@swarm/protocol";
import type { WorkflowLoadResult } from "../workflow.js";
import type { SymphonyPreflightIssue } from "../preflight.js";

export type SymphonyDispatchStatus = "dispatched" | "skipped" | "failed";

export type SymphonyDispatchRecord = {
  status: SymphonyDispatchStatus;
  reason?: string;
  work_item: WorkItem;
  session?: SwarmSession;
  workspace_path?: string;
  prompt?: string;
  blackboard_entry?: BlackboardEntry;
  attempt?: RunAttempt;
  task_create_envelope?: SwarmEnvelope;
  assignment_envelope?: SwarmEnvelope;
  snapshot?: WorkSnapshot;
  error?: string;
};

export type SymphonyTickResult = {
  workflow: WorkflowLoadResult;
  candidates: WorkItem[];
  dispatched: SymphonyDispatchRecord[];
  skipped: SymphonyDispatchRecord[];
  failed: SymphonyDispatchRecord[];
  preflight?: {
    ok: boolean;
    issues: SymphonyPreflightIssue[];
  };
  runs?: Array<{
    session_id?: string;
    status: "completed" | "failed" | "skipped" | "cancelled";
    error?: string;
  }>;
  snapshot: SymphonySchedulerSnapshot;
};

export type SymphonySchedulerSnapshot = {
  claimed: string[];
  completed: string[];
  running: Array<{
    key: string;
    session_id: string;
    work_item: WorkItem;
    workspace_path: string;
    started_at: string;
    status: SwarmSession["status"];
  }>;
  retrying: Array<{
    key: string;
    work_item: WorkItem;
    attempt: number;
    due_at: string;
    error?: string;
  }>;
  capacity: {
    max_concurrent: number;
    running: number;
    available: number;
  };
};

export type RunningRecord = {
  key: string;
  session_id: string;
  work_item: WorkItem;
  workspace_path: string;
  workflow_path: string;
  started_at: string;
  status: SwarmSession["status"];
};

export type RetryRecord = {
  key: string;
  work_item: WorkItem;
  attempt: number;
  due_at_ms: number;
  error?: string;
};

export const SYMPHONY_SCHEDULER_AGENT_ID = "symphony.scheduler";

export const SYMPHONY_SCHEDULER_CARD: AgentCard = {
  agent_id: SYMPHONY_SCHEDULER_AGENT_ID,
  name: "Symphony Scheduler",
  role: "scheduler",
  capabilities: ["work_item.intake", "task.schedule", "claim.manage"],
  status: "idle",
  load: { running_tasks: 0, max_tasks: 1 },
  reliability: { success_rate: 1, avg_latency_ms: 0 },
  metadata: { kind: "symphony" }
};

export type RecoveredRetry =
  | (RetryRecord & { state: "pending" | "due" })
  | { state: "missing" };

export class SymphonyDispatchError extends Error {
  constructor(
    message: string,
    readonly context: { session_id?: string; swarm_id?: string; workspace_path?: string }
  ) {
    super(message);
  }
}

export interface SymphonySchedulerHost {
  readonly ownerId: any;
  readonly claimed: Set<string>;
  readonly running: Map<string, RunningRecord>;
  readonly retrying: Map<string, RetryRecord>;
  readonly completed: Set<string>;
  tickChain: Promise<unknown>;
  readonly source: WorkSource;
  readonly input: {
      runtime: SwarmRuntime;
      workflowPath?: string;
      source?: WorkSource;
      records?: LocalWorkRecord[];
      createWorkspace?: boolean;
      execute?: boolean;
      maxRunnerTurns?: number;
      maxRunnerToolCalls?: number;
      runner?: SymphonyRunner;
    };
  recover(): void;
  tick(): Promise<SymphonyTickResult>;
  runTick(): Promise<SymphonyTickResult>;
  snapshot(config?: WorkflowRuntimeConfig): SymphonySchedulerSnapshot;
  dispatchItem(item: WorkItem, config: WorkflowRuntimeConfig, workflow: WorkflowDefinition, retryAttempt: number): Promise<SymphonyDispatchRecord>;
  syncParticipant(status: AgentCard["status"], metadata: Record<string, unknown>): void;
  dispatchProtocolEnvelope(envelope: SwarmEnvelope): Promise<void>;
  scheduleRetry(item: WorkItem, previous: RetryRecord | undefined, config: WorkflowRuntimeConfig, error: unknown, context?: { session_id?: string; swarm_id?: string; workspace_path?: string }): RetryRecord;
  recoverFromKernel(config: WorkflowRuntimeConfig, workflowPath: string): void;
  reconcileSourceState(config: WorkflowRuntimeConfig): Promise<void>;
  cancelRecoveredSession(record: RunningRecord, item: WorkItem, reason: string): void;
  reconcileFinishedSessions(): void;
  runDispatchedWork(dispatched: SymphonyDispatchRecord[], config: WorkflowRuntimeConfig): Promise<NonNullable<SymphonyTickResult["runs"]>>;
  workflowPathForDispatch(dispatch: SymphonyDispatchRecord): string;
}
