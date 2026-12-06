import type { AgentAddress, BlackboardDecisionOutcome, BlackboardDecisionPolicy, BlackboardDecisionPolicyStatus, BlackboardDecisionStatus, BlackboardDecisionVote, BlackboardEntry, SwarmEnvelope } from "@swarm/protocol";
import type { AgentActorRecord } from "@swarm/storage";
import type { EnvelopeDeliveryRecord, EnvelopeDeliveryStatus } from "@swarm/storage";
import type { WorkerStatus } from "@swarm/storage";
import type { ProtocolMigrationAuditIssue, ProtocolReplayCheckpoint, ProtocolReplayDeliverySummary, ProtocolReplayHandoff, ProtocolReplayNegotiationAction, ProtocolReplayResult, ProtocolReplaySnapshot, ProtocolReplaySnapshotCounts, ProtocolReplaySquad, ProtocolReplaySquadAction, ProtocolReplayTaskStatus, ProtocolReplayWorker, ReplaySquadAddress } from "./types.js";

export function normalizeReplayEnvelopes(envelopes: SwarmEnvelope[], sessionId: string | undefined): SwarmEnvelope[] {
  const ordered = envelopes
    .filter((envelope) => !sessionId || envelope.session_id === sessionId)
    .sort(compareEnvelopes);
  const byId = new Set<string>();
  const byIdempotencyKey = new Set<string>();
  const output: SwarmEnvelope[] = [];
  for (const envelope of ordered) {
    if (byId.has(envelope.id)) {
      continue;
    }
    if (envelope.idempotency_key && byIdempotencyKey.has(envelope.idempotency_key)) {
      continue;
    }
    byId.add(envelope.id);
    if (envelope.idempotency_key) {
      byIdempotencyKey.add(envelope.idempotency_key);
    }
    output.push(envelope);
  }
  return output;
}

export function normalizeReplayDeliveries(deliveries: EnvelopeDeliveryRecord[], sessionId: string | undefined): EnvelopeDeliveryRecord[] {
  const ordered = deliveries
    .filter((delivery) => !sessionId || delivery.session_id === sessionId)
    .sort((left, right) =>
      left.queued_at.localeCompare(right.queued_at) ||
      left.delivery_id.localeCompare(right.delivery_id)
    );
  const byId = new Map<string, EnvelopeDeliveryRecord>();
  for (const delivery of ordered) {
    byId.set(delivery.delivery_id, delivery);
  }
  return [...byId.values()].sort((left, right) =>
    left.queued_at.localeCompare(right.queued_at) ||
    left.delivery_id.localeCompare(right.delivery_id)
  );
}

export function normalizeReplayActors(actors: AgentActorRecord[], sessionId: string | undefined): AgentActorRecord[] {
  const ordered = actors
    .filter((actor) => !sessionId || actor.current_session_id === sessionId || !actor.current_session_id)
    .sort((left, right) =>
      left.updated_at.localeCompare(right.updated_at) ||
      left.actor_id.localeCompare(right.actor_id)
    );
  const byId = new Map<string, AgentActorRecord>();
  for (const actor of ordered) {
    byId.set(actor.actor_id, actor);
  }
  return [...byId.values()].sort((left, right) => left.actor_id.localeCompare(right.actor_id));
}

export function normalizeReplayBlackboard(entries: BlackboardEntry[], sessionId: string | undefined): BlackboardEntry[] {
  const ordered = entries
    .filter((entry) => !sessionId || entry.session_id === sessionId)
    .sort(compareBlackboardEntries);
  const byId = new Map<string, BlackboardEntry>();
  for (const entry of ordered) {
    byId.set(entry.entry_id, entry);
  }
  return [...byId.values()].sort(compareBlackboardEntries);
}

function compareEnvelopes(left: SwarmEnvelope, right: SwarmEnvelope): number {
  return left.created_at.localeCompare(right.created_at) ||
    left.id.localeCompare(right.id);
}

function entryOrderKey(entry: BlackboardEntry): string {
  return `${entry.entry_id}\u0000${entry.key}`;
}

function compareBlackboardEntries(left: BlackboardEntry, right: BlackboardEntry): number {
  return left.created_at.localeCompare(right.created_at) ||
    blackboardEntryRank(left) - blackboardEntryRank(right) ||
    entryOrderKey(left).localeCompare(entryOrderKey(right));
}

