import type { SwarmEnvelope } from "@swarm/protocol";
import type { AgentActorRecord } from "@swarm/storage";
import type { ProtocolReplayHandoff, ProtocolReplayNegotiation, ProtocolReplayNegotiationEvent, ProtocolReplaySquad, ProtocolReplaySymphonyClaim, ProtocolReplayWorker } from "./types.js";
import { actorLabel, addressFromPayload, addressFromTo, addressIncludes, addressLabelFromTo, assignNumber, assignString, assignStringArray, capabilityFromAddress, checkpointFromEnvelope, enrichSquadFromPayload, ensureWorker, isCheckpointEnvelope, markSquadMemberLeft, negotiationActionFromType, recordPayload, resultFromEnvelope, squadActionFromType, squadMemberFromPayload, squadMembersFromPayload, squadRolesFromPayload, stringArray, stringField, uniqueStrings, upsertSquadMember, workerIdFromEnvelope } from "./helpers.js";

export function applyEnvelopeToWorkers(workers: Map<string, ProtocolReplayWorker>, envelope: SwarmEnvelope): void {
  if (envelope.type.startsWith("handoff.")) {
    return;
  }
  const workerId = workerIdFromEnvelope(envelope);
  if (!workerId) {
    return;
  }
  const worker = ensureWorker(workers, workerId, envelope);
  worker.source_envelope_ids.push(envelope.id);
  const payload = recordPayload(envelope.payload);
  const summary = stringField(payload.summary ?? payload.message ?? payload.objective);
  if (summary) {
    worker.last_progress = summary;
  }
  worker.capability = stringField(payload.capability) ?? capabilityFromAddress(envelope.to) ?? worker.capability;
  worker.objective = stringField(payload.objective ?? payload.task ?? payload.title) ?? worker.objective;

  switch (envelope.type) {
    case "task.assign":
      worker.status = "assigned";
      worker.assigned_by = envelope.from.agent_id ?? envelope.from.role;
      worker.owner_agent_id = addressLabelFromTo(envelope.to) ?? worker.owner_agent_id;
      break;
    case "task.accept":
      worker.status = "accepted";
      worker.owner_agent_id = envelope.from.agent_id ?? worker.owner_agent_id;
      worker.accepted_at = envelope.created_at;
      break;
    case "task.start":
      worker.status = "running";
      worker.owner_agent_id = envelope.from.agent_id ?? worker.owner_agent_id;
      worker.started_at = envelope.created_at;
      break;
    case "task.progress":
    case "task.checkpoint":
      if (isCheckpointEnvelope(envelope)) {
        worker.status = "checkpointed";
        worker.checkpoints.push(checkpointFromEnvelope(envelope));
      } else if (worker.status !== "completed" && worker.status !== "failed") {
        worker.status = "running";
      }
      break;
    case "task.result":
      worker.status = "completed";
      worker.owner_agent_id = envelope.from.agent_id ?? worker.owner_agent_id;
      worker.completed_at = envelope.created_at;
      worker.result = resultFromEnvelope(envelope);
      break;
    case "task.fail":
      worker.status = "failed";
      worker.owner_agent_id = envelope.from.agent_id ?? worker.owner_agent_id;
      worker.failed_at = envelope.created_at;
      worker.error = stringField(payload.message ?? payload.error ?? payload.summary) ?? envelope.intent;
      break;
    case "task.reject":
      worker.status = "rejected";
      worker.owner_agent_id = envelope.from.agent_id ?? worker.owner_agent_id;
      worker.rejected_at = envelope.created_at;
      worker.error = stringField(payload.message ?? payload.reason) ?? "Task rejected.";
      break;
    case "task.cancel":
      worker.status = "cancelled";
      worker.error = stringField(payload.reason ?? payload.message) ?? "Task cancelled.";
      break;
    case "task.supersede":
      worker.status = "superseded";
      worker.error = stringField(payload.reason ?? payload.message) ?? "Task superseded.";
      break;
    default:
      break;
  }
}

