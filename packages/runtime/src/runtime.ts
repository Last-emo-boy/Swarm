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
import { createCheckpointImpl, getHandoffContractImpl, getWorkerContractImpl, getWorkspaceContractSnapshotImpl, listBlackboardEntriesImpl, listCheckpointsImpl, listHandoffContractsImpl, listRecentApprovalsForWorkspaceImpl, listRecentAttemptsForWorkspaceImpl, listRecentBlackboardForWorkspaceImpl, listRecentHandoffsForWorkspaceImpl, listRecentLeasesForWorkspaceImpl, listRecentSessionsForWorkspaceImpl, listRecentWorkersForWorkspaceImpl, listWorkerContractsImpl, listWorkspaceChangesImpl, revertCheckpointImpl, workspaceForRecordSessionImpl, workspaceForSessionImpl } from "./runtime/workspace-queries.js";
import { type ChildProcess } from "node:child_process";
import type { AgentCard, BlackboardEntry, BlackboardListAction, BlackboardReadAction, BlackboardSearchAction, BlackboardToolContext, BlackboardWriteAction, CapabilityDescriptor, CapabilityFilter, CapabilityProviderSnapshot, FileLockEvent, LocalToolContext, ReviewResult, SwarmEnvelope, SwarmSession, TaskContractRecord, TaskContractSummary, ToolResult, WorkContractHandoff, WorkContractSnapshot, WorkContractWorker, WorkSnapshot, WorkspaceChangeMetadata } from "@swarm/protocol";
import { AgentActorStore, AgentMemoryStore, ApprovalStore, ArtifactStore, AuditStore, BlackboardStore, EnvelopeDeliveryStore, HandoffStore, RunAttemptStore, SessionContextStore, SessionStore, SwarmDatabase, SymphonyClaimStore, TaskGraphStore, TaskStateStore, ToolContentReplacementStore, TraceStore, UsageStore, WorkerStateStore, WorkspaceLeaseStore, type ApprovalRecord, type HandoffSessionRecord, type SessionContextBudget, type TaskGraph, type WorkerRecord } from "@swarm/storage";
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
import { applyRuntimeMcpConfig, CapabilityBroker, createCapabilityPlane, getAgentSpec, listAgentSpecs, renderAgentSpec, type ActivatedSkill, type AgentInvocationRequest, type AgentSpawnDecision, type AgentSpec, type AgentTaskPacket, type CapabilityInvokeOptions, type CapabilityPlane, type CustomCommandRecord, type McpServerRecord, type PluginRecord, type RuntimeMcpConfigOptions, type SkillRecord } from "@swarm/tooling/extensions";
import { ensureWorkspaceIndex, type WorkspaceIndex } from "@swarm/tooling/tools";
import type { CheckpointSummary } from "./checkpoints.js";
import { promptCacheTrendFromUsage, type PromptCacheRuntimeStatus, type PromptCacheTrend } from "./prompt-cache-status.js";
import { type SourceAdapterTrustLevel } from "./source-adapter.js";
import { buildTaskContractSnapshot } from "./work-contracts.js";
import { createRegisteredSystemLoop, type RuntimeSystemLoopPort, type RuntimeSystemLoopRunResultLike } from "./hooks.js";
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
    this.traceStore = new TraceStore(this.database);
    this.envelopeDeliveryStore = new EnvelopeDeliveryStore(this.database);
    this.agentActorStore = new AgentActorStore(this.database);
    this.agentMemoryStore = new AgentMemoryStore(this.database);
    this.sessionStore = new SessionStore(this.database);
    this.taskStateStore = new TaskStateStore(this.database);
    this.workerStateStore = new WorkerStateStore(this.database, this.agentActorStore);
    this.handoffStore = new HandoffStore(this.database);
    this.blackboardStore = new BlackboardStore(this.database);
    this.approvalStore = new ApprovalStore(this.database);
    this.auditStore = new AuditStore(this.database);
    this.usageStore = new UsageStore(this.database);
    this.runAttemptStore = new RunAttemptStore(this.database);
    this.workspaceLeaseStore = new WorkspaceLeaseStore(this.database);
    this.symphonyClaimStore = new SymphonyClaimStore(this.database);
    this.sessionContextStore = new SessionContextStore(this.database);
    this.toolContentReplacementStore = new ToolContentReplacementStore(this.database);
    this.taskGraphStore = new TaskGraphStore(this.database, this.taskStateStore);
    this.artifactStore = new ArtifactStore(this.database);
    this.registry = new AgentRegistry(this.events, this.agentActorStore);
    this.registerCoreActors(this.agentActorStore, this.registry);
    this.router = new EnvelopeRouter(this.registry, this.traceStore, this.events, this.blackboardStore, this.artifactStore, this.taskStateStore, this.envelopeDeliveryStore, this.agentActorStore, this.handoffStore);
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
      this.sessionStore,
      this.blackboardStore,
      this.artifactStore,
      this.taskStateStore,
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

  createCheckpoint(name: string, reason?: string): Promise<CheckpointSummary> {
    return createCheckpointImpl(this as unknown as RuntimeHost, name, reason);
  }

  listCheckpoints(limit = 20): Promise<CheckpointSummary[]> {
    return listCheckpointsImpl(this as unknown as RuntimeHost, limit);
  }

  revertCheckpoint(checkpointId?: string): Promise<CheckpointSummary | undefined> {
    return revertCheckpointImpl(this as unknown as RuntimeHost, checkpointId);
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

  renderResumePreflight(input: Parameters<typeof renderResumePreflightImpl>[1]): string {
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

  sendUserMessage(content: string, options: Parameters<typeof sendUserMessageImpl>[2] = {}): Promise<ActiveLiveControlResult> {
    return sendUserMessageImpl(this as unknown as RuntimeHost, content, options);
  }

  requestInterrupt(content = "User requested an interrupt. Reassess the current work before continuing.", options: Parameters<typeof requestInterruptImpl>[2] = {}): ActiveLiveControlResult {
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

  private recordSourceUserMessage(content: string, input: Parameters<typeof recordSourceUserMessageImpl>[2]): Promise<SwarmEnvelope<Record<string, unknown>> | undefined> {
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
    return listRecentSessionsForWorkspaceImpl(this as unknown as RuntimeHost, limit, workspace);
  }

  listRecentAttemptsForWorkspace(limit = 20, workspace = this.workspace): ReturnType<RunAttemptStore["listRecent"]> {
    return listRecentAttemptsForWorkspaceImpl(this as unknown as RuntimeHost, limit, workspace);
  }

  listRecentLeasesForWorkspace(limit = 20, workspace = this.workspace): ReturnType<WorkspaceLeaseStore["listRecent"]> {
    return listRecentLeasesForWorkspaceImpl(this as unknown as RuntimeHost, limit, workspace);
  }

  listRecentBlackboardForWorkspace(limit = 20, workspace = this.workspace): BlackboardEntry[] {
    return listRecentBlackboardForWorkspaceImpl(this as unknown as RuntimeHost, limit, workspace);
  }

  listRecentApprovalsForWorkspace(limit = 20, workspace = this.workspace): ApprovalRecord[] {
    return listRecentApprovalsForWorkspaceImpl(this as unknown as RuntimeHost, limit, workspace);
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
    return listRecentWorkersForWorkspaceImpl(this as unknown as RuntimeHost, limit, workspace);
  }

  listRecentHandoffsForWorkspace(limit = 20, workspace = this.workspace): HandoffSessionRecord[] {
    return listRecentHandoffsForWorkspaceImpl(this as unknown as RuntimeHost, limit, workspace);
  }

  getWorkspaceContractSnapshot(limit = 20, workspace = this.workspace): WorkContractSnapshot {
    return getWorkspaceContractSnapshotImpl(this as unknown as RuntimeHost, limit, workspace);
  }

  listWorkerContracts(parentSessionId?: string, limit = 20): WorkContractWorker[] {
    return listWorkerContractsImpl(this as unknown as RuntimeHost, parentSessionId, limit);
  }

  getWorkerContract(workerId: string): WorkContractWorker | undefined {
    return getWorkerContractImpl(this as unknown as RuntimeHost, workerId);
  }

  listHandoffContracts(parentSessionId?: string, limit = 20): WorkContractHandoff[] {
    return listHandoffContractsImpl(this as unknown as RuntimeHost, parentSessionId, limit);
  }

  getHandoffContract(handoffId: string): WorkContractHandoff | undefined {
    return getHandoffContractImpl(this as unknown as RuntimeHost, handoffId);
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
    return listBlackboardEntriesImpl(this as unknown as RuntimeHost, sessionId, query);
  }

  listWorkspaceChanges(sessionId?: string): BlackboardEntry[] {
    return listWorkspaceChangesImpl(this as unknown as RuntimeHost, sessionId);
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

  private dispatchWorkerOwnershipAssignment(input: Parameters<typeof dispatchWorkerOwnershipAssignmentImpl>[1]): Promise<WorkerOwnershipProtocol> {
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
    return workspaceForSessionImpl(this as unknown as RuntimeHost, sessionId);
  }

  private compactWorkerResultForParent(input: Parameters<typeof compactWorkerResultForParentImpl>[1]): Promise<{ summary: string; content: string; outputRef: string }> {
    return compactWorkerResultForParentImpl(this as unknown as RuntimeHost, input);
  }

  private workspaceForRecordSession(sessionId: string | undefined, persistedWorkspace?: string): string {
    return workspaceForRecordSessionImpl(this as unknown as RuntimeHost, sessionId, persistedWorkspace);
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

  private recordAgentMemoryFromWorkerResult(input: Parameters<typeof recordAgentMemoryFromWorkerResultImpl>[1]): void {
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

  private writeBlackboardEvidence(sessionId: string, input: Parameters<typeof writeBlackboardEvidenceImpl>[2]): BlackboardEntry {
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
