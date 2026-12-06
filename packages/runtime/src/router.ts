import type { RouterHost } from "./router/types.js";
import { handleBlackboardWriteImpl, handleBlackboardCollaborationEnvelopeImpl, writeBlackboardCollaborationImpl, blackboardMetadataFromEnvelopeImpl, handleBlackboardReadImpl, handleBlackboardUpdateImpl, handleBlackboardLockImpl, handleBlackboardUnlockImpl, emitBlackboardNotificationsImpl, selectBlackboardEntriesImpl, applyBlackboardLimitImpl } from "./router/blackboard-handlers.js";
import { handleBidSubmitImpl, handleBidAwardImpl, handleConsensusVoteImpl, decisionPolicyForProposalImpl, evaluateDecisionPolicyImpl, decisionVotesForProposalImpl } from "./router/consensus-handlers.js";
import { handleTaskCreateImpl, handleTaskCancelImpl, acquireTaskOwnershipImpl, releaseTaskOwnershipImpl, projectHandoffRequestImpl, projectHandoffProtocolReceiveImpl, acquireHandoffOwnershipImpl, releaseHandoffOwnershipImpl, handoffOwnershipClaimKeysImpl, recordHandoffConflictDecisionImpl, recordOwnershipConflictDecisionImpl, taskContractFromEnvelopeImpl, taskOwnershipClaimKeysImpl, taskFromEnvelopeImpl, updateTaskStateFromTaskEnvelopeImpl, handleArtifactCreateImpl, handleArtifactUpdateImpl } from "./router/handoff-task-handlers.js";
import { projectNegotiationEnvelopeImpl, validateNegotiationDelegationImpl, recordNegotiationDecisionImpl, handleSquadEnvelopeImpl, squadCandidateEvaluationsImpl, validateSquadEnvelopeImpl, writeSquadDecisionImpl, releaseSquadClaimImpl } from "./router/squad-negotiation-handlers.js";
import { EventEmitter } from "node:events";
import { createEnvelope } from "@swarm/protocol";
import type { AgentAddress, BlackboardCollaborationKind, BlackboardCollaborationMetadata, BlackboardDecisionPolicy, BlackboardDecisionStatus, BlackboardDecisionVote, BlackboardEntry, SwarmEnvelope, SwarmTask } from "@swarm/protocol";
import { ArtifactStore } from "@swarm/storage";
import { BlackboardStore } from "@swarm/storage";
import { AgentActorStore } from "@swarm/storage";
import { EnvelopeDeliveryStore, type EnvelopeDeliveryRecipient } from "@swarm/storage";
import { HandoffStore, type HandoffSessionRecord } from "@swarm/storage";
import { TaskStateStore } from "@swarm/storage";
import { TraceStore } from "@swarm/storage";
import { RuntimeEvents } from "./events.js";
import { AgentRegistry, type RegisteredAgent } from "./registry.js";
import { decideEnvelopeAutonomy } from "@swarm/storage";
import { buildActorCapabilityCard, evaluateCapabilityCandidate, type CapabilityCandidateEvaluation } from "@swarm/tooling/extensions";
import type { BidSubmission, ConsensusVote, DecisionPolicyEvaluation, HandoffOwnershipAcquireResult, NegotiationAction, NegotiationProjectionResult, RequestOptions, SquadAction, SquadValidationResult, TaskOwnershipAcquireResult } from "./router/types.js";
import { addressLabel, addressMatches, agentAddressField, agentAddressFromIds, agentCardField, agentStatusField, blackboardClaimReleaseStatus, blackboardCollaborationKind, blackboardDecisionFinalStatus, blackboardDecisionStatus, blackboardEntryType, blackboardKindFromEnvelopeType, blackboardReviewVerdict, blackboardSubscriptionFilter, blackboardSubscriptionMatchesEntry, blackboardVisibility, correlationKey, dedupeTargets, expectedOutputFormatField, formatCandidateEvaluation, handoffIdFromEnvelope, handoffScope, handoffTaskPacketFromEnvelope, isBlackboardCollaborationEnvelope, isExpired, isRecord, normalizeClaimSubject, numberField, ownershipExpiresAt, ownershipTtlMs, positiveIntegerField, recordPayload, selectBestBid, stringArrayField, stringField, swarmTaskField, swarmTaskTypeField, taskAssignmentRequiresAccept, taskStatusFromTerminalEnvelope, uniqueStrings, writePolicyField } from "./router/field-parsers.js";
import { consensusResult, decisionPolicyFromPayload, decisionPolicyFromUnknown, decisionPolicyInitialStatus, decisionValueWithPolicy, decisionVoteFromConsensusVote, decisionVoteFromReviewEntry, decisionVotesFromPayload, decisionWaitingFor, defaultDecisionPolicy, hasSuggestedAlternative, isApproveVote, isNegotiationEnvelope, isRejectVote, isSquadEnvelope, negotiationActionFromType, negotiationDelegationChain, negotiationIdFromEnvelope, negotiationValueFromEnvelope, proposalValueWithPolicy, squadActionFromType, squadIdFromEnvelope, squadLeaderAddress, squadMemberAddress, squadMemberPayloads, squadMembersFromPayload, squadRequiredCapabilities, squadRolesFromPayload, squadStatusForAction, squadValueFromEnvelope, timeoutFallbackSatisfied, uniqueSquadAddresses, userApprovalSatisfied } from "./router/policy-parsers.js";

