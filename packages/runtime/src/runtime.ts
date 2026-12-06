import type { RuntimeHost } from "./runtime/types.js";
import { createPlanImpl, executeImpl, runImpl, ensureTuiChatSessionImpl, interruptWorkSessionImpl, stopWorkerImpl, selfReviewImpl, improveSelfImpl, disposeImpl } from "./runtime/session-lifecycle.js";
import { emitReadRootPreflightImpl, executeWorkSessionImpl, buildResumePromptImpl, renderResumePreflightImpl, executeRouteImpl, ensureLoopSessionImpl, runPostChangeChecksImpl, normalizeReviewResultImpl } from "./runtime/execution-router.js";
import { getActiveLiveTargetImpl, sendUserMessageImpl, requestInterruptImpl, handleLiveUserMessageImpl, emitFullSwarmLiveMessageImpl, recordFullSwarmLiveControlImpl, rememberLiveControlResultImpl, recordSourceUserMessageImpl, interruptImpl, requestStopActiveWorkImpl, requireActiveLiveTargetImpl, requireInterruptTargetImpl, handleInterruptImpl, decideLiveControlImpl } from "./runtime/live-control.js";
import { takeBackActiveHandoffsImpl, takeBackHandoffImpl, continueAgentImpl, dispatchHandoffProtocolEnvelopeImpl, receiveHandoffProtocolEnvelopeImpl, createHandoffProtocolEnvelopeImpl } from "./runtime/handoff-lifecycle.js";
import { sessionFamilyRootSessionIdImpl, listSessionFamilySessionIdsImpl, listApprovalsForSessionFamilyImpl, getTaskDetailImpl, getWorkSnapshotImpl, liveControlDirectivesImpl, replayProtocolSectionImpl, replaySessionImpl, forkSessionImpl } from "./runtime/protocol-inspector.js";
import { applyRuntimeAdditionalReadDirectoriesImpl, activateSkillImpl, activateRunSkillsImpl, createRuntimeCapabilityBroker, runSlashCommandObjectiveImpl, createRuntimeBlackboardToolsImpl, createSwarmToolsImpl, createRuntimeAgentControlToolsImpl, readMcpResourceImpl, getMcpPromptImpl, findMcpMaterialCapabilityImpl, recordMcpMaterialImpl, ensureMcpSessionImpl } from "./runtime/extension-bridge.js";
import { attachRuntimeDebugEventLogger, recordRuntimeEventImpl, recordProviderUsageImpl, registerCoreActorsImpl } from "./runtime/event-recorder.js";
import { invokeAgentImpl } from "./runtime/worker-invocation.js";
import { dispatchWorkerOwnershipAssignmentImpl, emitWorkerProtocolEnvelopeImpl, compactWorkerResultForParentImpl, checkWorkerBudgetImpl, workerLimitsImpl, listActiveWorkersImpl, workerSlotBlockedReasonImpl, waitForWorkerSlotImpl, decideAgentSpawnImpl, spawnBuiltinsImpl, spawnAgentImpl, forwardToAddressedAgentImpl, markActiveWorkStoppedImpl } from "./runtime/worker-lifecycle.js";
import { renderDurableContextForSessionImpl, renderAgentMemoryForActorImpl, recordAgentMemoryFromWorkerResultImpl, renderTuiChatMemoryForPromptImpl, mirrorResultToTuiChatMemoryImpl, renderAgentDurableContextImpl, renderPriorWorkerSessionContextImpl, renderWorkspaceFreshnessContractImpl, recordSessionContextImpl, recordWorkspaceChangeImpl, recordFileLockImpl } from "./runtime/memory-context.js";
import { type ChildProcess } from "node:child_process";
import type { AgentCard, BlackboardEntry, ReviewResult, SwarmEnvelope, SwarmSession, TaskContractRecord, TaskContractSummary, WorkContractHandoff, WorkContractSnapshot, WorkContractWorker, WorkSnapshot } from "@swarm/protocol";
import { ArtifactStore } from "@swarm/storage";
import { BlackboardStore } from "@swarm/storage";
import { SwarmDatabase } from "@swarm/storage";
import { SessionStore } from "@swarm/storage";
import { TaskStateStore } from "@swarm/storage";
import { TraceStore } from "@swarm/storage";
import { EnvelopeDeliveryStore } from "@swarm/storage";
import { AgentActorStore } from "@swarm/storage";
import { AgentMemoryStore } from "@swarm/storage";
import { WorkerStateStore } from "@swarm/storage";
import { HandoffStore } from "@swarm/storage";
import { ApprovalStore } from "@swarm/storage";
import { AuditStore } from "@swarm/storage";
import { TaskGraphStore, type TaskGraph } from "@swarm/storage";
import { UsageStore } from "@swarm/storage";
import { RunAttemptStore } from "@swarm/storage";
import { WorkspaceLeaseStore } from "@swarm/storage";
import { SymphonyClaimStore } from "@swarm/storage";
import { SessionContextStore, type SessionContextBudget } from "@swarm/storage";
import { ToolContentReplacementStore } from "@swarm/storage";
import { OpenAIProvider, type ProviderUsageReport } from "@swarm/providers";
import { ensureSwarmHome, formatModelReadinessProblems, getSwarmPaths, loadSwarmSettings, type SwarmSettings } from "@swarm/config";
import { RuntimeEvents, type SessionOutcome } from "./events.js";
import { AgentRegistry } from "./registry.js";
import { EnvelopeRouter } from "./router.js";
import { PlanGenerator } from "./plan-generator.js";
import { Orchestrator, type ExecutionResult, type PlannedSession, type ToolApprovalHandler } from "./orchestrator.js";
import { getDebugLogger, type DebugLogger } from "./debug-logger.js";
import { CodingAgentLoop, type CodingLoopSwarm } from "./coding-agent-loop.js";
import type { ExecutionRoute, RunOptions, RunSandboxMode } from "./execution-router.js";
import { SwarmController, type ControllerLiveDecision } from "./swarm-controller.js";
import { type SelfReviewResult } from "./self-review.js";
import { getAgentSpec, listAgentSpecs, renderAgentSpec, type AgentInvocationRequest, type AgentSpawnDecision, type AgentSpec, type AgentTaskPacket } from "@swarm/tooling/extensions";
import type { BlackboardListAction, BlackboardReadAction, BlackboardSearchAction, BlackboardToolContext, BlackboardWriteAction, FileLockEvent, LocalToolContext, ToolResult, WorkspaceChangeMetadata } from "@swarm/protocol";
import type { HandoffSessionRecord } from "@swarm/storage";
import type { ApprovalRecord } from "@swarm/storage";
import type { WorkerRecord } from "@swarm/storage";
import { createCapabilityPlane, type CapabilityPlane } from "@swarm/tooling/extensions";
import { CapabilityBroker, type CapabilityInvokeOptions } from "@swarm/tooling/extensions";
import { applyRuntimeMcpConfig, type McpServerRecord, type RuntimeMcpConfigOptions } from "@swarm/tooling/extensions";
import type { PluginRecord } from "@swarm/tooling/extensions";
import type { ActivatedSkill, SkillRecord } from "@swarm/tooling/extensions";
import type { CustomCommandRecord } from "@swarm/tooling/extensions";
import type { CapabilityDescriptor, CapabilityFilter, CapabilityProviderSnapshot } from "@swarm/protocol";
import { ensureWorkspaceIndex, type WorkspaceIndex } from "@swarm/tooling/tools";
import { createCheckpoint as createWorkspaceCheckpoint, revertCheckpoint as revertWorkspaceCheckpoint, listCheckpoints as listWorkspaceCheckpoints, type CheckpointSummary } from "./checkpoints.js";
import { promptCacheTrendFromUsage, type PromptCacheRuntimeStatus, type PromptCacheTrend } from "./prompt-cache-status.js";
import { type SourceAdapterTrustLevel } from "./source-adapter.js";
import { buildTaskContractSnapshot, buildWorkContractHandoff, buildWorkContractSnapshot, buildWorkContractWorker } from "./work-contracts.js";
import { createRegisteredSystemLoop, type RuntimeSystemLoopPort, type RuntimeSystemLoopRunResultLike } from "./hooks.js";
import { blackboardEntryMatches } from "./blackboard-live-control.js";
import { writeBlackboardEvidence as writeBlackboardEvidenceImpl, writeBlackboardViaEnvelope as writeBlackboardViaEnvelopeImpl, readBlackboardViaEnvelope as readBlackboardViaEnvelopeImpl, searchBlackboardViaEnvelope as searchBlackboardViaEnvelopeImpl, listBlackboardViaEnvelope as listBlackboardViaEnvelopeImpl } from "./blackboard-envelope-operator.js";
import { handleRuntimeChildTransportMessage } from "./child-transport.js";
import { postChangeExecutionStatus } from "./review-verification.js";
import { type ActiveLiveControlResult, type ActiveLiveTarget, type HandoffEnvelopeDirection, type LoopSessionSourceOptions, type McpPromptGetResult, type McpResourceReadResult, type WorkerOwnershipProtocol } from "./runtime/types.js";

