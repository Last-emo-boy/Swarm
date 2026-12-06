import type { HandoffSessionRecord } from "@swarm/storage";
import type { SymphonyClaimRecord } from "@swarm/storage";
import type { WorkerRecord } from "@swarm/storage";
import type { ProtocolMigrationAudit, ProtocolMigrationAuditInput, ProtocolMigrationAuditIssue, ProtocolReplayDeliverySummary, ProtocolReplayDiff, ProtocolReplayDiffInput, ProtocolReplayDiffIssue, ProtocolReplayHandoff, ProtocolReplaySymphonyClaim, ProtocolReplayWorker } from "./types.js";
import { compatibleSymphonyStatus, issue, replaySnapshotCounts, replayStatusFromWorkerStatus, stableValueKey, stringField, uniqueStrings } from "./helpers.js";
import { buildProtocolReplay } from "./build.js";

export function diffProtocolReplaySnapshots(input: ProtocolReplayDiffInput): ProtocolReplayDiff {
  const sessionId = input.sessionId ?? input.replay.session_id ?? input.live.session_id;
  const issues: ProtocolReplayDiffIssue[] = [];
  compareScalar(issues, "snapshot", "envelope_count", input.live.envelope_count, input.replay.envelope_count);
  compareScalar(issues, "snapshot", "deliveries.total", input.live.deliveries.total, input.replay.deliveries.total);
  compareScalar(issues, "snapshot", "blackboard.total", input.live.blackboard.total, input.replay.blackboard.total);
  compareScalar(issues, "snapshot", "blackboard.decisions", input.live.blackboard.decisions, input.replay.blackboard.decisions);
  compareScalar(issues, "snapshot", "blackboard.unresolved_proposals", input.live.blackboard.unresolved_proposals.length, input.replay.blackboard.unresolved_proposals.length);
  compareCollection(issues, "worker", input.live.workers, input.replay.workers, "worker_id", ["status", "task_id", "owner_agent_id", "completed_at", "failed_at"]);
  compareCollection(issues, "handoff", input.live.handoffs, input.replay.handoffs, "handoff_id", ["status", "protocol_status", "owner_agent_id", "request_envelope_id", "return_envelope_id", "take_back_envelope_id"]);
  compareCollection(issues, "symphony", input.live.symphony, input.replay.symphony, "claim_key", ["status", "work_item_key", "workflow_path", "owner_id"]);
  compareCollection(issues, "negotiation", input.live.negotiations, input.replay.negotiations, "negotiation_id", ["status", "current_owner", "accepted_by", "declined_by"]);
  compareCollection(issues, "squad", input.live.squads, input.replay.squads, "squad_id", ["status", "leader_agent_id", "task_id"]);
  compareCollection(issues, "actor", input.live.actors, input.replay.actors, "actor_id", ["kind", "status", "heartbeat_state", "current_task_id", "current_worker_id"]);
  const errors = issues.filter((issue) => issue.severity === "error").length;
  const warnings = issues.filter((issue) => issue.severity === "warning").length;
  const status = errors > 0 ? "fail" : "pass";
  return {
    schema_version: "swarm.protocol_replay.diff.v1",
    generated_at: input.generatedAt ?? input.replay.generated_at ?? new Date().toISOString(),
    session_id: sessionId,
    status,
    replay_verdict: {
      forced: true,
      status,
      reason: status === "pass"
        ? "live snapshot matches deterministic protocol replay"
        : `${errors} replay divergence${errors === 1 ? "" : "s"} detected`
    },
    summary: {
      issues: issues.length,
      errors,
      warnings,
      live: replaySnapshotCounts(input.live),
      replay: replaySnapshotCounts(input.replay)
    },
    issues
  };
}

