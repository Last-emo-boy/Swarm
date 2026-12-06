import type { AgentAddress, AgentCard, AgentStatus, BlackboardClaimStatus, BlackboardCollaborationKind, BlackboardDecisionStatus, BlackboardEntry, BlackboardSubscriptionFilter, BlackboardSubscriptionRecord, SwarmEnvelope, SwarmTask } from "@swarm/protocol";
import type { AgentTaskPacket } from "@swarm/tooling/extensions";
import type { RegisteredAgent } from "../registry.js";
import type { CapabilityCandidateEvaluation } from "@swarm/tooling/extensions";
import type { BidSubmission } from "./types.js";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function stringArrayField(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value === "string") {
    return value.split(",").map((item) => item.trim()).filter(Boolean);
  }
  return undefined;
}

export function positiveIntegerField(value: unknown): number | undefined {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : undefined;
}

export function numberField(value: unknown): number | undefined {
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

export function blackboardEntryType(value: unknown): BlackboardEntry["type"] | undefined {
  return value === "plan" ||
    value === "observation" ||
    value === "evidence" ||
    value === "result" ||
    value === "critique" ||
    value === "decision" ||
    value === "artifact"
    ? value
    : undefined;
}

export function blackboardVisibility(value: unknown): BlackboardEntry["visibility"] | undefined {
  return value === "private" || value === "team" || value === "public" ? value : undefined;
}

export function blackboardCollaborationKind(value: unknown): BlackboardCollaborationKind | undefined {
  return value === "write" ||
    value === "update" ||
    value === "lock" ||
    value === "unlock" ||
    value === "claim" ||
    value === "claim_release" ||
    value === "claim_conflict" ||
    value === "proposal" ||
    value === "review" ||
    value === "decision" ||
    value === "result" ||
    value === "subscription"
    ? value
    : undefined;
}

export function blackboardClaimReleaseStatus(value: unknown): Extract<BlackboardClaimStatus, "released" | "expired"> | undefined {
  return value === "released" || value === "expired" ? value : undefined;
}

export function blackboardDecisionStatus(value: unknown): BlackboardDecisionStatus | undefined {
  return value === "proposed" ||
    value === "reviewed" ||
    value === "accepted" ||
    value === "rejected" ||
    value === "superseded"
    ? value
    : undefined;
}

export function blackboardDecisionFinalStatus(value: unknown): Extract<BlackboardDecisionStatus, "accepted" | "rejected" | "superseded"> | undefined {
  return value === "accepted" || value === "rejected" || value === "superseded" ? value : undefined;
}

export function blackboardReviewVerdict(value: unknown): "approve" | "reject" | "needs_revision" | undefined {
  return value === "approve" || value === "reject" || value === "needs_revision" ? value : undefined;
}

export function blackboardSubscriptionFilter(payload: Record<string, unknown>): BlackboardSubscriptionFilter {
  const rawFilter = isRecord(payload.filter) ? payload.filter : payload;
  return {
    key: stringField(rawFilter.key),
    keyPrefix: stringField(rawFilter.key_prefix ?? rawFilter.keyPrefix),
    tag: stringField(rawFilter.tag),
    taskId: stringField(rawFilter.task_id ?? rawFilter.taskId),
    agentId: stringField(rawFilter.agent_id ?? rawFilter.agentId),
    claimKey: stringField(rawFilter.claim_key ?? rawFilter.claimKey),
    proposalId: stringField(rawFilter.proposal_id ?? rawFilter.proposalId),
    kind: blackboardCollaborationKind(rawFilter.kind ?? rawFilter.collaboration_kind ?? rawFilter.collaborationKind),
    decisionStatus: blackboardDecisionStatus(rawFilter.decision_status ?? rawFilter.decisionStatus)
  };
}

export function isBlackboardCollaborationEnvelope(type: SwarmEnvelope["type"]): boolean {
  return type === "blackboard.subscribe" ||
    type === "blackboard.claim" ||
    type === "blackboard.release" ||
    type === "blackboard.proposal" ||
    type === "blackboard.review" ||
    type === "blackboard.decision" ||
    type === "blackboard.result";
}

export function blackboardKindFromEnvelopeType(type: SwarmEnvelope["type"]): BlackboardCollaborationKind | undefined {
  switch (type) {
    case "blackboard.subscribe":
      return "subscription";
    case "blackboard.claim":
      return "claim";
    case "blackboard.release":
      return "claim_release";
    case "blackboard.proposal":
      return "proposal";
    case "blackboard.review":
      return "review";
    case "blackboard.decision":
      return "decision";
    case "blackboard.result":
      return "result";
    default:
      return undefined;
  }
}

export function blackboardSubscriptionMatchesEntry(entry: BlackboardEntry, subscription: BlackboardSubscriptionRecord): boolean {
  const filter = subscription.filter;
  if (filter.key && entry.key !== filter.key) return false;
  if (filter.keyPrefix && !entry.key.startsWith(filter.keyPrefix)) return false;
  if (filter.tag && !(entry.tags ?? []).includes(filter.tag)) return false;
  if (filter.taskId && entry.task_id !== filter.taskId) return false;
  if (filter.agentId && entry.created_by.agent_id !== filter.agentId) return false;
  if (filter.claimKey && entry.metadata?.claim_key !== filter.claimKey) return false;
  if (filter.proposalId && entry.metadata?.proposal_id !== filter.proposalId) return false;
  if (filter.kind && entry.metadata?.kind !== filter.kind) return false;
  if (filter.decisionStatus && entry.metadata?.decision_status !== filter.decisionStatus) return false;
  return true;
}

export function agentAddressField(value: unknown): AgentAddress | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const address: AgentAddress = {
    agent_id: stringField(value.agent_id ?? value.agentId),
    role: stringField(value.role),
    capability: stringField(value.capability)
  };
  return address.agent_id || address.role || address.capability ? address : undefined;
}