export type { RuntimeChildTransportMessageResult, RuntimeChildTransportMessageInput, ActiveLiveTarget, ActiveLiveControlResult } from "./runtime/types.js";

// Re-exported for external consumers (evals + work-session-lifecycle.test.ts) that import it from runtime.js.
export { postChangeExecutionStatus } from "./review-verification.js";

// Re-exported for external consumers (e.g. distributed-transport.test.ts) that import it from runtime.js.
export { handleRuntimeChildTransportMessage } from "./child-transport.js";

export class SwarmRuntime {
  readonly events = new RuntimeEvents();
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
  /** The main session's swarm tools and directory block, absent when this runtime was made without them. */
  private readonly swarmTools?: CodingLoopSwarm;
  readonly debug: DebugLogger | null;
  readonly debugSessionId?: string;
  private readonly provider: OpenAIProvider;
  private readonly workspace: string;
  private readonly approvalHandler?: ToolApprovalHandler;
  private readonly controller: SwarmController;
  private readonly systemLoop: RuntimeSystemLoopPort;
  private readonly liveControlResults = new Map<string, ActiveLiveControlResult>();
  private workspaceIndexPromise?: Promise<WorkspaceIndex>;
  private lastCheckpoint?: CheckpointSummary;
  private latestPromptCache?: PromptCacheRuntimeStatus;
  private readonly promptCacheUsageHistory: ProviderUsageReport[] = [];
  private activeCodingLoop?: CodingAgentLoop;
  private activeCodingLoopSessionId?: string;
  private activeSwarmSession?: SwarmSession;
  private readonly sessionWorkspaceOverrides = new Map<string, string>();
  private readonly ownedSessionIds = new Set<string>();
  private readonly children: ChildProcess[] = [];
  private unsubscribeRuntimeEventPersister?: () => void;
  private unsubscribeRuntimeEventLogger?: () => void;
  private disposed = false;