export function auditProtocolMigration(input: ProtocolMigrationAuditInput): ProtocolMigrationAudit {
  const replay = input.replay ?? buildProtocolReplay(input);
  const issues: ProtocolMigrationAuditIssue[] = [];
  auditWorkers(issues, replay.workers, input.workers ?? []);
  auditHandoffs(issues, replay.handoffs, input.handoffs ?? []);
  auditSymphonyClaims(issues, replay.symphony, input.symphonyClaims ?? []);
  auditDeliveries(issues, replay.deliveries);
  const errors = issues.filter((issue) => issue.severity === "error").length;
  const warnings = issues.filter((issue) => issue.severity === "warning").length;
  return {
    schema_version: "swarm.protocol_migration_audit.v1",
    generated_at: input.generatedAt ?? replay.generated_at,
    session_id: input.sessionId ?? replay.session_id,
    status: errors > 0 ? "fail" : warnings > 0 ? "warning" : "pass",
    summary: {
      issues: issues.length,
      errors,
      warnings,
      replay_workers: replay.workers.length,
      direct_workers: input.workers?.length ?? 0,
      replay_handoffs: replay.handoffs.length,
      direct_handoffs: input.handoffs?.length ?? 0,
      replay_symphony_claims: replay.symphony.length,
      direct_symphony_claims: input.symphonyClaims?.length ?? 0
    },
    issues
  };
}

export function formatProtocolMigrationAudit(audit: ProtocolMigrationAudit): string[] {
  return [
    `protocol_replay status=${audit.status} issues=${audit.summary.issues} errors=${audit.summary.errors} warnings=${audit.summary.warnings}`,
    `workers replay=${audit.summary.replay_workers} direct=${audit.summary.direct_workers}`,
    `handoffs replay=${audit.summary.replay_handoffs} direct=${audit.summary.direct_handoffs}`,
    `symphony replay=${audit.summary.replay_symphony_claims} direct=${audit.summary.direct_symphony_claims}`,
    ...audit.issues.slice(0, 8).map((issue) => `${issue.severity} ${issue.source}:${issue.id} ${issue.code} ${issue.message}`)
  ];
}

function auditWorkers(issues: ProtocolMigrationAuditIssue[], replayWorkers: ProtocolReplayWorker[], directWorkers: WorkerRecord[]): void {
  const replayById = new Map(replayWorkers.map((worker) => [worker.worker_id, worker]));
  const directById = new Map(directWorkers.map((worker) => [worker.worker_id, worker]));
  for (const worker of directWorkers) {
    const replay = replayById.get(worker.worker_id);
    if (!replay) {
      issues.push(issue("warning", "worker", worker.worker_id, "legacy_direct_without_protocol", "WorkerRecord has no matching protocol replay worker."));
      continue;
    }
    const expected = replayStatusFromWorkerStatus(worker.status);
    if (expected !== replay.status && !(worker.status === "running" && replay.status === "checkpointed")) {
      issues.push(issue("error", "worker", worker.worker_id, "worker_status_divergence", `direct=${worker.status} replay=${replay.status}`));
    }
  }
  for (const replay of replayWorkers) {
    if (!directById.has(replay.worker_id)) {
      issues.push(issue("info", "worker", replay.worker_id, "protocol_without_direct_worker", "Protocol replay has no legacy WorkerRecord projection."));
    }
  }
}

function auditHandoffs(issues: ProtocolMigrationAuditIssue[], replayHandoffs: ProtocolReplayHandoff[], directHandoffs: HandoffSessionRecord[]): void {
  const replayById = new Map(replayHandoffs.map((handoff) => [handoff.handoff_id, handoff]));
  const directById = new Map(directHandoffs.map((handoff) => [handoff.handoff_id, handoff]));
  for (const handoff of directHandoffs) {
    const replay = replayById.get(handoff.handoff_id);
    if (!replay) {
      issues.push(issue("warning", "handoff", handoff.handoff_id, "legacy_direct_without_protocol", "HandoffStore row has no matching protocol replay handoff."));
      continue;
    }
    if (handoff.status !== replay.status) {
      issues.push(issue("error", "handoff", handoff.handoff_id, "handoff_status_divergence", `direct=${handoff.status} replay=${replay.status}`));
    }
  }
  for (const replay of replayHandoffs) {
    if (!directById.has(replay.handoff_id)) {
      issues.push(issue("info", "handoff", replay.handoff_id, "protocol_without_direct_handoff", "Protocol replay has no legacy HandoffStore row."));
    }
  }
}

