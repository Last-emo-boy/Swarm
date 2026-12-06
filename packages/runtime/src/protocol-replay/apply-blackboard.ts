import type { BlackboardEntry } from "@swarm/protocol";
import type { ProtocolReplayBlackboard, ProtocolReplayBlackboardDecision, ProtocolReplayBlackboardProposal, ProtocolReplaySquad, ProtocolReplaySymphonyClaim } from "./types.js";
import { actorLabel, addressFromPayload, blackboardDecisionStatus, blackboardSourceEnvelopeIds, decisionOutcomeFromEntry, decisionPolicyFromEntry, decisionPolicyStatusFromEntry, decisionSupersedesIdFromEntry, decisionVotesFromEntry, decisionWaitingForFromEntry, enrichSquadFromPayload, isFinalBlackboardDecisionStatus, markSquadMemberLeft, proposalIdFromKey, recordPayload, squadActionFromMetadata, squadIdFromBlackboardKey, squadMemberFromPayload, squadMembersFromPayload, squadRolesFromPayload, stringArray, stringField, uniqueStrings, upsertSquadMember } from "./helpers.js";

export function applyBlackboardToSymphony(symphony: Map<string, ProtocolReplaySymphonyClaim>, entry: BlackboardEntry): void {
  const tags = entry.tags ?? [];
  const value = recordPayload(entry.value);
  const workItemKey = stringField(value.work_item_key ?? value.workItemKey);
  const claimKey = stringField(value.claim_key ?? value.claimKey) ?? workItemKey;
  if (!claimKey || (!tags.includes("symphony") && !tags.includes("claim") && !entry.key.includes("symphony"))) {
    return;
  }
  const claim = symphony.get(claimKey) ?? {
    claim_key: claimKey,
    work_item_key: workItemKey,
    session_id: entry.session_id,
    owner_id: entry.created_by.agent_id,
    status: "observed",
    source_envelope_ids: []
  };
  claim.work_item_key = workItemKey ?? claim.work_item_key;
  claim.owner_id = stringField(value.owner_id ?? value.ownerId) ?? entry.created_by.agent_id ?? claim.owner_id;
  claim.status = stringField(value.status) ?? (entry.type === "decision" ? "decided" : claim.status);
  symphony.set(claimKey, claim);
}

