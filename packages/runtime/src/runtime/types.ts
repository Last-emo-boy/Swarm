import type { AgentCard, BlackboardEntry, ReviewResult, SwarmSession, TaskContractRecord, TaskContractSummary, WorkContractHandoff, WorkContractSnapshot, WorkContractWorker, WorkSnapshot } from "@swarm/protocol";
import type { ArtifactStore } from "@swarm/storage";
import type { BlackboardStore } from "@swarm/storage";
import type { SwarmDatabase } from "@swarm/storage";
import type { SessionStore } from "@swarm/storage";
import type { TaskStateStore } from "@swarm/storage";
import type { TraceStore } from "@swarm/storage";
import type { EnvelopeDeliveryStore } from "@swarm/storage";
import type { AgentMemoryStore } from "@swarm/storage";
import type { WorkerStateStore } from "@swarm/storage";
import type { HandoffStore } from "@swarm/storage";
import type { ApprovalStore } from "@swarm/storage";
import type { AuditStore } from "@swarm/storage";
import type { TaskGraphStore, TaskGraph } from "@swarm/storage";
import type { UsageStore } from "@swarm/storage";
import type { RunAttemptStore } from "@swarm/storage";
import type { WorkspaceLeaseStore } from "@swarm/storage";
import type { SymphonyClaimStore } from "@swarm/storage";
import type { SessionContextStore } from "@swarm/storage";
import type { ToolContentReplacementStore } from "@swarm/storage";
import type { OpenAIProvider, ProviderUsageReport } from "@swarm/providers";
import type { SwarmSettings } from "@swarm/config";
import type { SessionOutcome } from "../events.js";
import type { AgentRegistry } from "../registry.js";
import type { Orchestrator, ExecutionResult, PlannedSession, ToolApprovalHandler } from "../orchestrator.js";
import type { DebugLogger } from "../debug-logger.js";
import type { CodingAgentLoop, CodingLoopSwarm } from "../coding-agent-loop.js";
import type { ExecutionRoute, RunOptions, RunSandboxMode } from "../execution-router.js";
import type { SwarmController } from "../swarm-controller.js";
import type { SelfReviewResult } from "../self-review.js";
import type { AgentInvocationRequest, AgentSpawnDecision, AgentSpec, AgentTaskPacket } from "@swarm/tooling/extensions";
import type { BlackboardListAction, BlackboardReadAction, BlackboardSearchAction, BlackboardToolContext, BlackboardWriteAction, FileLockEvent, LocalToolContext, ToolResult, WorkspaceChangeMetadata } from "@swarm/protocol";
import type { HandoffSessionRecord } from "@swarm/storage";
import type { ApprovalRecord } from "@swarm/storage";
import type { WorkerRecord } from "@swarm/storage";
import type { CapabilityPlane } from "@swarm/tooling/extensions";
import type { CapabilityBroker, CapabilityInvokeOptions } from "@swarm/tooling/extensions";
import type { McpServerRecord } from "@swarm/tooling/extensions";
import type { PluginRecord } from "@swarm/tooling/extensions";
import type { ActivatedSkill, SkillRecord } from "@swarm/tooling/extensions";
import type { CustomCommandRecord } from "@swarm/tooling/extensions";
import type { CapabilityDescriptor, CapabilityFilter, CapabilityProviderSnapshot } from "@swarm/protocol";
import type { WorkspaceIndex } from "@swarm/tooling/tools";
import type { CheckpointSummary } from "../checkpoints.js";
import type { PromptCacheRuntimeStatus, PromptCacheTrend } from "../prompt-cache-status.js";
import type { SourceAdapterTrustLevel } from "../source-adapter.js";
import type { RuntimeSystemLoopPort, RuntimeSystemLoopRunResultLike } from "../hooks.js";
import type { ChildProcess } from "node:child_process";
import type { SwarmEnvelope, WorkItem } from "@swarm/protocol";
import { AgentActorStore, type AgentActorRecord, type AgentMailboxMessage, type AgentMailboxProjection } from "@swarm/storage";
import type { SessionContextBudget } from "@swarm/storage";
import { RuntimeEvents } from "../events.js";
import { EnvelopeRouter } from "../router.js";
import { policyFromActor } from "@swarm/storage";
import type { ControllerLiveDecision } from "../swarm-controller.js";
import type { AgentInvocationMode } from "@swarm/tooling/extensions";

