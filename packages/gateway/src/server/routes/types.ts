import type { Server } from "node:http";
import type { URL } from "node:url";
import type { WorkItem } from "@swarm/protocol";
import type { SwarmRuntime } from "@swarm/runtime";
import type { PlannedSession } from "@swarm/runtime";
import type { SessionRow } from "@swarm/storage";
import type { SymphonyScheduler } from "@swarm/symphony";
import type { SymphonyDaemonManager } from "@swarm/symphony";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { SwarmEnvelope, SwarmMessageType } from "@swarm/protocol";
import type { RuntimeEvent } from "@swarm/runtime";
import type { WorkProtocolRecord } from "@swarm/runtime";
import type { ExecutionResult } from "@swarm/runtime";
import type { RunMode } from "@swarm/runtime";
import type { ToolApprovalRequest } from "@swarm/protocol";
import type { ApprovalRecord } from "@swarm/storage";
import type { SymphonyActionFact } from "@swarm/protocol";

export type GatewayOptions = {
  host?: string;
  port?: number;
  workspace?: string;
  databasePath?: string;
  platformStateDir?: string;
  authToken?: string;
  allowRemote?: boolean;
  allowedOrigins?: string[];
};

export type GatewayRunStatus = "starting" | "running" | "completed" | "failed";

export type GatewayRun = {
  schema_version: typeof GATEWAY_RESPONSE_SCHEMA_VERSION;
  run_id: string;
  session_id?: string;
  objective: string;
  mode: RunMode;
  status: GatewayRunStatus;
  error?: string;
  result?: ExecutionResult;
  created_at: string;
  updated_at: string;
};

export type PendingApproval = {
  request: ToolApprovalRequest;
  resolve: (approved: boolean) => void;
  created_at: string;
};

export type ApprovalQueueView = {
  session_id?: string;
  session_ids?: string[];
  pending_requests: ToolApprovalRequest[];
  actionable_approval_ids: string[];
  approvals: ApprovalRecord[];
  summary: {
    actionable_pending: number;
    persisted_pending: number;
    approved: number;
    denied: number;
  };
};

export type SseClient = {
  id: string;
  sessionId?: string;
  protocol: "runtime" | "work";
  lastEventId?: number;
  replayWindow: number;
  missedEventsHint?: GatewayReplayMissedEventsHint;
  response: ServerResponse;
};

export type GatewayEventBufferEntry = {
  id: number;
  at: string;
  event: RuntimeEvent;
  work: WorkProtocolRecord;
};

export type SymphonyOperatorAction = "pause" | "resume" | "cancel" | "retry";

export type GatewaySymphonyActionResult = {
  schema_version: typeof GATEWAY_RESPONSE_SCHEMA_VERSION;
  action_id: string;
  correlation_id: string;
  gateway_envelope_id?: string;
  action: SymphonyOperatorAction;
  status: "not_supported" | "already_terminal" | "cancelled";
  session_id: string;
  previous_status?: string;
  next_status?: string;
  work_item_key?: string;
  live_stop_requested?: boolean;
  action_fact: SymphonyActionFact;
  attempt: unknown;
  error?: {
    status: number;
    code: string;
    message: string;
  };
  recovery?: string;
  session?: Record<string, unknown>;
};

export type GatewaySymphonyActionCacheEntry = {
  response: GatewaySymphonyActionResult;
  status: number;
};

export type GatewayReplayMissedEventsHint = {
  requested_last_event_id?: number;
  oldest_replayable_event_id?: number;
  replay_window: number;
  missed: boolean;
};

export type GatewayControlEnvelopeInput = {
  request?: IncomingMessage;
  body?: Record<string, unknown>;
  sessionId: string;
  swarmId?: string;
  taskId?: string;
  type: SwarmMessageType;
  intent: string;
  route: string;
  action: string;
  status?: string;
  payload?: Record<string, unknown>;
  to?: SwarmEnvelope["to"];
  requestId?: string;
  correlationId?: string;
  replyTo?: string;
  idempotencyKey?: string;
};

export const DEFAULT_HOST = "127.0.0.1";

export const DEFAULT_PORT = 38171;