function blackboardEntryRank(entry: BlackboardEntry): number {
  const tags = entry.tags ?? [];
  if (entry.metadata?.kind === "claim" || tags.includes("claim") || entry.key.includes("claim")) {
    return 0;
  }
  if (entry.metadata?.kind === "proposal" || tags.includes("proposal") || entry.key.includes("proposal")) {
    return 1;
  }
  if (entry.metadata?.kind === "decision" || tags.includes("decision") || entry.type === "decision") {
    return 2;
  }
  if (entry.metadata?.kind === "result" || tags.includes("result") || entry.type === "result") {
    return 3;
  }
  if (tags.includes("evidence") || entry.type === "evidence") {
    return 4;
  }
  return 5;
}

export function ensureWorker(workers: Map<string, ProtocolReplayWorker>, workerId: string, envelope: SwarmEnvelope): ProtocolReplayWorker {
  const existing = workers.get(workerId);
  if (existing) {
    return existing;
  }
  const worker: ProtocolReplayWorker = {
    worker_id: workerId,
    task_id: envelope.task_id ?? workerId,
    owner_agent_id: addressLabelFromTo(envelope.to),
    assigned_by: envelope.from.agent_id,
    status: "unknown",
    checkpoints: [],
    source_envelope_ids: []
  };
  workers.set(workerId, worker);
  return worker;
}

export function replaySnapshotCounts(snapshot: ProtocolReplaySnapshot): ProtocolReplaySnapshotCounts {
  return {
    envelopes: snapshot.envelope_count,
    workers: snapshot.workers.length,
    handoffs: snapshot.handoffs.length,
    symphony: snapshot.symphony.length,
    negotiations: snapshot.negotiations.length,
    squads: snapshot.squads.length,
    actors: snapshot.actors.length,
    blackboard: snapshot.blackboard.total,
    deliveries: snapshot.deliveries.total
  };
}

export function stableValueKey(value: unknown): string {
  return JSON.stringify(sortStable(value));
}

function sortStable(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortStable);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, sortStable(item)])
    );
  }
  return value;
}

export function summarizeDeliveries(deliveries: EnvelopeDeliveryRecord[]): ProtocolReplayDeliverySummary {
  const byStatus: Partial<Record<EnvelopeDeliveryStatus, number>> = {};
  for (const delivery of deliveries) {
    byStatus[delivery.status] = (byStatus[delivery.status] ?? 0) + 1;
  }
  return {
    total: deliveries.length,
    by_status: byStatus,
    queued: byStatus.queued ?? 0,
    delivered: byStatus.delivered ?? 0,
    acked: byStatus.acked ?? 0,
    failed: byStatus.failed ?? 0,
    expired: byStatus.expired ?? 0,
    superseded: byStatus.superseded ?? 0
  };
}

export function checkpointFromEnvelope(envelope: SwarmEnvelope): ProtocolReplayCheckpoint {
  const payload = recordPayload(envelope.payload);
  return {
    envelope_id: envelope.id,
    at: envelope.created_at,
    summary: stringField(payload.summary ?? payload.message),
    artifact: stringField(payload.artifact ?? payload.outputRef ?? payload.output_ref),
    payload: envelope.payload
  };
}

export function resultFromEnvelope(envelope: SwarmEnvelope): ProtocolReplayResult {
  const payload = recordPayload(envelope.payload);
  return {
    envelope_id: envelope.id,
    at: envelope.created_at,
    status: stringField(payload.status),
    summary: stringField(payload.summary),
    content: stringField(payload.content ?? payload.result),
    output_ref: stringField(payload.outputRef ?? payload.output_ref),
    payload: envelope.payload
  };
}

export function workerIdFromEnvelope(envelope: SwarmEnvelope): string | undefined {
  const payload = recordPayload(envelope.payload);
  const explicit = stringField(payload.worker_id ?? payload.workerId);
  if (explicit) {
    return explicit;
  }
  if (envelope.task_id?.startsWith("worker")) {
    return envelope.task_id;
  }
  const fromId = normalizeWorkerAgentId(envelope.from.agent_id);
  if (fromId) {
    return fromId;
  }
  const to = Array.isArray(envelope.to) ? envelope.to : [envelope.to];
  for (const address of to) {
    const workerId = normalizeWorkerAgentId(address.agent_id);
    if (workerId) {
      return workerId;
    }
  }
  return undefined;
}