export function applyEnvelopeToHandoffs(handoffs: Map<string, ProtocolReplayHandoff>, envelope: SwarmEnvelope): void {
  const payload = recordPayload(envelope.payload);
  const isHandoffProtocol = envelope.type.startsWith("handoff.");
  const isLegacyHandoffTask = Boolean(envelope.task_id?.startsWith("handoff"));
  const handoffId = stringField(payload.handoff_id ?? payload.handoffId) ?? (isLegacyHandoffTask ? envelope.task_id : undefined);
  if (!handoffId) {
    return;
  }
  if (!isHandoffProtocol && !isLegacyHandoffTask) {
    return;
  }
  const handoff = handoffs.get(handoffId) ?? {
    handoff_id: handoffId,
    task_id: envelope.task_id,
    status: "unknown",
    source_envelope_ids: []
  };
  assignString(handoff, "worker_id", payload.worker_id ?? payload.workerId);
  assignString(handoff, "source_agent", payload.source_agent ?? payload.sourceAgent);
  handoff.source_agent = handoff.source_agent ?? envelope.from.agent_id;
  assignString(handoff, "target_agent_spec_id", payload.target_agent_spec_id ?? payload.targetAgentSpecId ?? payload.agent_spec_id);
  assignString(handoff, "reason", payload.reason);
  handoff.source_envelope_ids.push(envelope.id);
  handoff.task_id = envelope.task_id ?? handoff.task_id;
  assignString(handoff, "worker_id", payload.worker_id ?? payload.workerId);
  assignString(handoff, "requester_agent_id", payload.requester_agent_id ?? payload.requesterAgentId ?? payload.requested_by);
  assignString(handoff, "owner_agent_id", payload.owner_agent_id ?? payload.ownerAgentId);
  assignString(handoff, "target_agent_spec_id", payload.target_agent_spec_id ?? payload.targetAgentSpecId ?? payload.agent_spec_id);
  assignString(handoff, "reason", payload.reason);
  assignStringArray(handoff, "scope", payload.scope ?? payload.file_scope ?? payload.fileScope);
  assignNumber(handoff, "lease_ttl_ms", payload.lease_ttl_ms ?? payload.leaseTtlMs);
  assignString(handoff, "lease_expires_at", payload.lease_expires_at ?? payload.leaseExpiresAt);
  assignString(handoff, "deadline_at", payload.deadline_at ?? payload.deadlineAt);
  handoff.last_envelope_id = envelope.id;

  if (isHandoffProtocol) {
    applyHandoffProtocolEnvelope(handoff, envelope, payload);
  } else if (envelope.type === "task.assign" || envelope.type === "task.accept" || envelope.type === "task.start" || envelope.type === "task.progress") {
    handoff.status = "active";
    handoff.protocol_status = handoff.protocol_status ?? "accepted";
    handoff.owner_agent_id = envelope.type === "task.assign"
      ? addressLabelFromTo(envelope.to) ?? handoff.owner_agent_id
      : envelope.from.agent_id ?? handoff.owner_agent_id;
  } else if (envelope.type === "task.result") {
    handoff.status = "returned";
    handoff.protocol_status = "returned";
    handoff.owner_agent_id = envelope.from.agent_id ?? handoff.owner_agent_id;
    handoff.result = stringField(payload.result ?? payload.content ?? payload.summary);
  } else if (envelope.type === "task.fail") {
    handoff.status = "failed";
    handoff.protocol_status = "failed";
    handoff.owner_agent_id = envelope.from.agent_id ?? handoff.owner_agent_id;
    handoff.result = stringField(payload.message ?? payload.error ?? payload.summary);
  } else if (envelope.type === "task.cancel") {
    handoff.status = "taken_back";
    handoff.protocol_status = "taken_back";
    handoff.result = stringField(payload.reason ?? payload.message);
  } else if (envelope.type === "task.supersede") {
    handoff.status = "superseded";
    handoff.protocol_status = "failed";
    handoff.result = stringField(payload.reason ?? payload.message);
  }
  handoffs.set(handoffId, handoff);
}

