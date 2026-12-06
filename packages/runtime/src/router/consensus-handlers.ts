import type { RouterHost } from "./types.js";
import { createEnvelope } from "@swarm/protocol";
import type { AgentAddress, BlackboardDecisionPolicy, BlackboardDecisionStatus, BlackboardDecisionVote, SwarmEnvelope } from "@swarm/protocol";
import { buildActorCapabilityCard, evaluateCapabilityCandidate, type CapabilityCandidateEvaluation } from "@swarm/tooling/extensions";
import type { BidSubmission, ConsensusVote, DecisionPolicyEvaluation } from "./types.js";
import { addressMatches, agentAddressField, agentAddressFromIds, correlationKey, formatCandidateEvaluation, isRecord, numberField, positiveIntegerField, recordPayload, selectBestBid, stringArrayField, stringField, uniqueStrings } from "./field-parsers.js";
import { consensusResult, decisionPolicyFromPayload, decisionPolicyFromUnknown, decisionValueWithPolicy, decisionVoteFromConsensusVote, decisionVoteFromReviewEntry, decisionVotesFromPayload, defaultDecisionPolicy, isApproveVote, isRejectVote, timeoutFallbackSatisfied, userApprovalSatisfied } from "./policy-parsers.js";

  export function handleBidSubmitImpl(host: RouterHost, envelope: SwarmEnvelope): void {
    host.record(envelope);
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const key = correlationKey(envelope);
    const bids = host.pendingBids.get(key) ?? [];
    const bid: BidSubmission = {
      from: envelope.from,
      task_id: stringField(payload.task_id ?? payload.taskId) ?? envelope.task_id,
      confidence: numberField(payload.confidence),
      cache_score: numberField(payload.cache_score ?? payload.cacheScore),
      estimated_time_ms: positiveIntegerField(payload.estimated_time_ms ?? payload.estimatedTimeMs),
      estimated_cost: numberField(payload.estimated_cost ?? payload.estimatedCost),
      lease_source_envelope_id: stringField(payload.lease_source_envelope_id ?? payload.leaseSourceEnvelopeId),
      reason: stringField(payload.reason)
    };
    bids.push(bid);
    host.pendingBids.set(key, bids);
    host.receive(host.ackReply(envelope, "bid.submit.ack", { bid, bids }));
  }

  export async function handleBidAwardImpl(host: RouterHost, envelope: SwarmEnvelope): Promise<void> {
    host.record(envelope);
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const taskId = stringField(payload.task_id ?? payload.taskId) ?? envelope.task_id;
    if (!taskId) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", "bid.award requires task_id."));
      return;
    }

    const key = stringField(payload.bid_key ?? payload.bidKey ?? payload.bid_request_id ?? payload.bidRequestId) ?? correlationKey(envelope);
    const bids = host.pendingBids.get(key) ?? [];
    const explicitWinner = agentAddressField(payload.winner ?? payload.assigned_to ?? payload.assignedTo) ??
      agentAddressFromIds(payload.winner_agent_id ?? payload.winnerAgentId ?? payload.agent_id ?? payload.agentId);
    const taskDraft = host.taskFromEnvelope(envelope, "assigned", taskId, explicitWinner);
    const bidEvaluations = new Map<BidSubmission, CapabilityCandidateEvaluation>();
    const evaluateBid = (bid: BidSubmission): CapabilityCandidateEvaluation => {
      const existing = bidEvaluations.get(bid);
      if (existing) {
        return existing;
      }
      const actor = bid.from.agent_id ? host.actors?.get(bid.from.agent_id) : undefined;
      const evaluation = evaluateCapabilityCandidate({
        card: actor ? buildActorCapabilityCard(actor) : undefined,
        requestedCapability: bid.from.capability,
        requiredCapabilities: taskDraft.required_capabilities,
        leaseSourceEnvelopeId: bid.lease_source_envelope_id
      });
      bidEvaluations.set(bid, evaluation);
      return evaluation;
    };
    const winnerBid = explicitWinner
      ? bids.find((bid) => addressMatches(bid.from, explicitWinner))
      : selectBestBid(
          bids,
          taskDraft.required_capabilities,
          (agentId) => host.registry.get(agentId)?.card.load.running_tasks ?? 0,
          (agentId) => host.registry.get(agentId)?.card.capabilities ?? [],
          evaluateBid
        );
    const winner = explicitWinner ?? winnerBid?.from;
    if (!winner) {
      const candidateSummary = bids.map((bid) => formatCandidateEvaluation(bid, evaluateBid(bid))).join("; ");
      host.receive(host.errorReply(
        envelope,
        "INVALID_PAYLOAD",
        candidateSummary
          ? `bid.award found no eligible capability directory candidate: ${candidateSummary}`
          : "bid.award requires an explicit winner or at least one bid.submit for the same correlation."
      ));
      return;
    }
    const candidateEvaluations = bids.map((bid) => ({
      agent_id: bid.from.agent_id,
      capability: bid.from.capability,
      available: evaluateBid(bid).available,
      matched_capabilities: evaluateBid(bid).matched_capabilities,
      missing_capabilities: evaluateBid(bid).missing_capabilities,
      reasons: evaluateBid(bid).reasons,
      recoverySuggestion: evaluateBid(bid).recoverySuggestion
    }));

    const task = host.taskFromEnvelope(envelope, "assigned", taskId, winner);
    const contract = host.taskContractFromEnvelope(envelope);
    const snapshot = host.taskStates?.upsert({
      session_id: envelope.session_id,
      swarm_id: envelope.swarm_id,
      task,
      status: "assigned",
      attempt: envelope.attempt,
      assigned_to: winner,
      capability: winner.capability ?? winnerBid?.from.capability,
      write_policy: contract.write_policy,
      file_scope: contract.file_scope,
      last_error: undefined
    });
    const assignment = createEnvelope({
      swarm_id: envelope.swarm_id,
      session_id: envelope.session_id,
      task_id: taskId,
      attempt: envelope.attempt,
      from: { agent_id: "router", role: "task_market" },
      to: winner,
      type: "task.assign",
      intent: "task.market.assign",
      payload: {
        task,
        task_id: taskId,
        award_envelope_id: envelope.id,
        bid_key: key,
        winning_bid: winnerBid,
        bids_considered: bids.length,
        write_policy: contract.write_policy,
        file_scope: contract.file_scope,
        requires_accept: true,
        protocol: "task_market_bid_award"
      },
      correlation_id: envelope.correlation_id ?? envelope.id,
      reply_to: envelope.id,
      routing: { mode: "direct" },
      trace: envelope.trace
        ? {
            trace_id: envelope.trace.trace_id,
            span_id: `span_bid_award_assign_${Date.now()}`,
            parent_span_id: envelope.trace.span_id
          }
        : undefined
    });

    try {
      await host.dispatch(assignment);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      host.updateTaskStateFromTaskEnvelope(envelope, "blocked", {
        assigned_to: winner,
        last_error: message
      });
      host.receive(host.errorReply(envelope, "NO_ROUTE", message));
      return;
    }

    host.receive(host.ackReply(envelope, "bid.award.ack", {
      task: snapshot,
      winner,
      winning_bid: winnerBid,
      bids_considered: bids.length,
      capability_directory_candidates: candidateEvaluations,
      assignment_envelope_id: assignment.id,
      requires_accept: true
    }));
  }

  export function handleConsensusVoteImpl(host: RouterHost, envelope: SwarmEnvelope): void {
    host.record(envelope);
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const key = correlationKey(envelope);
    const votes = host.pendingConsensus.get(key) ?? [];
    const vote: ConsensusVote = {
      from: envelope.from,
      vote: stringField(payload.vote) ?? String(payload.decision ?? payload.verdict ?? ""),
      confidence: numberField(payload.confidence),
      reason: stringField(payload.reason)
    };
    votes.push(vote);
    host.pendingConsensus.set(key, votes);
    const result = consensusResult(votes, stringField(payload.mode), positiveIntegerField(payload.quorum));
    host.receive(host.ackReply(envelope, "consensus.vote.ack", { vote, votes, result }));
    if (result.decision) {
      const proposalId = stringField(payload.proposal_id ?? payload.proposalId);
      if (proposalId && host.blackboard) {
        const status = result.decision === "approve" ? "accepted" : "rejected";
        const policy = host.decisionPolicyForProposal(envelope.session_id, proposalId, payload);
        const decisionVotes = votes.map((item) => decisionVoteFromConsensusVote(item));
        const outcomeReason = `Consensus ${result.decision} reached for ${proposalId}.`;
        const decision = host.blackboard.decideProposal({
          swarm_id: envelope.swarm_id,
          session_id: envelope.session_id,
          task_id: envelope.task_id,
          proposal_id: proposalId,
          decider: { agent_id: "router", role: "consensus" },
          status,
          value: decisionValueWithPolicy(payload.value ?? payload.content, {
            requestedStatus: status,
            finalStatus: status,
            policy,
            policyStatus: "satisfied",
            waitingFor: [],
            votes: decisionVotes,
            reason: outcomeReason
          }),
          tags: uniqueStrings([...(stringArrayField(payload.tags) ?? []), "consensus", "decision", status]),
          metadata: {
            ...host.blackboardMetadataFromEnvelope(envelope, {
              ...payload,
              kind: "decision",
              proposal_id: proposalId,
              decision_status: status
            }),
            decision_policy: policy,
            decision_policy_status: "satisfied",
            decision_waiting_for: [],
            decision_votes: decisionVotes,
            decision_outcome: {
              status,
              reason: outcomeReason,
              votes: decisionVotes,
              policy_status: "satisfied"
            }
          }
        });
        host.events.emitEvent({ type: "blackboard", entry: decision });
        host.emitBlackboardNotifications(decision, envelope);
      }
      host.receive(createEnvelope({
        swarm_id: envelope.swarm_id,
        session_id: envelope.session_id,
        task_id: envelope.task_id,
        attempt: envelope.attempt,
        from: { agent_id: "router", role: "router" },
        to: envelope.to,
        type: "consensus.result",
        intent: "consensus.result",
        payload: result,
        correlation_id: envelope.correlation_id ?? envelope.id,
        reply_to: envelope.id
      }));
    }
  }

  export function decisionPolicyForProposalImpl(host: RouterHost, sessionId: string, proposalId: string, payload: Record<string, unknown>): BlackboardDecisionPolicy {
    const explicit = decisionPolicyFromPayload(payload, { defaultMode: false });
    if (explicit) {
      return explicit;
    }
    const proposal = host.blackboard?.query(sessionId, { proposalId })
      .find((entry) => entry.metadata?.kind === "proposal" || (entry.tags ?? []).includes("proposal"));
    const metadataPolicy = decisionPolicyFromUnknown(proposal?.metadata?.decision_policy);
    if (metadataPolicy) {
      return metadataPolicy;
    }
    const value = recordPayload(proposal?.value);
    const valuePolicy = decisionPolicyFromUnknown(value.decision_policy ?? value.decisionPolicy ?? value.policy);
    if (valuePolicy) {
      return valuePolicy;
    }
    const fallbackPayload = {
      ...value,
      risk_level: value.risk_level ?? value.riskLevel ?? proposal?.metadata?.risk_level ?? proposal?.metadata?.riskLevel
    };
    return decisionPolicyFromPayload(fallbackPayload) ?? defaultDecisionPolicy(fallbackPayload);
  }

  export function evaluateDecisionPolicyImpl(host: RouterHost, input: {
    sessionId: string;
    proposalId: string;
    payload: Record<string, unknown>;
    actor: AgentAddress;
    requestedStatus: Extract<BlackboardDecisionStatus, "accepted" | "rejected" | "superseded">;
  }): DecisionPolicyEvaluation {
    const policy = host.decisionPolicyForProposal(input.sessionId, input.proposalId, input.payload);
    const votes = [
      ...host.decisionVotesForProposal(input.sessionId, input.proposalId),
      ...decisionVotesFromPayload(input.payload)
    ];
    if (policy.mode === "timeout_fallback") {
      const timeoutSatisfied = timeoutFallbackSatisfied(input.payload);
      const fallbackStatus = policy.fallback_status ?? "rejected";
      const satisfied = timeoutSatisfied && input.requestedStatus === fallbackStatus;
      return {
        allowed: satisfied,
        policy,
        policyStatus: timeoutSatisfied ? "timeout_fallback" : "waiting",
        waitingFor: timeoutSatisfied ? [] : [`timeout:${policy.timeout_ms ?? 0}`],
        votes,
        reason: timeoutSatisfied
          ? `Timeout fallback resolved ${input.proposalId} as ${fallbackStatus}.`
          : `Timeout fallback has not elapsed for ${input.proposalId}.`
      };
    }
    if (input.requestedStatus !== "accepted") {
      return {
        allowed: true,
        policy,
        policyStatus: "satisfied",
        waitingFor: [],
        votes,
        reason: `Decision ${input.requestedStatus} does not require acceptance gate.`
      };
    }
    if (policy.mode === "single_owner") {
      return {
        allowed: true,
        policy,
        policyStatus: "satisfied",
        waitingFor: [],
        votes,
        reason: "single_owner policy allows the decider to finalize the proposal."
      };
    }
    if (policy.mode === "reviewer_approval") {
      const required = policy.required_reviewers ?? [];
      const approvals = votes.filter((vote) => isApproveVote(vote.vote));
      const satisfied = required.length > 0
        ? required.every((reviewer) => approvals.some((vote) => vote.voter === reviewer))
        : approvals.length > 0;
      const waitingFor = required.length > 0
        ? required.filter((reviewer) => !approvals.some((vote) => vote.voter === reviewer))
        : approvals.length > 0 ? [] : ["reviewer"];
      return {
        allowed: satisfied,
        policy,
        policyStatus: satisfied ? "satisfied" : "waiting",
        waitingFor,
        votes,
        reason: satisfied
          ? "Required reviewer approval is present."
          : `Reviewer approval required before accepting ${input.proposalId}.`
      };
    }
    if (policy.mode === "quorum") {
      const quorum = policy.quorum ?? 1;
      const approvals = votes.filter((vote) => isApproveVote(vote.vote)).length;
      const rejections = votes.filter((vote) => isRejectVote(vote.vote)).length;
      const satisfied = approvals >= quorum && approvals > rejections;
      return {
        allowed: satisfied,
        policy,
        policyStatus: satisfied ? "satisfied" : "waiting",
        waitingFor: satisfied ? [] : [`quorum:${approvals}/${quorum}`],
        votes,
        reason: satisfied
          ? `Quorum ${approvals}/${quorum} approved ${input.proposalId}.`
          : `Quorum ${approvals}/${quorum} has not approved ${input.proposalId}.`
      };
    }
    if (policy.mode === "user_approval") {
      const satisfied = userApprovalSatisfied(input.payload, input.actor);
      return {
        allowed: satisfied,
        policy,
        policyStatus: satisfied ? "satisfied" : "waiting",
        waitingFor: satisfied ? [] : ["user"],
        votes,
        reason: satisfied
          ? "User approval evidence is present."
          : `User approval required before accepting ${input.proposalId}.`
      };
    }
    return {
      allowed: false,
      policy,
      policyStatus: "blocked",
      waitingFor: [],
      votes,
      reason: `Unsupported decision policy mode ${policy.mode}.`
    };
  }

  export function decisionVotesForProposalImpl(host: RouterHost, sessionId: string, proposalId: string): BlackboardDecisionVote[] {
    return host.blackboard?.query(sessionId, { proposalId })
      .filter((entry) => entry.metadata?.kind === "review")
      .map(decisionVoteFromReviewEntry) ?? [];
  }
