import type { BlackboardCollaborationKind, BlackboardCollaborationMetadata, BlackboardDecisionStatus, SwarmTask } from "@swarm/protocol";
import type { ArtifactStore } from "@swarm/storage";
import type { BlackboardStore } from "@swarm/storage";
import type { AgentActorStore } from "@swarm/storage";
import type { EnvelopeDeliveryStore } from "@swarm/storage";
import type { HandoffStore, HandoffSessionRecord } from "@swarm/storage";
import type { TaskStateStore } from "@swarm/storage";
import type { TraceStore } from "@swarm/storage";
import type { RuntimeEvents } from "../events.js";
import type { AgentRegistry, RegisteredAgent } from "../registry.js";
import type { AgentAddress, BlackboardDecisionPolicy, BlackboardDecisionPolicyStatus, BlackboardDecisionVote, BlackboardEntry, SwarmEnvelope } from "@swarm/protocol";
import type { CapabilityCandidateEvaluation } from "@swarm/tooling/extensions";

export type RequestOptions = {
  expect: SwarmEnvelope["type"][];
  timeout_ms: number;
};

export type BidSubmission = {
  from: AgentAddress;
  task_id?: string;
  confidence?: number;
  cache_score?: number;
  estimated_time_ms?: number;
  estimated_cost?: number;
  lease_source_envelope_id?: string;
  reason?: string;
};

export type ConsensusVote = {
  from: AgentAddress;
  vote: string;
  confidence?: number;
  reason?: string;
};

export type DecisionPolicyEvaluation = {
  allowed: boolean;
  policy: BlackboardDecisionPolicy;
  policyStatus: BlackboardDecisionPolicyStatus;
  waitingFor: string[];
  votes: BlackboardDecisionVote[];
  reason: string;
};

export type NegotiationAction = "propose" | "counter" | "accept" | "decline" | "delegate" | "escalate";

export type NegotiationProjectionResult = {
  status: "projected";
} | {
  status: "invalid" | "blocked";
  reason: string;
};

export type SquadAction = "create" | "join" | "leave" | "role.assign" | "dissolve";

export type SquadValidationResult = {
  status: "accepted";
  evaluation?: CapabilityCandidateEvaluation;
} | {
  status: "rejected";
  reason: string;
  evaluation?: CapabilityCandidateEvaluation;
};

export type TaskOwnershipAcquireResult = {
  status: "claimed";
  claims: BlackboardEntry[];
} | {
  status: "conflict";
  reason: string;
  conflict: BlackboardEntry;
  claims: BlackboardEntry[];
};

export type HandoffOwnershipAcquireResult = {
  status: "claimed";
  claims: BlackboardEntry[];
} | {
  status: "conflict";
  reason: string;
  conflict: BlackboardEntry;
  claims: BlackboardEntry[];
};