export function applyBlackboardToSquads(squads: Map<string, ProtocolReplaySquad>, entry: BlackboardEntry): void {
  const metadata = entry.metadata ?? {};
  const tags = entry.tags ?? [];
  const value = recordPayload(entry.value);
  const squadId = stringField(metadata.squad_id ?? metadata.squadId) ??
    (tags.includes("squad") ? squadIdFromBlackboardKey(entry.key) : undefined);
  if (!squadId) {
    return;
  }
  const action = squadActionFromMetadata(metadata, tags, value);
  const status = stringField(metadata.squad_status ?? metadata.squadStatus ?? value.status);
  const sourceEnvelopeId = stringField(metadata.source_envelope_id) ?? entry.entry_id;
  const leader = addressFromPayload(value.leader ?? value.leader_agent ?? value.leaderAgent ?? value.owner ?? value.coordinator) ??
    (stringField(metadata.owner_agent_id) ? { agent_id: stringField(metadata.owner_agent_id) } : undefined);
  const squad = squads.get(squadId) ?? {
    squad_id: squadId,
    task_id: entry.task_id,
    status: "unknown",
    leader_agent_id: leader ? actorLabel(leader) : undefined,
    objective: stringField(value.objective ?? value.summary),
    members: [],
    events: [],
    source_envelope_ids: []
  };
  squad.task_id = entry.task_id ?? squad.task_id;
  squad.leader_agent_id = (leader ? actorLabel(leader) : undefined) ?? squad.leader_agent_id;
  squad.objective = stringField(value.objective ?? value.summary) ?? squad.objective;
  enrichSquadFromPayload(squad, value);
  if (status === "dissolved") {
    squad.status = "dissolved";
  } else if (status === "active" || status === "member_left") {
    squad.status = squad.status === "dissolved" ? "dissolved" : "active";
  }
  if (leader) {
    upsertSquadMember(squad, leader, {
      role: leader.role ?? "leader",
      capabilities: stringArray(value.leader_capabilities ?? value.leaderCapabilities) ?? [],
      at: entry.created_at,
      envelopeId: sourceEnvelopeId
    });
  }
  for (const candidate of squadMembersFromPayload(value)) {
    upsertSquadMember(squad, candidate, {
      role: candidate.role,
      capabilities: candidate.capabilities ?? [],
      at: entry.created_at,
      envelopeId: sourceEnvelopeId
    });
  }
  for (const role of squadRolesFromPayload(value)) {
    const roleMember = addressFromPayload(role.member ?? role.agent ?? role.assignee) ??
      (stringField(role.agent_id ?? role.agentId) ? { agent_id: stringField(role.agent_id ?? role.agentId) } : undefined);
    if (roleMember) {
      upsertSquadMember(squad, roleMember, {
        role: stringField(role.role ?? role.role_id ?? role.roleId),
        capabilities: stringArray(role.required_capabilities ?? role.requiredCapabilities ?? role.capabilities) ?? [],
        at: entry.created_at,
        envelopeId: sourceEnvelopeId
      });
    }
  }
  const member = squadMemberFromPayload(value);
  const memberId = member ? actorLabel(member) : stringField(metadata.squad_member_id ?? metadata.squadMemberId);
  const requiredCapabilities = uniqueStrings([
    ...(stringArray(value.required_capabilities ?? value.requiredCapabilities) ?? []),
    ...(stringArray(value.capabilities) ?? []),
    ...(member?.capabilities ?? [])
  ]);
  if (member) {
    upsertSquadMember(squad, member, {
      role: stringField(value.role ?? value.role_id ?? value.roleId ?? metadata.squad_role ?? metadata.squadRole) ?? member.role,
      capabilities: requiredCapabilities,
      at: entry.created_at,
      envelopeId: sourceEnvelopeId
    });
  }
  if (action === "leave" && memberId) {
    markSquadMemberLeft(squad, memberId, entry.created_at, sourceEnvelopeId);
  }
  if (action === "dissolve" || status === "dissolved") {
    squad.status = "dissolved";
    for (const existing of squad.members) {
      existing.status = "left";
      existing.left_at = existing.left_at ?? entry.created_at;
      existing.source_envelope_ids = uniqueStrings([...existing.source_envelope_ids, sourceEnvelopeId]);
    }
  }
  if (action && !squad.events.some((event) => event.envelope_id === sourceEnvelopeId)) {
    squad.events.push({
      envelope_id: sourceEnvelopeId,
      action,
      at: entry.created_at,
      from: entry.created_by.agent_id ?? entry.created_by.role,
      member_id: memberId,
      role: stringField(value.role ?? value.role_id ?? value.roleId ?? metadata.squad_role ?? metadata.squadRole),
      required_capabilities: requiredCapabilities,
      reason: stringField(value.reason ?? value.message ?? value.summary)
    });
  }
  squad.source_envelope_ids.push(sourceEnvelopeId);
  squads.set(squadId, squad);
}