export type McpResourceReadResult = {
  contents: Array<{ uri: string; text?: string; blob?: string; mimeType?: string }>;
  _swarm_artifact?: { path: string; bytes: number; lines: number };
};

export type McpPromptGetResult = {
  description?: string;
  messages: Array<{ role: string; content: unknown }>;
  _swarm_artifact?: { path: string; bytes: number; lines: number };
};

export const CHAT_MAX_OUTPUT_TOKENS = 4_000;

export const CONTROL_PLANE_MAX_OUTPUT_TOKENS = 1_200;

export const TUI_CHAT_CONTEXT_BUDGET: Partial<SessionContextBudget> = {
  maxTokens: 6_000,
  keepRecentEntries: 16,
  summaryMaxTokens: 1_200
};

export const WORKER_SLOT_POLL_MS = 50;

export const HANDOFF_LEASE_TTL_MS = 5 * 60 * 1000;

export const NO_ACTIVE_LIVE_REPLY_MESSAGE = "No active work is available to receive a live reply. Start or resume a run first.";

export const NO_ACTIVE_INTERRUPT_MESSAGE = "No active work is available to interrupt. Start or resume a run first.";

export type RuntimeChildTransportMessageResult = {
  handled: boolean;
  kind: "disposed" | "provider_usage" | "runtime_envelope" | "task_progress" | "reply";
};

export type RuntimeChildTransportMessageInput = {
  disposed: boolean;
  message: unknown;
  child: Pick<ChildProcess, "send">;
  router: EnvelopeRouter;
  events: RuntimeEvents;
  forwardToAddressedAgent: (envelope: SwarmEnvelope) => void;
};

export type ActiveLiveTarget = {
  route: "coding_loop" | "full_swarm";
  session_id: string;
};

export type ActiveLiveControlResult = ActiveLiveTarget & {
  request_id?: string;
  duplicate?: boolean;
  control?: ControllerLiveDecision;
};

export type LoopSessionSourceOptions = {
  labels?: string[];
  mode?: string;
  source?: WorkItem["source"];
  sourceId?: string;
};

export type WorkerOwnershipProtocol = {
  worker_id: string;
  worker_actor_id: string;
  assignment: SwarmEnvelope;
  assignment_delivered: boolean;
  capability: string;
  agent_spec_id: string;
  invocation_mode: AgentInvocationMode;
  handoff_id?: string;
};

export type HandoffEnvelopeDirection = "main_to_worker" | "worker_to_main";

export function actorBelongsToReplaySession(store: AgentActorStore, actor: AgentActorRecord, sessionId: string): boolean {
  if (["main", "router", "blackboard", "symphony", "gateway"].includes(actor.kind)) {
    return true;
  }
  if (actor.current_session_id === sessionId) {
    return true;
  }
  return store.listMailboxMessages(actor.actor_id, "inbox", { limit: 100 }).some((message) => message.session_id === sessionId) ||
    store.listMailboxMessages(actor.actor_id, "outbox", { limit: 100 }).some((message) => message.session_id === sessionId);
}

export function formatReplayProtocolActor(actor: AgentActorRecord, mailbox: AgentMailboxProjection): string {
  const policy = policyFromActor(actor);
  const leases = policy?.capability_leases ?? [];
  const activeLeases = leases.filter((lease) => lease.status !== "revoked").length;
  return [
    `${actor.actor_id} [${actor.status}/${actor.heartbeat_state}]`,
    `kind=${actor.kind}`,
    `role=${actor.role}`,
    actor.current_session_id ? `session=${actor.current_session_id}` : undefined,
    actor.current_task_id ? `task=${actor.current_task_id}` : undefined,
    actor.current_worker_id ? `worker=${actor.current_worker_id}` : undefined,
    `mailbox=inbox ${mailbox.inbox_pending}/${mailbox.inbox_delivered}/${mailbox.inbox_acked}/${mailbox.inbox_failed} outbox ${mailbox.outbox_pending}/${mailbox.outbox_delivered}/${mailbox.outbox_acked}/${mailbox.outbox_failed}`,
    policy ? `policy=${policy.level} leases=${activeLeases}/${leases.length}` : "policy=legacy"
  ].filter(Boolean).join(" ");
}

