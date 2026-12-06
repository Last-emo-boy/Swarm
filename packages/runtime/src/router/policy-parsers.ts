import type { AgentAddress, BlackboardDecisionPolicy, BlackboardDecisionPolicyStatus, BlackboardDecisionStatus, BlackboardDecisionVote, BlackboardEntry, RiskClass, SwarmEnvelope } from "@swarm/protocol";
import type { ConsensusVote, NegotiationAction, SquadAction } from "./types.js";
import { addressLabel, agentAddressField, blackboardDecisionFinalStatus, booleanField, isRecord, numberField, positiveIntegerField, recordPayload, stringArrayField, stringField, uniqueStrings } from "./field-parsers.js";

export function isNegotiationEnvelope(type: SwarmEnvelope["type"]): boolean {
  return negotiationActionFromType(type) !== undefined;
}

export function negotiationActionFromType(type: SwarmEnvelope["type"]): NegotiationAction | undefined {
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

export function negotiationIdFromEnvelope(envelope: SwarmEnvelope): string | undefined {
  const payload = isRecord(envelope.payload) ? envelope.payload : {};
  return stringField(payload.negotiation_id ?? payload.negotiationId) ??
    envelope.correlation_id ??
    envelope.task_id;
}

export function negotiationDelegationChain(envelope: SwarmEnvelope, payload: Record<string, unknown>): string[] {
  const fromPayload = stringArrayField(payload.delegation_chain ?? payload.delegationChain) ?? [];
  const fromAuth = Array.isArray(envelope.auth?.delegation_chain)
    ? envelope.auth.delegation_chain.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : [];
  return uniqueStrings([
    ...fromAuth,
    ...fromPayload,
    stringField(payload.previous_delegate ?? payload.previousDelegate),
    envelope.from.agent_id
  ]);
}

export function hasSuggestedAlternative(payload: Record<string, unknown>): boolean {
  const value = payload.suggested_alternative ?? payload.suggestedAlternative ?? payload.alternative ?? payload.delegate_to ?? payload.delegateTo;
  if (typeof value === "string") {
    return value.trim().length > 0;
  }
  return isRecord(value);
}

export function negotiationValueFromEnvelope(envelope: SwarmEnvelope, patch: Record<string, unknown>): Record<string, unknown> {
  const payload = isRecord(envelope.payload) ? envelope.payload : {};
  return {
    ...payload,
    ...patch,
    from: envelope.from,
    to: envelope.to,
    source_envelope_id: envelope.id,
    correlation_id: envelope.correlation_id,
    reply_to: envelope.reply_to
  };
}

export function isSquadEnvelope(type: SwarmEnvelope["type"]): boolean {
  return squadActionFromType(type) !== undefined;
}

export function squadActionFromType(type: SwarmEnvelope["type"]): SquadAction | undefined {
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

export function squadIdFromEnvelope(envelope: SwarmEnvelope): string | undefined {
  const payload = isRecord(envelope.payload) ? envelope.payload : {};
  return stringField(payload.squad_id ?? payload.squadId) ??
    envelope.correlation_id ??
    envelope.task_id;
}

export function squadLeaderAddress(envelope: SwarmEnvelope, payload: Record<string, unknown>): AgentAddress {
  return agentAddressField(payload.leader ?? payload.leader_agent ?? payload.leaderAgent ?? payload.owner ?? payload.coordinator) ??
    envelope.from;
}

export function squadMemberAddress(payload: Record<string, unknown>): AgentAddress | undefined {
  return agentAddressField(payload.member ?? payload.member_agent ?? payload.memberAgent ?? payload.actor ?? payload.assignee ?? payload.agent);
}

export function squadMembersFromPayload(payload: Record<string, unknown>): AgentAddress[] {
  return squadMemberPayloads(payload).map(agentAddressField).filter((member): member is AgentAddress => Boolean(member));
}

export function squadMemberPayloads(payload: Record<string, unknown>): Record<string, unknown>[] {
  const members = payload.members;
  return Array.isArray(members)
    ? members.filter((member): member is Record<string, unknown> => isRecord(member))
    : [];
}

export function squadRolesFromPayload(payload: Record<string, unknown>): Array<Record<string, unknown>> {
  const roles = payload.roles ?? payload.role_assignments ?? payload.roleAssignments;
  return Array.isArray(roles)
    ? roles.filter((item): item is Record<string, unknown> => isRecord(item))
    : [];
}

export function squadRequiredCapabilities(payload: Record<string, unknown>): string[] {
  const member = isRecord(payload.member) ? payload.member : {};
  return uniqueStrings([
    ...(stringArrayField(payload.required_capabilities ?? payload.requiredCapabilities) ?? []),
    ...(stringArrayField(payload.capabilities) ?? []),
    ...(stringArrayField(member.required_capabilities ?? member.requiredCapabilities) ?? []),
    ...(stringArrayField(member.capabilities) ?? [])
  ]);
}

export function squadStatusForAction(action: SquadAction): string {
  switch (action) {
    case "create":
    case "join":
    case "role.assign":
      return "active";
    case "leave":
      return "member_left";
    case "dissolve":
      return "dissolved";
  }
}

export function squadValueFromEnvelope(envelope: SwarmEnvelope, patch: Record<string, unknown>): Record<string, unknown> {
  const payload = isRecord(envelope.payload) ? envelope.payload : {};
  return {
    ...payload,
    ...patch,
    from: envelope.from,
    to: envelope.to,
    source_envelope_id: envelope.id,
    correlation_id: envelope.correlation_id,
    reply_to: envelope.reply_to
  };
}

export function uniqueSquadAddresses(values: Array<{ address?: AgentAddress; requiredCapabilities?: string[] }>): Array<{ address: AgentAddress; requiredCapabilities: string[] }> {
  const byKey = new Map<string, { address: AgentAddress; requiredCapabilities: string[] }>();
  for (const value of values) {
    const address = value.address;
    if (!address) {
      continue;
    }
    const key = address.agent_id ?? address.role ?? address.capability;
    if (!key) {
      continue;
    }
    const existing = byKey.get(key);
    if (existing) {
      existing.address = {
        agent_id: existing.address.agent_id ?? address.agent_id,
        role: existing.address.role ?? address.role,
        capability: existing.address.capability ?? address.capability
      };
      existing.requiredCapabilities = uniqueStrings([...existing.requiredCapabilities, ...(value.requiredCapabilities ?? [])]);
      continue;
    }
    byKey.set(key, {
      address,
      requiredCapabilities: uniqueStrings(value.requiredCapabilities ?? [])
    });
  }
  return [...byKey.values()];
}

export function decisionPolicyFromPayload(
  payload: Record<string, unknown>,
  options: { defaultMode?: boolean } = {}
): BlackboardDecisionPolicy | undefined {
  const embedded = decisionPolicyFromUnknown(payload.decision_policy ?? payload.decisionPolicy ?? payload.policy);
  if (embedded) {
    return embedded;
  }
  const explicitMode = decisionPolicyModeField(
    payload.mode ??
    payload.decision_mode ??
    payload.decisionMode ??
    payload.approval_mode ??
    payload.approvalMode
  );
  if (explicitMode) {
    return policyFromPayloadFields(payload, explicitMode);
  }
  if (options.defaultMode === false) {
    return undefined;
  }
  return defaultDecisionPolicy(payload);
}

export function decisionPolicyFromUnknown(value: unknown): BlackboardDecisionPolicy | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const mode = decisionPolicyModeField(
    value.mode ??
    value.decision_mode ??
    value.decisionMode ??
    value.approval_mode ??
    value.approvalMode
  );
  if (!mode) {
    return undefined;
  }
  return policyFromPayloadFields(value, mode);
}

export function defaultDecisionPolicy(payload: Record<string, unknown>): BlackboardDecisionPolicy {
  const riskLevel = riskClassField(payload.risk_level ?? payload.riskLevel ?? payload.risk_class ?? payload.riskClass);
  const requiredReviewers = stringArrayField(payload.required_reviewers ?? payload.requiredReviewers ?? payload.reviewers);
  const quorum = positiveIntegerField(payload.quorum ?? payload.required_quorum ?? payload.requiredQuorum);
  const timeoutMs = positiveIntegerField(payload.timeout_ms ?? payload.timeoutMs);
  const trust = stringField(payload.capability_trust ?? payload.capabilityTrust ?? payload.trust)?.toLowerCase();
  const fileScope = stringArrayField(payload.file_scope ?? payload.fileScope ?? payload.scope);
  const fallbackStatus = blackboardDecisionFinalStatus(payload.fallback_status ?? payload.fallbackStatus) ?? "rejected";
  if (riskLevel === "r3" || riskLevel === "r4") {
    return {
      mode: "user_approval",
      risk_level: riskLevel,
      user_approval_required: true,
      reason: "High risk proposals require user approval by default."
    };
  }
  if (requiredReviewers?.length) {
    return {
      mode: "reviewer_approval",
      risk_level: riskLevel,
      required_reviewers: requiredReviewers,
      reason: "Proposal requested reviewer approval."
    };
  }
  if (quorum) {
    return {
      mode: "quorum",
      risk_level: riskLevel,
      quorum,
      reason: "Proposal requested quorum approval."
    };
  }
  if (timeoutMs) {
    return {
      mode: "timeout_fallback",
      risk_level: riskLevel,
      timeout_ms: timeoutMs,
      fallback_status: fallbackStatus,
      reason: "Proposal requested timeout fallback."
    };
  }
  if (trust === "low" || trust === "untrusted" || trust === "unknown") {
    return {
      mode: "reviewer_approval",
      risk_level: riskLevel,
      reason: `Capability trust ${trust} requires reviewer approval.`
    };
  }
  if ((fileScope?.length ?? 0) > 3) {
    return {
      mode: "reviewer_approval",
      risk_level: riskLevel,
      reason: "Broad file scope requires reviewer approval."
    };
  }
  return {
    mode: "single_owner",
    risk_level: riskLevel,
    reason: "Low risk proposal can be finalized by a single owner."
  };
}

function policyFromPayloadFields(payload: Record<string, unknown>, mode: BlackboardDecisionPolicy["mode"]): BlackboardDecisionPolicy {
  const requiredReviewers = stringArrayField(payload.required_reviewers ?? payload.requiredReviewers ?? payload.reviewers);
  const policy: BlackboardDecisionPolicy = {
    mode,
    risk_level: riskClassField(payload.risk_level ?? payload.riskLevel ?? payload.risk_class ?? payload.riskClass),
    required_reviewers: requiredReviewers,
    quorum: positiveIntegerField(payload.quorum ?? payload.required_quorum ?? payload.requiredQuorum) ?? (mode === "quorum" ? 2 : undefined),
    timeout_ms: positiveIntegerField(payload.timeout_ms ?? payload.timeoutMs),
    fallback_status: blackboardDecisionFinalStatus(payload.fallback_status ?? payload.fallbackStatus) ?? (mode === "timeout_fallback" ? "rejected" : undefined),
    user_approval_required: booleanField(payload.user_approval_required ?? payload.userApprovalRequired) ?? (mode === "user_approval" ? true : undefined),
    reason: stringField(payload.reason ?? payload.policy_reason ?? payload.policyReason)
  };
  return compactDecisionPolicy(policy);
}

function compactDecisionPolicy(policy: BlackboardDecisionPolicy): BlackboardDecisionPolicy {
  return Object.fromEntries(
    Object.entries(policy).filter(([, value]) => value !== undefined && (!Array.isArray(value) || value.length > 0))
  ) as BlackboardDecisionPolicy;
}

function decisionPolicyModeField(value: unknown): BlackboardDecisionPolicy["mode"] | undefined {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : undefined;
  switch (normalized) {
    case "single_owner":
    case "single-owner":
    case "owner":
      return "single_owner";
    case "reviewer_approval":
    case "reviewer-approval":
    case "reviewer":
      return "reviewer_approval";
    case "quorum":
      return "quorum";
    case "user_approval":
    case "user-approval":
    case "user":
      return "user_approval";
    case "timeout_fallback":
    case "timeout-fallback":
    case "timeout":
      return "timeout_fallback";
    default:
      return undefined;
  }
}

function riskClassField(value: unknown): RiskClass | undefined {
  return value === "r0" || value === "r1" || value === "r2" || value === "r3" || value === "r4"
    ? value
    : undefined;
}

export function decisionPolicyInitialStatus(policy: BlackboardDecisionPolicy): BlackboardDecisionPolicyStatus {
  return policy.mode === "single_owner" ? "satisfied" : "waiting";
}

export function decisionWaitingFor(policy: BlackboardDecisionPolicy, votes: BlackboardDecisionVote[] = []): string[] {
  switch (policy.mode) {
    case "single_owner":
      return [];
    case "reviewer_approval": {
      const approvals = votes.filter((vote) => isApproveVote(vote.vote)).map((vote) => vote.voter).filter((voter): voter is string => Boolean(voter));
      const required = policy.required_reviewers ?? [];
      if (required.length > 0) {
        return required.filter((reviewer) => !approvals.includes(reviewer));
      }
      return approvals.length > 0 ? [] : ["reviewer"];
    }
    case "quorum": {
      const quorum = policy.quorum ?? 1;
      const approvals = votes.filter((vote) => isApproveVote(vote.vote)).length;
      return approvals >= quorum ? [] : [`quorum:${approvals}/${quorum}`];
    }
    case "user_approval":
      return ["user"];
    case "timeout_fallback":
      return [`timeout:${policy.timeout_ms ?? 0}`];
  }
}

export function proposalValueWithPolicy(value: unknown, policy: BlackboardDecisionPolicy, policyStatus: BlackboardDecisionPolicyStatus): Record<string, unknown> {
  const base = recordPayload(value);
  return {
    ...("value" in base || isRecord(value) || value === undefined ? base : { value }),
    decision_policy: policy,
    decision_policy_status: policyStatus,
    decision_waiting_for: decisionWaitingFor(policy)
  };
}

export function decisionValueWithPolicy(value: unknown, input: {
  requestedStatus: BlackboardDecisionStatus;
  finalStatus: BlackboardDecisionStatus;
  policy: BlackboardDecisionPolicy;
  policyStatus: BlackboardDecisionPolicyStatus;
  waitingFor: string[];
  votes: BlackboardDecisionVote[];
  reason?: string;
  supersedesDecisionId?: string;
}): Record<string, unknown> {
  const base = recordPayload(value);
  return {
    ...("value" in base || isRecord(value) || value === undefined ? base : { value }),
    requested_status: input.requestedStatus,
    status: input.finalStatus,
    decision_policy: input.policy,
    decision_policy_status: input.policyStatus,
    decision_waiting_for: input.waitingFor,
    decision_votes: input.votes,
    decision_outcome: {
      status: input.finalStatus,
      reason: input.reason,
      votes: input.votes,
      policy_status: input.policyStatus,
      supersedes_decision_id: input.supersedesDecisionId
    },
    supersedes_decision_id: input.supersedesDecisionId
  };
}

export function decisionVotesFromPayload(payload: Record<string, unknown>): BlackboardDecisionVote[] {
  const votes = Array.isArray(payload.votes) ? payload.votes : Array.isArray(payload.decision_votes) ? payload.decision_votes : [];
  const parsed = votes
    .map(decisionVoteFromUnknown)
    .filter((vote): vote is BlackboardDecisionVote => Boolean(vote));
  const single = decisionVoteFromUnknown({
    vote: payload.vote ?? payload.verdict ?? payload.approval,
    voter: payload.voter ?? payload.reviewer ?? payload.approved_by ?? payload.approvedBy,
    confidence: payload.confidence,
    reason: payload.reason,
    source_envelope_id: payload.source_envelope_id ?? payload.sourceEnvelopeId
  });
  return single ? [...parsed, single] : parsed;
}

function decisionVoteFromUnknown(value: unknown): BlackboardDecisionVote | undefined {
  if (typeof value === "string") {
    return { vote: normalizeDecisionVote(value) };
  }
  if (!isRecord(value)) {
    return undefined;
  }
  const vote = stringField(value.vote ?? value.verdict ?? value.decision ?? value.approval);
  if (!vote) {
    return undefined;
  }
  return {
    voter: stringField(value.voter ?? value.agent_id ?? value.agentId ?? value.reviewer ?? value.user),
    vote: normalizeDecisionVote(vote),
    confidence: numberField(value.confidence),
    reason: stringField(value.reason),
    source_envelope_id: stringField(value.source_envelope_id ?? value.sourceEnvelopeId)
  };
}

export function decisionVoteFromReviewEntry(entry: BlackboardEntry): BlackboardDecisionVote {
  const value = recordPayload(entry.value);
  const verdict = stringField(value.verdict) ?? stringField(entry.metadata?.decision_status) ?? "abstain";
  return {
    voter: addressLabel(entry.created_by),
    vote: normalizeDecisionVote(verdict),
    confidence: numberField(value.confidence),
    reason: stringField(value.reason),
    source_envelope_id: entry.metadata?.source_envelope_id
  };
}

export function decisionVoteFromConsensusVote(vote: ConsensusVote): BlackboardDecisionVote {
  return {
    voter: addressLabel(vote.from),
    vote: normalizeDecisionVote(vote.vote),
    confidence: vote.confidence,
    reason: vote.reason
  };
}

function normalizeDecisionVote(value: string): BlackboardDecisionVote["vote"] {
  if (isApproveVote(value)) {
    return "approve";
  }
  if (isRejectVote(value) || value.trim().toLowerCase() === "needs_revision") {
    return "reject";
  }
  return value.trim().toLowerCase() || "abstain";
}

export function userApprovalSatisfied(payload: Record<string, unknown>, actor: AgentAddress): boolean {
  const approval = isRecord(payload.user_approval) ? payload.user_approval : {};
  const status = stringField(payload.approval_status ?? approval.status)?.toLowerCase();
  const actorLabelValue = addressLabel(actor)?.toLowerCase();
  return payload.user_approved === true ||
    status === "approved" ||
    actorLabelValue === "user";
}

export function timeoutFallbackSatisfied(payload: Record<string, unknown>): boolean {
  return payload.timeout_elapsed === true ||
    payload.fallback_triggered === true ||
    payload.timeout_fallback === true;
}

export function consensusResult(votes: ConsensusVote[], mode = "majority_vote", quorum?: number): {
  mode: string;
  decision?: "approve" | "reject";
  approvals: number;
  rejections: number;
  abstentions: number;
  quorum?: number;
} {
  const approvals = votes.filter((vote) => isApproveVote(vote.vote)).length;
  const rejections = votes.filter((vote) => isRejectVote(vote.vote)).length;
  const abstentions = Math.max(0, votes.length - approvals - rejections);
  const effectiveQuorum = quorum ?? (mode === "quorum" ? 2 : undefined);
  const decision = effectiveQuorum
    ? approvals >= effectiveQuorum && approvals > rejections
      ? "approve"
      : rejections >= effectiveQuorum || (votes.length >= effectiveQuorum && rejections > approvals)
        ? "reject"
        : undefined
    : mode === "unanimous"
    ? approvals > 0 && rejections === 0 && abstentions === 0
      ? "approve"
      : rejections > 0
        ? "reject"
        : undefined
    : approvals > rejections
      ? "approve"
      : rejections > approvals
        ? "reject"
        : undefined;
  const result: {
    mode: string;
    decision?: "approve" | "reject";
    approvals: number;
    rejections: number;
    abstentions: number;
  } = { mode, decision, approvals, rejections, abstentions };
  return effectiveQuorum ? { ...result, quorum: effectiveQuorum } : result;
}

export function isApproveVote(value: string): boolean {
  return ["approve", "approved", "yes", "accept", "pass"].includes(value.trim().toLowerCase());
}

export function isRejectVote(value: string): boolean {
  return ["reject", "rejected", "no", "deny", "fail"].includes(value.trim().toLowerCase());
}