function normalizeWorkerAgentId(agentId: string | undefined): string | undefined {
  if (!agentId) {
    return undefined;
  }
  if (agentId.startsWith("worker:")) {
    return agentId.slice("worker:".length);
  }
  return agentId.startsWith("worker") ? agentId : undefined;
}

export function replayStatusFromWorkerStatus(status: WorkerStatus): ProtocolReplayTaskStatus {
  switch (status) {
    case "pending":
      return "assigned";
    case "running":
      return "running";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "stopped":
      return "cancelled";
  }
}

export function compatibleSymphonyStatus(direct: string, replay: string): boolean {
  if (direct === replay) {
    return true;
  }
  if (direct === "running" && replay === "claimed") {
    return true;
  }
  return false;
}

export function issue(
  severity: ProtocolMigrationAuditIssue["severity"],
  source: ProtocolMigrationAuditIssue["source"],
  id: string,
  code: string,
  message: string
): ProtocolMigrationAuditIssue {
  return { severity, source, id, code, message };
}

export function isCheckpointEnvelope(envelope: SwarmEnvelope): boolean {
  if (envelope.type === "task.checkpoint") {
    return true;
  }
  const payload = recordPayload(envelope.payload);
  return envelope.intent.includes("checkpoint") ||
    stringField(payload.kind) === "checkpoint" ||
    stringField(payload.type) === "checkpoint" ||
    Boolean(payload.checkpoint);
}

export function addressIncludes(address: AgentAddress | AgentAddress[], agentId: string): boolean {
  return (Array.isArray(address) ? address : [address]).some((item) => item.agent_id === agentId);
}

export function addressLabelFromTo(address: AgentAddress | AgentAddress[]): string | undefined {
  const first = Array.isArray(address) ? address[0] : address;
  return first?.agent_id ?? first?.role ?? first?.capability;
}

export function negotiationActionFromType(type: SwarmEnvelope["type"]): ProtocolReplayNegotiationAction | undefined {
  switch (type) {
    case "negotiation.propose":
      return "propose";
    case "negotiation.counter":
      return "counter";
    case "negotiation.accept":
      return "accept";
    case "negotiation.decline":
      return "decline";
    case "negotiation.delegate":
      return "delegate";
    case "negotiation.escalate":
      return "escalate";
    default:
      return undefined;
  }
}

export function squadActionFromType(type: SwarmEnvelope["type"]): ProtocolReplaySquadAction | undefined {
  switch (type) {
    case "squad.create":
      return "create";
    case "squad.join":
      return "join";
    case "squad.leave":
      return "leave";
    case "squad.role.assign":
      return "role.assign";
    case "squad.dissolve":
      return "dissolve";
    default:
      return undefined;
  }
}

export function addressFromPayload(value: unknown): ReplaySquadAddress | undefined {
  if (!recordPayload(value)) {
    return undefined;
  }
  const record = recordPayload(value);
  const address: ReplaySquadAddress = {
    agent_id: stringField(record.agent_id ?? record.agentId ?? record.id),
    role: stringField(record.role ?? record.role_id ?? record.roleId),
    capability: stringField(record.capability),
    capabilities: stringArray(record.capabilities ?? record.required_capabilities ?? record.requiredCapabilities)
  };
  return address.agent_id || address.role || address.capability ? address : undefined;
}

export function addressFromTo(address: AgentAddress | AgentAddress[]): ReplaySquadAddress | undefined {
  const first = Array.isArray(address) ? address[0] : address;
  return first
    ? {
        ...first,
        capabilities: first.capability ? [first.capability] : []
      }
    : undefined;
}

export function squadMemberFromPayload(payload: Record<string, unknown>): ReplaySquadAddress | undefined {
  return addressFromPayload(payload.member ?? payload.member_agent ?? payload.memberAgent ?? payload.actor ?? payload.assignee ?? payload.agent);
}

export function squadMembersFromPayload(payload: Record<string, unknown>): ReplaySquadAddress[] {
  const members = payload.members;
  return Array.isArray(members)
    ? members.map(addressFromPayload).filter((member): member is ReplaySquadAddress => Boolean(member))
    : [];
}

