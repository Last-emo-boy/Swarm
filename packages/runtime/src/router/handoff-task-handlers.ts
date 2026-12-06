import type { RouterHost } from "./types.js";
import type { AgentAddress, BlackboardEntry, SwarmEnvelope, SwarmTask } from "@swarm/protocol";
import type { HandoffSessionRecord } from "@swarm/storage";
import type { HandoffOwnershipAcquireResult, TaskOwnershipAcquireResult } from "./types.js";
import { addressLabel, expectedOutputFormatField, handoffIdFromEnvelope, handoffScope, handoffTaskPacketFromEnvelope, isRecord, normalizeClaimSubject, ownershipExpiresAt, ownershipTtlMs, stringArrayField, stringField, swarmTaskField, swarmTaskTypeField, uniqueStrings, writePolicyField } from "./field-parsers.js";

  export function handleTaskCreateImpl(host: RouterHost, envelope: SwarmEnvelope): void {
    host.record(envelope);
    if (!host.taskStates) {
      host.receive(host.ackReply(envelope, "task.create.ack", { recorded: true, persisted: false }));
      return;
    }
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const task = swarmTaskField(payload.task ?? payload);
    if (!task) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", "task.create requires a valid task payload."));
      return;
    }
    const contract = host.taskContractFromEnvelope(envelope);
    const snapshot = host.taskStates.upsert({
      session_id: envelope.session_id,
      swarm_id: envelope.swarm_id,
      task,
      status: task.status,
      write_policy: contract.write_policy,
      file_scope: contract.file_scope
    });
    host.receive(host.ackReply(envelope, "task.create.ack", { task: snapshot }));
  }

  export function handleTaskCancelImpl(host: RouterHost, envelope: SwarmEnvelope): void {
    host.record(envelope);
    if (!host.taskStates) {
      host.receive(host.ackReply(envelope, "task.cancel.ack", { recorded: true, persisted: false }));
      return;
    }
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const taskId = stringField(payload.task_id ?? payload.taskId) ?? envelope.task_id;
    if (!taskId) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", "task.cancel requires task_id."));
      return;
    }
    const task = swarmTaskField({ ...payload, task_id: taskId, status: "cancelled" });
    if (!task) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", "task.cancel requires enough task fields to persist cancellation."));
      return;
    }
    const snapshot = host.taskStates.upsert({
      session_id: envelope.session_id,
      swarm_id: envelope.swarm_id,
      task,
      status: "cancelled",
      ...host.taskContractFromEnvelope(envelope)
    });
    host.receive(host.ackReply(envelope, "task.cancel.ack", { task: snapshot }));
  }

  export function acquireTaskOwnershipImpl(host: RouterHost, envelope: SwarmEnvelope, owner: AgentAddress): TaskOwnershipAcquireResult {
    if (!host.blackboard || !envelope.task_id) {
      return { status: "claimed", claims: [] };
    }

    host.blackboard.expireClaims(envelope.session_id, { swarm_id: envelope.swarm_id });
    const contract = host.taskContractFromEnvelope(envelope);
    const ownerId = owner.agent_id ?? owner.role ?? "unknown";
    const claims: BlackboardEntry[] = [];
    for (const claimKey of host.taskOwnershipClaimKeys(envelope, contract)) {
      const active = host.blackboard.getActiveClaim(envelope.session_id, claimKey);
      const activeOwner = active?.metadata?.owner_agent_id ?? active?.created_by.agent_id ?? active?.created_by.role;
      if (active && activeOwner === ownerId) {
        continue;
      }

      const result = host.blackboard.claim({
        swarm_id: envelope.swarm_id,
        session_id: envelope.session_id,
        task_id: envelope.task_id,
        claim_key: claimKey,
        owner,
        value: {
          status: "claimed",
          claim_key: claimKey,
          task_id: envelope.task_id,
          owner_agent_id: ownerId,
          write_policy: contract.write_policy,
          file_scope: contract.file_scope,
          source_envelope_id: envelope.id
        },
        scope: contract.file_scope,
        ttl_ms: ownershipTtlMs(envelope),
        expires_at: ownershipExpiresAt(envelope),
        tags: ["ownership", claimKey.startsWith("file/") ? "file" : "task"],
        metadata: {
          source_envelope_id: envelope.id,
          source_envelope_ids: [envelope.id],
          correlation_id: envelope.correlation_id,
          reply_to: envelope.reply_to,
          owner_agent_id: ownerId,
          source_agent_id: owner.agent_id,
          claim_key: claimKey,
          lease_ttl_ms: ownershipTtlMs(envelope),
          write_policy: contract.write_policy,
          file_scope: contract.file_scope
        }
      });

      if (result.status === "conflict") {
        for (const claim of claims.reverse()) {
          host.blackboard.releaseClaim({
            swarm_id: envelope.swarm_id,
            session_id: envelope.session_id,
            task_id: envelope.task_id,
            claim_key: claim.metadata?.claim_key ?? claim.key.replace(/^claim\//, ""),
            owner,
            reason: `Rolled back ownership claim because ${result.entry.metadata?.conflict_reason ?? "another owner already holds the lease"}.`,
            status: "released",
            tags: ["ownership", "rollback"],
            metadata: {
              source_envelope_id: envelope.id,
              source_envelope_ids: [envelope.id],
              correlation_id: envelope.correlation_id,
              reply_to: envelope.reply_to,
              owner_agent_id: ownerId
            }
          });
        }
        const reason = result.entry.metadata?.conflict_reason ??
          `Ownership claim ${claimKey} is already owned by another actor.`;
        host.recordOwnershipConflictDecision(envelope, owner, claimKey, reason, result.entry);
        return { status: "conflict", reason, conflict: result.entry, claims };
      }

      claims.push(result.entry);
    }

    return { status: "claimed", claims };
  }

  export function releaseTaskOwnershipImpl(host: RouterHost, envelope: SwarmEnvelope, owner: AgentAddress, reason: string): void {
    if (!host.blackboard || !envelope.task_id) {
      return;
    }
    const ownerId = owner.agent_id ?? owner.role ?? "unknown";
    const contract = host.taskContractFromEnvelope(envelope);
    for (const claimKey of host.taskOwnershipClaimKeys(envelope, contract)) {
      const active = host.blackboard.getActiveClaim(envelope.session_id, claimKey);
      const activeOwner = active?.metadata?.owner_agent_id ?? active?.created_by.agent_id ?? active?.created_by.role;
      if (!active || activeOwner !== ownerId) {
        continue;
      }
      host.blackboard.releaseClaim({
        swarm_id: envelope.swarm_id,
        session_id: envelope.session_id,
        task_id: envelope.task_id,
        claim_key: claimKey,
        owner,
        reason,
        status: "released",
        tags: ["ownership", "release"],
        metadata: {
          source_envelope_id: envelope.id,
          source_envelope_ids: [envelope.id],
          correlation_id: envelope.correlation_id,
          reply_to: envelope.reply_to,
          owner_agent_id: ownerId,
          write_policy: contract.write_policy,
          file_scope: contract.file_scope
        }
      });
    }
  }

  export function projectHandoffRequestImpl(host: RouterHost, envelope: SwarmEnvelope): void {
    if (!host.handoffs) {
      return;
    }
    const handoffId = handoffIdFromEnvelope(envelope);
    if (!handoffId) {
      host.events.emitEvent({ type: "log", level: "warn", message: `Skipping handoff.request projection without handoff_id (${envelope.id})` });
      return;
    }
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const taskPacket = handoffTaskPacketFromEnvelope(envelope);
    host.handoffs.create({
      handoff_id: handoffId,
      worker_id: stringField(payload.worker_id ?? payload.workerId ?? payload.target_agent_id ?? payload.targetAgentId) ?? addressLabel(envelope.to) ?? handoffId,
      parent_session_id: stringField(payload.parent_session_id ?? payload.parentSessionId) ?? envelope.session_id,
      source_agent: stringField(payload.source_agent ?? payload.sourceAgent ?? payload.requested_by ?? payload.requestedBy ?? payload.requester_agent_id ?? payload.requesterAgentId) ?? envelope.from.agent_id ?? "unknown",
      target_agent_spec_id: stringField(payload.target_agent_spec_id ?? payload.targetAgentSpecId ?? payload.agent_spec_id ?? payload.agentSpecId) ?? taskPacket.agent_spec_id,
      reason: stringField(payload.reason ?? payload.summary ?? payload.objective) ?? envelope.intent,
      task_packet: taskPacket,
      requester_agent_id: stringField(payload.requester_agent_id ?? payload.requesterAgentId ?? payload.requested_by ?? payload.requestedBy) ?? envelope.from.agent_id,
      scope: handoffScope(envelope, taskPacket),
      lease_ttl_ms: ownershipTtlMs(envelope),
      lease_expires_at: ownershipExpiresAt(envelope),
      deadline_at: stringField(payload.deadline_at ?? payload.deadlineAt),
      request_envelope_id: envelope.id
    });
  }

  export function projectHandoffProtocolReceiveImpl(host: RouterHost, envelope: SwarmEnvelope): HandoffOwnershipAcquireResult {
    if (!host.handoffs) {
      return { status: "claimed", claims: [] };
    }
    const handoffId = handoffIdFromEnvelope(envelope);
    if (!handoffId) {
      return { status: "claimed", claims: [] };
    }
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const existing = host.handoffs.get(handoffId);
    if (!existing && envelope.type !== "handoff.request") {
      host.events.emitEvent({ type: "log", level: "warn", message: `Skipping ${envelope.type} projection for unknown handoff ${handoffId}` });
      return { status: "claimed", claims: [] };
    }

    if (envelope.type === "handoff.accept") {
      const ownerAgentId = stringField(payload.owner_agent_id ?? payload.ownerAgentId) ?? envelope.from.agent_id ?? addressLabel(envelope.from) ?? "unknown";
      const ownership = existing
        ? host.acquireHandoffOwnership(envelope, existing, { ...envelope.from, agent_id: ownerAgentId })
        : { status: "claimed" as const, claims: [] };
      if (ownership.status === "conflict") {
        host.handoffs.markConflict({ handoff_id: handoffId, reason: ownership.reason, envelope_id: envelope.id });
        return ownership;
      }
      host.handoffs.markAccepted({
        handoff_id: handoffId,
        owner_agent_id: ownerAgentId,
        envelope_id: envelope.id,
        accepted_at: envelope.created_at,
        lease_ttl_ms: ownershipTtlMs(envelope),
        lease_expires_at: ownershipExpiresAt(envelope)
      });
      return ownership;
    }

    if (envelope.type === "handoff.reject") {
      if (existing) {
        host.releaseHandoffOwnership(envelope, existing, envelope.from, "Handoff was rejected.");
      }
      host.handoffs.markRejected({
        handoff_id: handoffId,
        reason: stringField(payload.reason ?? payload.message ?? payload.summary) ?? "Handoff was rejected.",
        envelope_id: envelope.id
      });
      return { status: "claimed", claims: [] };
    }

    if (envelope.type === "handoff.renew") {
      host.handoffs.renew({
        handoff_id: handoffId,
        owner_agent_id: stringField(payload.owner_agent_id ?? payload.ownerAgentId) ?? envelope.from.agent_id,
        envelope_id: envelope.id,
        lease_ttl_ms: ownershipTtlMs(envelope),
        lease_expires_at: ownershipExpiresAt(envelope)
      });
      return { status: "claimed", claims: [] };
    }

    if (envelope.type === "handoff.checkpoint") {
      host.handoffs.checkpoint({
        handoff_id: handoffId,
        checkpoint: payload.checkpoint ?? payload.last_checkpoint ?? payload.lastCheckpoint ?? payload,
        owner_agent_id: stringField(payload.owner_agent_id ?? payload.ownerAgentId) ?? envelope.from.agent_id,
        envelope_id: envelope.id,
        lease_ttl_ms: ownershipTtlMs(envelope),
        lease_expires_at: ownershipExpiresAt(envelope)
      });
      return { status: "claimed", claims: [] };
    }

    if (envelope.type === "handoff.return") {
      if (existing) {
        host.releaseHandoffOwnership(envelope, existing, envelope.from, "Handoff returned ownership.");
      }
      const status = stringField(payload.status) === "failed" ? "failed" : "returned";
      host.handoffs.finish({
        handoff_id: handoffId,
        status,
        result: stringField(payload.result ?? payload.content ?? payload.summary),
        envelope_id: envelope.id,
        return_contract: payload.return_contract ?? payload.returnContract ?? payload
      });
      return { status: "claimed", claims: [] };
    }

    if (envelope.type === "handoff.take_back") {
      if (existing) {
        const previousOwner = stringField(payload.owner_agent_id ?? payload.ownerAgentId ?? payload.previous_owner ?? payload.previousOwner) ?? existing.owner_agent_id;
        host.releaseHandoffOwnership(
          envelope,
          existing,
          previousOwner ? { agent_id: previousOwner } : envelope.from,
          stringField(payload.reason ?? payload.message) ?? "Handoff ownership was taken back."
        );
      }
      host.handoffs.takeBack(handoffId, {
        requester_agent_id: stringField(payload.requester_agent_id ?? payload.requesterAgentId ?? payload.resulting_owner ?? payload.resultingOwner) ?? envelope.from.agent_id,
        reason: stringField(payload.reason ?? payload.message ?? payload.summary),
        envelope_id: envelope.id
      });
      return { status: "claimed", claims: [] };
    }

    if (envelope.type === "handoff.conflict") {
      host.handoffs.markConflict({
        handoff_id: handoffId,
        reason: stringField(payload.reason ?? payload.message ?? payload.summary) ?? "Handoff ownership conflict.",
        envelope_id: envelope.id
      });
      return { status: "claimed", claims: [] };
    }

    if (envelope.type === "handoff.timeout") {
      host.handoffs.markTimeout({
        handoff_id: handoffId,
        reason: stringField(payload.reason ?? payload.message ?? payload.summary) ?? "Handoff ownership timed out.",
        envelope_id: envelope.id
      });
      return { status: "claimed", claims: [] };
    }

    return { status: "claimed", claims: [] };
  }

  export function acquireHandoffOwnershipImpl(host: RouterHost, envelope: SwarmEnvelope, handoff: HandoffSessionRecord, owner: AgentAddress): HandoffOwnershipAcquireResult {
    if (!host.blackboard) {
      return { status: "claimed", claims: [] };
    }

    host.blackboard.expireClaims(envelope.session_id, { swarm_id: envelope.swarm_id });
    const ownerId = owner.agent_id ?? owner.role ?? "unknown";
    const claims: BlackboardEntry[] = [];
    for (const claimKey of host.handoffOwnershipClaimKeys(envelope, handoff)) {
      const active = host.blackboard.getActiveClaim(envelope.session_id, claimKey);
      const activeOwner = active?.metadata?.owner_agent_id ?? active?.created_by.agent_id ?? active?.created_by.role;
      if (active && activeOwner === ownerId) {
        continue;
      }

      const result = host.blackboard.claim({
        swarm_id: envelope.swarm_id,
        session_id: envelope.session_id,
        task_id: handoff.handoff_id,
        claim_key: claimKey,
        owner,
        value: {
          status: "claimed",
          claim_key: claimKey,
          handoff_id: handoff.handoff_id,
          owner_agent_id: ownerId,
          write_policy: handoff.task_packet.write_policy,
          file_scope: handoff.scope ?? handoff.task_packet.file_scope,
          source_envelope_id: envelope.id
        },
        scope: handoff.scope ?? handoff.task_packet.file_scope,
        ttl_ms: ownershipTtlMs(envelope) ?? handoff.lease_ttl_ms,
        expires_at: ownershipExpiresAt(envelope) ?? handoff.lease_expires_at,
        tags: ["handoff", "ownership", claimKey.startsWith("file/") ? "file" : "handoff"],
        metadata: {
          source_envelope_id: envelope.id,
          source_envelope_ids: [envelope.id],
          correlation_id: envelope.correlation_id,
          reply_to: envelope.reply_to,
          owner_agent_id: ownerId,
          source_agent_id: owner.agent_id,
          claim_key: claimKey,
          handoff_id: handoff.handoff_id,
          lease_ttl_ms: ownershipTtlMs(envelope) ?? handoff.lease_ttl_ms,
          write_policy: handoff.task_packet.write_policy,
          file_scope: handoff.scope ?? handoff.task_packet.file_scope
        }
      });

      if (result.status === "conflict") {
        for (const claim of claims.reverse()) {
          host.blackboard.releaseClaim({
            swarm_id: envelope.swarm_id,
            session_id: envelope.session_id,
            task_id: handoff.handoff_id,
            claim_key: claim.metadata?.claim_key ?? claim.key.replace(/^claim\//, ""),
            owner,
            reason: `Rolled back handoff ownership claim because ${result.entry.metadata?.conflict_reason ?? "another owner already holds the lease"}.`,
            status: "released",
            tags: ["handoff", "ownership", "rollback"],
            metadata: {
              source_envelope_id: envelope.id,
              source_envelope_ids: [envelope.id],
              correlation_id: envelope.correlation_id,
              reply_to: envelope.reply_to,
              owner_agent_id: ownerId,
              handoff_id: handoff.handoff_id
            }
          });
        }
        const reason = result.entry.metadata?.conflict_reason ??
          `Handoff ownership claim ${claimKey} is already owned by another actor.`;
        host.recordHandoffConflictDecision(envelope, handoff, owner, claimKey, reason, result.entry);
        return { status: "conflict", reason, conflict: result.entry, claims };
      }

      claims.push(result.entry);
    }
    return { status: "claimed", claims };
  }

  export function releaseHandoffOwnershipImpl(host: RouterHost, envelope: SwarmEnvelope, handoff: HandoffSessionRecord, owner: AgentAddress, reason: string): void {
    if (!host.blackboard) {
      return;
    }
    const ownerId = owner.agent_id ?? owner.role;
    for (const claimKey of host.handoffOwnershipClaimKeys(envelope, handoff)) {
      const active = host.blackboard.getActiveClaim(envelope.session_id, claimKey);
      const activeOwner = active?.metadata?.owner_agent_id ?? active?.created_by.agent_id ?? active?.created_by.role;
      if (!active || (ownerId && activeOwner !== ownerId)) {
        continue;
      }
      host.blackboard.releaseClaim({
        swarm_id: envelope.swarm_id,
        session_id: envelope.session_id,
        task_id: handoff.handoff_id,
        claim_key: claimKey,
        owner: ownerId ? owner : active.created_by,
        reason,
        status: "released",
        tags: ["handoff", "ownership", "release"],
        metadata: {
          source_envelope_id: envelope.id,
          source_envelope_ids: [envelope.id],
          correlation_id: envelope.correlation_id,
          reply_to: envelope.reply_to,
          owner_agent_id: activeOwner,
          handoff_id: handoff.handoff_id,
          write_policy: handoff.task_packet.write_policy,
          file_scope: handoff.scope ?? handoff.task_packet.file_scope
        }
      });
    }
  }

  export function handoffOwnershipClaimKeysImpl(host: RouterHost, envelope: SwarmEnvelope, handoff: HandoffSessionRecord): string[] {
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const fileScope = handoffScope(envelope, handoff.task_packet);
    const writePolicy = writePolicyField(payload.write_policy ?? payload.writePolicy) ?? handoff.task_packet.write_policy;
    const keys = [`handoff/${handoff.handoff_id}`];
    if (writePolicy !== "read_only") {
      keys.push(...fileScope.map((item) => `file/${normalizeClaimSubject(item)}`));
    }
    return uniqueStrings(keys);
  }

  export function recordHandoffConflictDecisionImpl(host: RouterHost, envelope: SwarmEnvelope, handoff: HandoffSessionRecord, owner: AgentAddress, claimKey: string, reason: string, conflict: BlackboardEntry): void {
    if (!host.blackboard) {
      return;
    }
    const ownerId = owner.agent_id ?? owner.role ?? "unknown";
    const entry = host.blackboard.write({
      swarm_id: envelope.swarm_id,
      session_id: envelope.session_id,
      task_id: handoff.handoff_id,
      key: `handoff/conflict/${claimKey}/${envelope.id}`,
      type: "decision",
      value: {
        status: "rejected",
        claim_key: claimKey,
        handoff_id: handoff.handoff_id,
        requested_owner: ownerId,
        reason,
        conflict_entry_id: conflict.entry_id,
        source_envelope_id: envelope.id
      },
      created_by: { agent_id: "router", role: "handoff_arbiter" },
      visibility: "team",
      tags: ["handoff", "ownership", "conflict", "decision"],
      metadata: {
        kind: "decision",
        source_envelope_id: envelope.id,
        source_envelope_ids: [envelope.id],
        correlation_id: envelope.correlation_id,
        reply_to: envelope.reply_to,
        owner_agent_id: ownerId,
        source_agent_id: owner.agent_id,
        claim_key: claimKey,
        handoff_id: handoff.handoff_id,
        decision_status: "rejected",
        conflict_with_entry_id: conflict.entry_id,
        conflict_reason: reason
      }
    });
    host.events.emitEvent({ type: "blackboard", entry });
  }

  export function recordOwnershipConflictDecisionImpl(host: RouterHost, envelope: SwarmEnvelope, owner: AgentAddress, claimKey: string, reason: string, conflict: BlackboardEntry): void {
    if (!host.blackboard) {
      return;
    }
    const ownerId = owner.agent_id ?? owner.role ?? "unknown";
    const entry = host.blackboard.write({
      swarm_id: envelope.swarm_id,
      session_id: envelope.session_id,
      task_id: envelope.task_id,
      key: `ownership/conflict/${claimKey}/${envelope.id}`,
      type: "decision",
      value: {
        status: "rejected",
        claim_key: claimKey,
        requested_owner: ownerId,
        current_owner: conflict.metadata?.conflict_reason,
        reason,
        conflict_entry_id: conflict.entry_id,
        source_envelope_id: envelope.id
      },
      created_by: { agent_id: "router", role: "ownership_arbiter" },
      visibility: "team",
      tags: ["ownership", "conflict", "decision"],
      metadata: {
        kind: "decision",
        source_envelope_id: envelope.id,
        source_envelope_ids: [envelope.id],
        correlation_id: envelope.correlation_id,
        reply_to: envelope.reply_to,
        owner_agent_id: ownerId,
        source_agent_id: owner.agent_id,
        claim_key: claimKey,
        decision_status: "rejected",
        conflict_with_entry_id: conflict.entry_id,
        conflict_reason: reason
      }
    });
    host.events.emitEvent({ type: "blackboard", entry });
  }

  export function taskContractFromEnvelopeImpl(host: RouterHost, envelope: SwarmEnvelope): {
    write_policy?: "read_only" | "scoped_write" | "workspace_write";
    file_scope: string[];
  } {
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const taskPayload = isRecord(payload.task) ? payload.task : {};
    const existing = envelope.task_id
      ? host.taskStates?.list(envelope.session_id).find((task) => task.task_id === envelope.task_id)
      : undefined;
    const fileScope = stringArrayField(
      payload.file_scope ??
      payload.fileScope ??
      payload.scope ??
      payload.files ??
      payload.paths ??
      taskPayload.file_scope ??
      taskPayload.fileScope ??
      taskPayload.scope
    ) ?? existing?.file_scope ?? [];
    const writePolicy = writePolicyField(
      payload.write_policy ??
      payload.writePolicy ??
      taskPayload.write_policy ??
      taskPayload.writePolicy
    ) ?? existing?.write_policy ?? (fileScope.length > 0 ? "scoped_write" : undefined);
    return {
      write_policy: writePolicy,
      file_scope: uniqueStrings(fileScope)
    };
  }

  export function taskOwnershipClaimKeysImpl(host: RouterHost, envelope: SwarmEnvelope, contract: { write_policy?: "read_only" | "scoped_write" | "workspace_write"; file_scope: string[] }): string[] {
    const keys = [`task/${envelope.task_id}`];
    if (contract.write_policy !== "read_only") {
      keys.push(...contract.file_scope.map((item) => `file/${normalizeClaimSubject(item)}`));
    }
    return uniqueStrings(keys);
  }

  export function taskFromEnvelopeImpl(host: RouterHost, envelope: SwarmEnvelope, status: SwarmTask["status"], taskId = envelope.task_id, assignedTo?: AgentAddress): SwarmTask {
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const fromPayload = swarmTaskField({ ...(isRecord(payload.task) ? payload.task : payload), task_id: taskId, status });
    if (fromPayload) {
      return {
        ...fromPayload,
        status,
        assigned_to: assignedTo ?? fromPayload.assigned_to
      };
    }
    const existing = taskId
      ? host.taskStates?.list(envelope.session_id).find((task) => task.task_id === taskId)
      : undefined;
    const title = existing?.title ??
      stringField(payload.title) ??
      stringField(payload.objective) ??
      stringField(payload.summary) ??
      taskId ??
      envelope.intent;
    return {
      task_id: taskId ?? envelope.id,
      parent_task_id: existing?.parent_task_id,
      title,
      description: stringField(payload.description) ?? title,
      objective: stringField(payload.objective ?? payload.task ?? payload.summary) ?? title,
      type: swarmTaskTypeField(payload.type) ?? "coding",
      status,
      required_capabilities: stringArrayField(payload.required_capabilities ?? payload.requiredCapabilities) ?? existing?.required_capabilities ?? [],
      inputs: isRecord(payload.inputs) ? payload.inputs : {},
      expected_output: {
        format: expectedOutputFormatField(isRecord(payload.expected_output) ? payload.expected_output.format : undefined)
      },
      dependencies: stringArrayField(payload.dependencies) ?? existing?.dependencies,
      assigned_to: assignedTo ?? existing?.assigned_to,
      risk_class: payload.risk_class === "r0" || payload.risk_class === "r1" || payload.risk_class === "r2" || payload.risk_class === "r3" || payload.risk_class === "r4" ? payload.risk_class : undefined,
      deadline_at: stringField(payload.deadline_at ?? payload.deadlineAt),
      constraints: stringArrayField(payload.constraints),
      acceptance_criteria: stringArrayField(payload.acceptance_criteria ?? payload.acceptanceCriteria)
    };
  }

  export function updateTaskStateFromTaskEnvelopeImpl(host: RouterHost, envelope: SwarmEnvelope, status: SwarmTask["status"], options: {
      assigned_to?: AgentAddress;
      last_error?: string;
    } = {}): void {
    if (!host.taskStates || !envelope.task_id) {
      return;
    }
    const task = host.taskFromEnvelope(envelope, status, envelope.task_id, options.assigned_to);
    host.taskStates.upsert({
      session_id: envelope.session_id,
      swarm_id: envelope.swarm_id,
      task,
      status,
      attempt: envelope.attempt,
      assigned_to: options.assigned_to ?? task.assigned_to,
      capability: options.assigned_to?.capability ?? task.assigned_to?.capability,
      ...host.taskContractFromEnvelope(envelope),
      last_error: options.last_error
    });
  }

  export function handleArtifactCreateImpl(host: RouterHost, envelope: SwarmEnvelope): void {
    host.record(envelope);
    if (!host.artifacts) {
      host.receive(host.ackReply(envelope, "artifact.create.ack", { recorded: true, persisted: false }));
      return;
    }
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const path = stringField(payload.path);
    const type = stringField(payload.type);
    if (!path || !type) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", "artifact.create requires path and type."));
      return;
    }
    try {
      const artifact = host.artifacts.create({
        artifact_id: stringField(payload.artifact_id ?? payload.artifactId),
        session_id: stringField(payload.session_id) ?? envelope.session_id,
        path,
        type,
        summary: stringField(payload.summary)
      });
      host.receive(host.ackReply(envelope, "artifact.create.ack", { artifact }));
    } catch (error) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", error instanceof Error ? error.message : String(error)));
    }
  }

  export function handleArtifactUpdateImpl(host: RouterHost, envelope: SwarmEnvelope): void {
    host.record(envelope);
    if (!host.artifacts) {
      host.receive(host.ackReply(envelope, "artifact.update.ack", { recorded: true, persisted: false }));
      return;
    }
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const artifactId = stringField(payload.artifact_id ?? payload.artifactId);
    if (!artifactId) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", "artifact.update requires artifact_id."));
      return;
    }
    try {
      const artifact = host.artifacts.update({
        artifact_id: artifactId,
        path: stringField(payload.path),
        type: stringField(payload.type),
        summary: stringField(payload.summary)
      });
      host.receive(host.ackReply(envelope, "artifact.update.ack", { artifact }));
    } catch (error) {
      host.receive(host.errorReply(envelope, "INVALID_PAYLOAD", error instanceof Error ? error.message : String(error)));
    }
  }
