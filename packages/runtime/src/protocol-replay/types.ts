import type { AgentAddress, BlackboardDecisionOutcome, BlackboardDecisionPolicy, BlackboardDecisionPolicyStatus, BlackboardDecisionStatus, BlackboardDecisionVote, BlackboardEntry, HandoffProtocolStatus, SwarmEnvelope } from "@swarm/protocol";
import type { AgentActorRecord } from "@swarm/storage";
import type { EnvelopeDeliveryRecord, EnvelopeDeliveryStatus } from "@swarm/storage";
import type { HandoffSessionRecord } from "@swarm/storage";
import type { SymphonyClaimRecord } from "@swarm/storage";
import type { WorkerRecord } from "@swarm/storage";

export const SWARM_PROTOCOL_REPLAY_VERSION = "swarm.protocol_replay.v1";

export type ProtocolReplayTaskStatus =
  | "assigned"
  | "accepted"
  | "running"
  | "checkpointed"
  | "completed"
  | "failed"
  | "rejected"
  | "cancelled"
  | "superseded"
  | "unknown";

export type ProtocolReplayWorker = {
  worker_id: string;
  task_id: string;
  owner_agent_id?: string;
  assigned_by?: string;
  capability?: string;
  objective?: string;
  status: ProtocolReplayTaskStatus;
  accepted_at?: string;
  started_at?: string;
  completed_at?: string;
  failed_at?: string;
  rejected_at?: string;
  last_progress?: string;
  checkpoints: ProtocolReplayCheckpoint[];
  result?: ProtocolReplayResult;
  error?: string;
  source_envelope_ids: string[];
};

export type ProtocolReplayHandoff = {
  handoff_id: string;
  worker_id?: string;
  task_id?: string;
  owner_agent_id?: string;
  source_agent?: string;
  target_agent_spec_id?: string;
  reason?: string;
  status: "active" | "returned" | "taken_back" | "failed" | "superseded" | "unknown";
  protocol_status?: HandoffProtocolStatus;
  requester_agent_id?: string;
  scope?: string[];
  lease_ttl_ms?: number;
  lease_expires_at?: string;
  deadline_at?: string;
  accepted_at?: string;
  last_checkpoint?: unknown;
  return_contract?: unknown;
  conflict_reason?: string;
  request_envelope_id?: string;
  accept_envelope_id?: string;
  return_envelope_id?: string;
  take_back_envelope_id?: string;
  last_envelope_id?: string;
  result?: string;
  source_envelope_ids: string[];
};

export type ProtocolReplaySymphonyClaim = {
  claim_key: string;
  work_item_key?: string;
  workflow_path?: string;
  session_id?: string;
  owner_id?: string;
  status: string;
  result?: string;
  source_envelope_ids: string[];
};

export type ProtocolReplayNegotiationAction = "propose" | "counter" | "accept" | "decline" | "delegate" | "escalate";

export type ProtocolReplayNegotiationStatus =
  | "proposed"
  | "countered"
  | "accepted"
  | "declined"
  | "delegated"
  | "escalated"
  | "unknown";

export type ProtocolReplayNegotiationEvent = {
  envelope_id: string;
  action: ProtocolReplayNegotiationAction;
  at: string;
  from?: string;
  to?: string;
  reason?: string;
  suggested_alternative?: unknown;
  terms?: unknown;
};

export type ProtocolReplayNegotiation = {
  negotiation_id: string;
  task_id?: string;
  status: ProtocolReplayNegotiationStatus;
  opened_by?: string;
  current_owner?: string;
  accepted_by?: string;
  declined_by?: string;
  escalated_to?: string;
  delegated_to?: string;
  reason?: string;
  suggested_alternative?: unknown;
  contract?: unknown;
  events: ProtocolReplayNegotiationEvent[];
  source_envelope_ids: string[];
};

export type ProtocolReplaySquadAction = "create" | "join" | "leave" | "role.assign" | "dissolve";

export type ProtocolReplaySquadStatus = "active" | "dissolved" | "unknown";

export type ProtocolReplaySquadMember = {
  agent_id: string;
  role?: string;
  capabilities: string[];
  status: "active" | "left";
  joined_at?: string;
  left_at?: string;
  source_envelope_ids: string[];
};

export type ProtocolReplaySquadEvent = {
  envelope_id: string;
  action: ProtocolReplaySquadAction;
  at: string;
  from?: string;
  member_id?: string;
  role?: string;
  required_capabilities: string[];
  reason?: string;
};

export type ProtocolReplaySquad = {
  squad_id: string;
  task_id?: string;
  status: ProtocolReplaySquadStatus;
  leader_agent_id?: string;
  objective?: string;
  risk_level?: string;
  cache_profile?: unknown;
  ownership_lease?: unknown;
  review_gate?: unknown;
  final_result_aggregator?: unknown;
  candidates?: unknown[];
  members: ProtocolReplaySquadMember[];
  events: ProtocolReplaySquadEvent[];
  source_envelope_ids: string[];
};

export type ProtocolReplayCheckpoint = {
  envelope_id: string;
  at: string;
  summary?: string;
  artifact?: string;
  payload: unknown;
};

export type ProtocolReplayResult = {
  envelope_id: string;
  at: string;
  status?: string;
  summary?: string;
  content?: string;
  output_ref?: string;
  payload: unknown;
};

export type ProtocolReplayActor = {
  actor_id: string;
  kind: AgentActorRecord["kind"];
  status: AgentActorRecord["status"];
  heartbeat_state: AgentActorRecord["heartbeat_state"];
  current_task_id?: string;
  current_worker_id?: string;
  current_session_id?: string;
};