export const EVENT_BUFFER_LIMIT = 500;

export const GATEWAY_ACTOR_ID = "gateway.local";

export const GATEWAY_LEGACY_ACTOR_ID = "gateway";

export const GATEWAY_CONTROL_RESPONSE_SCHEMA_VERSION = "swarm.gateway.control.v1";

export const GATEWAY_RESPONSE_SCHEMA_VERSION = "swarm.gateway.response.v1";

export const GATEWAY_STREAM_SCHEMA_VERSION = "swarm.gateway.stream.v1";

export const PUBLIC_API_SURFACE = [
  "/",
  "/health",
  "/mcp",
  "/v1/live",
  "/v1/live/messages",
  "/v1/live/interrupt",
  "/v1/sessions",
  "/v1/runs",
  "/v1/checkpoints",
  "/v1/checkpoints/:id/revert",
  "/v1/work-board",
  "/v1/events",
  "/v1/work-events",
  "/v1/sessions/:id/events",
  "/v1/sessions/:id/work-events",
  "/v1/approvals",
  "/v1/approvals/:id/decision",
  "/v1/workers",
  "/v1/workers/:id",
  "/v1/workers/:id/stop",
  "/v1/workers/:id/continue",
  "/v1/handoffs",
  "/v1/handoffs/:id",
  "/v1/handoffs/:id/take-back",
  "/v1/capabilities",
  "/v1/capabilities/:id",
  "/v1/capabilities/:id/invoke",
  "/v1/capabilities/:id/enable",
  "/v1/capabilities/:id/disable",
  "/v1/capabilities/:id/show",
  "/v1/capabilities/:id/hide",
  "/v1/capabilities/refresh",
  "/v1/skills",
  "/v1/skills/:name/activate",
  "/v1/plugins",
  "/v1/plugins/:id",
  "/v1/plugins/:id/enable",
  "/v1/plugins/:id/disable",
  "/v1/mcp/servers",
  "/v1/mcp/servers/:id/refresh",
  "/v1/mcp/servers/:id/resources",
  "/v1/mcp/servers/:id/resources/read",
  "/v1/mcp/servers/:id/prompts",
  "/v1/mcp/servers/:id/prompts/get",
  "/v1/lsp/status",
  "/v1/symphony/preview",
  "/v1/symphony/tick",
  "/v1/symphony/status",
  "/v1/symphony/actions",
  "/v1/symphony/cleanup",
  "/v1/symphony/daemon",
  "/v1/symphony/daemon/start",
  "/v1/symphony/daemon/stop",
  "/dashboard",
  "/v1/broker/spaces",
  "/v1/broker/credentials",
  "/v1/broker/capabilities",
  "/v1/broker/approvals",
  "/v1/broker/taint",
  "/v1/broker/egress/check",
  "/v1/knowledge/search",
  "/v1/knowledge/pages",
  "/v1/knowledge/page",
  "/v1/knowledge/reindex",
  "/v1/knowledge/distill",
  "/v1/channels",
  "/v1/channels/feishu/card-action",
  "/v1/channels/webchat/messages",
  "/v1/harnesses/failover"
] as const;