export function agentStatusField(value: unknown): AgentStatus | undefined {
  return value === "idle" || value === "busy" || value === "offline" || value === "degraded" ? value : undefined;
}

export function agentCardField(value: unknown): AgentCard | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const agentId = stringField(value.agent_id ?? value.agentId);
  const name = stringField(value.name) ?? agentId;
  const role = stringField(value.role);
  const capabilities = stringArrayField(value.capabilities) ?? [];
  const status = agentStatusField(value.status) ?? "idle";
  if (!agentId || !name || !role) {
    return undefined;
  }
  const load = isRecord(value.load) ? value.load : {};
  const reliability = isRecord(value.reliability) ? value.reliability : {};
  return {
    agent_id: agentId,
    name,
    role,
    capabilities,
    status,
    load: {
      running_tasks: positiveIntegerField(load.running_tasks ?? load.runningTasks) ?? 0,
      max_tasks: positiveIntegerField(load.max_tasks ?? load.maxTasks) ?? 1
    },
    reliability: {
      success_rate: numberField(reliability.success_rate ?? reliability.successRate) ?? 0.5,
      avg_latency_ms: positiveIntegerField(reliability.avg_latency_ms ?? reliability.avgLatencyMs) ?? 0
    },
    metadata: isRecord(value.metadata) ? value.metadata : undefined
  };
}

export function swarmTaskField(value: unknown): SwarmTask | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const taskId = stringField(value.task_id ?? value.taskId);
  const title = stringField(value.title) ?? taskId;
  const description = stringField(value.description) ?? title;
  const objective = stringField(value.objective) ?? description;
  const type = swarmTaskTypeField(value.type);
  const status = swarmTaskStatusField(value.status) ?? "created";
  if (!taskId || !title || !description || !objective || !type) {
    return undefined;
  }
  const expectedOutput = isRecord(value.expected_output ?? value.expectedOutput)
    ? value.expected_output ?? value.expectedOutput
    : {};
  return {
    task_id: taskId,
    parent_task_id: stringField(value.parent_task_id ?? value.parentTaskId),
    title,
    description,
    objective,
    type,
    status,
    required_capabilities: stringArrayField(value.required_capabilities ?? value.requiredCapabilities) ?? [],
    inputs: isRecord(value.inputs) ? value.inputs : {},
    expected_output: {
      format: expectedOutputFormatField(isRecord(expectedOutput) ? expectedOutput.format : undefined),
      schema: isRecord(expectedOutput) && isRecord(expectedOutput.schema) ? expectedOutput.schema : undefined
    },
    dependencies: stringArrayField(value.dependencies),
    assigned_to: agentAddressField(value.assigned_to ?? value.assignedTo),
    risk_class: value.risk_class === "r0" || value.risk_class === "r1" || value.risk_class === "r2" || value.risk_class === "r3" || value.risk_class === "r4" ? value.risk_class : undefined,
    deadline_at: stringField(value.deadline_at ?? value.deadlineAt),
    constraints: stringArrayField(value.constraints),
    acceptance_criteria: stringArrayField(value.acceptance_criteria ?? value.acceptanceCriteria)
  };
}