export function squadRolesFromPayload(payload: Record<string, unknown>): Record<string, unknown>[] {
  const roles = payload.roles ?? payload.role_assignments ?? payload.roleAssignments;
  return Array.isArray(roles)
    ? roles.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item))
    : [];
}

export function enrichSquadFromPayload(squad: ProtocolReplaySquad, payload: Record<string, unknown>): void {
  squad.risk_level = stringField(payload.risk_level ?? payload.riskLevel) ?? squad.risk_level;
  squad.cache_profile = payload.cache_profile ?? payload.cacheProfile ?? squad.cache_profile;
  squad.ownership_lease = payload.ownership_lease ?? payload.ownershipLease ?? squad.ownership_lease;
  squad.review_gate = payload.review_gate ?? payload.reviewGate ?? squad.review_gate;
  squad.final_result_aggregator = payload.final_result_aggregator ?? payload.finalResultAggregator ?? squad.final_result_aggregator;
  const candidates = Array.isArray(payload.candidates) ? payload.candidates : undefined;
  if (candidates) {
    squad.candidates = [
      ...(Array.isArray(squad.candidates) ? squad.candidates : []),
      ...candidates
    ];
  }
}

export function squadIdFromBlackboardKey(key: string): string | undefined {
  const squadMatch = key.match(/^squad\/([^/]+)/u);
  if (squadMatch?.[1]) {
    return squadMatch[1];
  }
  const claimMatch = key.match(/^claim\/squad\/([^/]+)/u);
  return claimMatch?.[1];
}

export function squadActionFromMetadata(
  metadata: NonNullable<BlackboardEntry["metadata"]>,
  tags: string[],
  value: Record<string, unknown>
): ProtocolReplaySquadAction | undefined {
  const raw = stringField(metadata.squad_action ?? metadata.squadAction ?? value.action ?? value.squad_action ?? value.squadAction) ??
    tags.find((tag) => ["create", "join", "leave", "role.assign", "dissolve"].includes(tag));
  return raw === "create" ||
    raw === "join" ||
    raw === "leave" ||
    raw === "role.assign" ||
    raw === "dissolve"
    ? raw
    : undefined;
}

export function upsertSquadMember(
  squad: ProtocolReplaySquad,
  member: ReplaySquadAddress | AgentAddress,
  input: {
    role?: string;
    capabilities: string[];
    at: string;
    envelopeId: string;
  }
): void {
  const agentId = actorLabel(member);
  if (!agentId) {
    return;
  }
  const existing = squad.members.find((item) => item.agent_id === agentId);
  if (existing) {
    existing.role = input.role ?? member.role ?? existing.role;
    existing.capabilities = uniqueStrings([...existing.capabilities, ...input.capabilities, member.capability]);
    existing.status = "active";
    existing.joined_at = existing.joined_at ?? input.at;
    existing.source_envelope_ids = uniqueStrings([...existing.source_envelope_ids, input.envelopeId]);
    return;
  }
  squad.members.push({
    agent_id: agentId,
    role: input.role ?? member.role,
    capabilities: uniqueStrings([...input.capabilities, member.capability]),
    status: "active",
    joined_at: input.at,
    source_envelope_ids: [input.envelopeId]
  });
}

export function markSquadMemberLeft(
  squad: ProtocolReplaySquad,
  agentId: string | undefined,
  at: string,
  envelopeId: string
): void {
  if (!agentId) {
    return;
  }
  const existing = squad.members.find((item) => item.agent_id === agentId);
  if (!existing) {
    squad.members.push({
      agent_id: agentId,
      capabilities: [],
      status: "left",
      left_at: at,
      source_envelope_ids: [envelopeId]
    });
    return;
  }
  existing.status = "left";
  existing.left_at = at;
  existing.source_envelope_ids = uniqueStrings([...existing.source_envelope_ids, envelopeId]);
}

export function finalizeSquad(squad: ProtocolReplaySquad): ProtocolReplaySquad {
  return {
    ...squad,
    members: squad.members
      .map((member) => ({
        ...member,
        capabilities: uniqueStrings(member.capabilities),
        source_envelope_ids: uniqueStrings(member.source_envelope_ids)
      }))
      .sort((left, right) => left.agent_id.localeCompare(right.agent_id)),
    events: [...squad.events].sort((left, right) => left.at.localeCompare(right.at) || left.envelope_id.localeCompare(right.envelope_id)),
    source_envelope_ids: uniqueStrings(squad.source_envelope_ids)
  };
}