function auditSymphonyClaims(issues: ProtocolMigrationAuditIssue[], replayClaims: ProtocolReplaySymphonyClaim[], directClaims: SymphonyClaimRecord[]): void {
  const replayById = new Map(replayClaims.map((claim) => [claim.claim_key, claim]));
  const directById = new Map(directClaims.map((claim) => [claim.claim_key, claim]));
  for (const claim of directClaims) {
    const replay = replayById.get(claim.claim_key);
    if (!replay) {
      issues.push(issue("warning", "symphony", claim.claim_key, "legacy_direct_without_protocol", "SymphonyClaimStore row has no matching protocol replay claim."));
      continue;
    }
    if (!compatibleSymphonyStatus(claim.status, replay.status)) {
      issues.push(issue("error", "symphony", claim.claim_key, "symphony_status_divergence", `direct=${claim.status} replay=${replay.status}`));
    }
  }
  for (const replay of replayClaims) {
    if (!directById.has(replay.claim_key)) {
      issues.push(issue("info", "symphony", replay.claim_key, "protocol_without_direct_claim", "Protocol replay has no legacy Symphony claim row."));
    }
  }
}

function auditDeliveries(issues: ProtocolMigrationAuditIssue[], deliveries: ProtocolReplayDeliverySummary): void {
  if (deliveries.failed > 0 || deliveries.expired > 0) {
    issues.push(issue("warning", "delivery", "envelope_deliveries", "delivery_failures_present", `failed=${deliveries.failed} expired=${deliveries.expired}`));
  }
}

function compareScalar(
  issues: ProtocolReplayDiffIssue[],
  source: ProtocolReplayDiffIssue["source"],
  path: string,
  live: unknown,
  replay: unknown
): void {
  if (stableValueKey(live) === stableValueKey(replay)) {
    return;
  }
  issues.push({
    severity: "error",
    source,
    path,
    code: "value_mismatch",
    message: `${path} mismatch: live=${JSON.stringify(live)} replay=${JSON.stringify(replay)}`,
    live,
    replay
  });
}

function compareCollection<T extends object>(
  issues: ProtocolReplayDiffIssue[],
  source: ProtocolReplayDiffIssue["source"],
  liveItems: T[],
  replayItems: T[],
  idKey: string,
  fields: string[]
): void {
  if (liveItems.length !== replayItems.length) {
    issues.push({
      severity: "error",
      source,
      path: `${source}.count`,
      code: "count_mismatch",
      message: `${source} count mismatch: live=${liveItems.length} replay=${replayItems.length}`,
      live: liveItems.length,
      replay: replayItems.length
    });
  }
  const liveById = new Map<string, T>();
  const replayById = new Map<string, T>();
  for (const item of liveItems) {
    const id = stringField((item as Record<string, unknown>)[idKey]);
    if (id) {
      liveById.set(id, item);
    }
  }
  for (const item of replayItems) {
    const id = stringField((item as Record<string, unknown>)[idKey]);
    if (id) {
      replayById.set(id, item);
    }
  }
  const ids = uniqueStrings([...liveById.keys(), ...replayById.keys()]).sort();
  for (const id of ids) {
    const live = liveById.get(id);
    const replay = replayById.get(id);
    if (!live) {
      issues.push({
        severity: "error",
        source,
        path: `${source}.${id}`,
        code: "missing_in_live",
        message: `${source} ${id} exists in replay snapshot but not live snapshot.`,
        replay
      });
      continue;
    }
    if (!replay) {
      issues.push({
        severity: "error",
        source,
        path: `${source}.${id}`,
        code: "missing_in_replay",
        message: `${source} ${id} exists in live snapshot but not replay snapshot.`,
        live
      });
      continue;
    }
    for (const field of fields) {
      const liveValue = (live as Record<string, unknown>)[field];
      const replayValue = (replay as Record<string, unknown>)[field];
      if (stableValueKey(liveValue) === stableValueKey(replayValue)) {
        continue;
      }
      issues.push({
        severity: "error",
        source,
        path: `${source}.${id}.${field}`,
        code: "value_mismatch",
        message: `${source} ${id} ${field} mismatch: live=${JSON.stringify(liveValue)} replay=${JSON.stringify(replayValue)}`,
        live: liveValue,
        replay: replayValue
      });
    }
  }
}
