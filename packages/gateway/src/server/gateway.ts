import type { GatewayHost } from "./routes/types.js";
import { handleCheckpointsImpl, handleWorkBoardImpl, handleLspImpl, handleCapabilitiesImpl, handleSkillsImpl, handlePluginsImpl, handleMcpImpl } from "./routes/capabilities-routes.js";
import { handleSymphonyImpl, handleSymphonyOperatorActionImpl, requireSymphonyActionTargetImpl, handleSymphonyDaemonImpl, getSymphonySchedulerImpl, requireSymphonyDaemonRecordImpl } from "./routes/symphony-routes.js";
import { handleLiveImpl, handleSessionsImpl, startRuntimeRunImpl, startPlannedExecutionImpl, assertNoActiveRunImpl, waitForNextSessionImpl } from "./routes/sessions-live-routes.js";
import { handleApprovalsImpl, handleWorkersImpl, handleHandoffsImpl, waitForApprovalImpl, pendingApprovalRequestsImpl, approvalQueueViewImpl, listApprovalsForSessionsImpl, sessionScopeIdsImpl, eventMatchesSessionImpl, approvalDetailImpl, applyApprovalDecisionImpl } from "./routes/approvals-workers-routes.js";
import { recordAndBroadcastImpl, openEventStreamImpl, parseLastEventIdImpl, computeReplayStateImpl } from "./routes/sse-hub.js";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { URL } from "node:url";
import { createGatewayPlatformContext, handleBrokerRoutes, type GatewayPlatformContext } from "./routes/broker-routes.js";
import { handleKnowledgeRoutes } from "./routes/knowledge-routes.js";
import { handleChannelRoutes, handleHarnessFailoverRoutes } from "./routes/channels-routes.js";
import { serveDashboardUi } from "./routes/dashboard-ui.js";
import { createEnvelope } from "@swarm/protocol";
import type { SwarmEnvelope, WorkItem } from "@swarm/protocol";
import { SwarmRuntime } from "@swarm/runtime";
import type { RuntimeEvent } from "@swarm/runtime";
import type { PlannedSession, ToolApprovalHandler } from "@swarm/runtime";
import type { RunMode } from "@swarm/runtime";
import type { ToolApprovalRequest } from "@swarm/protocol";
import type { ApprovalRecord } from "@swarm/storage";
import type { SessionRow } from "@swarm/storage";
import type { SymphonyScheduler } from "@swarm/symphony";
import { SymphonyDaemonManager } from "@swarm/symphony";
import { handleSwarmMcpEndpoint } from "./mcp-endpoint.js";
import { authorizeGatewayRequest, envFlag, gatewayCorsDecision, parseGatewayAllowedOrigins, validateGatewayBindHost } from "./gateway-auth.js";
import { HttpError, optionalHeader, readJsonBody, sendJson, setCommonHeaders } from "./gateway-http.js";
import { type ApprovalQueueView, DEFAULT_HOST, DEFAULT_PORT, GATEWAY_ACTOR_ID, GATEWAY_LEGACY_ACTOR_ID, type GatewayControlEnvelopeInput, type GatewayEventBufferEntry, type GatewayOptions, type GatewayReplayMissedEventsHint, type GatewayRun, type GatewaySymphonyActionCacheEntry, type PendingApproval, PUBLIC_API_SURFACE, type SseClient } from "./routes/types.js";
import { gatewayAuthActor, gatewayIndex, optionalString, requireRun, stripUndefinedRecord } from "./routes/http-helpers.js";

export type { GatewayOptions } from "./routes/types.js";

export class SwarmGatewayServer {
  readonly runtime: SwarmRuntime;
  readonly platform: GatewayPlatformContext;
  private readonly server: Server;
  private readonly runs = new Map<string, GatewayRun>();
  private readonly pendingApprovals = new Map<string, PendingApproval>();
  private readonly clients = new Map<string, SseClient>();
  private readonly symphonySchedulers = new Map<string, SymphonyScheduler>();
  private readonly symphonyDaemons: SymphonyDaemonManager;
  private readonly eventBuffer: GatewayEventBufferEntry[] = [];
  private readonly symphonyActionCache = new Map<string, GatewaySymphonyActionCacheEntry>();
  private nextEventId = 1;
  private listening = false;

