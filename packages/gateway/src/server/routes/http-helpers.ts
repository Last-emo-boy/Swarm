import type { IncomingMessage } from "node:http";
import { randomUUID } from "node:crypto";
import { URL } from "node:url";
import type { SwarmSession, WorkItem } from "@swarm/protocol";
import { SwarmRuntime } from "@swarm/runtime";
import type { RuntimeEvent } from "@swarm/runtime";
import type { SandboxWritePolicy } from "@swarm/tooling/tools";
import type { WorkProtocolRecord } from "@swarm/runtime";
import type { ExecutionResult, PlannedSession } from "@swarm/runtime";
import type { RunMode } from "@swarm/runtime";
import type { CapabilityFilter } from "@swarm/protocol";
import { buildSessionSnapshot } from "../session-view.js";
import { errorMessage, HttpError, optionalHeader, parseJson, writeSse } from "../gateway-http.js";
import { GATEWAY_RESPONSE_SCHEMA_VERSION, GATEWAY_STREAM_SCHEMA_VERSION, type GatewayReplayMissedEventsHint, type GatewayRun, type GatewayRunStatus, PUBLIC_API_SURFACE, type SseClient, type SymphonyOperatorAction } from "./types.js";

export function sessionSnapshot(runtime: SwarmRuntime, sessionId: string, approvals?: Record<string, unknown>): Record<string, unknown> {
  try {
    const snapshot = buildSessionSnapshot(runtime, sessionId, { approvals });
    return approvals
      ? { ...snapshot, approvals }
      : snapshot;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.startsWith("Unknown session: ")) {
      throw new HttpError(404, message);
    }
    throw error;
  }
}

export function plannedSessionFromStore(runtime: SwarmRuntime, sessionId: string): PlannedSession {
  const row = runtime.sessionStore.get(sessionId);
  if (!row) {
    throw new HttpError(404, `Unknown session: ${sessionId}`);
  }
  if (!row.plan_json) {
    throw new HttpError(409, `Session has no stored plan: ${sessionId}`);
  }
  const session: SwarmSession = {
    session_id: row.session_id,
    swarm_id: row.swarm_id,
    user_request_id: `gateway_${row.session_id}`,
    objective: row.objective,
    status: row.status,
    coordinator: { agent_id: "main_swarm", role: "controller" },
    participants: parseJson(row.participants_json) as SwarmSession["participants"],
    created_at: row.created_at,
    updated_at: row.updated_at,
    policy: parseJson(row.policy_json) as SwarmSession["policy"]
  };
  return {
    session,
    plan: parseJson(row.plan_json) as PlannedSession["plan"]
  };
}

export function createRun(objective: string, mode: RunMode): GatewayRun {
  const now = new Date().toISOString();
  return {
    schema_version: GATEWAY_RESPONSE_SCHEMA_VERSION,
    run_id: `run_${randomUUID()}`,
    objective,
    mode,
    status: "starting",
    created_at: now,
    updated_at: now
  };
}

export function finishRun(run: GatewayRun, status: GatewayRunStatus, result?: ExecutionResult, error?: string): void {
  run.status = status;
  run.result = result;
  run.session_id = result?.session_id ?? run.session_id;
  run.error = error;
  run.updated_at = new Date().toISOString();
}

export function requireRun(runs: Map<string, GatewayRun>, runId: string): GatewayRun {
  const run = runs.get(runId);
  if (!run) {
    throw new HttpError(404, `Unknown run: ${runId}`);
  }
  return run;
}

export function eventSessionId(event: RuntimeEvent): string | undefined {
  if ("session_id" in event && typeof event.session_id === "string") {
    return event.session_id;
  }
  if (event.type === "envelope") return event.envelope.session_id;
  if (event.type === "blackboard") return event.entry.session_id;
  if (event.type === "approval") return event.request.session_id;
  if (event.type === "worker") return event.worker.parent_session_id;
  if (event.type === "agent_run_started" || event.type === "agent_run_completed") return event.worker.parent_session_id;
  if (event.type === "handoff_started" || event.type === "handoff_returned" || event.type === "handoff_taken_back") return event.handoff.parent_session_id;
  if (event.type === "file_lock") return event.event.sessionId;
  if (event.type === "agent_spawn_decision") return undefined;
  return undefined;
}

export function runModeField(value: unknown): RunMode {
  if (value === "chat" || value === "coding_loop" || value === "full_swarm") {
    return value;
  }
  return "auto";
}

export function stringField(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new HttpError(400, `Missing string field: ${key}`);
  }
  return value.trim();
}

export function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function stripUndefinedRecord(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
}

export function gatewayAuthActor(request: IncomingMessage | undefined): string {
  if (!request) {
    return "gateway.local";
  }
  if (optionalHeader(request.headers.authorization)) {
    return "gateway.http.bearer";
  }
  if (optionalHeader(request.headers["x-swarm-gateway-token"])) {
    return "gateway.http.token";
  }
  if (optionalHeader(request.headers["x-swarm-local-control"])) {
    return "gateway.local.control";
  }
  return request.socket.remoteAddress ? `gateway.remote:${request.socket.remoteAddress}` : "gateway.http";
}

export function symphonyOperatorAction(value: unknown): SymphonyOperatorAction {
  if (typeof value !== "string" || !value.trim()) {
    throw new HttpError(400, "Missing string field: action");
  }
  const action = value.trim().toLowerCase();
  if (action === "pause" || action === "resume" || action === "cancel" || action === "retry") {
    return action;
  }
  throw new HttpError(400, `Invalid Symphony operator action: ${value}. Expected pause, resume, cancel, or retry.`);
}