export function actorLabel(address: AgentAddress): string | undefined {
  return address.agent_id ?? address.role ?? address.capability;
}

export function capabilityFromAddress(address: AgentAddress | AgentAddress[]): string | undefined {
  const first = Array.isArray(address) ? address[0] : address;
  return first?.capability;
}

export function recordPayload(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function numberField(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items = value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  return items.length ? items : undefined;
}

function stringArrayPreservingEmpty(value: unknown): string[] | undefined {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : undefined;
}

export function blackboardDecisionStatus(value: unknown): BlackboardDecisionStatus | undefined {
  return value === "proposed" ||
    value === "reviewed" ||
    value === "accepted" ||
    value === "rejected" ||
    value === "superseded"
    ? value
    : undefined;
}

export function isFinalBlackboardDecisionStatus(status: BlackboardDecisionStatus): boolean {
  return status === "accepted" || status === "rejected" || status === "superseded";
}

export function proposalIdFromKey(key: string): string | undefined {
  const parts = key.split("/");
  return parts[0] === "proposal" && parts[1] ? parts[1] : undefined;
}

export function blackboardSourceEnvelopeIds(entry: BlackboardEntry): string[] {
  return uniqueStrings([
    ...((stringArray(entry.metadata?.source_envelope_ids) ?? [])),
    stringField(entry.metadata?.source_envelope_id)
  ]);
}

export function decisionPolicyFromEntry(entry: BlackboardEntry): BlackboardDecisionPolicy | undefined {
  const metadata = entry.metadata ?? {};
  const value = recordPayload(entry.value);
  return decisionPolicyFromUnknown(metadata.decision_policy) ??
    decisionPolicyFromUnknown(value.decision_policy ?? value.decisionPolicy ?? value.policy);
}

function decisionPolicyFromUnknown(value: unknown): BlackboardDecisionPolicy | undefined {
  const record = recordPayload(value);
  const mode = decisionPolicyMode(record.mode);
  if (!mode) {
    return undefined;
  }
  return compactPolicy({
    mode,
    risk_level: riskClass(record.risk_level ?? record.riskLevel ?? record.risk_class ?? record.riskClass),
    required_reviewers: stringArray(record.required_reviewers ?? record.requiredReviewers),
    quorum: positiveNumber(record.quorum),
    timeout_ms: positiveNumber(record.timeout_ms ?? record.timeoutMs),
    fallback_status: finalDecisionStatus(record.fallback_status ?? record.fallbackStatus),
    user_approval_required: typeof record.user_approval_required === "boolean" ? record.user_approval_required : undefined,
    reason: stringField(record.reason)
  });
}

function compactPolicy(policy: BlackboardDecisionPolicy): BlackboardDecisionPolicy {
  return Object.fromEntries(
    Object.entries(policy).filter(([, value]) => value !== undefined && (!Array.isArray(value) || value.length > 0))
  ) as BlackboardDecisionPolicy;
}

function decisionPolicyMode(value: unknown): BlackboardDecisionPolicy["mode"] | undefined {
  return value === "single_owner" ||
    value === "reviewer_approval" ||
    value === "quorum" ||
    value === "user_approval" ||
    value === "timeout_fallback"
    ? value
    : undefined;
}

export function decisionPolicyStatusFromEntry(entry: BlackboardEntry): BlackboardDecisionPolicyStatus | undefined {
  const metadata = entry.metadata ?? {};
  const value = recordPayload(entry.value);
  return decisionPolicyStatus(metadata.decision_policy_status) ??
    decisionPolicyStatus(value.decision_policy_status ?? value.decisionPolicyStatus);
}

function decisionPolicyStatus(value: unknown): BlackboardDecisionPolicyStatus | undefined {
  return value === "open" ||
    value === "waiting" ||
    value === "satisfied" ||
    value === "blocked" ||
    value === "timeout_fallback"
    ? value
    : undefined;
}

export function decisionWaitingForFromEntry(entry: BlackboardEntry): string[] | undefined {
  const metadata = entry.metadata ?? {};
  const value = recordPayload(entry.value);
  return stringArrayPreservingEmpty(metadata.decision_waiting_for) ??
    stringArrayPreservingEmpty(value.decision_waiting_for ?? value.decisionWaitingFor);
}

export function decisionVotesFromEntry(entry: BlackboardEntry): BlackboardDecisionVote[] | undefined {
  const metadata = entry.metadata ?? {};
  const value = recordPayload(entry.value);
  return decisionVotesFromUnknown(metadata.decision_votes) ??
    decisionVotesFromUnknown(value.decision_votes ?? value.decisionVotes ?? value.votes);
}

function decisionVotesFromUnknown(value: unknown): BlackboardDecisionVote[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const votes = value.map(decisionVoteFromUnknown).filter((vote): vote is BlackboardDecisionVote => Boolean(vote));
  return votes.length ? votes : undefined;
}

function decisionVoteFromUnknown(value: unknown): BlackboardDecisionVote | undefined {
  const record = recordPayload(value);
  const vote = stringField(record.vote ?? record.verdict);
  if (!vote) {
    return undefined;
  }
  return {
    voter: stringField(record.voter ?? record.agent_id ?? record.agentId ?? record.reviewer),
    vote,
    confidence: numberField(record.confidence),
    reason: stringField(record.reason),
    source_envelope_id: stringField(record.source_envelope_id ?? record.sourceEnvelopeId)
  };
}

export function decisionOutcomeFromEntry(entry: BlackboardEntry): BlackboardDecisionOutcome | undefined {
  const metadata = entry.metadata ?? {};
  const value = recordPayload(entry.value);
  return decisionOutcomeFromUnknown(metadata.decision_outcome) ??
    decisionOutcomeFromUnknown(value.decision_outcome ?? value.decisionOutcome ?? value.outcome);
}

function decisionOutcomeFromUnknown(value: unknown): BlackboardDecisionOutcome | undefined {
  const record = recordPayload(value);
  const status = blackboardDecisionStatus(record.status);
  if (!status) {
    return undefined;
  }
  return {
    status,
    reason: stringField(record.reason),
    votes: decisionVotesFromUnknown(record.votes),
    policy_status: decisionPolicyStatus(record.policy_status ?? record.policyStatus),
    supersedes_decision_id: stringField(record.supersedes_decision_id ?? record.supersedesDecisionId)
  };
}

export function decisionSupersedesIdFromEntry(entry: BlackboardEntry): string | undefined {
  const metadata = entry.metadata ?? {};
  const value = recordPayload(entry.value);
  const metadataOutcome = recordPayload(metadata.decision_outcome);
  const valueOutcome = recordPayload(value.decision_outcome ?? value.decisionOutcome ?? value.outcome);
  return stringField(metadataOutcome.supersedes_decision_id ?? metadataOutcome.supersedesDecisionId) ??
    stringField(valueOutcome.supersedes_decision_id ?? valueOutcome.supersedesDecisionId) ??
    stringField(metadata.supersedes_decision_id ?? metadata.supersedesDecisionId) ??
    stringField(value.supersedes_decision_id ?? value.supersedesDecisionId);
}

function riskClass(value: unknown): BlackboardDecisionPolicy["risk_level"] {
  return value === "r0" || value === "r1" || value === "r2" || value === "r3" || value === "r4"
    ? value
    : undefined;
}

function finalDecisionStatus(value: unknown): Extract<BlackboardDecisionStatus, "accepted" | "rejected" | "superseded"> | undefined {
  return value === "accepted" || value === "rejected" || value === "superseded" ? value : undefined;
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function uniqueStrings(values: Array<string | undefined>): string[] {
  return [...new Set(values.map((value) => value?.trim()).filter((value): value is string => Boolean(value)))];
}

export function assignString(
  handoff: ProtocolReplayHandoff,
  key: "worker_id" | "source_agent" | "target_agent_spec_id" | "reason" | "requester_agent_id" | "owner_agent_id" | "lease_expires_at" | "deadline_at",
  value: unknown
): void {
  const next = stringField(value);
  if (next) {
    handoff[key] = next;
  }
}

export function assignNumber(
  handoff: ProtocolReplayHandoff,
  key: "lease_ttl_ms",
  value: unknown
): void {
  const next = numberField(value);
  if (next !== undefined) {
    handoff[key] = next;
  }
}

export function assignStringArray(
  handoff: ProtocolReplayHandoff,
  key: "scope",
  value: unknown
): void {
  const next = stringArray(value);
  if (next) {
    handoff[key] = next;
  }
}