export function swarmTaskTypeField(value: unknown): SwarmTask["type"] | undefined {
  return value === "research" ||
    value === "coding" ||
    value === "analysis" ||
    value === "review" ||
    value === "tool_call" ||
    value === "planning" ||
    value === "aggregation"
    ? value
    : undefined;
}

function swarmTaskStatusField(value: unknown): SwarmTask["status"] | undefined {
  return value === "created" ||
    value === "pending" ||
    value === "assigned" ||
    value === "running" ||
    value === "blocked" ||
    value === "completed" ||
    value === "failed" ||
    value === "cancelled"
    ? value
    : undefined;
}

export function expectedOutputFormatField(value: unknown): SwarmTask["expected_output"]["format"] {
  return value === "text" || value === "json" || value === "markdown" || value === "artifact" || value === "patch"
    ? value
    : "markdown";
}

export function dedupeTargets(targets: RegisteredAgent[]): RegisteredAgent[] {
  const seen = new Set<string>();
  const result: RegisteredAgent[] = [];
  for (const target of targets) {
    if (seen.has(target.card.agent_id)) {
      continue;
    }
    seen.add(target.card.agent_id);
    result.push(target);
  }
  return result;
}

export function taskAssignmentRequiresAccept(envelope: SwarmEnvelope): boolean {
  const payload = isRecord(envelope.payload) ? envelope.payload : {};
  return payload.requires_accept === true ||
    payload.requiresAccept === true ||
    stringField(payload.protocol) === "task_market_bid_award" ||
    envelope.intent === "task.market.assign";
}

export function taskStatusFromTerminalEnvelope(envelope: SwarmEnvelope): SwarmTask["status"] {
  if (envelope.type === "task.result") {
    return "completed";
  }
  if (envelope.type === "task.fail") {
    return "failed";
  }
  if (envelope.type === "task.cancel") {
    return "cancelled";
  }
  return "blocked";
}

export function writePolicyField(value: unknown): "read_only" | "scoped_write" | "workspace_write" | undefined {
  return value === "read_only" || value === "scoped_write" || value === "workspace_write"
    ? value
    : undefined;
}

export function handoffIdFromEnvelope(envelope: SwarmEnvelope): string | undefined {
  const payload = isRecord(envelope.payload) ? envelope.payload : {};
  return stringField(payload.handoff_id ?? payload.handoffId) ?? envelope.task_id;
}

