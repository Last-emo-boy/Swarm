import type {
  BlackboardEntry,
  WorkContractHandoff,
  WorkContractSnapshot,
  WorkContractWorker
} from "@swarm/protocol";
import type {
  ApprovalRecord,
  HandoffSessionRecord,
  RunAttemptStore,
  SessionStore,
  WorkerRecord,
  WorkspaceLeaseStore
} from "@swarm/storage";
import { blackboardEntryMatches } from "../blackboard-live-control.js";
import {
  createCheckpoint as createWorkspaceCheckpoint,
  listCheckpoints as listWorkspaceCheckpoints,
  revertCheckpoint as revertWorkspaceCheckpoint,
  type CheckpointSummary
} from "../checkpoints.js";
import { buildWorkContractHandoff, buildWorkContractSnapshot, buildWorkContractWorker } from "../work-contracts.js";
import type { RuntimeHost } from "./types.js";

export async function createCheckpointImpl(host: RuntimeHost, name: string, reason?: string): Promise<CheckpointSummary> {
  const checkpoint = await createWorkspaceCheckpoint(host.workspace, name, reason);
  host.lastCheckpoint = checkpoint;
  return checkpoint;
}

export async function listCheckpointsImpl(host: RuntimeHost, limit = 20): Promise<CheckpointSummary[]> {
  return listWorkspaceCheckpoints(host.workspace, limit);
}

export async function revertCheckpointImpl(host: RuntimeHost, checkpointId?: string): Promise<CheckpointSummary | undefined> {
  const checkpoint = await revertWorkspaceCheckpoint(host.workspace, checkpointId);
  if (checkpoint) {
    host.lastCheckpoint = checkpoint;
  }
  return checkpoint;
}

export function workspaceForSessionImpl(host: RuntimeHost, sessionId: string): string {
  const override = host.sessionWorkspaceOverrides.get(sessionId);
  if (override) {
    return override;
  }
  const row = host.sessionStore.get(sessionId);
  const lease = row?.workspace_lease_id
    ? host.workspaceLeaseStore.get(row.workspace_lease_id)
    : host.workspaceLeaseStore.getBySession(sessionId);
  return lease?.workspace_path ?? host.workspace;
}

export function workspaceForRecordSessionImpl(
  host: RuntimeHost,
  sessionId: string | undefined,
  persistedWorkspace?: string
): string {
  if (persistedWorkspace) {
    return persistedWorkspace;
  }
  return sessionId ? workspaceForSessionImpl(host, sessionId) : host.workspace;
}

export function listRecentSessionsForWorkspaceImpl(
  host: RuntimeHost,
  limit = 10,
  workspace = host.workspace
): ReturnType<SessionStore["listRecent"]> {
  return host.sessionStore.listRecent(Math.max(limit * 4, limit))
    .filter((session) => workspaceForSessionImpl(host, session.session_id) === workspace)
    .slice(0, limit);
}

export function listRecentAttemptsForWorkspaceImpl(
  host: RuntimeHost,
  limit = 20,
  workspace = host.workspace
): ReturnType<RunAttemptStore["listRecent"]> {
  return host.runAttemptStore.listRecent(Math.max(limit * 8, limit))
    .filter((attempt) => workspaceForRecordSessionImpl(host, attempt.session_id, attempt.workspace_path) === workspace)
    .slice(0, limit);
}

export function listRecentLeasesForWorkspaceImpl(
  host: RuntimeHost,
  limit = 20,
  workspace = host.workspace
): ReturnType<WorkspaceLeaseStore["listRecent"]> {
  return host.workspaceLeaseStore.listRecent(Math.max(limit * 4, limit))
    .filter((lease) => lease.workspace_path === workspace)
    .slice(0, limit);
}