export function summarizeBlackboard(entries: BlackboardEntry[]): ProtocolReplayBlackboard {
  const orderedEntries = [...entries].sort((left, right) => left.created_at.localeCompare(right.created_at));
  const claimEntries = orderedEntries.filter((entry) => entry.metadata?.kind === "claim" || entry.key.includes("claim") || (entry.tags ?? []).includes("claim"));
  const proposalEntries = orderedEntries.filter((entry) => entry.metadata?.kind === "proposal" || entry.key.includes("proposal") || (entry.tags ?? []).includes("proposal"));
  const collaboration = summarizeBlackboardCollaboration(orderedEntries);
  return {
    total: orderedEntries.length,
    claims: claimEntries.length,
    proposals: proposalEntries.length,
    decisions: orderedEntries.filter((entry) => entry.type === "decision").length,
    results: orderedEntries.filter((entry) => entry.type === "result").length,
    evidence: orderedEntries.filter((entry) => entry.type === "evidence").length,
    entries: orderedEntries.map((entry) => ({
      entry_id: entry.entry_id,
      key: entry.key,
      type: entry.type,
      task_id: entry.task_id,
      created_by: entry.created_by.agent_id ?? entry.created_by.role,
      tags: entry.tags ?? []
    })),
    decision_history: collaboration.decision_history,
    unresolved_proposals: collaboration.unresolved_proposals
  };
}

function summarizeBlackboardCollaboration(entries: BlackboardEntry[]): {
  decision_history: ProtocolReplayBlackboardDecision[];
  unresolved_proposals: ProtocolReplayBlackboardProposal[];
} {
  const proposals = new Map<string, ProtocolReplayBlackboardProposal>();
  const decisionHistory: ProtocolReplayBlackboardDecision[] = [];

  for (const entry of entries) {
    const metadata = entry.metadata ?? {};
    const kind = metadata.kind;
    const proposalId = stringField(metadata.proposal_id) ?? proposalIdFromKey(entry.key);
    if ((kind === "proposal" || (entry.tags ?? []).includes("proposal")) && proposalId) {
      const proposal = ensureReplayProposal(proposals, proposalId, entry);
      proposal.claim_key = stringField(metadata.claim_key) ?? proposal.claim_key;
      proposal.target_key = stringField(metadata.target_key) ?? proposal.target_key;
      proposal.status = blackboardDecisionStatus(metadata.decision_status) ?? proposal.status;
      applyDecisionPolicyProjection(proposal, entry);
      proposal.source_envelope_ids = uniqueStrings([...proposal.source_envelope_ids, ...blackboardSourceEnvelopeIds(entry)]);
      continue;
    }

    if (kind === "review" && proposalId) {
      const proposal = ensureReplayProposal(proposals, proposalId, entry);
      const value = recordPayload(entry.value);
      proposal.reviews.push({
        entry_id: entry.entry_id,
        proposal_id: proposalId,
        reviewer: actorLabel(entry.created_by),
        verdict: stringField(value.verdict),
        created_at: entry.created_at,
        source_envelope_ids: blackboardSourceEnvelopeIds(entry)
      });
      if (proposal.status === "proposed" || proposal.status === "unknown") {
        proposal.status = "reviewed";
      }
      proposal.source_envelope_ids = uniqueStrings([...proposal.source_envelope_ids, ...blackboardSourceEnvelopeIds(entry)]);
      continue;
    }

    if (kind === "decision" && proposalId) {
      const status = blackboardDecisionStatus(metadata.decision_status) ?? blackboardDecisionStatus(recordPayload(entry.value).status);
      if (!status) {
        continue;
      }
      const decision: ProtocolReplayBlackboardDecision = {
        entry_id: entry.entry_id,
        proposal_id: proposalId,
        status,
        decider: actorLabel(entry.created_by),
        policy: decisionPolicyFromEntry(entry),
        policy_status: decisionPolicyStatusFromEntry(entry),
        waiting_for: decisionWaitingForFromEntry(entry),
        votes: decisionVotesFromEntry(entry),
        outcome: decisionOutcomeFromEntry(entry),
        supersedes_decision_id: decisionSupersedesIdFromEntry(entry),
        created_at: entry.created_at,
        source_envelope_ids: blackboardSourceEnvelopeIds(entry)
      };
      decisionHistory.push(decision);
      const proposal = ensureReplayProposal(proposals, proposalId, entry);
      proposal.decisions.push(decision);
      proposal.status = status;
      applyDecisionProjectionToProposal(proposal, decision);
      proposal.source_envelope_ids = uniqueStrings([...proposal.source_envelope_ids, ...decision.source_envelope_ids]);
      continue;
    }

    if (kind === "result" && proposalId) {
      const proposal = ensureReplayProposal(proposals, proposalId, entry);
      proposal.result_entry_ids = uniqueStrings([...proposal.result_entry_ids, entry.entry_id]);
      proposal.source_envelope_ids = uniqueStrings([...proposal.source_envelope_ids, ...blackboardSourceEnvelopeIds(entry)]);
    }
  }

  const unresolved = [...proposals.values()]
    .filter((proposal) => !proposal.decisions.some((decision) => isFinalBlackboardDecisionStatus(decision.status)))
    .sort((left, right) => left.created_at.localeCompare(right.created_at) || left.proposal_id.localeCompare(right.proposal_id));
  return {
    decision_history: decisionHistory.sort((left, right) => left.created_at.localeCompare(right.created_at) || left.entry_id.localeCompare(right.entry_id)),
    unresolved_proposals: unresolved
  };
}