export function formatReplayProtocolMailboxMessage(message: AgentMailboxMessage): string {
  const peer = message.direction === "inbox"
    ? `from=${message.from_agent_id ?? "-"}`
    : `to=${message.recipient_agent_id ?? "-"}`;
  return [
    message.queued_at,
    message.direction,
    message.status,
    message.envelope_id,
    message.type,
    message.task_id ?? "",
    message.intent,
    peer
  ].filter((part) => part !== "").join(" ");
}

export interface RuntimeHost {
  readonly events: RuntimeEvents;
  readonly database: SwarmDatabase;
  readonly registry: AgentRegistry;
  readonly router: EnvelopeRouter;
  readonly orchestrator: Orchestrator;
  readonly sessionStore: SessionStore;
  readonly taskStateStore: TaskStateStore;
  readonly traceStore: TraceStore;
  readonly envelopeDeliveryStore: EnvelopeDeliveryStore;
  readonly agentActorStore: AgentActorStore;
  readonly agentMemoryStore: AgentMemoryStore;
  readonly workerStateStore: WorkerStateStore;
  readonly handoffStore: HandoffStore;
  readonly blackboardStore: BlackboardStore;
  readonly approvalStore: ApprovalStore;
  readonly auditStore: AuditStore;
  readonly taskGraphStore: TaskGraphStore;
  readonly usageStore: UsageStore;
  readonly runAttemptStore: RunAttemptStore;
  readonly workspaceLeaseStore: WorkspaceLeaseStore;
  readonly symphonyClaimStore: SymphonyClaimStore;
  readonly sessionContextStore: SessionContextStore;
  readonly toolContentReplacementStore: ToolContentReplacementStore;
  readonly artifactStore: ArtifactStore;
  readonly settings: SwarmSettings;
  readonly capabilityPlane: CapabilityPlane;
  readonly capabilityBroker: CapabilityBroker;
  readonly swarmTools?: CodingLoopSwarm;
  readonly debug: DebugLogger | null;
  readonly debugSessionId?: string;
  readonly provider: OpenAIProvider;
  readonly workspace: string;
  readonly approvalHandler?: ToolApprovalHandler;
  readonly controller: SwarmController;
  readonly systemLoop: RuntimeSystemLoopPort;
  readonly liveControlResults: Map<string, ActiveLiveControlResult>;
  workspaceIndexPromise?: Promise<WorkspaceIndex>;
  lastCheckpoint?: CheckpointSummary;
  latestPromptCache?: PromptCacheRuntimeStatus;
  readonly promptCacheUsageHistory: ProviderUsageReport[];
  activeCodingLoop?: CodingAgentLoop;
  activeCodingLoopSessionId?: string;
  activeSwarmSession?: SwarmSession;
  readonly sessionWorkspaceOverrides: Map<string, string>;
  readonly ownedSessionIds: Set<string>;
  readonly children: ChildProcess[];
  unsubscribeRuntimeEventPersister?: () => void;
  unsubscribeRuntimeEventLogger?: () => void;
  disposed: boolean;
  workspaceRoot(): string;
  registerCoreActors(actors: AgentActorStore, registry: AgentRegistry): void;
  getLastCheckpoint(): CheckpointSummary | undefined;
  getPromptCacheStatus(): PromptCacheRuntimeStatus | undefined;
  getPromptCacheTrend(): PromptCacheTrend;
  getWorkspaceIndex(): Promise<WorkspaceIndex>;
  createCheckpoint(name: string, reason?: string): Promise<CheckpointSummary>;
  listCheckpoints(limit?: number): Promise<CheckpointSummary[]>;
  revertCheckpoint(checkpointId?: string): Promise<CheckpointSummary | undefined>;
  createPlan(objective: string): Promise<PlannedSession>;
  execute(planned: PlannedSession): Promise<ExecutionResult>;
  run(objective: string, options?: RunOptions): Promise<ExecutionResult>;
  emitReadRootPreflight(objective: string, sandboxMode?: RunOptions["sandboxMode"]): void;
  runSystemLoopOnce(reason?: string): Promise<RuntimeSystemLoopRunResultLike>;
  ensureTuiChatSession(sessionId: string): void;
  executeWorkSession(input: {
    session_id: string;
    prompt: string;
    workspace_path?: string;
    maxTurns?: number;
    maxToolCalls?: number;
    sandboxMode?: RunOptions["sandboxMode"];
    allowedTools?: RunOptions["allowedTools"];
    disallowedTools?: RunOptions["disallowedTools"];
    additionalReadDirectories?: RunOptions["additionalReadDirectories"];
    systemPrompt?: RunOptions["systemPrompt"];
    appendSystemPrompt?: RunOptions["appendSystemPrompt"];
    skills?: RunOptions["skills"];
  }): Promise<ExecutionResult>;
  buildResumePrompt(sessionId: string, instruction?: string): string;
  renderResumePreflight(input: {
    sessionId: string;
    instruction?: string;
    sandboxMode?: RunSandboxMode;
    command?: "resume" | "continue";
    route?: "stored_plan" | "coding_loop";
  }): string;
  interruptWorkSession(sessionId: string, reason?: string): boolean;
  executeRoute(objective: string, route: ExecutionRoute, options?: RunOptions, sessionSource?: LoopSessionSourceOptions): Promise<ExecutionResult>;
  getActiveLiveTarget(): ActiveLiveTarget | undefined;
  sendUserMessage(content: string, options?: {
    sessionId?: string;
    requestId?: string;
    source?: string;
    sourceId?: string;
    sourceRoute?: string;
    sourceMode?: string;
    sourceMetadata?: Record<string, unknown>;
    correlationId?: string;
  }): Promise<ActiveLiveControlResult>;
  requestInterrupt(content?: string, options?: {
      sessionId?: string;
      requestId?: string;
      source?: string;
      sourceId?: string;
      sourceRoute?: string;
      sourceMode?: string;
      sourceMetadata?: Record<string, unknown>;
      correlationId?: string;
    }): ActiveLiveControlResult;
  handleLiveUserMessage(content: string, requestId?: string): Promise<ControllerLiveDecision | undefined>;
  emitFullSwarmLiveMessage(sessionId: string, content: string, requestId?: string): string;
  recordFullSwarmLiveControl(session: SwarmSession, content: string, decision: Omit<ControllerLiveDecision, "message_id"> | ControllerLiveDecision, existingMessageId?: string): ControllerLiveDecision;
  rememberLiveControlResult(requestId: string | undefined, result: ActiveLiveControlResult): void;
  recordSourceUserMessage(content: string, input: {
    source: "cli" | "gateway" | string;
    route: string;
    mode?: string;
    sessionId?: string;
    requestId?: string;
    sourceId?: string;
    trustLevel?: SourceAdapterTrustLevel;
    correlationId?: string;
    metadata?: Record<string, unknown>;
  }): Promise<SwarmEnvelope<Record<string, unknown>> | undefined>;
  interrupt(content?: string): void;
  requestStopActiveWork(reason?: string): boolean;
  requireActiveLiveTarget(expectedSessionId?: string): ActiveLiveTarget;
  requireInterruptTarget(expectedSessionId?: string): ActiveLiveTarget;
  takeBackActiveHandoffs(sessionId: string): void;
  stopWorker(workerId: string): void;
  listAgentSpecs(): AgentSpec[];
  renderAgentSpec(id: string): string | undefined;
  listCapabilities(filter?: CapabilityFilter): Promise<CapabilityDescriptor[]>;
  getWorkspacePath(): string;
  listRecentSessionsForWorkspace(limit?: number, workspace?: any): ReturnType<SessionStore["listRecent"]>;
  listRecentAttemptsForWorkspace(limit?: number, workspace?: any): ReturnType<RunAttemptStore["listRecent"]>;
  listRecentLeasesForWorkspace(limit?: number, workspace?: any): ReturnType<WorkspaceLeaseStore["listRecent"]>;
  listRecentBlackboardForWorkspace(limit?: number, workspace?: any): BlackboardEntry[];
  listRecentApprovalsForWorkspace(limit?: number, workspace?: any): ApprovalRecord[];
  sessionFamilyRootSessionId(sessionId: string): string;
  listSessionFamilySessionIds(sessionId: string, limit?: number): string[];
  listApprovalsForSessionFamily(sessionId: string, limit?: number): ApprovalRecord[];
  listRecentWorkersForWorkspace(limit?: number, workspace?: any): WorkerRecord[];
  listRecentHandoffsForWorkspace(limit?: number, workspace?: any): HandoffSessionRecord[];
  getWorkspaceContractSnapshot(limit?: number, workspace?: any): WorkContractSnapshot;
  listWorkerContracts(parentSessionId?: string, limit?: number): WorkContractWorker[];
  getWorkerContract(workerId: string): WorkContractWorker | undefined;
  listHandoffContracts(parentSessionId?: string, limit?: number): WorkContractHandoff[];
  getHandoffContract(handoffId: string): WorkContractHandoff | undefined;
  getCapability(id: string): Promise<CapabilityDescriptor | undefined>;
  refreshCapabilities(providerId?: string): Promise<CapabilityProviderSnapshot[]>;
  listCapabilityProviders(): Promise<CapabilityProviderSnapshot[]>;
  reloadSettings(): SwarmSettings;
  applyRuntimeAdditionalReadDirectories(paths: string[] | undefined): () => void;
  listSkills(): SkillRecord[];
  activateSkill(name: string, sessionId?: string, reason?: string): ActivatedSkill;
  activateRunSkills(sessionId: string, skills: string[] | undefined, reason: string): ActivatedSkill[];
  listPlugins(): PluginRecord[];
  listCustomCommands(): CustomCommandRecord[];
  getCustomCommand(name: string): CustomCommandRecord | undefined;
  listMcpServers(): McpServerRecord[];
  refreshMcpServer(serverId: string): Promise<McpServerRecord>;
  invokeCapability(capabilityId: string, args: Record<string, unknown>, sessionId?: string, options?: CapabilityInvokeOptions): Promise<ToolResult>;
  runSlashCommandObjective(objective: string, input: {
      capability: CapabilityDescriptor;
      args: Record<string, unknown>;
      sessionId?: string;
      taskId: string;
    }): Promise<ToolResult>;
  createRuntimeBlackboardTools(): NonNullable<LocalToolContext["blackboard"]>;
  createSwarmTools(): CodingLoopSwarm;
  createRuntimeAgentControlTools(): NonNullable<LocalToolContext["agentControl"]>;
  listMcpResources(serverId: string): any;
  listMcpPrompts(serverId: string): any;
  readMcpResource(serverId: string, uri: string, sessionId?: string): Promise<McpResourceReadResult>;
  getMcpPrompt(serverId: string, name: string, args?: Record<string, string>, sessionId?: string): Promise<McpPromptGetResult>;
  findMcpMaterialCapability(kind: "mcp_resource" | "mcp_prompt", serverId: string, nameOrUri: string): Promise<CapabilityDescriptor | undefined>;
  listHandoffs(limit?: number): HandoffSessionRecord[];
  listHandoffsForWorkspace(limit?: number, workspace?: any): HandoffSessionRecord[];
  getHandoff(handoffId: string): HandoffSessionRecord | undefined;
  takeBackHandoff(handoffId: string): HandoffSessionRecord;
  continueAgent(workerId: string, message: string, options?: { runInBackground?: boolean }): Promise<ToolResult>;
  selfReview(): Promise<SelfReviewResult>;
  improveSelf(): Promise<ExecutionResult>;
  listBlackboardEntries(sessionId?: string, query?: { type?: BlackboardEntry["type"]; tag?: string; keyPrefix?: string; taskId?: string; agentId?: string }): BlackboardEntry[];
  listWorkspaceChanges(sessionId?: string): BlackboardEntry[];
  getTaskGraph(sessionId: string): TaskGraph;
  getTaskContracts(sessionId: string): { summary: TaskContractSummary; tasks: TaskContractRecord[] };
  getTaskContract(sessionId: string, taskId: string): TaskContractRecord | undefined;
  getTaskDetail(sessionId: string, taskId: string): {
    task?: ReturnType<TaskGraphStore["get"]>["tasks"][number];
    task_contract?: TaskContractRecord;
    attempts: ReturnType<RunAttemptStore["listByTask"]>;
    blackboard: BlackboardEntry[];
    trace: SwarmEnvelope[];
    audit: ReturnType<AuditStore["list"]>;
    usage: ReturnType<UsageStore["list"]>;
  };
  getWorkSnapshot(sessionId: string): WorkSnapshot;
  liveControlDirectives(sessionId: string, limit?: number): string[];
  replayProtocolSection(sessionId: string): string[];
  replaySession(sessionId: string): string;
  forkSession(sessionId: string, message?: string): Promise<PlannedSession>;
  recordRuntimeEvent(event: Parameters<RuntimeEvents["emitEvent"]>[0]): void;
  recordProviderUsage(usage: ProviderUsageReport): void;
  invokeAgent(request: AgentInvocationRequest): Promise<ToolResult>;
  dispatchWorkerOwnershipAssignment(input: {
    worker: WorkerRecord;
    spec: AgentSpec;
    request: AgentInvocationRequest;
    decision: AgentSpawnDecision;
    taskPacket: AgentTaskPacket;
    handoffId?: string;
  }): Promise<WorkerOwnershipProtocol>;
  emitWorkerProtocolEnvelope(ownership: WorkerOwnershipProtocol, type: SwarmEnvelope["type"], intent: string, payload: Record<string, unknown>): SwarmEnvelope;
  dispatchHandoffProtocolEnvelope(ownership: WorkerOwnershipProtocol, type: SwarmEnvelope["type"], intent: string, payload: Record<string, unknown>, options?: { replyTo?: string; correlationId?: string; idempotencyKey?: string }): Promise<SwarmEnvelope>;
  receiveHandoffProtocolEnvelope(ownership: WorkerOwnershipProtocol, type: SwarmEnvelope["type"], intent: string, payload: Record<string, unknown>, options?: { replyTo?: string; correlationId?: string; idempotencyKey?: string }): SwarmEnvelope;
  createHandoffProtocolEnvelope(ownership: WorkerOwnershipProtocol, type: SwarmEnvelope["type"], intent: string, payload: Record<string, unknown>, direction: HandoffEnvelopeDirection, options?: { replyTo?: string; correlationId?: string; idempotencyKey?: string }): SwarmEnvelope;
  workspaceForSession(sessionId: string): string;
  compactWorkerResultForParent(input: {
    parentSessionId: string;
    workerId: string;
    workerSessionId: string;
    specId: string;
    status: string;
    content: string;
    outcome?: SessionOutcome;
  }): Promise<{ summary: string; content: string; outputRef: string }>;
  workspaceForRecordSession(sessionId: string | undefined, persistedWorkspace?: string): string;
  renderDurableContextForSession(sessionId: string, budget?: Partial<SessionContextBudget>): string;
  renderAgentMemoryForActor(actorId: string): string;
  getAgentMemoryProjection(actorId: string): ReturnType<AgentMemoryStore["project"]>;
  clearAgentMemory(actorId: string, sourceEnvelopeId: string, input?: { now?: string; metadata?: Record<string, unknown> }): void;
  freezeAgentMemory(actorId: string, sourceEnvelopeId: string, frozen?: boolean, input?: { now?: string; metadata?: Record<string, unknown> }): void;
  recordAgentMemoryFromWorkerResult(input: {
    actorId: string;
    sessionId: string;
    parentSessionId: string;
    taskId: string;
    sourceEnvelopeId: string;
    correlationId?: string;
    status: string;
    summary: string;
    content: string;
    capability: string;
    specId: string;
    outcome?: SessionOutcome;
  }): void;
  renderTuiChatMemoryForPrompt(sessionId: string): string;
  mirrorResultToTuiChatMemory(tuiChatSessionId: string | undefined, objective: string, result: ExecutionResult, status: SwarmSession["status"]): void;
  renderAgentDurableContext(parentSessionId: string, priorWorkerSessionId?: string): string;
  renderPriorWorkerSessionContext(workerSessionId?: string): string;
  renderWorkspaceFreshnessContract(input: {
    sessionId: string;
    fileScope?: string[];
    reason?: string;
  }): string;
  recordMcpMaterial<T>(input: {
    kind: "resource" | "prompt";
    serverId: string;
    nameOrUri: string;
    result: T;
    sessionId?: string;
    args?: Record<string, string>;
  }): Promise<T & { _swarm_artifact?: { path: string; bytes: number; lines: number } }>;
  ensureMcpSession(sessionId: string, input: { kind: string; serverId: string; nameOrUri: string }): void;
  ensureLoopSession(sessionId: string, objective: string, parentSessionId?: string, options?: LoopSessionSourceOptions): void;
  checkWorkerBudget(parentSessionId: string): void;
  workerLimits(parentSessionId: string): { maxAgents: number; maxParallelTasks: number };
  listActiveWorkers(parentSessionId: string): WorkerRecord[];
  workerSlotBlockedReason(running: number, maxParallelTasks: number, queued: number): string;
  waitForWorkerSlot(parentSessionId: string, workerId: string, maxParallelTasks: number): Promise<WorkerRecord | undefined>;
  recordSessionContext(sessionId: string | undefined, kind: Parameters<SessionContextStore["append"]>[0]["kind"], role: Parameters<SessionContextStore["append"]>[0]["role"], content: string | undefined, metadata?: Record<string, unknown>): void;
  recordWorkspaceChange(sessionId: string, change: WorkspaceChangeMetadata): void;
  recordFileLock(event: FileLockEvent): void;
  runPostChangeChecks(sessionId: string, objective: string, outcome?: { changed_files: string[]; tests_run: string[]; intermediate_artifacts: string[] }): Promise<{ review: ReviewResult; verification: { status: "success" | "partial" | "failed"; summary: string; content?: string; worker_id?: string } } | undefined>;
  normalizeReviewResult(tool: ToolResult, sessionId: string): Promise<ReviewResult>;
  writeBlackboardEvidence(sessionId: string, input: {
      key: string;
      type: BlackboardEntry["type"];
      value: unknown;
      tags: string[];
      created_by: BlackboardEntry["created_by"];
      task_id?: string;
    }): BlackboardEntry;
  writeBlackboardViaEnvelope(action: BlackboardWriteAction, context: BlackboardToolContext): Promise<BlackboardEntry>;
  readBlackboardViaEnvelope(action: BlackboardReadAction, context: BlackboardToolContext): Promise<BlackboardEntry[]>;
  searchBlackboardViaEnvelope(action: BlackboardSearchAction, context: BlackboardToolContext): Promise<BlackboardEntry[]>;
  listBlackboardViaEnvelope(action: BlackboardListAction, context: BlackboardToolContext): Promise<BlackboardEntry[]>;
  decideAgentSpawn(request: AgentInvocationRequest): Promise<AgentSpawnDecision>;
  handleInterrupt(content: string, requestId?: string): ControllerLiveDecision | undefined;
  agentSpecSource(): { settings: SwarmSettings; workspace: string };
  getAgentSpec(id: string): AgentSpec | undefined;
  decideLiveControl(content: string, session: SwarmSession): Promise<{
    action: "continue_current" | "inject_next_turn" | "interrupt_and_redirect" | "ask_clarification";
    reason: string;
    instruction: string;
  }>;
  dispose(): void;
  spawnBuiltins(workspace: string): void;
  spawnAgent(card: AgentCard, childEntry: string, workspace: string): void;
  forwardToAddressedAgent(envelope: SwarmEnvelope): void;
  markActiveWorkStopped(reason: string): void;
}