export interface GatewayHost {
  readonly runtime: SwarmRuntime;
  readonly server: Server;
  readonly runs: Map<string, GatewayRun>;
  readonly pendingApprovals: Map<string, PendingApproval>;
  readonly clients: Map<string, SseClient>;
  readonly symphonySchedulers: Map<string, SymphonyScheduler>;
  readonly symphonyDaemons: SymphonyDaemonManager;
  readonly eventBuffer: GatewayEventBufferEntry[];
  readonly symphonyActionCache: Map<string, GatewaySymphonyActionCacheEntry>;
  nextEventId: number;
  listening: boolean;
  readonly options?: GatewayOptions;
  start(): Promise<{ host: string; port: number; url: string }>;
  stop(): Promise<void>;
  registerGatewayActors(options: GatewayOptions): void;
  emitGatewayControlEnvelope(input: GatewayControlEnvelopeInput): SwarmEnvelope<Record<string, unknown>>;
  handle(request: IncomingMessage, response: ServerResponse): Promise<void>;
  handleV1(request: IncomingMessage, response: ServerResponse, url: URL, segments: string[]): Promise<void>;
  handleCheckpoints(request: IncomingMessage, response: ServerResponse, url: URL, checkpointId?: string, action?: string): Promise<void>;
  handleWorkBoard(request: IncomingMessage, response: ServerResponse, url: URL, sessionId?: string): void;
  handleLsp(request: IncomingMessage, response: ServerResponse, url: URL, action?: string): Promise<void>;
  handleSymphony(request: IncomingMessage, response: ServerResponse, url: URL, action?: string, child?: string): Promise<void>;
  handleSymphonyOperatorAction(request: IncomingMessage, response: ServerResponse): Promise<void>;
  requireSymphonyActionTarget(body: Record<string, unknown>): {
    row: SessionRow;
    workItem?: WorkItem;
  };
  handleCapabilities(request: IncomingMessage, response: ServerResponse, url: URL, capabilityId?: string, action?: string): Promise<void>;
  handleSkills(request: IncomingMessage, response: ServerResponse, skillName?: string, action?: string): Promise<void>;
  handlePlugins(request: IncomingMessage, response: ServerResponse, pluginId?: string, action?: string): Promise<void>;
  handleMcp(request: IncomingMessage, response: ServerResponse, resource?: string, serverId?: string, action?: string, subAction?: string): Promise<void>;
  handleSymphonyDaemon(request: IncomingMessage, response: ServerResponse, url: URL, action?: string): Promise<void>;
  getSymphonyScheduler(input: {
    workflowPath?: string;
    createWorkspace?: boolean;
    execute?: boolean;
    maxRunnerTurns?: number;
    maxRunnerToolCalls?: number;
  }): Promise<SymphonyScheduler>;
  requireSymphonyDaemonRecord(daemonId: string): unknown;
  handleLive(request: IncomingMessage, response: ServerResponse, child?: string): Promise<void>;
  handleSessions(request: IncomingMessage, response: ServerResponse, url: URL, sessionId?: string, child?: string, childId?: string): Promise<void>;
  handleApprovals(request: IncomingMessage, response: ServerResponse, url: URL, approvalId?: string, child?: string): Promise<void>;
  handleWorkers(request: IncomingMessage, response: ServerResponse, url: URL, workerId?: string, child?: string): Promise<void>;
  handleHandoffs(request: IncomingMessage, response: ServerResponse, url: URL, handoffId?: string, child?: string): Promise<void>;
  startRuntimeRun(objective: string, mode: RunMode): Promise<GatewayRun>;
  startPlannedExecution(planned: PlannedSession): GatewayRun;
  assertNoActiveRun(): void;
  waitForApproval(request: ToolApprovalRequest): Promise<boolean>;
  pendingApprovalRequests(sessionId?: string, limit?: number): ToolApprovalRequest[];
  approvalQueueView(sessionId?: string, limit?: number): ApprovalQueueView;
  listApprovalsForSessions(sessionIds: Set<string>, limit: number): ApprovalRecord[];
  sessionScopeIds(sessionId?: string): Set<string>;
  eventMatchesSession(event: RuntimeEvent, sessionId?: string): boolean;
  approvalDetail(approvalId: string): {
    approval: ApprovalRecord;
    actionable: boolean;
    pending_request?: ToolApprovalRequest;
    gateway_pending_created_at?: string;
  };
  applyApprovalDecision(approvalId: string, approved: boolean): {
    approval_id: string;
    status: "approved" | "denied";
    session_id?: string;
    request: ToolApprovalRequest;
  };
  waitForNextSession(objective: string): Promise<Extract<RuntimeEvent, { type: "session" }>>;
  recordAndBroadcast(event: RuntimeEvent): void;
  openEventStream(request: IncomingMessage, response: ServerResponse, sessionId?: string, protocol?: "runtime" | "work"): void;
  parseLastEventId(value: string | undefined): number | undefined;
  computeReplayState(requestedLastEventId?: number): {
    lastEventId?: number;
    replayWindow: number;
    missedEventsHint?: GatewayReplayMissedEventsHint;
    replayedEvents: GatewayEventBufferEntry[];
  };
}