  constructor(options: { databasePath?: string; workspace?: string; approvalHandler?: ToolApprovalHandler; debugSessionId?: string; mcpConfig?: RuntimeMcpConfigOptions;
    /** Gives the main session the capability directory and its swarm tools; a ticket's worker turns it off, as it files no work. */
    swarmTools?: boolean;
    /**
     * False loads none of the MCP servers paired nodes lend, also when a lender changes, and keeps every other MCP server:
     * a ticket's worker sets it so its model reaches a node through its ticket `mesh` tool, where the requester's gates
     * apply. A shell the worker runs under process isolation is still this user's and is not confined by it.
     */
    borrowMesh?: boolean; } = {}) {
    ensureSwarmHome();
    const workspace = options.workspace ?? process.cwd();
    this.workspace = workspace;
    this.approvalHandler = options.approvalHandler;
    this.debugSessionId = options.debugSessionId ?? process.env.SWARM_DEBUG_SESSION_ID;
    this.settings = applyRuntimeMcpConfig(loadSwarmSettings(workspace), options.mcpConfig);
    this.capabilityPlane = createCapabilityPlane({ settings: this.settings, workspace, borrowMesh: options.borrowMesh });
    this.swarmTools = options.swarmTools === false ? undefined : this.createSwarmTools();
    this.debug = getDebugLogger(getSwarmPaths().logsDir, { sessionId: this.debugSessionId });
    this.debug?.info("runtime", `SwarmRuntime init. workspace=${workspace} pid=${process.pid}`);
    this.database = new SwarmDatabase(options.databasePath ?? this.settings.runtime.databasePath);
    const traceStore = new TraceStore(this.database);
    this.traceStore = traceStore;
    const envelopeDeliveryStore = new EnvelopeDeliveryStore(this.database);
    this.envelopeDeliveryStore = envelopeDeliveryStore;
    const agentActorStore = new AgentActorStore(this.database);
    this.agentActorStore = agentActorStore;
    this.agentMemoryStore = new AgentMemoryStore(this.database);
    const sessionStore = new SessionStore(this.database);
    this.sessionStore = sessionStore;
    const taskStateStore = new TaskStateStore(this.database);
    this.taskStateStore = taskStateStore;
    this.workerStateStore = new WorkerStateStore(this.database, agentActorStore);
    this.handoffStore = new HandoffStore(this.database);
    const blackboardStore = new BlackboardStore(this.database);
    this.blackboardStore = blackboardStore;
    this.approvalStore = new ApprovalStore(this.database);
    this.auditStore = new AuditStore(this.database);
    this.usageStore = new UsageStore(this.database);
    this.runAttemptStore = new RunAttemptStore(this.database);
    this.workspaceLeaseStore = new WorkspaceLeaseStore(this.database);
    this.symphonyClaimStore = new SymphonyClaimStore(this.database);
    this.sessionContextStore = new SessionContextStore(this.database);
    this.toolContentReplacementStore = new ToolContentReplacementStore(this.database);
    this.taskGraphStore = new TaskGraphStore(this.database, taskStateStore);
    const artifactStore = new ArtifactStore(this.database);
    this.artifactStore = artifactStore;
    this.registry = new AgentRegistry(this.events, agentActorStore);
    this.registerCoreActors(agentActorStore, this.registry);
    this.router = new EnvelopeRouter(this.registry, traceStore, this.events, blackboardStore, artifactStore, taskStateStore, envelopeDeliveryStore, agentActorStore, this.handoffStore);
    this.router.on("incoming", (envelope: SwarmEnvelope) => {
      if (envelope.from.agent_id === "router") {
        this.forwardToAddressedAgent(envelope);
      }
    });
    const provider = new OpenAIProvider({ onUsage: (usage) => this.recordProviderUsage(usage), workspace });
    this.provider = provider;
    this.capabilityBroker = createRuntimeCapabilityBroker(this as unknown as RuntimeHost);
    this.orchestrator = new Orchestrator(
      this.router,
      sessionStore,
      blackboardStore,
      artifactStore,
      taskStateStore,
      new PlanGenerator(provider, workspace),
      this.events,
      this.settings,
      workspace,
      options.approvalHandler,
      () => this.lastCheckpoint
    );
    this.controller = new SwarmController(provider, this.events, {
      executeRoute: (objective, route, options) => this.executeRoute(objective, route, options),
      handleLiveMessage: (content, requestId) => this.handleLiveUserMessage(content, requestId),
      handleInterrupt: (content, requestId) => this.handleInterrupt(content, requestId)
    });
    this.spawnBuiltins(workspace);
    this.systemLoop = createRegisteredSystemLoop(this);
    this.systemLoop.start();
    this.unsubscribeRuntimeEventPersister = this.events.onEvent((event) => this.recordRuntimeEvent(event));

    this.unsubscribeRuntimeEventLogger = attachRuntimeDebugEventLogger(this as unknown as RuntimeHost);

    if (!provider.enabled) {
      const problems = formatModelReadinessProblems(provider.readiness());
      this.events.emitEvent({
        type: "log",
        level: "warn",
        message: `No usable model provider is configured. ${problems.join(" | ")} Run swarm onboard or configure ~/.swarm/config.json.`
      });
    }
  }

  workspaceRoot(): string {
    return this.workspace;
  }

  private registerCoreActors(actors: AgentActorStore, registry: AgentRegistry): void {
    registerCoreActorsImpl(actors, registry);
  }

  getLastCheckpoint(): CheckpointSummary | undefined {
    return this.lastCheckpoint;
  }

  getPromptCacheStatus(): PromptCacheRuntimeStatus | undefined {
    return this.latestPromptCache;
  }

  getPromptCacheTrend(): PromptCacheTrend {
    return promptCacheTrendFromUsage(this.promptCacheUsageHistory);
  }

  async getWorkspaceIndex(): Promise<WorkspaceIndex> {
    this.workspaceIndexPromise ??= ensureWorkspaceIndex(this.workspace);
    return this.workspaceIndexPromise;
  }

  async createCheckpoint(name: string, reason?: string): Promise<CheckpointSummary> {
    const checkpoint = await createWorkspaceCheckpoint(this.workspace, name, reason);
    this.lastCheckpoint = checkpoint;
    return checkpoint;
  }

  async listCheckpoints(limit = 20): Promise<CheckpointSummary[]> {
    return listWorkspaceCheckpoints(this.workspace, limit);
  }

  async revertCheckpoint(checkpointId?: string): Promise<CheckpointSummary | undefined> {
    const checkpoint = await revertWorkspaceCheckpoint(this.workspace, checkpointId);
    if (checkpoint) {
      this.lastCheckpoint = checkpoint;
    }
    return checkpoint;
  }

  createPlan(objective: string): Promise<PlannedSession> {
    return createPlanImpl(this as unknown as RuntimeHost, objective);
  }

  execute(planned: PlannedSession): Promise<ExecutionResult> {
    return executeImpl(this as unknown as RuntimeHost, planned);
  }

  run(objective: string, options: RunOptions = {}): Promise<ExecutionResult> {
    return runImpl(this as unknown as RuntimeHost, objective, options);
  }