export function unsupportedSymphonyActionRecovery(action: Exclude<SymphonyOperatorAction, "cancel">): {
  message: string;
  recovery: string;
} {
  return {
    message: `Symphony operator action ${action} is not supported by this local gateway yet.`,
    recovery: "Use /status or GET /v1/symphony/status to inspect current state. Use action=cancel for local cancellation, or wait for the scheduled retry path instead of forcing this action."
  };
}

export function parseWorkItem(value: string | null | undefined): WorkItem | undefined {
  if (!value) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(value) as WorkItem;
    return isWorkItem(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function isWorkItem(value: unknown): value is WorkItem {
  return typeof value === "object" &&
    value !== null &&
    "source" in value &&
    "title" in value &&
    "labels" in value &&
    "metadata" in value &&
    typeof (value as { source?: unknown }).source === "string" &&
    typeof (value as { title?: unknown }).title === "string" &&
    Array.isArray((value as { labels?: unknown }).labels) &&
    typeof (value as { metadata?: unknown }).metadata === "object" &&
    (value as { metadata?: unknown }).metadata !== null;
}

export function isTerminalSessionStatus(value: string): boolean {
  return value === "completed" || value === "failed" || value === "cancelled";
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function stringRecord(value: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(Object.entries(value).map(([key, next]) => [key, String(next)]));
}

function optionalBoolean(value: unknown): boolean | undefined {
  if (value === true || value === "true" || value === "1") {
    return true;
  }
  if (value === false || value === "false" || value === "0") {
    return false;
  }
  return undefined;
}

export function capabilityFilterFromUrl(url: URL): CapabilityFilter {
  return {
    kind: optionalString(url.searchParams.get("kind")),
    source: optionalString(url.searchParams.get("source")),
    trust: optionalString(url.searchParams.get("trust")),
    providerId: optionalString(url.searchParams.get("provider_id") ?? url.searchParams.get("provider")),
    modelVisible: optionalBoolean(url.searchParams.get("model_visible") ?? url.searchParams.get("modelVisible")),
    userVisible: optionalBoolean(url.searchParams.get("user_visible") ?? url.searchParams.get("userVisible")),
    includeDisabled: optionalBoolean(url.searchParams.get("include_disabled") ?? url.searchParams.get("includeDisabled")),
    query: optionalString(url.searchParams.get("q") ?? url.searchParams.get("query"))
  };
}

export function capabilityInvocationArguments(body: Record<string, unknown>): Record<string, unknown> {
  const value = body.arguments ?? body.args ?? {};
  if (!isRecord(value)) {
    throw new HttpError(400, "Capability invocation arguments must be an object.");
  }
  return value;
}

export function capabilityInvocationWritePolicy(body: Record<string, unknown>): SandboxWritePolicy | undefined {
  if (body.read_only === true || body.readOnly === true) {
    return "read_only";
  }
  const value = optionalString(body.write_policy ?? body.writePolicy ?? body.sandbox_mode ?? body.sandboxMode ?? body.sandbox);
  if (!value) {
    return undefined;
  }
  if (value === "workspace_write" || value === "workspace-write") {
    return "workspace_write";
  }
  if (value === "scoped_write" || value === "scoped-write") {
    return "scoped_write";
  }
  if (value === "read_only" || value === "read-only" || value === "readonly") {
    return "read_only";
  }
  throw new HttpError(400, "Capability invocation sandbox must be workspace_write, scoped_write, or read_only.");
}

export function capabilityInvocationFileScope(body: Record<string, unknown>): string[] | undefined {
  const value = body.file_scope ?? body.fileScope;
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new HttpError(400, "Capability invocation file_scope must be an array of relative paths.");
  }
  const normalized = value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
  if (normalized.length !== value.length) {
    throw new HttpError(400, "Capability invocation file_scope must contain only non-empty strings.");
  }
  return normalized;
}

export function positiveBodyInteger(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined;
}

export function gatewayIndex(): Record<string, unknown> {
  return {
    service: "swarm-gateway",
    role: "local API and event-stream surface",
    product_ui: "CLI TUI only; run `swarm` and use `/kernel` or `/status` for the operator view.",
    routes: PUBLIC_API_SURFACE
  };
}

export function writeGatewayEvent(
  client: SseClient,
  id: number,
  item: { at: string; event: RuntimeEvent; work: WorkProtocolRecord },
  replayWindow: number,
  missedEventsHint?: GatewayReplayMissedEventsHint
): void {
  if (client.protocol === "work") {
    writeSse(client.response, id, item.work.kind, {
      ...item.work,
      gateway_schema_version: GATEWAY_STREAM_SCHEMA_VERSION,
      sequence: id,
      last_event_id: id,
      replay_window: replayWindow,
      missed_events_hint: missedEventsHint
    });
    return;
  }
  writeSse(client.response, id, item.event.type, {
    schema_version: GATEWAY_STREAM_SCHEMA_VERSION,
    sequence: id,
    last_event_id: id,
    replay_window: replayWindow,
    missed_events_hint: missedEventsHint,
    at: item.at,
    event: item.event,
    work: item.work
  });
}

export function liveReplyHttpError(error: unknown): HttpError {
  const message = errorMessage(error);
  if (message.includes("No active work is available to receive a live reply.")
    || message.startsWith("Active live target is ")) {
    return new HttpError(409, message);
  }
  return new HttpError(500, message);
}

export function interruptHttpError(error: unknown): HttpError {
  const message = errorMessage(error);
  if (message.includes("No active work is available to interrupt.")
    || message.startsWith("Active live target is ")) {
    return new HttpError(409, message);
  }
  return new HttpError(500, message);
}