function applyHandoffProtocolEnvelope(
  handoff: ProtocolReplayHandoff,
  envelope: SwarmEnvelope,
  payload: Record<string, unknown>
): void {
  switch (envelope.type) {
    case "handoff.request":
      handoff.status = "active";
      handoff.protocol_status = "requested";
      handoff.request_envelope_id = envelope.id;
      handoff.requester_agent_id = handoff.requester_agent_id ?? envelope.from.agent_id ?? handoff.source_agent;
      break;
    case "handoff.accept":
      handoff.status = "active";
      handoff.protocol_status = "accepted";
      handoff.owner_agent_id = envelope.from.agent_id ?? handoff.owner_agent_id;
      handoff.accepted_at = envelope.created_at;
      handoff.accept_envelope_id = envelope.id;
      break;
    case "handoff.reject":
      handoff.status = "failed";
      handoff.protocol_status = "rejected";
      handoff.conflict_reason = stringField(payload.reason ?? payload.message ?? payload.summary) ?? handoff.conflict_reason;
      handoff.result = handoff.conflict_reason;
      break;
    case "handoff.renew":
      handoff.status = "active";
      handoff.protocol_status = "renewed";
      handoff.owner_agent_id = envelope.from.agent_id ?? handoff.owner_agent_id;
      break;
    case "handoff.checkpoint":
      handoff.status = "active";
      handoff.protocol_status = "checkpointed";
      handoff.owner_agent_id = envelope.from.agent_id ?? handoff.owner_agent_id;
      handoff.last_checkpoint = payload.checkpoint ?? payload.last_checkpoint ?? payload.lastCheckpoint ?? payload;
      break;
    case "handoff.return":
      handoff.status = stringField(payload.status) === "failed" ? "failed" : "returned";
      handoff.protocol_status = handoff.status === "failed" ? "failed" : "returned";
      handoff.owner_agent_id = envelope.from.agent_id ?? handoff.owner_agent_id;
      handoff.return_contract = payload.return_contract ?? payload.returnContract ?? payload;
      handoff.return_envelope_id = envelope.id;
      handoff.result = stringField(payload.result ?? payload.content ?? payload.summary) ?? handoff.result;
      break;
    case "handoff.take_back":
      handoff.status = "taken_back";
      handoff.protocol_status = "taken_back";
      handoff.requester_agent_id = stringField(payload.requester_agent_id ?? payload.requesterAgentId) ?? envelope.from.agent_id ?? handoff.requester_agent_id;
      handoff.owner_agent_id = stringField(payload.resulting_owner ?? payload.resultingOwner) ?? envelope.from.agent_id ?? handoff.owner_agent_id;
      handoff.take_back_envelope_id = envelope.id;
      handoff.result = stringField(payload.reason ?? payload.message ?? payload.summary) ?? handoff.result;
      break;
    case "handoff.conflict":
      handoff.status = "active";
      handoff.protocol_status = "conflict";
      handoff.conflict_reason = stringField(payload.reason ?? payload.message ?? payload.summary) ?? handoff.conflict_reason;
      break;
    case "handoff.timeout":
      handoff.status = "active";
      handoff.protocol_status = "timeout";
      handoff.conflict_reason = stringField(payload.reason ?? payload.message ?? payload.summary) ?? handoff.conflict_reason;
      break;
    default:
      break;
  }
}

export function applyEnvelopeToSymphony(symphony: Map<string, ProtocolReplaySymphonyClaim>, envelope: SwarmEnvelope): void {
  const payload = recordPayload(envelope.payload);
  const participant = envelope.from.agent_id === "symphony.scheduler" ||
    addressIncludes(envelope.to, "symphony.scheduler") ||
    stringField(payload.source) === "symphony" ||
    stringField(payload.source_identity ?? payload.sourceIdentity)?.includes("symphony");
  const workItemKey = stringField(payload.work_item_key ?? payload.workItemKey ?? payload.source_id ?? payload.sourceId);
  const claimKey = stringField(payload.claim_key ?? payload.claimKey) ?? workItemKey;
  if (!participant && !claimKey) {
    return;
  }
  const key = claimKey ?? `${envelope.session_id}:${envelope.task_id ?? envelope.id}`;
  const claim = symphony.get(key) ?? {
    claim_key: key,
    work_item_key: workItemKey,
    workflow_path: stringField(payload.workflow_path ?? payload.workflowPath),
    session_id: envelope.session_id,
    owner_id: stringField(payload.owner_id ?? payload.ownerId) ?? envelope.from.agent_id,
    status: "observed",
    source_envelope_ids: []
  };
  claim.source_envelope_ids.push(envelope.id);
  claim.work_item_key = workItemKey ?? claim.work_item_key;
  claim.workflow_path = stringField(payload.workflow_path ?? payload.workflowPath) ?? claim.workflow_path;
  claim.session_id = stringField(payload.session_id ?? payload.sessionId) ?? envelope.session_id ?? claim.session_id;
  claim.owner_id = stringField(payload.owner_id ?? payload.ownerId) ?? envelope.from.agent_id ?? claim.owner_id;
  if (envelope.type === "task.assign" || envelope.type === "task.accept" || envelope.type === "task.start") {
    claim.status = envelope.type === "task.assign" ? "claimed" : "running";
  } else if (envelope.type === "task.result") {
    claim.status = "completed";
    claim.result = stringField(payload.result ?? payload.summary ?? payload.content);
  } else if (envelope.type === "task.fail") {
    claim.status = "failed";
    claim.result = stringField(payload.message ?? payload.error ?? payload.summary);
  } else if (envelope.type === "task.cancel") {
    claim.status = "cancelled";
    claim.result = stringField(payload.reason ?? payload.message);
  } else if (stringField(payload.status)) {
    claim.status = stringField(payload.status) ?? claim.status;
  }
  symphony.set(key, claim);
}