export class EnvelopeRouter extends EventEmitter {
  private readonly processedKeys = new Map<string, string>(); // idempotency_key → envelope_id
  private readonly pendingBids = new Map<string, BidSubmission[]>();
  private readonly pendingConsensus = new Map<string, ConsensusVote[]>();

  constructor(
    private readonly registry: AgentRegistry,
    private readonly traceStore: TraceStore,
    private readonly events: RuntimeEvents,
    private readonly blackboard?: BlackboardStore,
    private readonly artifacts?: ArtifactStore,
    private readonly taskStates?: TaskStateStore,
    private readonly deliveries?: EnvelopeDeliveryStore,
    private readonly actors?: AgentActorStore,
    private readonly handoffs?: HandoffStore
  ) {
    super();
  }

  async dispatch(envelope: SwarmEnvelope): Promise<void> {
    if (envelope.idempotency_key) {
      const existing = this.processedKeys.get(envelope.idempotency_key);
      if (existing) {
        this.deliveries?.recordSuperseded(envelope, existing);
        this.events.emitEvent({ type: "log", level: "info", message: `Skipping duplicate envelope ${envelope.type} (idempotent, matched ${existing})` });
        return;
      }
    }

    this.assertAutonomyAllowed(envelope);

    if (isExpired(envelope)) {
      this.deliveries?.recordExpired(envelope);
      this.events.emitEvent({ type: "log", level: "warn", message: `Skipping expired envelope ${envelope.type} (${envelope.id})` });
      return;
    }

    if (isNegotiationEnvelope(envelope.type)) {
      const negotiation = this.projectNegotiationEnvelope(envelope);
      if (negotiation.status === "blocked") {
        this.recordRouterDelivery(envelope);
        this.record(envelope);
        this.deliveries?.markFailed(envelope.id, negotiation.reason);
        this.events.emitEvent({ type: "log", level: "warn", message: negotiation.reason });
        this.receive(this.errorReply(envelope, "NEGOTIATION_POLICY_BLOCKED", negotiation.reason));
        return;
      }
      if (negotiation.status === "invalid") {
        this.recordRouterDelivery(envelope);
        this.record(envelope);
        this.deliveries?.markFailed(envelope.id, negotiation.reason);
        this.receive(this.errorReply(envelope, "INVALID_PAYLOAD", negotiation.reason));
        return;
      }
    }

    if (isSquadEnvelope(envelope.type)) {
      this.recordRouterDelivery(envelope);
      this.handleSquadEnvelope(envelope);
      return;
    }

    if (envelope.type === "handoff.request") {
      this.projectHandoffRequest(envelope);
    }

    if (envelope.type === "swarm.init" || envelope.type === "swarm.join" || envelope.type === "swarm.leave" || envelope.type === "swarm.heartbeat" || envelope.type === "swarm.shutdown") {
      this.recordRouterDelivery(envelope);
      this.handleSwarmLifecycle(envelope);
      return;
    }

    if (envelope.type === "agent.register") {
      this.recordRouterDelivery(envelope);
      this.handleAgentRegister(envelope);
      return;
    }

    if (envelope.type === "agent.update_status") {
      this.recordRouterDelivery(envelope);
      this.handleAgentUpdateStatus(envelope);
      return;
    }

    if (envelope.type === "agent.capability_query") {
      this.recordRouterDelivery(envelope);
      this.handleCapabilityQuery(envelope);
      return;
    }

    if (envelope.type === "user.message") {
      this.recordRouterDelivery(envelope);
      this.handleUserMessage(envelope);
      return;
    }

    if (envelope.type === "blackboard.write") {
      this.recordRouterDelivery(envelope);
      this.handleBlackboardWrite(envelope);
      return;
    }

    if (isBlackboardCollaborationEnvelope(envelope.type)) {
      this.recordRouterDelivery(envelope);
      this.handleBlackboardCollaborationEnvelope(envelope);
      return;
    }

    if (envelope.type === "blackboard.read") {
      this.recordRouterDelivery(envelope);
      this.handleBlackboardRead(envelope);
      return;
    }

    if (envelope.type === "blackboard.update") {
      this.recordRouterDelivery(envelope);
      this.handleBlackboardUpdate(envelope);
      return;
    }

    if (envelope.type === "blackboard.lock") {
      this.recordRouterDelivery(envelope);
      this.handleBlackboardLock(envelope);
      return;
    }

    if (envelope.type === "blackboard.unlock") {
      this.recordRouterDelivery(envelope);
      this.handleBlackboardUnlock(envelope);
      return;
    }

    if (envelope.type === "bid.submit") {
      this.recordRouterDelivery(envelope);
      this.handleBidSubmit(envelope);
      return;
    }

    if (envelope.type === "bid.award") {
      this.recordRouterDelivery(envelope);
      await this.handleBidAward(envelope);
      return;
    }

    if (envelope.type === "consensus.vote") {
      this.recordRouterDelivery(envelope);
      this.handleConsensusVote(envelope);
      return;
    }

    if (envelope.type === "task.create") {
      this.recordRouterDelivery(envelope);
      this.handleTaskCreate(envelope);
      return;
    }

    if (envelope.type === "task.cancel") {
      this.recordRouterDelivery(envelope);
      this.handleTaskCancel(envelope);
      return;
    }

    if (envelope.type === "artifact.create") {
      this.recordRouterDelivery(envelope);
      this.handleArtifactCreate(envelope);
      return;
    }

    if (envelope.type === "artifact.update") {
      this.recordRouterDelivery(envelope);
      this.handleArtifactUpdate(envelope);
      return;
    }

    this.record(envelope);
    const targets = this.resolveTargets(envelope);
    if (targets.length === 0) {
      const message = `No route for envelope ${envelope.type} to ${JSON.stringify(envelope.to)}`;
      this.deliveries?.recordQueued(envelope);
      this.deliveries?.markFailed(envelope.id, message);
      throw new Error(message);
    }
    const recipients = targets.map((target): EnvelopeDeliveryRecipient => ({
      agent_id: target.card.agent_id,
      role: target.card.role
    }));
    this.deliveries?.recordQueued(envelope, recipients);

    if (envelope.type === "bid.request") {
      this.pendingBids.set(correlationKey(envelope), []);
    }
    if (envelope.type === "consensus.request") {
      this.pendingConsensus.set(correlationKey(envelope), []);
    }

    for (const target of targets) {
      target.process?.send(envelope);
      const assignmentNeedsAccept = envelope.type === "task.assign" && taskAssignmentRequiresAccept(envelope);
      if (!envelope.type.startsWith("handoff.") && !assignmentNeedsAccept) {
        this.registry.incrementLoad(target.card.agent_id);
      }
      if (envelope.type === "task.assign" && envelope.task_id && !assignmentNeedsAccept) {
        this.actors?.markCurrentTask(target.card.agent_id, {
          task_id: envelope.task_id,
          session_id: envelope.session_id,
          ownership: {
            envelope_id: envelope.id,
            intent: envelope.intent,
            from: envelope.from
          }
        });
      }
    }
    this.deliveries?.markDelivered(envelope.id, recipients);
    if (envelope.routing?.require_ack) {
      this.receive(this.ackReply(envelope, "router.dispatch.ack", {
        delivered: targets.map((target) => target.card.agent_id),
        mode: envelope.routing?.mode ?? "direct"
      }));
    }
  }