export type ProtocolReplayBlackboardReview = {
  entry_id: string;
  proposal_id: string;
  reviewer?: string;
  verdict?: string;
  created_at: string;
  source_envelope_ids: string[];
};

export type ProtocolReplayBlackboardDecision = {
  entry_id: string;
  proposal_id: string;
  status: BlackboardDecisionStatus;
  decider?: string;
  policy?: BlackboardDecisionPolicy;
  policy_status?: BlackboardDecisionPolicyStatus;
  waiting_for?: string[];
  votes?: BlackboardDecisionVote[];
  outcome?: BlackboardDecisionOutcome;
  supersedes_decision_id?: string;
  created_at: string;
  source_envelope_ids: string[];
};

export type ProtocolReplayBlackboardProposal = {
  proposal_id: string;
  entry_id: string;
  key: string;
  task_id?: string;
  proposed_by?: string;
  claim_key?: string;
  target_key?: string;
  status: BlackboardDecisionStatus | "unknown";
  policy?: BlackboardDecisionPolicy;
  policy_status?: BlackboardDecisionPolicyStatus;
  waiting_for?: string[];
  votes?: BlackboardDecisionVote[];
  outcome?: BlackboardDecisionOutcome;
  supersedes_decision_id?: string;
  created_at: string;
  source_envelope_ids: string[];
  reviews: ProtocolReplayBlackboardReview[];
  decisions: ProtocolReplayBlackboardDecision[];
  result_entry_ids: string[];
};

export type ProtocolReplayBlackboard = {
  total: number;
  claims: number;
  proposals: number;
  decisions: number;
  results: number;
  evidence: number;
  entries: Array<{
    entry_id: string;
    key: string;
    type: BlackboardEntry["type"];
    task_id?: string;
    created_by?: string;
    tags: string[];
  }>;
  decision_history: ProtocolReplayBlackboardDecision[];
  unresolved_proposals: ProtocolReplayBlackboardProposal[];
};

export type ProtocolReplayDeliverySummary = {
  total: number;
  by_status: Partial<Record<EnvelopeDeliveryStatus, number>>;
  queued: number;
  delivered: number;
  acked: number;
  failed: number;
  expired: number;
  superseded: number;
};

export type ProtocolReplaySnapshot = {
  schema_version: typeof SWARM_PROTOCOL_REPLAY_VERSION;
  generated_at: string;
  session_id?: string;
  workers: ProtocolReplayWorker[];
  handoffs: ProtocolReplayHandoff[];
  symphony: ProtocolReplaySymphonyClaim[];
  negotiations: ProtocolReplayNegotiation[];
  squads: ProtocolReplaySquad[];
  actors: ProtocolReplayActor[];
  blackboard: ProtocolReplayBlackboard;
  deliveries: ProtocolReplayDeliverySummary;
  envelope_count: number;
};

export type ProtocolReplaySnapshotCounts = {
  envelopes: number;
  workers: number;
  handoffs: number;
  symphony: number;
  negotiations: number;
  squads: number;
  actors: number;
  blackboard: number;
  deliveries: number;
};

export type ProtocolReplayDiffIssue = {
  severity: "warning" | "error";
  source: "snapshot" | "worker" | "handoff" | "symphony" | "negotiation" | "squad" | "actor" | "blackboard" | "delivery";
  path: string;
  code: "missing_in_live" | "missing_in_replay" | "count_mismatch" | "value_mismatch";
  message: string;
  live?: unknown;
  replay?: unknown;
};

export type ProtocolReplayDiff = {
  schema_version: "swarm.protocol_replay.diff.v1";
  generated_at: string;
  session_id?: string;
  status: "pass" | "fail";
  replay_verdict: {
    forced: true;
    status: "pass" | "fail";
    reason: string;
  };
  summary: {
    issues: number;
    errors: number;
    warnings: number;
    live: ProtocolReplaySnapshotCounts;
    replay: ProtocolReplaySnapshotCounts;
  };
  issues: ProtocolReplayDiffIssue[];
};

export type ProtocolReplayInput = {
  sessionId?: string;
  generatedAt?: string;
  envelopes?: SwarmEnvelope[];
  deliveries?: EnvelopeDeliveryRecord[];
  actors?: AgentActorRecord[];
  blackboard?: BlackboardEntry[];
};

export type ProtocolReplayDiffInput = {
  live: ProtocolReplaySnapshot;
  replay: ProtocolReplaySnapshot;
  generatedAt?: string;
  sessionId?: string;
};

export type ProtocolMigrationAuditIssue = {
  severity: "info" | "warning" | "error";
  source: "worker" | "handoff" | "symphony" | "blackboard" | "delivery";
  id: string;
  code: string;
  message: string;
};

export type ProtocolMigrationAudit = {
  schema_version: "swarm.protocol_migration_audit.v1";
  generated_at: string;
  session_id?: string;
  status: "pass" | "warning" | "fail";
  summary: {
    issues: number;
    errors: number;
    warnings: number;
    replay_workers: number;
    direct_workers: number;
    replay_handoffs: number;
    direct_handoffs: number;
    replay_symphony_claims: number;
    direct_symphony_claims: number;
  };
  issues: ProtocolMigrationAuditIssue[];
};

export type ProtocolMigrationAuditInput = ProtocolReplayInput & {
  replay?: ProtocolReplaySnapshot;
  workers?: WorkerRecord[];
  handoffs?: HandoffSessionRecord[];
  symphonyClaims?: SymphonyClaimRecord[];
};

export type ReplaySquadAddress = AgentAddress & { capabilities?: string[] };
