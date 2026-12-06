import type { RouterHost } from "./types.js";
import type { BlackboardDecisionStatus, BlackboardEntry, SwarmEnvelope } from "@swarm/protocol";
import { buildActorCapabilityCard, evaluateCapabilityCandidate } from "@swarm/tooling/extensions";
import type { NegotiationAction, NegotiationProjectionResult, SquadAction, SquadValidationResult } from "./types.js";
import { addressLabel, agentAddressField, agentAddressFromIds, isRecord, positiveIntegerField, stringArrayField, stringField, uniqueStrings } from "./field-parsers.js";
import { hasSuggestedAlternative, negotiationActionFromType, negotiationDelegationChain, negotiationIdFromEnvelope, negotiationValueFromEnvelope, squadActionFromType, squadIdFromEnvelope, squadLeaderAddress, squadMemberAddress, squadMemberPayloads, squadMembersFromPayload, squadRequiredCapabilities, squadRolesFromPayload, squadStatusForAction, squadValueFromEnvelope, uniqueSquadAddresses } from "./policy-parsers.js";

  export function projectNegotiationEnvelopeImpl(host: RouterHost, envelope: SwarmEnvelope): NegotiationProjectionResult {
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const action = negotiationActionFromType(envelope.type);
    if (!action) {
      return { status: "projected" };
    }
    const negotiationId = negotiationIdFromEnvelope(envelope);
    if (!negotiationId) {
      return { status: "invalid", reason: `${envelope.type} requires payload.negotiation_id, correlation_id, or task_id.` };
    }
    if (action === "decline") {
      const reason = stringField(payload.reason ?? payload.message ?? payload.summary);
      if (!reason) {
        return { status: "invalid", reason: "negotiation.decline requires payload.reason." };
      }
      if (!hasSuggestedAlternative(payload)) {
        return { status: "invalid", reason: "negotiation.decline requires payload.suggested_alternative." };
      }
    }
    if (action === "delegate") {
      const delegationGuard = host.validateNegotiationDelegation(envelope, payload);
      if (delegationGuard) {
        host.recordNegotiationDecision(envelope, negotiationId, "rejected", {
          action,
          reason: delegationGuard,
          tags: ["negotiation", "delegate", "cycle", "decision"],
          value: negotiationValueFromEnvelope(envelope, {
            action,
            negotiation_id: negotiationId,
            status: "blocked",
            reason: delegationGuard
          })
        });
        return { status: "blocked", reason: delegationGuard };
      }
    }
    if (!host.blackboard) {
      return { status: "projected" };
    }

    if (action === "accept") {
      host.recordNegotiationDecision(envelope, negotiationId, "accepted", {
        action,
        tags: ["negotiation", "accept", "decision"],
        value: negotiationValueFromEnvelope(envelope, {
          action,
          negotiation_id: negotiationId,
          status: "accepted",
          contract: payload.contract ?? payload.accepted_contract ?? payload.acceptedContract ?? payload.terms ?? payload.value
        })
      });
      return { status: "projected" };
    }
    if (action === "decline") {
      host.recordNegotiationDecision(envelope, negotiationId, "rejected", {
        action,
        tags: ["negotiation", "decline", "decision"],
        value: negotiationValueFromEnvelope(envelope, {
          action,
          negotiation_id: negotiationId,
          status: "declined",
          reason: stringField(payload.reason ?? payload.message ?? payload.summary),
          suggested_alternative: payload.suggested_alternative ?? payload.suggestedAlternative
        })
      });
      return { status: "projected" };
    }

    const entry = host.blackboard.propose({
      swarm_id: envelope.swarm_id,
      session_id: envelope.session_id,
      task_id: envelope.task_id,
      proposal_id: negotiationId,
      proposer: envelope.from,
      target_key: `negotiation/${negotiationId}`,
      claim_key: stringField(payload.claim_key ?? payload.claimKey),
      value: negotiationValueFromEnvelope(envelope, {
        action,
        negotiation_id: negotiationId,
        status: action,
        terms: payload.terms ?? payload.proposal ?? payload.counter_terms ?? payload.counterTerms ?? payload.handoff_terms ?? payload.handoffTerms ?? payload.value
      }),
      tags: uniqueStrings(["negotiation", action, ...(stringArrayField(payload.tags) ?? [])]),
      metadata: host.blackboardMetadataFromEnvelope(envelope, {
        ...payload,
        kind: "proposal",
        proposal_id: negotiationId,
        target_key: `negotiation/${negotiationId}`,
        decision_status: "proposed",
        negotiation_id: negotiationId,
        negotiation_action: action,
        negotiation_status: action,
        parent_negotiation_id: stringField(payload.parent_negotiation_id ?? payload.parentNegotiationId),
        delegated_to: action === "delegate" ? addressLabel(envelope.to) : undefined,
        escalated_to: action === "escalate" ? addressLabel(envelope.to) : undefined,
        delegation_chain: negotiationDelegationChain(envelope, payload)
      })
    });
    host.events.emitEvent({ type: "blackboard", entry });
    host.emitBlackboardNotifications(entry, envelope);
    return { status: "projected" };
  }

  export function validateNegotiationDelegationImpl(host: RouterHost, envelope: SwarmEnvelope, payload: Record<string, unknown>): string | undefined {
    const chain = negotiationDelegationChain(envelope, payload);
    const maxDepth = positiveIntegerField(payload.max_delegation_depth ?? payload.maxDelegationDepth) ?? 4;
    const target = addressLabel(envelope.to);
    if (target && chain.includes(target)) {
      return `Delegation cycle blocked for ${negotiationIdFromEnvelope(envelope) ?? envelope.id}: ${target} already appears in delegation chain ${chain.join(" -> ")}.`;
    }
    if (chain.length + 1 > maxDepth) {
      return `Delegation depth blocked for ${negotiationIdFromEnvelope(envelope) ?? envelope.id}: next hop would exceed max_delegation_depth=${maxDepth}.`;
    }
    return undefined;
  }

  export function recordNegotiationDecisionImpl(host: RouterHost, envelope: SwarmEnvelope, negotiationId: string, status: Extract<BlackboardDecisionStatus, "accepted" | "rejected" | "superseded">, input: {
      action: NegotiationAction;
      value: unknown;
      tags: string[];
      reason?: string;
    }): BlackboardEntry | undefined {
    if (!host.blackboard) {
      return undefined;
    }
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const entry = host.blackboard.decideProposal({
      swarm_id: envelope.swarm_id,
      session_id: envelope.session_id,
      task_id: envelope.task_id,
      proposal_id: negotiationId,
      decider: envelope.from,
      status,
      value: input.value,
      tags: uniqueStrings([...input.tags, ...(stringArrayField(payload.tags) ?? [])]),
      metadata: host.blackboardMetadataFromEnvelope(envelope, {
        ...payload,
        kind: "decision",
        proposal_id: negotiationId,
        decision_status: status,
        negotiation_id: negotiationId,
        negotiation_action: input.action,
        negotiation_status: status,
        conflict_reason: input.reason,
        delegated_to: input.action === "delegate" ? addressLabel(envelope.to) : undefined,
        escalated_to: input.action === "escalate" ? addressLabel(envelope.to) : undefined,
        delegation_chain: negotiationDelegationChain(envelope, payload)
      })
    });
    host.events.emitEvent({ type: "blackboard", entry });
    host.emitBlackboardNotifications(entry, envelope);
    return entry;
  }

  export function handleSquadEnvelopeImpl(host: RouterHost, envelope: SwarmEnvelope): void {
    host.record(envelope);
    if (!host.blackboard) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", "Blackboard store is not configured for squad protocol projection."));
      return;
    }
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const action = squadActionFromType(envelope.type);
    if (!action) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", `Unsupported squad envelope: ${envelope.type}.`));
      return;
    }
    const squadId = squadIdFromEnvelope(envelope);
    if (!squadId) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", `${envelope.type} requires payload.squad_id, correlation_id, or task_id.`));
      return;
    }
    const validation = host.validateSquadEnvelope(envelope, payload, action);
    if (validation.status === "rejected") {
      const entry = host.writeSquadDecision(envelope, squadId, {
        action,
        status: "rejected",
        reason: validation.reason,
        value: squadValueFromEnvelope(envelope, {
          squad_id: squadId,
          action,
          status: "rejected",
          reason: validation.reason,
          evaluation: validation.evaluation
        })
      });
      host.deliveries?.markFailed(envelope.id, validation.reason);
      host.receive(host.errorReply(envelope, "SQUAD_POLICY_REJECTED", validation.reason));
      host.events.emitEvent({ type: "blackboard", entry });
      host.emitBlackboardNotifications(entry, envelope);
      return;
    }

    try {
      const claim = action === "create"
        ? host.blackboard.claim({
            swarm_id: envelope.swarm_id,
            session_id: envelope.session_id,
            task_id: envelope.task_id,
            claim_key: `squad/${squadId}`,
            owner: squadLeaderAddress(envelope, payload),
          value: squadValueFromEnvelope(envelope, {
            squad_id: squadId,
            status: "active",
            action,
            members: squadMembersFromPayload(payload),
            roles: squadRolesFromPayload(payload),
            candidates: host.squadCandidateEvaluations(envelope, payload)
          }),
            scope: stringArrayField(payload.scope ?? payload.file_scope ?? payload.fileScope),
            ttl_ms: positiveIntegerField(payload.lease_ttl_ms ?? payload.leaseTtlMs),
            expires_at: stringField(payload.expires_at ?? payload.expiresAt),
            tags: ["squad", "ownership"],
            metadata: host.blackboardMetadataFromEnvelope(envelope, {
              ...payload,
              kind: "claim",
              claim_key: `squad/${squadId}`,
              squad_id: squadId,
              squad_action: action,
              squad_status: "active",
              owner_agent_id: squadLeaderAddress(envelope, payload).agent_id ?? squadLeaderAddress(envelope, payload).role
            })
          })
        : undefined;
      if (claim?.status === "conflict") {
        const reason = claim.conflict?.metadata?.conflict_reason ?? `Squad ${squadId} is already owned by another actor.`;
        const entry = host.writeSquadDecision(envelope, squadId, {
          action,
          status: "rejected",
          reason,
          value: squadValueFromEnvelope(envelope, {
            squad_id: squadId,
            action,
            status: "rejected",
            reason
          })
        });
        host.deliveries?.markFailed(envelope.id, reason);
        host.receive(host.errorReply(envelope, "SQUAD_OWNERSHIP_CONFLICT", reason));
        host.events.emitEvent({ type: "blackboard", entry });
        host.emitBlackboardNotifications(entry, envelope);
        return;
      }

      const release = action === "dissolve"
        ? host.releaseSquadClaim(envelope, squadId, payload)
        : undefined;
      const entry = host.writeSquadDecision(envelope, squadId, {
        action,
        status: squadStatusForAction(action),
        value: squadValueFromEnvelope(envelope, {
          squad_id: squadId,
          action,
          status: squadStatusForAction(action),
          members: squadMembersFromPayload(payload),
          roles: squadRolesFromPayload(payload),
          member: squadMemberAddress(payload) ?? addressLabel(envelope.to),
          role: stringField(payload.role ?? payload.role_id ?? payload.roleId),
          required_capabilities: squadRequiredCapabilities(payload),
          candidates: host.squadCandidateEvaluations(envelope, payload),
          release_entry_id: release?.entry_id
        })
      });
      host.events.emitEvent({ type: "blackboard", entry });
      host.emitBlackboardNotifications(entry, envelope);
      host.receive(host.ackReply(envelope, `${envelope.type}.ack`, {
        squad_id: squadId,
        action,
        status: squadStatusForAction(action),
        claim: claim?.entry,
        release,
        entry,
        evaluation: validation.evaluation
      }));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      host.deliveries?.markFailed(envelope.id, message);
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", message));
    }
  }

  export function squadCandidateEvaluationsImpl(host: RouterHost, envelope: SwarmEnvelope, payload: Record<string, unknown>): Array<Record<string, unknown>> {
    const memberPayloads = squadMemberPayloads(payload);
    const addresses = uniqueSquadAddresses([
      { address: squadLeaderAddress(envelope, payload), requiredCapabilities: stringArrayField(payload.leader_capabilities ?? payload.leaderCapabilities) ?? [] },
      ...memberPayloads.map((member) => ({
        address: agentAddressField(member),
        requiredCapabilities: stringArrayField(member.required_capabilities ?? member.requiredCapabilities ?? member.capabilities) ?? []
      })),
      ...squadRolesFromPayload(payload).flatMap((role) => {
        const roleMember = agentAddressField(role.member ?? role.agent ?? role.assignee) ??
          agentAddressFromIds(role.agent_id ?? role.agentId);
        return roleMember
          ? [{
              address: roleMember,
              requiredCapabilities: stringArrayField(role.required_capabilities ?? role.requiredCapabilities ?? role.capabilities) ?? []
            }]
          : [];
      }),
      { address: squadMemberAddress(payload), requiredCapabilities: squadRequiredCapabilities(payload) }
    ]);
    return addresses.map(({ address, requiredCapabilities }) => {
      const actor = address.agent_id ? host.actors?.get(address.agent_id) : undefined;
      const evaluation = evaluateCapabilityCandidate({
        card: actor ? buildActorCapabilityCard(actor) : undefined,
        requestedCapability: address.capability,
        requiredCapabilities
      });
      return {
        agent_id: address.agent_id,
        role: address.role,
        capability: address.capability,
        available: evaluation.available,
        matched_capabilities: evaluation.matched_capabilities,
        missing_capabilities: evaluation.missing_capabilities,
        reasons: evaluation.reasons,
        cache_profile: evaluation.card?.cache_profile,
        risk_level: evaluation.card?.risk_level,
        active_capability_leases: evaluation.card?.leases.active.map((lease) => ({
          capability: lease.capability,
          source_envelope_id: lease.source_envelope_id,
          expires_at: lease.expires_at
        })),
        health_state: evaluation.card?.health.state,
        source_envelope_id: envelope.id
      };
    });
  }

  export function validateSquadEnvelopeImpl(host: RouterHost, envelope: SwarmEnvelope, payload: Record<string, unknown>, action: SquadAction): SquadValidationResult {
    if (action !== "role.assign") {
      return { status: "accepted" };
    }
    const member = squadMemberAddress(payload) ?? (Array.isArray(envelope.to) ? envelope.to[0] : envelope.to);
    const requiredCapabilities = squadRequiredCapabilities(payload);
    if (!member?.agent_id || requiredCapabilities.length === 0) {
      return { status: "accepted" };
    }
    const actor = host.actors?.get(member.agent_id);
    const evaluation = evaluateCapabilityCandidate({
      card: actor ? buildActorCapabilityCard(actor) : undefined,
      requiredCapabilities
    });
    if (!evaluation.available) {
      return {
        status: "rejected",
        reason: `Squad role assignment rejected for ${member.agent_id}: ${evaluation.reasons.join(" ")}`,
        evaluation
      };
    }
    return { status: "accepted", evaluation };
  }

  export function writeSquadDecisionImpl(host: RouterHost, envelope: SwarmEnvelope, squadId: string, input: {
      action: SquadAction;
      status: string;
      value: unknown;
      reason?: string;
    }): BlackboardEntry {
    if (!host.blackboard) {
      throw new Error("Blackboard store is not configured for squad protocol projection.");
    }
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    return host.blackboard.write({
      swarm_id: envelope.swarm_id,
      session_id: envelope.session_id,
      task_id: envelope.task_id,
      key: `squad/${squadId}/${input.action}/${envelope.id}`,
      type: "decision",
      value: input.value,
      created_by: envelope.from,
      visibility: "team",
      tags: uniqueStrings(["squad", input.action, input.status, ...(stringArrayField(payload.tags) ?? [])]),
      metadata: host.blackboardMetadataFromEnvelope(envelope, {
        ...payload,
        kind: "decision",
        decision_status: input.status === "rejected" ? "rejected" : "accepted",
        squad_id: squadId,
        squad_action: input.action,
        squad_status: input.status,
        conflict_reason: input.reason
      })
    });
  }

  export function releaseSquadClaimImpl(host: RouterHost, envelope: SwarmEnvelope, squadId: string, payload: Record<string, unknown>): BlackboardEntry | undefined {
    if (!host.blackboard) {
      return undefined;
    }
    const active = host.blackboard.getActiveClaim(envelope.session_id, `squad/${squadId}`);
    if (!active) {
      return undefined;
    }
    return host.blackboard.releaseClaim({
      swarm_id: envelope.swarm_id,
      session_id: envelope.session_id,
      task_id: envelope.task_id,
      claim_key: `squad/${squadId}`,
      owner: active.created_by,
      reason: stringField(payload.reason ?? payload.message) ?? "Squad dissolved.",
      status: "released",
      tags: ["squad", "dissolve", "ownership"],
      metadata: host.blackboardMetadataFromEnvelope(envelope, {
        ...payload,
        kind: "claim_release",
        claim_key: `squad/${squadId}`,
        squad_id: squadId,
        squad_action: "dissolve",
        squad_status: "dissolved"
      })
    });
  }