  constructor(private readonly options: GatewayOptions = {}) {
    const approvalHandler: ToolApprovalHandler = (request) => this.waitForApproval(request);
    this.runtime = new SwarmRuntime({
      workspace: options.workspace,
      databasePath: options.databasePath,
      approvalHandler
    });
    this.registerGatewayActors(options);
    this.platform = createGatewayPlatformContext({
      stateRoot: options.platformStateDir ?? (options.databasePath ? join(dirname(options.databasePath), "platform") : undefined)
    });
    this.symphonyDaemons = new SymphonyDaemonManager(this.runtime);
    this.server = createServer((request, response) => {
      void this.handle(request, response);
    });
    this.runtime.events.onEvent((event) => this.recordAndBroadcast(event));
  }

  async start(): Promise<{ host: string; port: number; url: string }> {
    if (this.listening) {
      const address = this.server.address();
      const port = typeof address === "object" && address ? address.port : this.port;
      return { host: this.host, port, url: `http://${this.host}:${port}` };
    }
    const bindDecision = validateGatewayBindHost(this.host, this.securityOptions);
    if (!bindDecision.ok) {
      throw new HttpError(bindDecision.status, bindDecision.message);
    }
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        this.server.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        this.server.off("error", onError);
        resolve();
      };
      this.server.once("error", onError);
      this.server.once("listening", onListening);
      this.server.listen(this.port, this.host);
    });
    this.listening = true;
    const address = this.server.address();
    const port = typeof address === "object" && address ? address.port : this.port;
    return { host: this.host, port, url: `http://${this.host}:${port}` };
  }

  async stop(): Promise<void> {
    await this.symphonyDaemons.stopAll("gateway_shutdown", true);
    for (const client of this.clients.values()) {
      client.response.end();
    }
    this.clients.clear();
    this.platform.dispose();
    this.runtime.dispose();
    if (!this.listening) {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      this.server.close((error) => error ? reject(error) : resolve());
    });
    this.listening = false;
  }

  private get host(): string {
    return this.options.host ?? process.env.SWARM_GATEWAY_HOST ?? DEFAULT_HOST;
  }

  private get port(): number {
    const raw = this.options.port ?? Number(process.env.SWARM_GATEWAY_PORT ?? DEFAULT_PORT);
    return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_PORT;
  }

  private get securityOptions(): {
    authToken?: string;
    allowRemote?: boolean;
    allowedOrigins?: string[];
  } {
    return {
      authToken: this.options.authToken ?? process.env.SWARM_GATEWAY_TOKEN,
      allowRemote: this.options.allowRemote ?? envFlag(process.env.SWARM_GATEWAY_ALLOW_REMOTE),
      allowedOrigins: this.options.allowedOrigins ?? parseGatewayAllowedOrigins(process.env.SWARM_GATEWAY_ALLOWED_ORIGINS)
    };
  }

  private registerGatewayActors(options: GatewayOptions): void {
    const card = {
      agent_id: GATEWAY_ACTOR_ID,
      name: "Swarm Gateway",
      role: "http_gateway",
      capabilities: ["gateway.http", "gateway.control", "events.stream", "symphony.control"],
      status: "idle" as const,
      load: { running_tasks: 0, max_tasks: 1 },
      reliability: { success_rate: 1, avg_latency_ms: 0 },
      metadata: {
        kind: "gateway",
        host: options.host,
        port: options.port,
        legacy_actor_id: GATEWAY_LEGACY_ACTOR_ID
      }
    };
    this.runtime.registry.register(card);
    this.runtime.agentActorStore.registerSystemActor({
      actor_id: GATEWAY_LEGACY_ACTOR_ID,
      kind: "gateway",
      name: "Swarm Gateway Legacy Alias",
      role: "http_gateway",
      capabilities: ["gateway.http", "events.stream", "symphony.control"],
      metadata: {
        host: options.host,
        port: options.port,
        alias_for: GATEWAY_ACTOR_ID
      }
    });
  }

  private emitGatewayControlEnvelope(input: GatewayControlEnvelopeInput): SwarmEnvelope<Record<string, unknown>> {
    const body = input.body ?? {};
    const httpRequestId = input.requestId ??
      optionalString(body.request_id ?? body.requestId) ??
      optionalHeader(input.request?.headers["x-swarm-request-id"]) ??
      optionalHeader(input.request?.headers["x-request-id"]);
    const correlationId = input.correlationId ??
      optionalString(body.correlation_id ?? body.correlationId) ??
      optionalHeader(input.request?.headers["x-correlation-id"]) ??
      httpRequestId ??
      `gateway_${input.action}_${randomUUID()}`;
    const replyTo = input.replyTo ??
      optionalString(body.reply_to ?? body.replyTo) ??
      optionalHeader(input.request?.headers["x-swarm-reply-to"]);
    const idempotencyKey = input.idempotencyKey ??
      optionalString(body.idempotency_key ?? body.idempotencyKey);
    const session = this.runtime.sessionStore.get(input.sessionId);
    const payload = stripUndefinedRecord({
      schema_version: "swarm.gateway.control_envelope.v1",
      route: input.route,
      action: input.action,
      status: input.status ?? "requested",
      http_method: input.request?.method,
      http_path: input.request?.url,
      http_request_id: httpRequestId,
      request_id: httpRequestId,
      correlation_id: correlationId,
      actor_id: GATEWAY_ACTOR_ID,
      ...input.payload
    });
    const envelope = createEnvelope<Record<string, unknown>>({
      swarm_id: input.swarmId ?? session?.swarm_id ?? `swarm_${input.sessionId}`,
      session_id: input.sessionId,
      task_id: input.taskId,
      from: { agent_id: GATEWAY_ACTOR_ID, role: "http_gateway" },
      to: input.to ?? { agent_id: "main_swarm", role: "coordinator" },
      type: input.type,
      intent: input.intent,
      payload,
      correlation_id: correlationId,
      reply_to: replyTo,
      idempotency_key: idempotencyKey,
      auth: {
        actor: gatewayAuthActor(input.request),
        scopes: ["gateway.http", `gateway.${input.action}`]
      },
      trace: {
        trace_id: correlationId,
        span_id: `span_gateway_${randomUUID()}`
      }
    });
    this.runtime.router.receive(envelope);
    this.runtime.agentActorStore.heartbeat(GATEWAY_ACTOR_ID, {
      status: "idle",
      current_task_id: input.taskId ?? null,
      current_worker_id: typeof input.payload?.worker_id === "string" ? input.payload.worker_id : null,
      current_session_id: input.sessionId,
      metadata: {
        last_action: input.action,
        last_route: input.route,
        last_envelope_id: envelope.id,
        last_correlation_id: correlationId
      }
    });
    return envelope;
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    setCommonHeaders(response, request.headers.origin, this.securityOptions);
    const corsDecision = gatewayCorsDecision(optionalHeader(request.headers.origin), this.securityOptions);
    if (!corsDecision.ok) {
      sendJson(response, corsDecision.status, { error: { message: corsDecision.message, status: corsDecision.status } });
      return;
    }
    if (request.method === "OPTIONS") {
      response.writeHead(204);
      response.end();
      return;
    }
    const authDecision = authorizeGatewayRequest({
      method: request.method,
      headers: request.headers,
      remoteAddress: request.socket.remoteAddress
    }, this.securityOptions);
    if (!authDecision.ok) {
      sendJson(response, authDecision.status, { error: { message: authDecision.message, status: authDecision.status } });
      return;
    }

    try {
      const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "127.0.0.1"}`);
      const segments = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);

      if (request.method === "GET" && url.pathname === "/") {
        sendJson(response, 200, gatewayIndex());
        return;
      }

      if (request.method === "GET" && (url.pathname === "/dashboard" || url.pathname === "/ui")) {
        serveDashboardUi(response);
        return;
      }

      if (request.method === "GET" && url.pathname === "/health") {
        sendJson(response, 200, { ok: true, service: "swarm-gateway", routes: PUBLIC_API_SURFACE });
        return;
      }

      if (url.pathname === "/mcp") {
        const body = request.method === "POST" ? await readJsonBody(request) : {};
        await handleSwarmMcpEndpoint({
          runtime: this.runtime,
          request,
          response,
          body,
          startRun: (objective, mode) => this.startRuntimeRun(objective, mode),
          interrupt: (sessionId, content, requestId) => this.runtime.requestInterrupt(content, { sessionId, requestId }),
          approvalDecision: (approvalId, approved) => this.applyApprovalDecision(approvalId, approved),
          listApprovals: (sessionId, limit) => this.approvalQueueView(sessionId, limit)
        });
        return;
      }

      if (request.method === "GET" && segments[0] === "v1" && segments[1] === "events") {
        this.openEventStream(request, response, undefined, "runtime");
        return;
      }

      if (request.method === "GET" && segments[0] === "v1" && segments[1] === "work-events") {
        this.openEventStream(request, response, undefined, "work");
        return;
      }

      if (segments[0] !== "v1") {
        throw new HttpError(404, "Unknown route.");
      }

      await this.handleV1(request, response, url, segments.slice(1));
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      const message = error instanceof Error ? error.message : String(error);
      sendJson(response, status, { error: { message, status } });
    }
  }

  private async handleV1(request: IncomingMessage, response: ServerResponse, url: URL, segments: string[]): Promise<void> {
    const [resource, id, child, childId] = segments;

    if (resource === "runs") {
      if (request.method === "GET" && !id) {
        sendJson(response, 200, { runs: [...this.runs.values()].sort((a, b) => b.updated_at.localeCompare(a.updated_at)) });
        return;
      }
      if (request.method === "GET" && id) {
        sendJson(response, 200, requireRun(this.runs, id));
        return;
      }
    }

    if (resource === "sessions") {
      await this.handleSessions(request, response, url, id, child, childId);
      return;
    }

    if (resource === "work-board" || resource === "work_board") {
      this.handleWorkBoard(request, response, url, id);
      return;
    }

    if (resource === "checkpoints") {
      await this.handleCheckpoints(request, response, url, id, child);
      return;
    }

    if (resource === "live") {
      await this.handleLive(request, response, id);
      return;
    }

    if (resource === "approvals") {
      await this.handleApprovals(request, response, url, id, child);
      return;
    }

    if (resource === "workers") {
      await this.handleWorkers(request, response, url, id, child);
      return;
    }

    if (resource === "handoffs") {
      await this.handleHandoffs(request, response, url, id, child);
      return;
    }

    if (resource === "capabilities") {
      await this.handleCapabilities(request, response, url, id, child);
      return;
    }

    if (resource === "skills") {
      await this.handleSkills(request, response, id, child);
      return;
    }

    if (resource === "plugins") {
      await this.handlePlugins(request, response, id, child);
      return;
    }

    if (resource === "mcp") {
      await this.handleMcp(request, response, id, child, childId, segments[4]);
      return;
    }

    if (resource === "lsp") {
      await this.handleLsp(request, response, url, id);
      return;
    }

    if (resource === "symphony") {
      await this.handleSymphony(request, response, url, id, child);
      return;
    }

    if (resource === "broker") {
      await handleBrokerRoutes(this.platform, request, response, url, id, child, childId);
      return;
    }

    if (resource === "knowledge") {
      await handleKnowledgeRoutes(this.platform, request, response, url, id);
      return;
    }

    if (resource === "channels") {
      await handleChannelRoutes(this.platform, request, response, url, id, child);
      return;
    }

    if (resource === "harnesses") {
      await handleHarnessFailoverRoutes(this.platform, request, response, id);
      return;
    }

    throw new HttpError(404, "Unknown v1 route.");
  }

  private handleCheckpoints(request: IncomingMessage, response: ServerResponse, url: URL, checkpointId?: string, action?: string): Promise<void> {
    return handleCheckpointsImpl(this as unknown as GatewayHost, request, response, url, checkpointId, action);
  }

  private handleWorkBoard(request: IncomingMessage, response: ServerResponse, url: URL, sessionId?: string): void {
    return handleWorkBoardImpl(this as unknown as GatewayHost, request, response, url, sessionId);
  }

  private handleLsp(request: IncomingMessage, response: ServerResponse, url: URL, action?: string): Promise<void> {
    return handleLspImpl(this as unknown as GatewayHost, request, response, url, action);
  }

  private handleSymphony(request: IncomingMessage, response: ServerResponse, url: URL, action?: string, child?: string): Promise<void> {
    return handleSymphonyImpl(this as unknown as GatewayHost, request, response, url, action, child);
  }

  private handleSymphonyOperatorAction(request: IncomingMessage, response: ServerResponse): Promise<void> {
    return handleSymphonyOperatorActionImpl(this as unknown as GatewayHost, request, response);
  }

  private requireSymphonyActionTarget(body: Record<string, unknown>): {
    row: SessionRow;
    workItem?: WorkItem;
  } {
    return requireSymphonyActionTargetImpl(this as unknown as GatewayHost, body);
  }

  private handleCapabilities(request: IncomingMessage, response: ServerResponse, url: URL, capabilityId?: string, action?: string): Promise<void> {
    return handleCapabilitiesImpl(this as unknown as GatewayHost, request, response, url, capabilityId, action);
  }

  private handleSkills(request: IncomingMessage, response: ServerResponse, skillName?: string, action?: string): Promise<void> {
    return handleSkillsImpl(this as unknown as GatewayHost, request, response, skillName, action);
  }

  private handlePlugins(request: IncomingMessage, response: ServerResponse, pluginId?: string, action?: string): Promise<void> {
    return handlePluginsImpl(this as unknown as GatewayHost, request, response, pluginId, action);
  }

  private handleMcp(request: IncomingMessage, response: ServerResponse, resource?: string, serverId?: string, action?: string, subAction?: string): Promise<void> {
    return handleMcpImpl(this as unknown as GatewayHost, request, response, resource, serverId, action, subAction);
  }

  private handleSymphonyDaemon(request: IncomingMessage, response: ServerResponse, url: URL, action?: string): Promise<void> {
    return handleSymphonyDaemonImpl(this as unknown as GatewayHost, request, response, url, action);
  }

  private getSymphonyScheduler(input: {
    workflowPath?: string;
    createWorkspace?: boolean;
    execute?: boolean;
    maxRunnerTurns?: number;
    maxRunnerToolCalls?: number;
  }): Promise<SymphonyScheduler> {
    return getSymphonySchedulerImpl(this as unknown as GatewayHost, input);
  }

  private requireSymphonyDaemonRecord(daemonId: string): unknown {
    return requireSymphonyDaemonRecordImpl(this as unknown as GatewayHost, daemonId);
  }

  private handleLive(request: IncomingMessage, response: ServerResponse, child?: string): Promise<void> {
    return handleLiveImpl(this as unknown as GatewayHost, request, response, child);
  }

  private handleSessions(request: IncomingMessage, response: ServerResponse, url: URL, sessionId?: string, child?: string, childId?: string): Promise<void> {
    return handleSessionsImpl(this as unknown as GatewayHost, request, response, url, sessionId, child, childId);
  }

  private handleApprovals(request: IncomingMessage, response: ServerResponse, url: URL, approvalId?: string, child?: string): Promise<void> {
    return handleApprovalsImpl(this as unknown as GatewayHost, request, response, url, approvalId, child);
  }

  private handleWorkers(request: IncomingMessage, response: ServerResponse, url: URL, workerId?: string, child?: string): Promise<void> {
    return handleWorkersImpl(this as unknown as GatewayHost, request, response, url, workerId, child);
  }

  private handleHandoffs(request: IncomingMessage, response: ServerResponse, url: URL, handoffId?: string, child?: string): Promise<void> {
    return handleHandoffsImpl(this as unknown as GatewayHost, request, response, url, handoffId, child);
  }

  private startRuntimeRun(objective: string, mode: RunMode): Promise<GatewayRun> {
    return startRuntimeRunImpl(this as unknown as GatewayHost, objective, mode);
  }

  private startPlannedExecution(planned: PlannedSession): GatewayRun {
    return startPlannedExecutionImpl(this as unknown as GatewayHost, planned);
  }

  private assertNoActiveRun(): void {
    return assertNoActiveRunImpl(this as unknown as GatewayHost);
  }

  private waitForApproval(request: ToolApprovalRequest): Promise<boolean> {
    return waitForApprovalImpl(this as unknown as GatewayHost, request);
  }

  private pendingApprovalRequests(sessionId?: string, limit = 100): ToolApprovalRequest[] {
    return pendingApprovalRequestsImpl(this as unknown as GatewayHost, sessionId, limit);
  }

  private approvalQueueView(sessionId?: string, limit = 100): ApprovalQueueView {
    return approvalQueueViewImpl(this as unknown as GatewayHost, sessionId, limit);
  }

  private listApprovalsForSessions(sessionIds: Set<string>, limit: number): ApprovalRecord[] {
    return listApprovalsForSessionsImpl(this as unknown as GatewayHost, sessionIds, limit);
  }

  private sessionScopeIds(sessionId?: string): Set<string> {
    return sessionScopeIdsImpl(this as unknown as GatewayHost, sessionId);
  }

  private eventMatchesSession(event: RuntimeEvent, sessionId?: string): boolean {
    return eventMatchesSessionImpl(this as unknown as GatewayHost, event, sessionId);
  }

  private approvalDetail(approvalId: string): {
    approval: ApprovalRecord;
    actionable: boolean;
    pending_request?: ToolApprovalRequest;
    gateway_pending_created_at?: string;
  } {
    return approvalDetailImpl(this as unknown as GatewayHost, approvalId);
  }

  private applyApprovalDecision(approvalId: string, approved: boolean): {
    approval_id: string;
    status: "approved" | "denied";
    session_id?: string;
    request: ToolApprovalRequest;
  } {
    return applyApprovalDecisionImpl(this as unknown as GatewayHost, approvalId, approved);
  }

  private waitForNextSession(objective: string): Promise<Extract<RuntimeEvent, { type: "session" }>> {
    return waitForNextSessionImpl(this as unknown as GatewayHost, objective);
  }

  private recordAndBroadcast(event: RuntimeEvent): void {
    return recordAndBroadcastImpl(this as unknown as GatewayHost, event);
  }

  private openEventStream(request: IncomingMessage, response: ServerResponse, sessionId?: string, protocol: "runtime" | "work" = "runtime"): void {
    return openEventStreamImpl(this as unknown as GatewayHost, request, response, sessionId, protocol);
  }

  private parseLastEventId(value: string | undefined): number | undefined {
    return parseLastEventIdImpl(this as unknown as GatewayHost, value);
  }

  private computeReplayState(requestedLastEventId?: number): {
    lastEventId?: number;
    replayWindow: number;
    missedEventsHint?: GatewayReplayMissedEventsHint;
    replayedEvents: GatewayEventBufferEntry[];
  } {
    return computeReplayStateImpl(this as unknown as GatewayHost, requestedLastEventId);
  }
}