export function listRecentBlackboardForWorkspaceImpl(
  host: RuntimeHost,
  limit = 20,
  workspace = host.workspace
): BlackboardEntry[] {
  return host.blackboardStore.listRecent(Math.max(limit * 8, limit))
    .filter((entry) => workspaceForRecordSessionImpl(host, entry.session_id) === workspace)
    .slice(0, limit);
}

export function listRecentApprovalsForWorkspaceImpl(
  host: RuntimeHost,
  limit = 20,
  workspace = host.workspace
): ApprovalRecord[] {
  return host.approvalStore.list(undefined, Math.max(limit * 8, limit))
    .filter((approval) => approval.session_id ? workspaceForRecordSessionImpl(host, approval.session_id) === workspace : false)
    .slice(0, limit);
}

export function listRecentWorkersForWorkspaceImpl(
  host: RuntimeHost,
  limit = 20,
  workspace = host.workspace
): WorkerRecord[] {
  return host.workerStateStore.listRecent(Math.max(limit * 8, limit))
    .filter((worker) => workspaceForRecordSessionImpl(host, worker.parent_session_id) === workspace)
    .slice(0, limit);
}

export function listRecentHandoffsForWorkspaceImpl(
  host: RuntimeHost,
  limit = 20,
  workspace = host.workspace
): HandoffSessionRecord[] {
  return host.handoffStore.listRecent(Math.max(limit * 8, limit))
    .filter((handoff) => workspaceForRecordSessionImpl(host, handoff.parent_session_id) === workspace)
    .slice(0, limit);
}

export function getWorkspaceContractSnapshotImpl(
  host: RuntimeHost,
  limit = 20,
  workspace = host.workspace
): WorkContractSnapshot {
  return buildWorkContractSnapshot({
    workers: listRecentWorkersForWorkspaceImpl(host, limit, workspace),
    handoffs: listRecentHandoffsForWorkspaceImpl(host, limit, workspace)
  });
}

export function listWorkerContractsImpl(
  host: RuntimeHost,
  parentSessionId?: string,
  limit = 20
): WorkContractWorker[] {
  const workers = parentSessionId
    ? host.workerStateStore.listByParent(parentSessionId)
    : host.workerStateStore.listRecent(limit);
  return workers.map((worker) => buildWorkContractWorker(worker));
}

export function getWorkerContractImpl(host: RuntimeHost, workerId: string): WorkContractWorker | undefined {
  const worker = host.workerStateStore.get(workerId);
  return worker ? buildWorkContractWorker(worker) : undefined;
}

export function listHandoffContractsImpl(
  host: RuntimeHost,
  parentSessionId?: string,
  limit = 20
): WorkContractHandoff[] {
  const handoffs = parentSessionId
    ? host.handoffStore.listByParent(parentSessionId)
    : host.handoffStore.listRecent(limit);
  return handoffs.map((handoff) => buildWorkContractHandoff(handoff));
}

export function getHandoffContractImpl(host: RuntimeHost, handoffId: string): WorkContractHandoff | undefined {
  const handoff = host.handoffStore.get(handoffId);
  return handoff ? buildWorkContractHandoff(handoff) : undefined;
}

export function listBlackboardEntriesImpl(
  host: RuntimeHost,
  sessionId?: string,
  query: { type?: BlackboardEntry["type"]; tag?: string; keyPrefix?: string; taskId?: string; agentId?: string } = {}
): BlackboardEntry[] {
  if (!sessionId) {
    return listRecentBlackboardForWorkspaceImpl(host, 80).filter((entry) => blackboardEntryMatches(entry, query));
  }
  return host.blackboardStore.query(sessionId, query);
}

export function listWorkspaceChangesImpl(host: RuntimeHost, sessionId?: string): BlackboardEntry[] {
  const entries = sessionId
    ? host.blackboardStore.query(sessionId, { tag: "workspace-change" })
    : listRecentBlackboardForWorkspaceImpl(host, 100);
  return entries.filter((entry) => (entry.tags ?? []).includes("workspace-change"));
}