export function applyEnvelopeToNegotiations(negotiations: Map<string, ProtocolReplayNegotiation>, envelope: SwarmEnvelope): void {
  const action = negotiationActionFromType(envelope.type);
  if (!action) {
    return;
  }
  const payload = recordPayload(envelope.payload);
  const negotiationId = stringField(payload.negotiation_id ?? payload.negotiationId) ?? envelope.correlation_id ?? envelope.task_id ?? envelope.id;
  const negotiation = negotiations.get(negotiationId) ?? {
    negotiation_id: negotiationId,
    task_id: envelope.task_id,
    status: "unknown",
    opened_by: envelope.from.agent_id ?? envelope.from.role,
    events: [],
    source_envelope_ids: []
  };
  negotiation.task_id = envelope.task_id ?? negotiation.task_id;
  negotiation.current_owner = envelope.from.agent_id ?? envelope.from.role ?? negotiation.current_owner;
  negotiation.source_envelope_ids.push(envelope.id);
  const event: ProtocolReplayNegotiationEvent = {
    envelope_id: envelope.id,
    action,
    at: envelope.created_at,
    from: actorLabel(envelope.from),
    to: addressLabelFromTo(envelope.to),
    reason: stringField(payload.reason ?? payload.message ?? payload.summary),
    suggested_alternative: payload.suggested_alternative ?? payload.suggestedAlternative,
    terms: payload.terms ?? payload.proposal ?? payload.counter_terms ?? payload.counterTerms ?? payload.handoff_terms ?? payload.handoffTerms ?? payload.contract ?? payload.value
  };
  negotiation.events.push(event);

  switch (action) {
    case "propose":
      negotiation.status = "proposed";
      break;
    case "counter":
      negotiation.status = "countered";
      break;
    case "accept":
      negotiation.status = "accepted";
      negotiation.accepted_by = event.from;
      negotiation.contract = payload.contract ?? payload.accepted_contract ?? payload.acceptedContract ?? event.terms;
      break;
    case "decline":
      negotiation.status = "declined";
      negotiation.declined_by = event.from;
      negotiation.reason = event.reason;
      negotiation.suggested_alternative = event.suggested_alternative;
      break;
    case "delegate":
      negotiation.status = "delegated";
      negotiation.delegated_to = event.to;
      break;
    case "escalate":
      negotiation.status = "escalated";
      negotiation.escalated_to = event.to;
      negotiation.reason = event.reason;
      break;
  }
  negotiations.set(negotiationId, negotiation);
}