  receive(envelope: SwarmEnvelope): void {
    if (envelope.idempotency_key) {
      const existing = this.processedKeys.get(envelope.idempotency_key);
      if (existing) {
        this.deliveries?.recordSuperseded(envelope, existing);
        this.events.emitEvent({ type: "log", level: "info", message: `Skipping duplicate envelope ${envelope.type} (idempotent, matched ${existing})` });
        return;
      }
    }

    const autonomy = this.checkAutonomy(envelope);
    if (autonomy.decision === "deny") {
      this.recordReceivedDelivery(envelope);
      this.deliveries?.markFailed(envelope.id, autonomy.reason);
      this.events.emitEvent({ type: "log", level: "warn", message: `Denied envelope ${envelope.type} from ${autonomy.actor_id ?? "unknown"}: ${autonomy.reason}` });
      return;
    }
    this.recordReceivedDelivery(envelope);
    if (envelope.reply_to && (envelope.type === "ack" || envelope.type === "task.start" || envelope.type === "handoff.accept" || envelope.type === "handoff.return")) {
      this.deliveries?.markAcked(envelope.reply_to, envelope);
    } else if (envelope.reply_to && (envelope.type === "error" || envelope.type === "task.reject" || envelope.type === "handoff.reject")) {
      const payload = isRecord(envelope.payload) ? envelope.payload : {};
      this.deliveries?.markFailed(envelope.reply_to, stringField(payload.message) ?? envelope.intent, envelope);
    }
    this.record(envelope);

    if (envelope.type.startsWith("handoff.") && envelope.type !== "handoff.request") {
      const handoffProjection = this.projectHandoffProtocolReceive(envelope);
      if (handoffProjection.status === "conflict") {
        if (envelope.reply_to) {
          this.deliveries?.markFailed(envelope.reply_to, handoffProjection.reason, envelope);
        }
        this.events.emitEvent({ type: "log", level: "warn", message: handoffProjection.reason });
        this.receive(this.errorReply(envelope, "HANDOFF_OWNERSHIP_CONFLICT", handoffProjection.reason));
        this.emit("incoming", envelope);
        return;
      }
    }

    const fromAgent = envelope.from.agent_id;
    if (fromAgent && envelope.type === "task.accept" && envelope.task_id) {
      const ownership = this.acquireTaskOwnership(envelope, envelope.from);
      if (ownership.status === "conflict") {
        if (envelope.reply_to) {
          this.deliveries?.markFailed(envelope.reply_to, ownership.reason, envelope);
        }
        this.events.emitEvent({ type: "log", level: "warn", message: ownership.reason });
        this.receive(this.errorReply(envelope, "OWNERSHIP_CONFLICT", ownership.reason));
        this.emit("incoming", envelope);
        return;
      }
      if (envelope.reply_to) {
        this.deliveries?.markAcked(envelope.reply_to, envelope);
      }
      const assignment = envelope.reply_to ? this.traceStore.get(envelope.reply_to) : undefined;
      if (assignment && taskAssignmentRequiresAccept(assignment)) {
        this.registry.incrementLoad(fromAgent);
      }
      this.actors?.markCurrentTask(fromAgent, {
        task_id: envelope.task_id,
        session_id: envelope.session_id,
        ownership: {
          envelope_id: envelope.id,
          reply_to: envelope.reply_to,
          accepted: true
        }
      });
      this.updateTaskStateFromTaskEnvelope(envelope, "running", {
        assigned_to: { agent_id: fromAgent, role: envelope.from.role, capability: envelope.from.capability }
      });
    }
    if (fromAgent && envelope.type === "task.reject") {
      this.releaseTaskOwnership(envelope, envelope.from, "Task was rejected before or during execution.");
      if (envelope.reply_to) {
        const payload = isRecord(envelope.payload) ? envelope.payload : {};
        this.deliveries?.markFailed(envelope.reply_to, stringField(payload.message ?? payload.reason) ?? envelope.intent, envelope);
      }
      this.registry.decrementLoad(fromAgent);
      this.actors?.clearCurrentTask(fromAgent, { status: "idle" });
      this.updateTaskStateFromTaskEnvelope(envelope, "blocked", {
        assigned_to: { agent_id: fromAgent, role: envelope.from.role, capability: envelope.from.capability },
        last_error: stringField((isRecord(envelope.payload) ? envelope.payload.message ?? envelope.payload.reason : undefined) ?? envelope.intent)
      });
    }
    if (fromAgent && envelope.type === "task.start" && envelope.task_id) {
      this.updateTaskStateFromTaskEnvelope(envelope, "running", {
        assigned_to: { agent_id: fromAgent, role: envelope.from.role, capability: envelope.from.capability }
      });
    }
    if (fromAgent && ["task.result", "task.fail", "task.cancel", "review.result", "error"].includes(envelope.type)) {
      this.registry.decrementLoad(fromAgent);
      if (envelope.type === "task.result" || envelope.type === "task.fail" || envelope.type === "task.cancel") {
        this.releaseTaskOwnership(envelope, envelope.from, envelope.type === "task.result"
          ? "Task completed."
          : envelope.type === "task.fail"
            ? "Task failed."
            : "Task was cancelled.");
        this.actors?.clearCurrentTask(fromAgent, {
          status: envelope.type === "task.fail" ? "degraded" : "idle"
        });
        this.updateTaskStateFromTaskEnvelope(envelope, taskStatusFromTerminalEnvelope(envelope), {
          assigned_to: { agent_id: fromAgent, role: envelope.from.role, capability: envelope.from.capability },
          last_error: envelope.type === "task.fail"
            ? stringField((isRecord(envelope.payload) ? envelope.payload.message ?? envelope.payload.error ?? envelope.payload.summary : undefined) ?? envelope.intent)
            : undefined
        });
      }
    }

    this.emit("incoming", envelope);
  }