export interface RouterHost {
  readonly processedKeys: Map<string, string>;
  readonly pendingBids: Map<string, BidSubmission[]>;
  readonly pendingConsensus: Map<string, ConsensusVote[]>;
  readonly registry: AgentRegistry;
  readonly traceStore: TraceStore;
  readonly events: RuntimeEvents;
  readonly blackboard?: BlackboardStore;
  readonly artifacts?: ArtifactStore;
  readonly taskStates?: TaskStateStore;
  readonly deliveries?: EnvelopeDeliveryStore;
  readonly actors?: AgentActorStore;
  readonly handoffs?: HandoffStore;
  dispatch(envelope: SwarmEnvelope): Promise<void>;
  receive(envelope: SwarmEnvelope): void;
  request<T = unknown>(envelope: SwarmEnvelope, options: RequestOptions): Promise<SwarmEnvelope<T>>;
  record(envelope: SwarmEnvelope): void;
  assertAutonomyAllowed(envelope: SwarmEnvelope): void;
  checkAutonomy(envelope: SwarmEnvelope): any;
  recordRouterDelivery(envelope: SwarmEnvelope): void;
  recordReceivedDelivery(envelope: SwarmEnvelope): void;
  resolveTargets(envelope: SwarmEnvelope): RegisteredAgent[];
  handleSwarmLifecycle(envelope: SwarmEnvelope): void;
  handleAgentRegister(envelope: SwarmEnvelope): void;
  handleAgentUpdateStatus(envelope: SwarmEnvelope): void;
  handleCapabilityQuery(envelope: SwarmEnvelope): void;
  handleUserMessage(envelope: SwarmEnvelope): void;
  handleBlackboardWrite(envelope: SwarmEnvelope): void;
  handleBlackboardCollaborationEnvelope(envelope: SwarmEnvelope): void;
  writeBlackboardCollaboration(input: {
    kind: BlackboardCollaborationKind;
    payload: Record<string, unknown>;
    envelope: SwarmEnvelope;
    swarmId: string;
    sessionId: string;
    taskId?: string;
    actor: AgentAddress;
    metadata: BlackboardCollaborationMetadata;
  }): BlackboardEntry;
  blackboardMetadataFromEnvelope(envelope: SwarmEnvelope, payload: Record<string, unknown>): BlackboardCollaborationMetadata;
  handleBlackboardRead(envelope: SwarmEnvelope): void;
  handleBlackboardUpdate(envelope: SwarmEnvelope): void;
  handleBlackboardLock(envelope: SwarmEnvelope): void;
  handleBlackboardUnlock(envelope: SwarmEnvelope): void;
  emitBlackboardNotifications(entry: BlackboardEntry, sourceEnvelope: SwarmEnvelope): void;
  handleBidSubmit(envelope: SwarmEnvelope): void;
  handleBidAward(envelope: SwarmEnvelope): Promise<void>;
  handleConsensusVote(envelope: SwarmEnvelope): void;
  decisionPolicyForProposal(sessionId: string, proposalId: string, payload: Record<string, unknown>): BlackboardDecisionPolicy;
  evaluateDecisionPolicy(input: {
    sessionId: string;
    proposalId: string;
    payload: Record<string, unknown>;
    actor: AgentAddress;
    requestedStatus: Extract<BlackboardDecisionStatus, "accepted" | "rejected" | "superseded">;
  }): DecisionPolicyEvaluation;
  decisionVotesForProposal(sessionId: string, proposalId: string): BlackboardDecisionVote[];
  handleTaskCreate(envelope: SwarmEnvelope): void;
  handleTaskCancel(envelope: SwarmEnvelope): void;
  acquireTaskOwnership(envelope: SwarmEnvelope, owner: AgentAddress): TaskOwnershipAcquireResult;
  releaseTaskOwnership(envelope: SwarmEnvelope, owner: AgentAddress, reason: string): void;
  projectHandoffRequest(envelope: SwarmEnvelope): void;
  projectNegotiationEnvelope(envelope: SwarmEnvelope): NegotiationProjectionResult;
  validateNegotiationDelegation(envelope: SwarmEnvelope, payload: Record<string, unknown>): string | undefined;
  recordNegotiationDecision(envelope: SwarmEnvelope, negotiationId: string, status: Extract<BlackboardDecisionStatus, "accepted" | "rejected" | "superseded">, input: {
      action: NegotiationAction;
      value: unknown;
      tags: string[];
      reason?: string;
    }): BlackboardEntry | undefined;
  handleSquadEnvelope(envelope: SwarmEnvelope): void;
  squadCandidateEvaluations(envelope: SwarmEnvelope, payload: Record<string, unknown>): Array<Record<string, unknown>>;
  validateSquadEnvelope(envelope: SwarmEnvelope, payload: Record<string, unknown>, action: SquadAction): SquadValidationResult;
  writeSquadDecision(envelope: SwarmEnvelope, squadId: string, input: {
      action: SquadAction;
      status: string;
      value: unknown;
      reason?: string;
    }): BlackboardEntry;
  releaseSquadClaim(envelope: SwarmEnvelope, squadId: string, payload: Record<string, unknown>): BlackboardEntry | undefined;
  projectHandoffProtocolReceive(envelope: SwarmEnvelope): HandoffOwnershipAcquireResult;
  acquireHandoffOwnership(envelope: SwarmEnvelope, handoff: HandoffSessionRecord, owner: AgentAddress): HandoffOwnershipAcquireResult;
  releaseHandoffOwnership(envelope: SwarmEnvelope, handoff: HandoffSessionRecord, owner: AgentAddress, reason: string): void;
  handoffOwnershipClaimKeys(envelope: SwarmEnvelope, handoff: HandoffSessionRecord): string[];
  recordHandoffConflictDecision(envelope: SwarmEnvelope, handoff: HandoffSessionRecord, owner: AgentAddress, claimKey: string, reason: string, conflict: BlackboardEntry): void;
  recordOwnershipConflictDecision(envelope: SwarmEnvelope, owner: AgentAddress, claimKey: string, reason: string, conflict: BlackboardEntry): void;
  taskContractFromEnvelope(envelope: SwarmEnvelope): {
    write_policy?: "read_only" | "scoped_write" | "workspace_write";
    file_scope: string[];
  };
  taskOwnershipClaimKeys(envelope: SwarmEnvelope, contract: { write_policy?: "read_only" | "scoped_write" | "workspace_write"; file_scope: string[] }): string[];
  taskFromEnvelope(envelope: SwarmEnvelope, status: SwarmTask["status"], taskId?: any, assignedTo?: AgentAddress): SwarmTask;
  updateTaskStateFromTaskEnvelope(envelope: SwarmEnvelope, status: SwarmTask["status"], options?: {
      assigned_to?: AgentAddress;
      last_error?: string;
    }): void;
  handleArtifactCreate(envelope: SwarmEnvelope): void;
  handleArtifactUpdate(envelope: SwarmEnvelope): void;
  selectBlackboardEntries(sessionId: string, payload: Record<string, unknown>): BlackboardEntry[];
  applyBlackboardLimit(entries: BlackboardEntry[], limit: number | undefined): BlackboardEntry[];
  ackReply<T>(envelope: SwarmEnvelope, intent: string, payload: T): SwarmEnvelope<T>;
  errorReply(envelope: SwarmEnvelope, errorCode: string, message: string): SwarmEnvelope;
}