export function handoffTaskPacketFromEnvelope(envelope: SwarmEnvelope): AgentTaskPacket {
  const payload = isRecord(envelope.payload) ? envelope.payload : {};
  const rawPacketValue = payload.task_packet ?? payload.taskPacket;
  const rawPacket: Record<string, unknown> = isRecord(rawPacketValue)
    ? rawPacketValue
    : {};
  const fileScope = stringArrayField(
    rawPacket.file_scope ??
    rawPacket.fileScope ??
    payload.file_scope ??
    payload.fileScope ??
    payload.scope ??
    payload.files ??
    payload.paths
  ) ?? [];
  const writePolicy = writePolicyField(
    rawPacket.write_policy ??
    rawPacket.writePolicy ??
    payload.write_policy ??
    payload.writePolicy
  ) ?? (fileScope.length > 0 ? "scoped_write" : "read_only");
  const targetAddress = Array.isArray(envelope.to) ? envelope.to[0] : envelope.to;
  const agentSpecId = stringField(
    rawPacket.agent_spec_id ??
    rawPacket.agentSpecId ??
    payload.target_agent_spec_id ??
    payload.targetAgentSpecId ??
    payload.agent_spec_id ??
    payload.agentSpecId
  ) ?? targetAddress?.role ?? targetAddress?.capability ?? "handoff_specialist";
  const objective = stringField(
    rawPacket.objective ??
    payload.objective ??
    payload.task ??
    payload.summary ??
    payload.reason
  ) ?? handoffIdFromEnvelope(envelope) ?? envelope.intent;
  const permissionContextValue = rawPacket.permission_context ?? rawPacket.permissionContext;
  const permissionContext: Record<string, unknown> = isRecord(permissionContextValue)
    ? permissionContextValue
    : {};
  const budget: Record<string, unknown> = isRecord(rawPacket.budget) ? rawPacket.budget : {};
  return {
    objective,
    agent_spec_id: agentSpecId,
    invocation_mode: "handoff",
    persona_snapshot: stringField(rawPacket.persona_snapshot ?? rawPacket.personaSnapshot) ?? "",
    role_title: stringField(rawPacket.role_title ?? rawPacket.roleTitle),
    persona_brief: stringField(rawPacket.persona_brief ?? rawPacket.personaBrief),
    relevant_context: stringField(rawPacket.relevant_context ?? rawPacket.relevantContext ?? payload.context),
    file_scope: uniqueStrings(fileScope),
    allowed_tools: stringArrayField(rawPacket.allowed_tools ?? rawPacket.allowedTools) ?? [],
    write_policy: writePolicy,
    permission_context: {
      default_mode: stringField(permissionContext.default_mode ?? permissionContext.defaultMode) === "yolo"
        ? "yolo"
        : stringField(permissionContext.default_mode ?? permissionContext.defaultMode) === "auto-edit"
          ? "auto-edit"
          : stringField(permissionContext.default_mode ?? permissionContext.defaultMode) === "full-auto"
            ? "full-auto"
            : "ask",
      allow: stringArrayField(permissionContext.allow) ?? [],
      ask: stringArrayField(permissionContext.ask) ?? [],
      deny: stringArrayField(permissionContext.deny) ?? [],
      additional_directories: stringArrayField(permissionContext.additional_directories ?? permissionContext.additionalDirectories) ?? []
    },
    budget: {
      max_turns: positiveIntegerField(budget.max_turns ?? budget.maxTurns) ?? 0,
      max_tool_calls: positiveIntegerField(budget.max_tool_calls ?? budget.maxToolCalls) ?? 0
    },
    expected_output: stringField(
      rawPacket.expected_output ??
      rawPacket.expectedOutput ??
      payload.expected_output ??
      payload.expectedOutput ??
      payload.output_contract ??
      payload.outputContract
    ) ?? "Return a handoff result with completed work, remaining risks, artifacts, verification, and next action.",
    return_conditions: stringArrayField(rawPacket.return_conditions ?? rawPacket.returnConditions) ?? []
  };
}

export function addressLabel(address: AgentAddress | AgentAddress[]): string | undefined {
  if (Array.isArray(address)) {
    return address.map((item) => addressLabel(item)).find((item): item is string => Boolean(item));
  }
  return address.agent_id ?? address.role ?? address.capability;
}

export function handoffScope(envelope: SwarmEnvelope, taskPacket: AgentTaskPacket): string[] {
  const payload = isRecord(envelope.payload) ? envelope.payload : {};
  return uniqueStrings(
    stringArrayField(payload.file_scope ?? payload.fileScope ?? payload.scope ?? payload.files ?? payload.paths) ??
    taskPacket.file_scope
  );
}

export function ownershipTtlMs(envelope: SwarmEnvelope): number | undefined {
  const payload = isRecord(envelope.payload) ? envelope.payload : {};
  const metadata = isRecord(payload.metadata) ? payload.metadata : {};
  return positiveIntegerField(
    payload.lease_ttl_ms ??
    payload.leaseTtlMs ??
    payload.ownership_ttl_ms ??
    payload.ownershipTtlMs ??
    metadata.lease_ttl_ms ??
    metadata.leaseTtlMs
  );
}

export function ownershipExpiresAt(envelope: SwarmEnvelope): string | undefined {
  const payload = isRecord(envelope.payload) ? envelope.payload : {};
  const metadata = isRecord(payload.metadata) ? payload.metadata : {};
  return stringField(
    payload.lease_expires_at ??
    payload.leaseExpiresAt ??
    payload.ownership_expires_at ??
    payload.ownershipExpiresAt ??
    metadata.lease_expires_at ??
    metadata.leaseExpiresAt
  );
}