  async request<T = unknown>(envelope: SwarmEnvelope, options: RequestOptions): Promise<SwarmEnvelope<T>> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.off("incoming", onIncoming);
        this.deliveries?.markFailed(envelope.id, `Timed out waiting for ${options.expect.join(", ")} for ${envelope.task_id ?? envelope.id}`);
        reject(new Error(`Timed out waiting for ${options.expect.join(", ")} for ${envelope.task_id ?? envelope.id}`));
      }, options.timeout_ms);

      const onIncoming = (incoming: SwarmEnvelope<T>) => {
        const matchesCorrelation =
          incoming.reply_to === envelope.id ||
          incoming.correlation_id === envelope.id ||
          (envelope.correlation_id !== undefined && incoming.correlation_id === envelope.correlation_id);
        const matchesTask = envelope.task_id
          ? incoming.task_id === envelope.task_id && matchesCorrelation
          : matchesCorrelation;
        const matchesType = options.expect.includes(incoming.type);
        const addressedToRequester =
          incoming.to && !Array.isArray(incoming.to) && incoming.to.agent_id === envelope.from.agent_id;

        if (matchesTask && matchesType && addressedToRequester) {
          clearTimeout(timeout);
          this.off("incoming", onIncoming);
          resolve(incoming);
        }
      };

      this.on("incoming", onIncoming);
      this.dispatch(envelope).catch((error: unknown) => {
        clearTimeout(timeout);
        this.off("incoming", onIncoming);
        reject(error);
      });
    });
  }

  private record(envelope: SwarmEnvelope): void {
    if (envelope.idempotency_key) {
      this.processedKeys.set(envelope.idempotency_key, envelope.id);
    }
    this.traceStore.append(envelope);
    this.events.emitEvent({ type: "envelope", envelope });
  }

  private assertAutonomyAllowed(envelope: SwarmEnvelope): void {
    const autonomy = this.checkAutonomy(envelope);
    if (autonomy.decision === "allow") {
      return;
    }
    this.deliveries?.recordQueued(envelope);
    this.deliveries?.markFailed(envelope.id, autonomy.reason);
    this.events.emitEvent({ type: "log", level: "warn", message: `Denied envelope ${envelope.type} from ${autonomy.actor_id ?? "unknown"}: ${autonomy.reason}` });
    throw new Error(`Envelope denied by autonomy policy: ${autonomy.reason}`);
  }

  private checkAutonomy(envelope: SwarmEnvelope) {
    const actorId = envelope.from.agent_id;
    const actor = actorId ? this.actors?.get(actorId) : undefined;
    return decideEnvelopeAutonomy(envelope, actor);
  }

  private recordRouterDelivery(envelope: SwarmEnvelope): void {
    const recipient = { agent_id: "router", role: "router" };
    this.deliveries?.recordQueued(envelope, [recipient]);
    this.deliveries?.markDelivered(envelope.id, [recipient]);
  }

  private recordReceivedDelivery(envelope: SwarmEnvelope): void {
    const recipients = (Array.isArray(envelope.to) ? envelope.to : [envelope.to]).map((address): EnvelopeDeliveryRecipient => ({
      agent_id: address.agent_id,
      role: address.role,
      capability: address.capability
    }));
    this.deliveries?.recordQueued(envelope, recipients);
    this.deliveries?.markDelivered(envelope.id, recipients);
  }

  private resolveTargets(envelope: SwarmEnvelope): RegisteredAgent[] {
    const mode = envelope.routing?.mode;
    const addresses = Array.isArray(envelope.to) ? envelope.to : [envelope.to];
    const targets: RegisteredAgent[] = [];

    for (const address of addresses) {
      if (address.agent_id) {
        const target = this.registry.get(address.agent_id);
        if (target) {
          targets.push(target);
        }
        continue;
      }

      if (address.capability) {
        const candidates = this.registry.queryByCapability(address.capability);
        const selected = mode === "broadcast" || mode === "all"
          ? candidates
          : candidates.slice(0, 1);
        for (const target of selected) {
          targets.push(target);
        }
        continue;
      }

      if (address.role) {
        const candidates = this.registry.queryByRole(address.role);
        const selected = mode === "broadcast" || mode === "all"
          ? candidates
          : candidates.slice(0, 1);
        for (const target of selected) {
          targets.push(target);
        }
      }
    }

    if (mode === "broadcast" && targets.length === 0) {
      return dedupeTargets(this.registry.listRegistered().filter((target) => target.card.status !== "offline"));
    }
    return dedupeTargets(targets);
  }

  private handleSwarmLifecycle(envelope: SwarmEnvelope): void {
    this.record(envelope);
    if (envelope.from.agent_id) {
      const payload = isRecord(envelope.payload) ? envelope.payload : {};
      const status = agentStatusField(payload.status);
      this.actors?.heartbeat(envelope.from.agent_id, {
        status,
        current_task_id: stringField(payload.current_task_id ?? payload.currentTaskId) ?? envelope.task_id,
        current_session_id: envelope.session_id,
        metadata: {
          lifecycle: envelope.type,
          payload
        }
      });
    }
    this.receive(this.ackReply(envelope, `${envelope.type}.ack`, {
      status: envelope.type,
      swarm_id: envelope.swarm_id,
      session_id: envelope.session_id
    }));
  }

  private handleAgentRegister(envelope: SwarmEnvelope): void {
    this.record(envelope);
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const card = agentCardField(payload.card ?? payload.agent ?? payload);
    if (!card) {
      this.receive(this.errorReply(envelope, "INVALID_PAYLOAD", "agent.register requires an AgentCard payload."));
      return;
    }
    this.registry.register(card);
    this.actors?.upsertFromCard(card, {
      current_session_id: envelope.session_id,
      metadata: {
        registered_by_envelope: envelope.id,
        from: envelope.from
      }
    });
    this.receive(this.ackReply(envelope, "agent.register.ack", { agent: card }));
  }

  private handleAgentUpdateStatus(envelope: SwarmEnvelope): void {
    this.record(envelope);
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    const agentId = stringField(payload.agent_id ?? payload.agentId) ?? envelope.from.agent_id;
    const status = agentStatusField(payload.status);
    if (!agentId || !status) {
      this.receive(this.errorReply(envelope, "INVALID_PAYLOAD", "agent.update_status requires agent_id and a valid status."));
      return;
    }
    this.registry.updateStatus(agentId, status);
    this.actors?.updateStatus(agentId, status, {
      metadata: {
        updated_by_envelope: envelope.id,
        from: envelope.from
      }
    });
    this.receive(this.ackReply(envelope, "agent.update_status.ack", { agent_id: agentId, status }));
  }

  private handleCapabilityQuery(envelope: SwarmEnvelope): void {
    this.record(envelope);
    const payload = envelope.payload as { capability?: string };
    const targetCapability = !Array.isArray(envelope.to) ? envelope.to.capability : undefined;
    const capability = payload.capability ?? targetCapability;
    const candidates = capability ? this.registry.queryByCapability(capability).map((item) => item.card) : this.registry.list();
    const response: SwarmEnvelope = {
      ...envelope,
      id: `env_capability_response_${Date.now()}`,
      type: "agent.capability_response",
      intent: "agent.capability_response",
      from: { agent_id: "router", role: "router" },
      to: envelope.from,
      reply_to: envelope.id,
      correlation_id: envelope.correlation_id ?? envelope.id,
      trace: envelope.trace
        ? {
            trace_id: envelope.trace.trace_id,
            span_id: `span_capability_response_${Date.now()}`,
            parent_span_id: envelope.trace.span_id
          }
        : undefined,
      payload: { capability, candidates },
      created_at: new Date().toISOString()
    };
    this.receive(response);
  }

  private handleUserMessage(envelope: SwarmEnvelope): void {
    this.record(envelope);
    const payload = isRecord(envelope.payload) ? envelope.payload : {};
    if (envelope.from.agent_id) {
      this.actors?.heartbeat(envelope.from.agent_id, {
        status: "idle",
        current_session_id: envelope.session_id,
        current_task_id: envelope.task_id ?? null,
        metadata: {
          kind: "source_adapter",
          source: stringField(payload.source),
          source_id: stringField(payload.source_id),
          trust_level: stringField(payload.trust_level),
          route: stringField(payload.route),
          last_envelope_id: envelope.id,
          last_correlation_id: envelope.correlation_id
        }
      });
    }
    this.receive(this.ackReply(envelope, "user.message.ack", {
      source: stringField(payload.source),
      source_id: stringField(payload.source_id),
      dedupe_key: stringField(payload.dedupe_key),
      accepted: true
    }));
  }

  private handleBlackboardWrite(envelope: SwarmEnvelope): void {
    return handleBlackboardWriteImpl(this as unknown as RouterHost, envelope);
  }

  private handleBlackboardCollaborationEnvelope(envelope: SwarmEnvelope): void {
    return handleBlackboardCollaborationEnvelopeImpl(this as unknown as RouterHost, envelope);
  }

  private writeBlackboardCollaboration(input: {
    kind: BlackboardCollaborationKind;
    payload: Record<string, unknown>;
    envelope: SwarmEnvelope;
    swarmId: string;
    sessionId: string;
    taskId?: string;
    actor: AgentAddress;
    metadata: BlackboardCollaborationMetadata;
  }): BlackboardEntry {
    return writeBlackboardCollaborationImpl(this as unknown as RouterHost, input);
  }

  private blackboardMetadataFromEnvelope(envelope: SwarmEnvelope, payload: Record<string, unknown>): BlackboardCollaborationMetadata {
    return blackboardMetadataFromEnvelopeImpl(this as unknown as RouterHost, envelope, payload);
  }

  private handleBlackboardRead(envelope: SwarmEnvelope): void {
    return handleBlackboardReadImpl(this as unknown as RouterHost, envelope);
  }

  private handleBlackboardUpdate(envelope: SwarmEnvelope): void {
    return handleBlackboardUpdateImpl(this as unknown as RouterHost, envelope);
  }

  private handleBlackboardLock(envelope: SwarmEnvelope): void {
    return handleBlackboardLockImpl(this as unknown as RouterHost, envelope);
  }

  private handleBlackboardUnlock(envelope: SwarmEnvelope): void {
    return handleBlackboardUnlockImpl(this as unknown as RouterHost, envelope);
  }

  private emitBlackboardNotifications(entry: BlackboardEntry, sourceEnvelope: SwarmEnvelope): void {
    return emitBlackboardNotificationsImpl(this as unknown as RouterHost, entry, sourceEnvelope);
  }

  private handleBidSubmit(envelope: SwarmEnvelope): void {
    return handleBidSubmitImpl(this as unknown as RouterHost, envelope);
  }

  private handleBidAward(envelope: SwarmEnvelope): Promise<void> {
    return handleBidAwardImpl(this as unknown as RouterHost, envelope);
  }

  private handleConsensusVote(envelope: SwarmEnvelope): void {
    return handleConsensusVoteImpl(this as unknown as RouterHost, envelope);
  }

  private decisionPolicyForProposal(sessionId: string, proposalId: string, payload: Record<string, unknown>): BlackboardDecisionPolicy {
    return decisionPolicyForProposalImpl(this as unknown as RouterHost, sessionId, proposalId, payload);
  }

  private evaluateDecisionPolicy(input: {
    sessionId: string;
    proposalId: string;
    payload: Record<string, unknown>;
    actor: AgentAddress;
    requestedStatus: Extract<BlackboardDecisionStatus, "accepted" | "rejected" | "superseded">;
  }): DecisionPolicyEvaluation {
    return evaluateDecisionPolicyImpl(this as unknown as RouterHost, input);
  }

  private decisionVotesForProposal(sessionId: string, proposalId: string): BlackboardDecisionVote[] {
    return decisionVotesForProposalImpl(this as unknown as RouterHost, sessionId, proposalId);
  }

  private handleTaskCreate(envelope: SwarmEnvelope): void {
    return handleTaskCreateImpl(this as unknown as RouterHost, envelope);
  }

  private handleTaskCancel(envelope: SwarmEnvelope): void {
    return handleTaskCancelImpl(this as unknown as RouterHost, envelope);
  }

  private acquireTaskOwnership(envelope: SwarmEnvelope, owner: AgentAddress): TaskOwnershipAcquireResult {
    return acquireTaskOwnershipImpl(this as unknown as RouterHost, envelope, owner);
  }

  private releaseTaskOwnership(envelope: SwarmEnvelope, owner: AgentAddress, reason: string): void {
    return releaseTaskOwnershipImpl(this as unknown as RouterHost, envelope, owner, reason);
  }

  private projectHandoffRequest(envelope: SwarmEnvelope): void {
    return projectHandoffRequestImpl(this as unknown as RouterHost, envelope);
  }

  private projectNegotiationEnvelope(envelope: SwarmEnvelope): NegotiationProjectionResult {
    return projectNegotiationEnvelopeImpl(this as unknown as RouterHost, envelope);
  }

  private validateNegotiationDelegation(envelope: SwarmEnvelope, payload: Record<string, unknown>): string | undefined {
    return validateNegotiationDelegationImpl(this as unknown as RouterHost, envelope, payload);
  }

  private recordNegotiationDecision(envelope: SwarmEnvelope, negotiationId: string, status: Extract<BlackboardDecisionStatus, "accepted" | "rejected" | "superseded">, input: {
      action: NegotiationAction;
      value: unknown;
      tags: string[];
      reason?: string;
    }): BlackboardEntry | undefined {
    return recordNegotiationDecisionImpl(this as unknown as RouterHost, envelope, negotiationId, status, input);
  }

  private handleSquadEnvelope(envelope: SwarmEnvelope): void {
    return handleSquadEnvelopeImpl(this as unknown as RouterHost, envelope);
  }

  private squadCandidateEvaluations(envelope: SwarmEnvelope, payload: Record<string, unknown>): Array<Record<string, unknown>> {
    return squadCandidateEvaluationsImpl(this as unknown as RouterHost, envelope, payload);
  }

  private validateSquadEnvelope(envelope: SwarmEnvelope, payload: Record<string, unknown>, action: SquadAction): SquadValidationResult {
    return validateSquadEnvelopeImpl(this as unknown as RouterHost, envelope, payload, action);
  }

  private writeSquadDecision(envelope: SwarmEnvelope, squadId: string, input: {
      action: SquadAction;
      status: string;
      value: unknown;
      reason?: string;
    }): BlackboardEntry {
    return writeSquadDecisionImpl(this as unknown as RouterHost, envelope, squadId, input);
  }

  private releaseSquadClaim(envelope: SwarmEnvelope, squadId: string, payload: Record<string, unknown>): BlackboardEntry | undefined {
    return releaseSquadClaimImpl(this as unknown as RouterHost, envelope, squadId, payload);
  }

  private projectHandoffProtocolReceive(envelope: SwarmEnvelope): HandoffOwnershipAcquireResult {
    return projectHandoffProtocolReceiveImpl(this as unknown as RouterHost, envelope);
  }

  private acquireHandoffOwnership(envelope: SwarmEnvelope, handoff: HandoffSessionRecord, owner: AgentAddress): HandoffOwnershipAcquireResult {
    return acquireHandoffOwnershipImpl(this as unknown as RouterHost, envelope, handoff, owner);
  }

  private releaseHandoffOwnership(envelope: SwarmEnvelope, handoff: HandoffSessionRecord, owner: AgentAddress, reason: string): void {
    return releaseHandoffOwnershipImpl(this as unknown as RouterHost, envelope, handoff, owner, reason);
  }

  private handoffOwnershipClaimKeys(envelope: SwarmEnvelope, handoff: HandoffSessionRecord): string[] {
    return handoffOwnershipClaimKeysImpl(this as unknown as RouterHost, envelope, handoff);
  }

  private recordHandoffConflictDecision(envelope: SwarmEnvelope, handoff: HandoffSessionRecord, owner: AgentAddress, claimKey: string, reason: string, conflict: BlackboardEntry): void {
    return recordHandoffConflictDecisionImpl(this as unknown as RouterHost, envelope, handoff, owner, claimKey, reason, conflict);
  }

  private recordOwnershipConflictDecision(envelope: SwarmEnvelope, owner: AgentAddress, claimKey: string, reason: string, conflict: BlackboardEntry): void {
    return recordOwnershipConflictDecisionImpl(this as unknown as RouterHost, envelope, owner, claimKey, reason, conflict);
  }

  private taskContractFromEnvelope(envelope: SwarmEnvelope): {
    write_policy?: "read_only" | "scoped_write" | "workspace_write";
    file_scope: string[];
  } {
    return taskContractFromEnvelopeImpl(this as unknown as RouterHost, envelope);
  }

  private taskOwnershipClaimKeys(envelope: SwarmEnvelope, contract: { write_policy?: "read_only" | "scoped_write" | "workspace_write"; file_scope: string[] }): string[] {
    return taskOwnershipClaimKeysImpl(this as unknown as RouterHost, envelope, contract);
  }

  private taskFromEnvelope(envelope: SwarmEnvelope, status: SwarmTask["status"], taskId = envelope.task_id, assignedTo?: AgentAddress): SwarmTask {
    return taskFromEnvelopeImpl(this as unknown as RouterHost, envelope, status, taskId, assignedTo);
  }

  private updateTaskStateFromTaskEnvelope(envelope: SwarmEnvelope, status: SwarmTask["status"], options: {
      assigned_to?: AgentAddress;
      last_error?: string;
    } = {}): void {
    return updateTaskStateFromTaskEnvelopeImpl(this as unknown as RouterHost, envelope, status, options);
  }

  private handleArtifactCreate(envelope: SwarmEnvelope): void {
    return handleArtifactCreateImpl(this as unknown as RouterHost, envelope);
  }

  private handleArtifactUpdate(envelope: SwarmEnvelope): void {
    return handleArtifactUpdateImpl(this as unknown as RouterHost, envelope);
  }

  private selectBlackboardEntries(sessionId: string, payload: Record<string, unknown>): BlackboardEntry[] {
    return selectBlackboardEntriesImpl(this as unknown as RouterHost, sessionId, payload);
  }

  private applyBlackboardLimit(entries: BlackboardEntry[], limit: number | undefined): BlackboardEntry[] {
    return applyBlackboardLimitImpl(this as unknown as RouterHost, entries, limit);
  }

  private ackReply<T>(envelope: SwarmEnvelope, intent: string, payload: T): SwarmEnvelope<T> {
    return createEnvelope({
      swarm_id: envelope.swarm_id,
      session_id: envelope.session_id,
      task_id: envelope.task_id,
      attempt: envelope.attempt,
      from: { agent_id: "router", role: "router" },
      to: envelope.from,
      type: "ack",
      intent,
      payload,
      correlation_id: envelope.correlation_id ?? envelope.id,
      reply_to: envelope.id,
      trace: envelope.trace
        ? {
            trace_id: envelope.trace.trace_id,
            span_id: `span_${Date.now()}`,
            parent_span_id: envelope.trace.span_id
          }
        : undefined
    });
  }

  private errorReply(envelope: SwarmEnvelope, errorCode: string, message: string): SwarmEnvelope {
    return createEnvelope({
      swarm_id: envelope.swarm_id,
      session_id: envelope.session_id,
      task_id: envelope.task_id,
      attempt: envelope.attempt,
      from: { agent_id: "router", role: "router" },
      to: envelope.from,
      type: "error",
      intent: "router.error",
      payload: {
        error_code: errorCode,
        message,
        retryable: false,
        failed_task_id: envelope.task_id,
        recovery_suggestion: "Fix the envelope payload and retry the semantic blackboard operation."
      },
      correlation_id: envelope.correlation_id ?? envelope.id,
      reply_to: envelope.id
    });
  }
}