export function applyEnvelopeToSquads(squads: Map<string, ProtocolReplaySquad>, envelope: SwarmEnvelope): void {
  const action = squadActionFromType(envelope.type);
  if (!action) {
    return;
  }
  const payload = recordPayload(envelope.payload);
  const squadId = stringField(payload.squad_id ?? payload.squadId) ?? envelope.correlation_id ?? envelope.task_id ?? envelope.id;
  const leader = addressFromPayload(payload.leader ?? payload.leader_agent ?? payload.leaderAgent ?? payload.owner) ?? envelope.from;
  const squad = squads.get(squadId) ?? {
    squad_id: squadId,
    task_id: envelope.task_id,
    status: "unknown",
    leader_agent_id: actorLabel(leader),
    objective: stringField(payload.objective ?? payload.summary),
    members: [],
    events: [],
    source_envelope_ids: []
  };
  squad.task_id = envelope.task_id ?? squad.task_id;
  squad.leader_agent_id = actorLabel(leader) ?? squad.leader_agent_id;
  squad.objective = stringField(payload.objective ?? payload.summary) ?? squad.objective;
  enrichSquadFromPayload(squad, payload);
  squad.source_envelope_ids.push(envelope.id);
  const member = squadMemberFromPayload(payload) ?? addressFromTo(envelope.to);
  const requiredCapabilities = uniqueStrings([
    ...(stringArray(payload.required_capabilities ?? payload.requiredCapabilities) ?? []),
    ...(stringArray(payload.capabilities) ?? []),
    ...(member?.capabilities ?? [])
  ]);
  squad.events.push({
    envelope_id: envelope.id,
    action,
    at: envelope.created_at,
    from: actorLabel(envelope.from),
    member_id: member ? actorLabel(member) : undefined,
    role: stringField(payload.role ?? payload.role_id ?? payload.roleId) ?? member?.role,
    required_capabilities: requiredCapabilities,
    reason: stringField(payload.reason ?? payload.message ?? payload.summary)
  });

  if (action === "create") {
    squad.status = "active";
    upsertSquadMember(squad, leader, {
      role: stringField(payload.leader_role ?? payload.leaderRole) ?? "leader",
      capabilities: stringArray(payload.leader_capabilities ?? payload.leaderCapabilities) ?? [],
      at: envelope.created_at,
      envelopeId: envelope.id
    });
    for (const candidate of squadMembersFromPayload(payload)) {
      upsertSquadMember(squad, candidate, {
        role: candidate.role,
        capabilities: candidate.capabilities ?? [],
        at: envelope.created_at,
        envelopeId: envelope.id
      });
    }
    for (const role of squadRolesFromPayload(payload)) {
      const roleMember = addressFromPayload(role.member ?? role.agent ?? role.assignee) ??
        (stringField(role.agent_id ?? role.agentId) ? { agent_id: stringField(role.agent_id ?? role.agentId) } : undefined);
      if (roleMember) {
        upsertSquadMember(squad, roleMember, {
          role: stringField(role.role ?? role.role_id ?? role.roleId),
          capabilities: stringArray(role.required_capabilities ?? role.requiredCapabilities ?? role.capabilities) ?? [],
          at: envelope.created_at,
          envelopeId: envelope.id
        });
      }
    }
  } else if (action === "join" || action === "role.assign") {
    if (member) {
      upsertSquadMember(squad, member, {
        role: stringField(payload.role ?? payload.role_id ?? payload.roleId) ?? member.role,
        capabilities: requiredCapabilities,
        at: envelope.created_at,
        envelopeId: envelope.id
      });
    }
    squad.status = "active";
  } else if (action === "leave") {
    if (member) {
      markSquadMemberLeft(squad, actorLabel(member), envelope.created_at, envelope.id);
    }
  } else if (action === "dissolve") {
    squad.status = "dissolved";
    for (const existing of squad.members) {
      existing.status = "left";
      existing.left_at = existing.left_at ?? envelope.created_at;
      existing.source_envelope_ids = uniqueStrings([...existing.source_envelope_ids, envelope.id]);
    }
  }
  squads.set(squadId, squad);
}

export function applyActorOwnership(workers: Map<string, ProtocolReplayWorker>, actor: AgentActorRecord): void {
  if (!actor.current_worker_id && !actor.current_task_id) {
    return;
  }
  const workerId = actor.current_worker_id ?? actor.current_task_id;
  if (!workerId) {
    return;
  }
  const existing = workers.get(workerId) ?? {
    worker_id: workerId,
    task_id: actor.current_task_id ?? workerId,
    owner_agent_id: actor.actor_id,
    status: actor.status === "offline" ? "unknown" : "running",
    checkpoints: [],
    source_envelope_ids: []
  };
  existing.owner_agent_id = actor.actor_id;
  existing.task_id = actor.current_task_id ?? existing.task_id;
  workers.set(workerId, existing);
}