export function normalizeClaimSubject(value: string): string {
  return value.trim().replace(/\\/g, "/").replace(/^\/+/, "");
}

export function uniqueStrings(values: Array<string | undefined>): string[] {
  return [...new Set(values.map((item) => item?.trim()).filter((item): item is string => Boolean(item)))];
}

export function agentAddressFromIds(value: unknown): AgentAddress | undefined {
  const agentId = stringField(value);
  return agentId ? { agent_id: agentId } : undefined;
}

export function addressMatches(left: AgentAddress, right: AgentAddress): boolean {
  return Boolean(
    (left.agent_id && right.agent_id && left.agent_id === right.agent_id) ||
    (left.role && right.role && left.role === right.role) ||
    (left.capability && right.capability && left.capability === right.capability)
  );
}

export function selectBestBid(
  bids: BidSubmission[],
  requiredCapabilities: string[],
  loadForAgent: (agentId: string) => number,
  capabilitiesForAgent: (agentId: string) => string[],
  evaluateCandidate?: (bid: BidSubmission) => CapabilityCandidateEvaluation
): BidSubmission | undefined {
  const eligible = evaluateCandidate
    ? bids.filter((bid) => evaluateCandidate(bid).available)
    : bids;
  return [...eligible].sort((left, right) => {
    const capability = bidCapabilityScore(right, requiredCapabilities, capabilitiesForAgent) -
      bidCapabilityScore(left, requiredCapabilities, capabilitiesForAgent);
    if (capability !== 0) {
      return capability;
    }
    const lease = Number(Boolean(right.lease_source_envelope_id)) - Number(Boolean(left.lease_source_envelope_id));
    if (lease !== 0) {
      return lease;
    }
    const cacheScore = (right.cache_score ?? 0) - (left.cache_score ?? 0);
    if (cacheScore !== 0) {
      return cacheScore;
    }
    const leftLoad = left.from.agent_id ? loadForAgent(left.from.agent_id) : 0;
    const rightLoad = right.from.agent_id ? loadForAgent(right.from.agent_id) : 0;
    if (leftLoad !== rightLoad) {
      return leftLoad - rightLoad;
    }
    const confidence = (right.confidence ?? 0) - (left.confidence ?? 0);
    if (confidence !== 0) {
      return confidence;
    }
    const leftTime = left.estimated_time_ms ?? Number.MAX_SAFE_INTEGER;
    const rightTime = right.estimated_time_ms ?? Number.MAX_SAFE_INTEGER;
    if (leftTime !== rightTime) {
      return leftTime - rightTime;
    }
    return (left.estimated_cost ?? Number.MAX_SAFE_INTEGER) - (right.estimated_cost ?? Number.MAX_SAFE_INTEGER);
  })[0];
}

export function formatCandidateEvaluation(bid: BidSubmission, evaluation: CapabilityCandidateEvaluation): string {
  return [
    bid.from.agent_id ?? bid.from.role ?? bid.from.capability ?? "unknown",
    evaluation.available ? "available" : "unavailable",
    evaluation.reasons.length ? evaluation.reasons.join(" ") : undefined
  ].filter(Boolean).join(" ");
}

function bidCapabilityScore(
  bid: BidSubmission,
  requiredCapabilities: string[],
  capabilitiesForAgent: (agentId: string) => string[]
): number {
  if (requiredCapabilities.length === 0) {
    return 1;
  }
  const capabilities = new Set([
    bid.from.capability,
    ...(bid.from.agent_id ? capabilitiesForAgent(bid.from.agent_id) : [])
  ].filter((capability): capability is string => Boolean(capability)));
  return requiredCapabilities.every((capability) => capabilities.has(capability)) ? 1 : 0;
}

export function correlationKey(envelope: SwarmEnvelope): string {
  return envelope.correlation_id ?? envelope.reply_to ?? envelope.task_id ?? envelope.id;
}

export function isExpired(envelope: SwarmEnvelope): boolean {
  if (!envelope.ttl_ms || envelope.ttl_ms <= 0) {
    return false;
  }
  const createdAt = Date.parse(envelope.created_at);
  return Number.isFinite(createdAt) && createdAt + envelope.ttl_ms <= Date.now();
}

export function recordPayload(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

export function booleanField(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}