function ensureReplayProposal(
  proposals: Map<string, ProtocolReplayBlackboardProposal>,
  proposalId: string,
  entry: BlackboardEntry
): ProtocolReplayBlackboardProposal {
  const existing = proposals.get(proposalId);
  if (existing) {
    return existing;
  }
  const metadata = entry.metadata ?? {};
  const proposal: ProtocolReplayBlackboardProposal = {
    proposal_id: proposalId,
    entry_id: entry.entry_id,
    key: entry.key,
    task_id: entry.task_id,
    proposed_by: actorLabel(entry.created_by),
    claim_key: stringField(metadata.claim_key),
    target_key: stringField(metadata.target_key),
    status: blackboardDecisionStatus(metadata.decision_status) ?? "proposed",
    policy: decisionPolicyFromEntry(entry),
    policy_status: decisionPolicyStatusFromEntry(entry),
    waiting_for: decisionWaitingForFromEntry(entry),
    votes: decisionVotesFromEntry(entry),
    outcome: decisionOutcomeFromEntry(entry),
    supersedes_decision_id: decisionSupersedesIdFromEntry(entry),
    created_at: entry.created_at,
    source_envelope_ids: blackboardSourceEnvelopeIds(entry),
    reviews: [],
    decisions: [],
    result_entry_ids: []
  };
  proposals.set(proposalId, proposal);
  return proposal;
}

function applyDecisionPolicyProjection(proposal: ProtocolReplayBlackboardProposal, entry: BlackboardEntry): void {
  proposal.policy = decisionPolicyFromEntry(entry) ?? proposal.policy;
  proposal.policy_status = decisionPolicyStatusFromEntry(entry) ?? proposal.policy_status;
  proposal.waiting_for = decisionWaitingForFromEntry(entry) ?? proposal.waiting_for;
  proposal.votes = decisionVotesFromEntry(entry) ?? proposal.votes;
  proposal.outcome = decisionOutcomeFromEntry(entry) ?? proposal.outcome;
  proposal.supersedes_decision_id = decisionSupersedesIdFromEntry(entry) ?? proposal.supersedes_decision_id;
}

function applyDecisionProjectionToProposal(
  proposal: ProtocolReplayBlackboardProposal,
  decision: ProtocolReplayBlackboardDecision
): void {
  proposal.policy = decision.policy ?? proposal.policy;
  proposal.policy_status = decision.policy_status ?? proposal.policy_status;
  proposal.waiting_for = decision.waiting_for ?? proposal.waiting_for;
  proposal.votes = decision.votes ?? proposal.votes;
  proposal.outcome = decision.outcome ?? proposal.outcome;
  proposal.supersedes_decision_id = decision.supersedes_decision_id ?? proposal.supersedes_decision_id;
}