  private emitReadRootPreflight(objective: string, sandboxMode?: RunOptions["sandboxMode"]): void {
    return emitReadRootPreflightImpl(this as unknown as RuntimeHost, objective, sandboxMode);
  }

  async runSystemLoopOnce(reason = "operator"): Promise<RuntimeSystemLoopRunResultLike> {
    return this.systemLoop.runOnce(reason);
  }

  ensureTuiChatSession(sessionId: string): void {
    return ensureTuiChatSessionImpl(this as unknown as RuntimeHost, sessionId);
  }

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
  }): Promise<ExecutionResult> {
    return executeWorkSessionImpl(this as unknown as RuntimeHost, input);
  }

  buildResumePrompt(sessionId: string, instruction = ""): string {
    return buildResumePromptImpl(this as unknown as RuntimeHost, sessionId, instruction);
  }

  renderResumePreflight(input: {
    sessionId: string;
    instruction?: string;
    sandboxMode?: RunSandboxMode;
    command?: "resume" | "continue";
    route?: "stored_plan" | "coding_loop";
  }): string {
    return renderResumePreflightImpl(this as unknown as RuntimeHost, input);
  }

  interruptWorkSession(sessionId: string, reason = "Work session cancellation requested. Stop at the next safe boundary."): boolean {
    return interruptWorkSessionImpl(this as unknown as RuntimeHost, sessionId, reason);
  }

  private executeRoute(objective: string, route: ExecutionRoute, options: RunOptions = {}, sessionSource: LoopSessionSourceOptions = {}): Promise<ExecutionResult> {
    return executeRouteImpl(this as unknown as RuntimeHost, objective, route, options, sessionSource);
  }

  getActiveLiveTarget(): ActiveLiveTarget | undefined {
    return getActiveLiveTargetImpl(this as unknown as RuntimeHost);
  }

  sendUserMessage(content: string, options: {
    sessionId?: string;
    requestId?: string;
    source?: string;
    sourceId?: string;
    sourceRoute?: string;
    sourceMode?: string;
    sourceMetadata?: Record<string, unknown>;
    correlationId?: string;
  } = {}): Promise<ActiveLiveControlResult> {
    return sendUserMessageImpl(this as unknown as RuntimeHost, content, options);
  }

  requestInterrupt(content = "User requested an interrupt. Reassess the current work before continuing.", options: {
      sessionId?: string;
      requestId?: string;
      source?: string;
      sourceId?: string;
      sourceRoute?: string;
      sourceMode?: string;
      sourceMetadata?: Record<string, unknown>;
      correlationId?: string;
    } = {}): ActiveLiveControlResult {
    return requestInterruptImpl(this as unknown as RuntimeHost, content, options);
  }

  private handleLiveUserMessage(content: string, requestId?: string): Promise<ControllerLiveDecision | undefined> {
    return handleLiveUserMessageImpl(this as unknown as RuntimeHost, content, requestId);
  }

  private emitFullSwarmLiveMessage(sessionId: string, content: string, requestId?: string): string {
    return emitFullSwarmLiveMessageImpl(this as unknown as RuntimeHost, sessionId, content, requestId);
  }

  private recordFullSwarmLiveControl(session: SwarmSession, content: string, decision: Omit<ControllerLiveDecision, "message_id"> | ControllerLiveDecision, existingMessageId?: string): ControllerLiveDecision {
    return recordFullSwarmLiveControlImpl(this as unknown as RuntimeHost, session, content, decision, existingMessageId);
  }

  private rememberLiveControlResult(requestId: string | undefined, result: ActiveLiveControlResult): void {
    return rememberLiveControlResultImpl(this as unknown as RuntimeHost, requestId, result);
  }

  private recordSourceUserMessage(content: string, input: {
    source: "cli" | "gateway" | string;
    route: string;
    mode?: string;
    sessionId?: string;
    requestId?: string;
    sourceId?: string;
    trustLevel?: SourceAdapterTrustLevel;
    correlationId?: string;
    metadata?: Record<string, unknown>;
  }): Promise<SwarmEnvelope<Record<string, unknown>> | undefined> {
    return recordSourceUserMessageImpl(this as unknown as RuntimeHost, content, input);
  }

  interrupt(content = "User requested an interrupt. Reassess the current work before continuing."): void {
    return interruptImpl(this as unknown as RuntimeHost, content);
  }

  requestStopActiveWork(reason = "Stop requested. Finish the current safe boundary and return a stopped result."): boolean {
    return requestStopActiveWorkImpl(this as unknown as RuntimeHost, reason);
  }

  private requireActiveLiveTarget(expectedSessionId?: string): ActiveLiveTarget {
    return requireActiveLiveTargetImpl(this as unknown as RuntimeHost, expectedSessionId);
  }

  private requireInterruptTarget(expectedSessionId?: string): ActiveLiveTarget {
    return requireInterruptTargetImpl(this as unknown as RuntimeHost, expectedSessionId);
  }

  private takeBackActiveHandoffs(sessionId: string): void {
    return takeBackActiveHandoffsImpl(this as unknown as RuntimeHost, sessionId);
  }

  stopWorker(workerId: string): void {
    return stopWorkerImpl(this as unknown as RuntimeHost, workerId);
  }

  listAgentSpecs(): AgentSpec[] {
    return listAgentSpecs(this.agentSpecSource());
  }

  renderAgentSpec(id: string): string | undefined {
    const spec = this.getAgentSpec(id);
    return spec ? renderAgentSpec(spec) : undefined;
  }

  listCapabilities(filter?: CapabilityFilter): Promise<CapabilityDescriptor[]> {
    return this.capabilityPlane.listCapabilities(filter);
  }

  getWorkspacePath(): string {
    return this.workspace;
  }

  listRecentSessionsForWorkspace(limit = 10, workspace = this.workspace): ReturnType<SessionStore["listRecent"]> {
    return this.sessionStore.listRecent(Math.max(limit * 4, limit))
      .filter((session) => this.workspaceForSession(session.session_id) === workspace)
      .slice(0, limit);
  }

  listRecentAttemptsForWorkspace(limit = 20, workspace = this.workspace): ReturnType<RunAttemptStore["listRecent"]> {
    return this.runAttemptStore.listRecent(Math.max(limit * 8, limit))
      .filter((attempt) => this.workspaceForRecordSession(attempt.session_id, attempt.workspace_path) === workspace)
      .slice(0, limit);
  }

  listRecentLeasesForWorkspace(limit = 20, workspace = this.workspace): ReturnType<WorkspaceLeaseStore["listRecent"]> {
    return this.workspaceLeaseStore.listRecent(Math.max(limit * 4, limit))
      .filter((lease) => lease.workspace_path === workspace)
      .slice(0, limit);
  }

  listRecentBlackboardForWorkspace(limit = 20, workspace = this.workspace): BlackboardEntry[] {
    return this.blackboardStore.listRecent(Math.max(limit * 8, limit))
      .filter((entry) => this.workspaceForRecordSession(entry.session_id) === workspace)
      .slice(0, limit);
  }

  listRecentApprovalsForWorkspace(limit = 20, workspace = this.workspace): ApprovalRecord[] {
    return this.approvalStore.list(undefined, Math.max(limit * 8, limit))
      .filter((approval) => approval.session_id ? this.workspaceForRecordSession(approval.session_id) === workspace : false)
      .slice(0, limit);
  }

  sessionFamilyRootSessionId(sessionId: string): string {
    return sessionFamilyRootSessionIdImpl(this as unknown as RuntimeHost, sessionId);
  }

  listSessionFamilySessionIds(sessionId: string, limit = 500): string[] {
    return listSessionFamilySessionIdsImpl(this as unknown as RuntimeHost, sessionId, limit);
  }

  listApprovalsForSessionFamily(sessionId: string, limit = 100): ApprovalRecord[] {
    return listApprovalsForSessionFamilyImpl(this as unknown as RuntimeHost, sessionId, limit);
  }

  listRecentWorkersForWorkspace(limit = 20, workspace = this.workspace): WorkerRecord[] {
    return this.workerStateStore.listRecent(Math.max(limit * 8, limit))
      .filter((worker) => this.workspaceForRecordSession(worker.parent_session_id) === workspace)
      .slice(0, limit);
  }

  listRecentHandoffsForWorkspace(limit = 20, workspace = this.workspace): HandoffSessionRecord[] {
    return this.handoffStore.listRecent(Math.max(limit * 8, limit))
      .filter((handoff) => this.workspaceForRecordSession(handoff.parent_session_id) === workspace)
      .slice(0, limit);
  }

  getWorkspaceContractSnapshot(limit = 20, workspace = this.workspace): WorkContractSnapshot {
    return buildWorkContractSnapshot({
      workers: this.listRecentWorkersForWorkspace(limit, workspace),
      handoffs: this.listRecentHandoffsForWorkspace(limit, workspace)
    });
  }

  listWorkerContracts(parentSessionId?: string, limit = 20): WorkContractWorker[] {
    const workers = parentSessionId
      ? this.workerStateStore.listByParent(parentSessionId)
      : this.workerStateStore.listRecent(limit);
    return workers.map((worker) => buildWorkContractWorker(worker));
  }

  getWorkerContract(workerId: string): WorkContractWorker | undefined {
    const worker = this.workerStateStore.get(workerId);
    return worker ? buildWorkContractWorker(worker) : undefined;
  }

  listHandoffContracts(parentSessionId?: string, limit = 20): WorkContractHandoff[] {
    const handoffs = parentSessionId
      ? this.handoffStore.listByParent(parentSessionId)
      : this.handoffStore.listRecent(limit);
    return handoffs.map((handoff) => buildWorkContractHandoff(handoff));
  }

  getHandoffContract(handoffId: string): WorkContractHandoff | undefined {
    const handoff = this.handoffStore.get(handoffId);
    return handoff ? buildWorkContractHandoff(handoff) : undefined;
  }

  getCapability(id: string): Promise<CapabilityDescriptor | undefined> {
    return this.capabilityPlane.getCapability(id);
  }

  refreshCapabilities(providerId?: string): Promise<CapabilityProviderSnapshot[]> {
    return this.capabilityPlane.refresh(providerId);
  }

  listCapabilityProviders(): Promise<CapabilityProviderSnapshot[]> {
    return this.capabilityPlane.listProviders();
  }

  reloadSettings(): SwarmSettings {
    Object.assign(this.settings, loadSwarmSettings(this.workspace));
    this.provider.reload(this.workspace);
    this.capabilityPlane.registry.invalidate();
    return this.settings;
  }

  private applyRuntimeAdditionalReadDirectories(paths: string[] | undefined): () => void {
    return applyRuntimeAdditionalReadDirectoriesImpl(this as unknown as RuntimeHost, paths);
  }

  listSkills(): SkillRecord[] {
    return this.capabilityPlane.listSkills();
  }

  activateSkill(name: string, sessionId?: string, reason?: string): ActivatedSkill {
    return activateSkillImpl(this as unknown as RuntimeHost, name, sessionId, reason);
  }

  private activateRunSkills(sessionId: string, skills: string[] | undefined, reason: string): ActivatedSkill[] {
    return activateRunSkillsImpl(this as unknown as RuntimeHost, sessionId, skills, reason);
  }

  listPlugins(): PluginRecord[] {
    return this.capabilityPlane.listPlugins();
  }

  listCustomCommands(): CustomCommandRecord[] {
    return this.capabilityPlane.listCustomCommands();
  }

  getCustomCommand(name: string): CustomCommandRecord | undefined {
    return this.capabilityPlane.getCustomCommand(name);
  }

  listMcpServers(): McpServerRecord[] {
    return this.capabilityPlane.listMcpServers();
  }

  refreshMcpServer(serverId: string): Promise<McpServerRecord> {
    return this.capabilityPlane.refreshMcpServer(serverId);
  }

  async invokeCapability(
    capabilityId: string,
    args: Record<string, unknown>,
    sessionId?: string,
    options?: CapabilityInvokeOptions
  ): Promise<ToolResult> {
    return this.capabilityBroker.invoke(capabilityId, args, sessionId, options);
  }

  private runSlashCommandObjective(objective: string, input: {
      capability: CapabilityDescriptor;
      args: Record<string, unknown>;
      sessionId?: string;
      taskId: string;
    }): Promise<ToolResult> {
    return runSlashCommandObjectiveImpl(this as unknown as RuntimeHost, objective, input);
  }

  createRuntimeBlackboardTools(): NonNullable<LocalToolContext["blackboard"]> {
    return createRuntimeBlackboardToolsImpl(this as unknown as RuntimeHost);
  }

  /**
   * The capability directory as this runtime's main session reads it, loaded on first use: its own MCP servers in the tool
   * section, and borrowed servers loaded again when the paired nodes that lend change. A runtime that borrows none (a
   * strict MCP config, or `borrowMesh: false`) has no lender to follow.
   */
  private createSwarmTools(): CodingLoopSwarm {
    return createSwarmToolsImpl(this as unknown as RuntimeHost);
  }

  createRuntimeAgentControlTools(): NonNullable<LocalToolContext["agentControl"]> {
    return createRuntimeAgentControlToolsImpl(this as unknown as RuntimeHost);
  }

  listMcpResources(serverId: string) {
    return this.capabilityPlane.listMcpResources(serverId);
  }

  listMcpPrompts(serverId: string) {
    return this.capabilityPlane.listMcpPrompts(serverId);
  }

  readMcpResource(serverId: string, uri: string, sessionId?: string): Promise<McpResourceReadResult> {
    return readMcpResourceImpl(this as unknown as RuntimeHost, serverId, uri, sessionId);
  }

  getMcpPrompt(serverId: string, name: string, args?: Record<string, string>, sessionId?: string): Promise<McpPromptGetResult> {
    return getMcpPromptImpl(this as unknown as RuntimeHost, serverId, name, args, sessionId);
  }

  private findMcpMaterialCapability(kind: "mcp_resource" | "mcp_prompt", serverId: string, nameOrUri: string): Promise<CapabilityDescriptor | undefined> {
    return findMcpMaterialCapabilityImpl(this as unknown as RuntimeHost, kind, serverId, nameOrUri);
  }

  listHandoffs(limit = 20): HandoffSessionRecord[] {
    return this.handoffStore.listRecent(limit);
  }

  listHandoffsForWorkspace(limit = 20, workspace = this.workspace): HandoffSessionRecord[] {
    return this.listRecentHandoffsForWorkspace(limit, workspace);
  }

  getHandoff(handoffId: string): HandoffSessionRecord | undefined {
    return this.handoffStore.get(handoffId);
  }

  takeBackHandoff(handoffId: string): HandoffSessionRecord {
    return takeBackHandoffImpl(this as unknown as RuntimeHost, handoffId);
  }

  continueAgent(workerId: string, message: string, options: { runInBackground?: boolean } = {}): Promise<ToolResult> {
    return continueAgentImpl(this as unknown as RuntimeHost, workerId, message, options);
  }

  selfReview(): Promise<SelfReviewResult> {
    return selfReviewImpl(this as unknown as RuntimeHost);
  }

  improveSelf(): Promise<ExecutionResult> {
    return improveSelfImpl(this as unknown as RuntimeHost);
  }

  listBlackboardEntries(sessionId?: string, query: { type?: BlackboardEntry["type"]; tag?: string; keyPrefix?: string; taskId?: string; agentId?: string } = {}): BlackboardEntry[] {
    if (!sessionId) {
      return this.listRecentBlackboardForWorkspace(80).filter((entry) => blackboardEntryMatches(entry, query));
    }
    return this.blackboardStore.query(sessionId, query);
  }

  listWorkspaceChanges(sessionId?: string): BlackboardEntry[] {
    const entries = sessionId ? this.blackboardStore.query(sessionId, { tag: "workspace-change" }) : this.listRecentBlackboardForWorkspace(100);
    return entries.filter((entry) => (entry.tags ?? []).includes("workspace-change"));
  }

  getTaskGraph(sessionId: string): TaskGraph {
    return this.taskGraphStore.get(sessionId);
  }

  getTaskContracts(sessionId: string): { summary: TaskContractSummary; tasks: TaskContractRecord[] } {
    return buildTaskContractSnapshot(this.taskGraphStore.get(sessionId).tasks);
  }

  getTaskContract(sessionId: string, taskId: string): TaskContractRecord | undefined {
    return this.getTaskContracts(sessionId).tasks.find((task) => task.task_id === taskId);
  }

  getTaskDetail(sessionId: string, taskId: string): {
    task?: ReturnType<TaskGraphStore["get"]>["tasks"][number];
    task_contract?: TaskContractRecord;
    attempts: ReturnType<RunAttemptStore["listByTask"]>;
    blackboard: BlackboardEntry[];
    trace: SwarmEnvelope[];
    audit: ReturnType<AuditStore["list"]>;
    usage: ReturnType<UsageStore["list"]>;
  } {
    return getTaskDetailImpl(this as unknown as RuntimeHost, sessionId, taskId);
  }

  getWorkSnapshot(sessionId: string): WorkSnapshot {
    return getWorkSnapshotImpl(this as unknown as RuntimeHost, sessionId);
  }

  private liveControlDirectives(sessionId: string, limit = 8): string[] {
    return liveControlDirectivesImpl(this as unknown as RuntimeHost, sessionId, limit);
  }

  private replayProtocolSection(sessionId: string): string[] {
    return replayProtocolSectionImpl(this as unknown as RuntimeHost, sessionId);
  }

  replaySession(sessionId: string): string {
    return replaySessionImpl(this as unknown as RuntimeHost, sessionId);
  }

  forkSession(sessionId: string, message?: string): Promise<PlannedSession> {
    return forkSessionImpl(this as unknown as RuntimeHost, sessionId, message);
  }

  private recordRuntimeEvent(event: Parameters<RuntimeEvents["emitEvent"]>[0]): void {
    return recordRuntimeEventImpl(this as unknown as RuntimeHost, event);
  }

  private recordProviderUsage(usage: ProviderUsageReport): void {
    return recordProviderUsageImpl(this as unknown as RuntimeHost, usage);
  }

  private invokeAgent(request: AgentInvocationRequest): Promise<ToolResult> {
    return invokeAgentImpl(this as unknown as RuntimeHost, request);
  }

  private dispatchWorkerOwnershipAssignment(input: {
    worker: WorkerRecord;
    spec: AgentSpec;
    request: AgentInvocationRequest;
    decision: AgentSpawnDecision;
    taskPacket: AgentTaskPacket;
    handoffId?: string;
  }): Promise<WorkerOwnershipProtocol> {
    return dispatchWorkerOwnershipAssignmentImpl(this as unknown as RuntimeHost, input);
  }

  private emitWorkerProtocolEnvelope(ownership: WorkerOwnershipProtocol, type: SwarmEnvelope["type"], intent: string, payload: Record<string, unknown>): SwarmEnvelope {
    return emitWorkerProtocolEnvelopeImpl(this as unknown as RuntimeHost, ownership, type, intent, payload);
  }

  private dispatchHandoffProtocolEnvelope(ownership: WorkerOwnershipProtocol, type: SwarmEnvelope["type"], intent: string, payload: Record<string, unknown>, options: { replyTo?: string; correlationId?: string; idempotencyKey?: string } = {}): Promise<SwarmEnvelope> {
    return dispatchHandoffProtocolEnvelopeImpl(this as unknown as RuntimeHost, ownership, type, intent, payload, options);
  }

  private receiveHandoffProtocolEnvelope(ownership: WorkerOwnershipProtocol, type: SwarmEnvelope["type"], intent: string, payload: Record<string, unknown>, options: { replyTo?: string; correlationId?: string; idempotencyKey?: string } = {}): SwarmEnvelope {
    return receiveHandoffProtocolEnvelopeImpl(this as unknown as RuntimeHost, ownership, type, intent, payload, options);
  }

  private createHandoffProtocolEnvelope(ownership: WorkerOwnershipProtocol, type: SwarmEnvelope["type"], intent: string, payload: Record<string, unknown>, direction: HandoffEnvelopeDirection, options: { replyTo?: string; correlationId?: string; idempotencyKey?: string } = {}): SwarmEnvelope {
    return createHandoffProtocolEnvelopeImpl(this as unknown as RuntimeHost, ownership, type, intent, payload, direction, options);
  }

  private workspaceForSession(sessionId: string): string {
    const override = this.sessionWorkspaceOverrides.get(sessionId);
    if (override) {
      return override;
    }
    const row = this.sessionStore.get(sessionId);
    const lease = row?.workspace_lease_id
      ? this.workspaceLeaseStore.get(row.workspace_lease_id)
      : this.workspaceLeaseStore.getBySession(sessionId);
    return lease?.workspace_path ?? this.workspace;
  }

  private compactWorkerResultForParent(input: {
    parentSessionId: string;
    workerId: string;
    workerSessionId: string;
    specId: string;
    status: string;
    content: string;
    outcome?: SessionOutcome;
  }): Promise<{ summary: string; content: string; outputRef: string }> {
    return compactWorkerResultForParentImpl(this as unknown as RuntimeHost, input);
  }

  private workspaceForRecordSession(sessionId: string | undefined, persistedWorkspace?: string): string {
    if (persistedWorkspace) {
      return persistedWorkspace;
    }
    return sessionId ? this.workspaceForSession(sessionId) : this.workspace;
  }

  private renderDurableContextForSession(sessionId: string, budget: Partial<SessionContextBudget> = {}): string {
    return renderDurableContextForSessionImpl(this as unknown as RuntimeHost, sessionId, budget);
  }

  private renderAgentMemoryForActor(actorId: string): string {
    return renderAgentMemoryForActorImpl(this as unknown as RuntimeHost, actorId);
  }

  getAgentMemoryProjection(actorId: string): ReturnType<AgentMemoryStore["project"]> {
    return this.agentMemoryStore.project(actorId);
  }

  clearAgentMemory(actorId: string, sourceEnvelopeId: string, input: { now?: string; metadata?: Record<string, unknown> } = {}): void {
    this.agentMemoryStore.clear(actorId, {
      source_envelope_id: sourceEnvelopeId,
      now: input.now,
      metadata: input.metadata
    });
  }

  freezeAgentMemory(actorId: string, sourceEnvelopeId: string, frozen = true, input: { now?: string; metadata?: Record<string, unknown> } = {}): void {
    this.agentMemoryStore.freeze(actorId, {
      source_envelope_id: sourceEnvelopeId,
      frozen,
      now: input.now,
      metadata: input.metadata
    });
  }

  private recordAgentMemoryFromWorkerResult(input: {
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
  }): void {
    return recordAgentMemoryFromWorkerResultImpl(this as unknown as RuntimeHost, input);
  }

  private renderTuiChatMemoryForPrompt(sessionId: string): string {
    return renderTuiChatMemoryForPromptImpl(this as unknown as RuntimeHost, sessionId);
  }

  private mirrorResultToTuiChatMemory(tuiChatSessionId: string | undefined, objective: string, result: ExecutionResult, status: SwarmSession["status"]): void {
    return mirrorResultToTuiChatMemoryImpl(this as unknown as RuntimeHost, tuiChatSessionId, objective, result, status);
  }

  private renderAgentDurableContext(parentSessionId: string, priorWorkerSessionId?: string): string {
    return renderAgentDurableContextImpl(this as unknown as RuntimeHost, parentSessionId, priorWorkerSessionId);
  }

  private renderPriorWorkerSessionContext(workerSessionId?: string): string {
    return renderPriorWorkerSessionContextImpl(this as unknown as RuntimeHost, workerSessionId);
  }

  renderWorkspaceFreshnessContract(input: {
    sessionId: string;
    fileScope?: string[];
    reason?: string;
  }): string {
    return renderWorkspaceFreshnessContractImpl(this as unknown as RuntimeHost, input);
  }

  private recordMcpMaterial<T>(input: {
    kind: "resource" | "prompt";
    serverId: string;
    nameOrUri: string;
    result: T;
    sessionId?: string;
    args?: Record<string, string>;
  }): Promise<T & { _swarm_artifact?: { path: string; bytes: number; lines: number } }> {
    return recordMcpMaterialImpl(this as unknown as RuntimeHost, input);
  }

  private ensureMcpSession(sessionId: string, input: { kind: string; serverId: string; nameOrUri: string }): void {
    return ensureMcpSessionImpl(this as unknown as RuntimeHost, sessionId, input);
  }

  private ensureLoopSession(sessionId: string, objective: string, parentSessionId?: string, options: LoopSessionSourceOptions = {}): void {
    return ensureLoopSessionImpl(this as unknown as RuntimeHost, sessionId, objective, parentSessionId, options);
  }

  private checkWorkerBudget(parentSessionId: string): void {
    return checkWorkerBudgetImpl(this as unknown as RuntimeHost, parentSessionId);
  }

  private workerLimits(parentSessionId: string): { maxAgents: number; maxParallelTasks: number } {
    return workerLimitsImpl(this as unknown as RuntimeHost, parentSessionId);
  }

  private listActiveWorkers(parentSessionId: string): WorkerRecord[] {
    return listActiveWorkersImpl(this as unknown as RuntimeHost, parentSessionId);
  }

  private workerSlotBlockedReason(running: number, maxParallelTasks: number, queued: number): string {
    return workerSlotBlockedReasonImpl(this as unknown as RuntimeHost, running, maxParallelTasks, queued);
  }

  private waitForWorkerSlot(parentSessionId: string, workerId: string, maxParallelTasks: number): Promise<WorkerRecord | undefined> {
    return waitForWorkerSlotImpl(this as unknown as RuntimeHost, parentSessionId, workerId, maxParallelTasks);
  }

  private recordSessionContext(sessionId: string | undefined, kind: Parameters<SessionContextStore["append"]>[0]["kind"], role: Parameters<SessionContextStore["append"]>[0]["role"], content: string | undefined, metadata: Record<string, unknown> = {}): void {
    return recordSessionContextImpl(this as unknown as RuntimeHost, sessionId, kind, role, content, metadata);
  }

  private recordWorkspaceChange(sessionId: string, change: WorkspaceChangeMetadata): void {
    return recordWorkspaceChangeImpl(this as unknown as RuntimeHost, sessionId, change);
  }

  private recordFileLock(event: FileLockEvent): void {
    return recordFileLockImpl(this as unknown as RuntimeHost, event);
  }

  private runPostChangeChecks(sessionId: string, objective: string, outcome?: { changed_files: string[]; tests_run: string[]; intermediate_artifacts: string[] }): Promise<{ review: ReviewResult; verification: { status: "success" | "partial" | "failed"; summary: string; content?: string; worker_id?: string } } | undefined> {
    return runPostChangeChecksImpl(this as unknown as RuntimeHost, sessionId, objective, outcome);
  }

  private normalizeReviewResult(tool: ToolResult, sessionId: string): Promise<ReviewResult> {
    return normalizeReviewResultImpl(this as unknown as RuntimeHost, tool, sessionId);
  }

  private writeBlackboardEvidence(sessionId: string, input: {
      key: string;
      type: BlackboardEntry["type"];
      value: unknown;
      tags: string[];
      created_by: BlackboardEntry["created_by"];
      task_id?: string;
    }): BlackboardEntry {
    return writeBlackboardEvidenceImpl(this as unknown as RuntimeHost, sessionId, input);
  }

  private async writeBlackboardViaEnvelope(action: BlackboardWriteAction, context: BlackboardToolContext): Promise<BlackboardEntry> {
    return writeBlackboardViaEnvelopeImpl(this, action, context);
  }

  private async readBlackboardViaEnvelope(action: BlackboardReadAction, context: BlackboardToolContext): Promise<BlackboardEntry[]> {
    return readBlackboardViaEnvelopeImpl(this, action, context);
  }

  private async searchBlackboardViaEnvelope(action: BlackboardSearchAction, context: BlackboardToolContext): Promise<BlackboardEntry[]> {
    return searchBlackboardViaEnvelopeImpl(this, action, context);
  }

  private async listBlackboardViaEnvelope(action: BlackboardListAction, context: BlackboardToolContext): Promise<BlackboardEntry[]> {
    return listBlackboardViaEnvelopeImpl(this, action, context);
  }

  private decideAgentSpawn(request: AgentInvocationRequest): Promise<AgentSpawnDecision> {
    return decideAgentSpawnImpl(this as unknown as RuntimeHost, request);
  }

  private handleInterrupt(content: string, requestId?: string): ControllerLiveDecision | undefined {
    return handleInterruptImpl(this as unknown as RuntimeHost, content, requestId);
  }

  private agentSpecSource(): { settings: SwarmSettings; workspace: string } {
    return { settings: this.settings, workspace: this.workspace };
  }

  private getAgentSpec(id: string): AgentSpec | undefined {
    return getAgentSpec(id, this.agentSpecSource());
  }

  private decideLiveControl(content: string, session: SwarmSession): Promise<{
    action: "continue_current" | "inject_next_turn" | "interrupt_and_redirect" | "ask_clarification";
    reason: string;
    instruction: string;
  }> {
    return decideLiveControlImpl(this as unknown as RuntimeHost, content, session);
  }

  dispose(): void {
    return disposeImpl(this as unknown as RuntimeHost);
  }

  private spawnBuiltins(workspace: string): void {
    return spawnBuiltinsImpl(this as unknown as RuntimeHost, workspace);
  }

  private spawnAgent(card: AgentCard, childEntry: string, workspace: string): void {
    return spawnAgentImpl(this as unknown as RuntimeHost, card, childEntry, workspace);
  }

  private forwardToAddressedAgent(envelope: SwarmEnvelope): void {
    return forwardToAddressedAgentImpl(this as unknown as RuntimeHost, envelope);
  }

  private markActiveWorkStopped(reason: string): void {
    return markActiveWorkStoppedImpl(this as unknown as RuntimeHost, reason);
  }
}
