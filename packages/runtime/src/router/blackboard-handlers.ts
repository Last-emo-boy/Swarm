import type { RouterHost } from "./types.js";
import { createEnvelope } from "@swarm/protocol";
import type { AgentAddress, BlackboardCollaborationKind, BlackboardCollaborationMetadata, BlackboardEntry, SwarmEnvelope } from "@swarm/protocol";
import { agentAddressField, blackboardClaimReleaseStatus, blackboardCollaborationKind, blackboardDecisionFinalStatus, blackboardDecisionStatus, blackboardEntryType, blackboardKindFromEnvelopeType, blackboardReviewVerdict, blackboardSubscriptionFilter, blackboardSubscriptionMatchesEntry, blackboardVisibility, isRecord, positiveIntegerField, stringArrayField, stringField } from "./field-parsers.js";
import { decisionPolicyFromPayload, decisionPolicyInitialStatus, decisionValueWithPolicy, decisionWaitingFor, defaultDecisionPolicy, proposalValueWithPolicy } from "./policy-parsers.js";

  export function handleBlackboardWriteImpl(host: RouterHost, envelope: SwarmEnvelope): void {
    host.record(envelope);
    if (!host.blackboard) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", "Blackboard store is not configured for this router."));
      return;
    }
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const sessionId = stringField(payload.session_id) ?? envelope.session_id;
    const swarmId = stringField(payload.swarm_id) ?? envelope.swarm_id;
    const taskId = stringField(payload.task_id) ?? envelope.task_id;
    const actor = agentAddressField(payload.created_by ?? payload.actor ?? payload.owner ?? payload.proposer ?? payload.reviewer ?? payload.decider) ?? envelope.from;
    const metadata = host.blackboardMetadataFromEnvelope(envelope, payload);
    const kind = metadata.kind ?? "write";

    try {
      if (kind === "subscription") {
        const subscription = host.blackboard.subscribe({
          session_id: sessionId,
          subscriber: agentAddressField(payload.subscriber) ?? actor,
          filter: blackboardSubscriptionFilter(payload),
          ttl_ms: positiveIntegerField(payload.ttl_ms ?? payload.ttlMs),
          expires_at: stringField(payload.expires_at ?? payload.expiresAt),
          source_envelope_id: envelope.id,
          correlation_id: envelope.correlation_id
        });
        host.receive(host.ackReply(envelope, "blackboard.write.ack", { subscription }));
        return;
      }

      const entry = host.writeBlackboardCollaboration({
        kind,
        payload,
        envelope,
        swarmId,
        sessionId,
        taskId,
        actor,
        metadata
      });
      host.events.emitEvent({ type: "blackboard", entry });
      host.emitBlackboardNotifications(entry, envelope);
      host.receive(host.ackReply(envelope, "blackboard.write.ack", { entry }));
    } catch (error) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", error instanceof Error ? error.message : String(error)));
    }
  }

  export function handleBlackboardCollaborationEnvelopeImpl(host: RouterHost, envelope: SwarmEnvelope): void {
    host.record(envelope);
    if (!host.blackboard) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", "Blackboard store is not configured for this router."));
      return;
    }
    const kind = blackboardKindFromEnvelopeType(envelope.type);
    if (!kind) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", `Unsupported blackboard collaboration envelope: ${envelope.type}.`));
      return;
    }
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const sessionId = stringField(payload.session_id) ?? envelope.session_id;
    const swarmId = stringField(payload.swarm_id) ?? envelope.swarm_id;
    const taskId = stringField(payload.task_id) ?? envelope.task_id;
    const actor = agentAddressField(payload.created_by ?? payload.actor ?? payload.owner ?? payload.proposer ?? payload.reviewer ?? payload.decider) ?? envelope.from;
    const collaborationPayload = { ...payload, kind };
    const metadata = host.blackboardMetadataFromEnvelope(envelope, collaborationPayload);

    try {
      if (kind === "subscription") {
        const subscription = host.blackboard.subscribe({
          session_id: sessionId,
          subscriber: agentAddressField(payload.subscriber) ?? actor,
          filter: blackboardSubscriptionFilter(payload),
          ttl_ms: positiveIntegerField(payload.ttl_ms ?? payload.ttlMs),
          expires_at: stringField(payload.expires_at ?? payload.expiresAt),
          source_envelope_id: envelope.id,
          correlation_id: envelope.correlation_id
        });
        host.receive(host.ackReply(envelope, `${envelope.type}.ack`, { subscription }));
        return;
      }

      const entry = host.writeBlackboardCollaboration({
        kind,
        payload: collaborationPayload,
        envelope,
        swarmId,
        sessionId,
        taskId,
        actor,
        metadata
      });
      host.events.emitEvent({ type: "blackboard", entry });
      host.emitBlackboardNotifications(entry, envelope);
      host.receive(host.ackReply(envelope, `${envelope.type}.ack`, { entry }));
    } catch (error) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", error instanceof Error ? error.message : String(error)));
    }
  }

  export function writeBlackboardCollaborationImpl(host: RouterHost, input: {
    kind: BlackboardCollaborationKind;
    payload: Record<string, unknown>;
    envelope: SwarmEnvelope;
    swarmId: string;
    sessionId: string;
    taskId?: string;
    actor: AgentAddress;
    metadata: BlackboardCollaborationMetadata;
  }): BlackboardEntry {
    if (!host.blackboard) {
      throw new Error("Blackboard store is not configured for this router.");
    }
    const { kind, payload, swarmId, sessionId, taskId, actor, metadata } = input;
    if (kind === "claim") {
      const claimKey = stringField(payload.claim_key ?? payload.claimKey ?? payload.key);
      if (!claimKey) {
        throw new Error("blackboard.write claim requires payload.claim_key or payload.key.");
      }
      return host.blackboard.claim({
        swarm_id: swarmId,
        session_id: sessionId,
        task_id: taskId,
        claim_key: claimKey,
        owner: actor,
        value: "value" in payload ? payload.value : payload.content,
        scope: stringArrayField(payload.scope),
        ttl_ms: positiveIntegerField(payload.ttl_ms ?? payload.ttlMs),
        expires_at: stringField(payload.expires_at ?? payload.expiresAt),
        tags: stringArrayField(payload.tags),
        metadata
      }).entry;
    }

    if (kind === "claim_release") {
      const claimKey = stringField(payload.claim_key ?? payload.claimKey ?? payload.key);
      if (!claimKey) {
        throw new Error("blackboard.write claim_release requires payload.claim_key or payload.key.");
      }
      return host.blackboard.releaseClaim({
        swarm_id: swarmId,
        session_id: sessionId,
        task_id: taskId,
        claim_key: claimKey,
        owner: actor,
        reason: stringField(payload.reason),
        status: blackboardClaimReleaseStatus(payload.status) ?? "released",
        tags: stringArrayField(payload.tags),
        metadata
      });
    }

    if (kind === "proposal") {
      const policy = decisionPolicyFromPayload(payload) ?? defaultDecisionPolicy(payload);
      const policyStatus = decisionPolicyInitialStatus(policy);
      return host.blackboard.propose({
        swarm_id: swarmId,
        session_id: sessionId,
        task_id: taskId,
        proposal_id: stringField(payload.proposal_id ?? payload.proposalId),
        proposer: actor,
        value: proposalValueWithPolicy("value" in payload ? payload.value : payload.content, policy, policyStatus),
        target_key: stringField(payload.target_key ?? payload.targetKey),
        claim_key: stringField(payload.claim_key ?? payload.claimKey),
        tags: stringArrayField(payload.tags),
        metadata: {
          ...metadata,
          decision_policy: policy,
          decision_policy_status: policyStatus,
          decision_waiting_for: decisionWaitingFor(policy)
        }
      });
    }

    if (kind === "review") {
      const proposalId = stringField(payload.proposal_id ?? payload.proposalId);
      const verdict = blackboardReviewVerdict(payload.verdict);
      if (!proposalId || !verdict) {
        throw new Error("blackboard.write review requires payload.proposal_id and payload.verdict.");
      }
      return host.blackboard.reviewProposal({
        swarm_id: swarmId,
        session_id: sessionId,
        task_id: taskId,
        proposal_id: proposalId,
        reviewer: actor,
        verdict,
        value: "value" in payload ? payload.value : payload.content,
        tags: stringArrayField(payload.tags),
        metadata
      });
    }

    if (kind === "decision") {
      const proposalId = stringField(payload.proposal_id ?? payload.proposalId);
      const status = blackboardDecisionFinalStatus(payload.status ?? payload.decision_status ?? payload.decisionStatus);
      if (!proposalId || !status) {
        throw new Error("blackboard.write decision requires payload.proposal_id and accepted/rejected/superseded status.");
      }
      const evaluation = host.evaluateDecisionPolicy({
        sessionId,
        proposalId,
        payload,
        actor,
        requestedStatus: status
      });
      const finalStatus = evaluation.allowed ? status : "rejected";
      const decisionValue = decisionValueWithPolicy("value" in payload ? payload.value : payload.content, {
        requestedStatus: status,
        finalStatus,
        policy: evaluation.policy,
        policyStatus: evaluation.policyStatus,
        waitingFor: evaluation.waitingFor,
        votes: evaluation.votes,
        reason: evaluation.reason,
        supersedesDecisionId: stringField(payload.supersedes_decision_id ?? payload.supersedesDecisionId)
      });
      return host.blackboard.decideProposal({
        swarm_id: swarmId,
        session_id: sessionId,
        task_id: taskId,
        proposal_id: proposalId,
        decider: actor,
        status: finalStatus,
        value: decisionValue,
        tags: stringArrayField(payload.tags),
        metadata: {
          ...metadata,
          decision_status: finalStatus,
          decision_policy: evaluation.policy,
          decision_policy_status: evaluation.policyStatus,
          decision_waiting_for: evaluation.waitingFor,
          decision_votes: evaluation.votes,
          decision_outcome: {
            status: finalStatus,
            reason: evaluation.reason,
            votes: evaluation.votes,
            policy_status: evaluation.policyStatus,
            supersedes_decision_id: stringField(payload.supersedes_decision_id ?? payload.supersedesDecisionId)
          },
          conflict_reason: evaluation.allowed ? metadata.conflict_reason : evaluation.reason
        }
      });
    }

    if (kind === "result") {
      return host.blackboard.recordResult({
        swarm_id: swarmId,
        session_id: sessionId,
        task_id: taskId,
        result_id: stringField(payload.result_id ?? payload.resultId),
        actor,
        value: "value" in payload ? payload.value : payload.content,
        proposal_id: stringField(payload.proposal_id ?? payload.proposalId),
        claim_key: stringField(payload.claim_key ?? payload.claimKey),
        tags: stringArrayField(payload.tags),
        metadata
      });
    }

    const key = stringField(payload.key);
    const entryType = blackboardEntryType(payload.type ?? payload.entryType ?? payload.entry_type);
    if (!key || !entryType) {
      throw new Error("blackboard.write requires payload.key and a valid payload.type.");
    }
    return host.blackboard.write({
      swarm_id: swarmId,
      session_id: sessionId,
      task_id: taskId,
      key,
      type: entryType,
      value: "value" in payload ? payload.value : payload.content,
      created_by: actor,
      visibility: blackboardVisibility(payload.visibility),
      tags: stringArrayField(payload.tags),
      metadata
    });
  }

  export function blackboardMetadataFromEnvelopeImpl(host: RouterHost, envelope: SwarmEnvelope, payload: Record<string, unknown>): BlackboardCollaborationMetadata {
    const metadata = isRecord(payload.metadata) ? payload.metadata : {};
    const kind = blackboardCollaborationKind(payload.kind ?? payload.collaboration_kind ?? payload.collaborationKind ?? metadata.kind);
    return {
      ...metadata,
      kind: kind ?? "write",
      source_envelope_id: envelope.id,
      source_envelope_ids: [envelope.id],
      correlation_id: envelope.correlation_id,
      reply_to: envelope.reply_to,
      owner_agent_id: stringField(payload.owner_agent_id ?? payload.ownerAgentId ?? metadata.owner_agent_id ?? metadata.ownerAgentId),
      source_agent_id: envelope.from.agent_id,
      claim_key: stringField(payload.claim_key ?? payload.claimKey ?? metadata.claim_key ?? metadata.claimKey),
      proposal_id: stringField(payload.proposal_id ?? payload.proposalId ?? metadata.proposal_id ?? metadata.proposalId),
      decision_status: blackboardDecisionStatus(payload.decision_status ?? payload.decisionStatus ?? payload.status ?? metadata.decision_status ?? metadata.decisionStatus),
      target_key: stringField(payload.target_key ?? payload.targetKey ?? metadata.target_key ?? metadata.targetKey),
      expires_at: stringField(payload.expires_at ?? payload.expiresAt ?? metadata.expires_at ?? metadata.expiresAt),
      conflict_reason: stringField(payload.conflict_reason ?? payload.conflictReason ?? payload.reason ?? metadata.conflict_reason ?? metadata.conflictReason),
      negotiation_id: stringField(payload.negotiation_id ?? payload.negotiationId ?? metadata.negotiation_id ?? metadata.negotiationId),
      negotiation_action: stringField(payload.negotiation_action ?? payload.negotiationAction ?? metadata.negotiation_action ?? metadata.negotiationAction),
      negotiation_status: stringField(payload.negotiation_status ?? payload.negotiationStatus ?? metadata.negotiation_status ?? metadata.negotiationStatus),
      parent_negotiation_id: stringField(payload.parent_negotiation_id ?? payload.parentNegotiationId ?? metadata.parent_negotiation_id ?? metadata.parentNegotiationId),
      delegated_to: stringField(payload.delegated_to ?? payload.delegatedTo ?? metadata.delegated_to ?? metadata.delegatedTo),
      escalated_to: stringField(payload.escalated_to ?? payload.escalatedTo ?? metadata.escalated_to ?? metadata.escalatedTo),
      delegation_chain: stringArrayField(payload.delegation_chain ?? payload.delegationChain ?? metadata.delegation_chain ?? metadata.delegationChain),
      squad_id: stringField(payload.squad_id ?? payload.squadId ?? metadata.squad_id ?? metadata.squadId),
      squad_action: stringField(payload.squad_action ?? payload.squadAction ?? metadata.squad_action ?? metadata.squadAction),
      squad_status: stringField(payload.squad_status ?? payload.squadStatus ?? metadata.squad_status ?? metadata.squadStatus),
      squad_role: stringField(payload.squad_role ?? payload.squadRole ?? payload.role ?? metadata.squad_role ?? metadata.squadRole),
      squad_member_id: stringField(payload.squad_member_id ?? payload.squadMemberId ?? payload.member_id ?? payload.memberId ?? metadata.squad_member_id ?? metadata.squadMemberId)
    };
  }

  export function handleBlackboardReadImpl(host: RouterHost, envelope: SwarmEnvelope): void {
    host.record(envelope);
    if (!host.blackboard) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", "Blackboard store is not configured for this router."));
      return;
    }
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const sessionId = stringField(payload.session_id) ?? envelope.session_id;
    const limit = positiveIntegerField(payload.limit);
    try {
      const entries = host.applyBlackboardLimit(host.selectBlackboardEntries(sessionId, payload), limit);
      host.receive(host.ackReply(envelope, "blackboard.read.ack", { entries }));
    } catch (error) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", error instanceof Error ? error.message : String(error)));
    }
  }

  export function handleBlackboardUpdateImpl(host: RouterHost, envelope: SwarmEnvelope): void {
    host.record(envelope);
    if (!host.blackboard) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", "Blackboard store is not configured for this router."));
      return;
    }
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const sessionId = stringField(payload.session_id) ?? envelope.session_id;
    const entryId = stringField(payload.entry_id ?? payload.entryId);
    const key = stringField(payload.key);
    if (!entryId && !key) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", "blackboard.update requires payload.entry_id or payload.key."));
      return;
    }
    try {
      const entry = host.blackboard.update({
        session_id: sessionId,
        entry_id: entryId,
        key,
        expected_version: positiveIntegerField(payload.expected_version ?? payload.expectedVersion),
        value: "value" in payload ? payload.value : payload.content,
        tags: stringArrayField(payload.tags),
        updated_by: agentAddressField(payload.updated_by ?? payload.updatedBy ?? payload.created_by ?? payload.actor) ?? envelope.from,
        metadata: host.blackboardMetadataFromEnvelope(envelope, {
          ...payload,
          kind: payload.kind ?? payload.collaboration_kind ?? "update"
        })
      });
      host.events.emitEvent({ type: "blackboard", entry });
      host.emitBlackboardNotifications(entry, envelope);
      host.receive(host.ackReply(envelope, "blackboard.update.ack", { entry }));
    } catch (error) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", error instanceof Error ? error.message : String(error)));
    }
  }

  export function handleBlackboardLockImpl(host: RouterHost, envelope: SwarmEnvelope): void {
    host.record(envelope);
    if (!host.blackboard) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", "Blackboard store is not configured for this router."));
      return;
    }
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const key = stringField(payload.key);
    if (!key) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", "blackboard.lock requires payload.key."));
      return;
    }
    try {
      host.blackboard.lock({
        swarm_id: envelope.swarm_id,
        session_id: stringField(payload.session_id) ?? envelope.session_id,
        task_id: stringField(payload.task_id) ?? envelope.task_id,
        key,
        holder: agentAddressField(payload.holder) ?? envelope.from,
        ttl_ms: positiveIntegerField(payload.ttl_ms ?? payload.ttlMs),
        metadata: host.blackboardMetadataFromEnvelope(envelope, {
          ...payload,
          kind: "lock"
        })
      });
      host.receive(host.ackReply(envelope, "blackboard.lock.ack", { key, locked: true }));
    } catch (error) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", error instanceof Error ? error.message : String(error)));
    }
  }

  export function handleBlackboardUnlockImpl(host: RouterHost, envelope: SwarmEnvelope): void {
    host.record(envelope);
    if (!host.blackboard) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", "Blackboard store is not configured for this router."));
      return;
    }
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const key = stringField(payload.key);
    if (!key) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", "blackboard.unlock requires payload.key."));
      return;
    }
    try {
      host.blackboard.unlock({
        swarm_id: envelope.swarm_id,
        session_id: stringField(payload.session_id) ?? envelope.session_id,
        task_id: stringField(payload.task_id) ?? envelope.task_id,
        key,
        holder: agentAddressField(payload.holder) ?? envelope.from,
        metadata: host.blackboardMetadataFromEnvelope(envelope, {
          ...payload,
          kind: "unlock"
        })
      });
      host.receive(host.ackReply(envelope, "blackboard.unlock.ack", { key, unlocked: true }));
    } catch (error) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", error instanceof Error ? error.message : String(error)));
    }
  }

  export function emitBlackboardNotificationsImpl(host: RouterHost, entry: BlackboardEntry, sourceEnvelope: SwarmEnvelope): void {
    if (!host.blackboard) {
      return;
    }
    const subscriptions = host.blackboard.listSubscriptions(entry.session_id);
    for (const subscription of subscriptions) {
      if (!blackboardSubscriptionMatchesEntry(entry, subscription)) {
        continue;
      }
      const notification = createEnvelope({
        swarm_id: entry.swarm_id,
        session_id: entry.session_id,
        task_id: entry.task_id ?? sourceEnvelope.task_id,
        attempt: sourceEnvelope.attempt,
        from: { agent_id: "router", role: "blackboard" },
        to: subscription.subscriber,
        type: "blackboard.notification",
        intent: "blackboard.notification",
        payload: {
          subscription,
          entry,
          source_envelope_id: sourceEnvelope.id
        },
        correlation_id: sourceEnvelope.correlation_id ?? sourceEnvelope.id,
        reply_to: sourceEnvelope.id,
        trace: sourceEnvelope.trace
          ? {
              trace_id: sourceEnvelope.trace.trace_id,
              span_id: `span_blackboard_notification_${Date.now()}`,
              parent_span_id: sourceEnvelope.trace.span_id
            }
          : undefined
      });
      host.receive(notification);
    }
  }

  export function selectBlackboardEntriesImpl(host: RouterHost, sessionId: string, payload: Record<string, unknown>): BlackboardEntry[] {
    const entryId = stringField(payload.entry_id ?? payload.entryId);
    const key = stringField(payload.key);
    if (entryId || key) {
    return host.blackboard?.read(sessionId, { entryId, key, limit: positiveIntegerField(payload.limit) }) ?? [];
    }
    const subscriptionId = stringField(payload.subscription_id ?? payload.subscriptionId);
    if (subscriptionId) {
      return host.blackboard?.read(sessionId, { subscriptionId, limit: positiveIntegerField(payload.limit) }) ?? [];
    }
    const rawType = payload.type ?? payload.entryType ?? payload.entry_type;
    const type = blackboardEntryType(rawType);
    if (rawType !== undefined && !type) {
      throw new Error("blackboard.read requires a valid payload.type when type is provided.");
    }
    return host.blackboard?.query(sessionId, {
      type,
      tag: stringField(payload.tag),
      keyPrefix: stringField(payload.key_prefix ?? payload.keyPrefix),
      taskId: stringField(payload.task_id ?? payload.taskId),
      agentId: stringField(payload.agent_id ?? payload.agentId),
      claimKey: stringField(payload.claim_key ?? payload.claimKey),
      proposalId: stringField(payload.proposal_id ?? payload.proposalId),
      kind: blackboardCollaborationKind(payload.kind ?? payload.collaboration_kind ?? payload.collaborationKind),
      decisionStatus: blackboardDecisionStatus(payload.decision_status ?? payload.decisionStatus),
      ownerAgentId: stringField(payload.owner_agent_id ?? payload.ownerAgentId),
      sourceEnvelopeId: stringField(payload.source_envelope_id ?? payload.sourceEnvelopeId)
    }) ?? [];
  }

  export function applyBlackboardLimitImpl(host: RouterHost, entries: BlackboardEntry[], limit: number | undefined): BlackboardEntry[] {
    if (!limit || limit <= 0) {
      return entries;
    }
    return entries.slice(Math.max(0, entries.length - limit));
  }
