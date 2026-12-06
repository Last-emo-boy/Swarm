import type { GatewayHost } from "./types.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { URL } from "node:url";
import type { RuntimeEvent } from "@swarm/runtime";
import type { PlannedSession } from "@swarm/runtime";
import type { RunMode } from "@swarm/runtime";
import { loadSwarmSettings } from "@swarm/config";
import { priceLedger, readLedger, totalOf } from "@swarm/usage";
import { mergedPrices } from "@swarm/usage";
import { buildWorkspaceSnapshot } from "../session-view.js";
import { delay, errorMessage, HttpError, integerParam, readJsonBody, sendJson } from "../gateway-http.js";
import { GATEWAY_ACTOR_ID, GATEWAY_CONTROL_RESPONSE_SCHEMA_VERSION, type GatewayRun } from "./types.js";
import { createRun, finishRun, interruptHttpError, liveReplyHttpError, optionalString, plannedSessionFromStore, runModeField, sessionSnapshot, stringField } from "./http-helpers.js";

  export async function handleLiveImpl(host: GatewayHost, request: IncomingMessage, response: ServerResponse, child?: string): Promise<void> {
    if (request.method === "GET" && !child) {
      const activeTarget = host.runtime.getActiveLiveTarget();
      sendJson(response, 200, activeTarget
        ? {
            schema_version: GATEWAY_CONTROL_RESPONSE_SCHEMA_VERSION,
            status: "active",
            active_target: activeTarget,
            controls: {
              reply: true,
              interrupt: true
            },
            session: sessionSnapshot(host.runtime, activeTarget.session_id, host.approvalQueueView(activeTarget.session_id, 80))
          }
        : {
            schema_version: GATEWAY_CONTROL_RESPONSE_SCHEMA_VERSION,
            status: "idle",
            active_target: null,
            controls: {
              reply: false,
              interrupt: false
            }
          });
      return;
    }

    if (request.method === "POST" && child === "messages") {
      const body = await readJsonBody(request);
      try {
        const content = stringField(body, "content");
        const requestId = optionalString(body.request_id ?? body.requestId);
        const correlationId = optionalString(body.correlation_id ?? body.correlationId) ?? requestId ?? `live_${randomUUID()}`;
        const target = await host.runtime.sendUserMessage(content, {
          requestId,
          correlationId,
          source: "gateway",
          sourceId: "http",
          sourceRoute: "/v1/live/messages",
          sourceMode: "live",
          sourceMetadata: {
            http_method: request.method,
            http_path: request.url,
            route: "/v1/live/messages",
            correlation_id: correlationId,
            actor_id: GATEWAY_ACTOR_ID
          }
        });
        sendJson(response, 200, {
          schema_version: GATEWAY_CONTROL_RESPONSE_SCHEMA_VERSION,
          correlation_id: correlationId,
          status: "applied",
          session_id: target.session_id,
          route: target.route,
          request_id: target.request_id ?? requestId,
          duplicate: target.duplicate === true,
          control: target.control
        });
      } catch (error) {
        throw liveReplyHttpError(error);
      }
      return;
    }

    if (request.method === "POST" && child === "interrupt") {
      const body = await readJsonBody(request);
      try {
        const content = optionalString(body.content) ?? "User requested an interrupt through the Swarm Gateway.";
        const requestId = optionalString(body.request_id ?? body.requestId);
        const correlationId = optionalString(body.correlation_id ?? body.correlationId) ?? requestId ?? `live_${randomUUID()}`;
        const target = host.runtime.requestInterrupt(content, {
          requestId,
          correlationId,
          source: "gateway",
          sourceId: "http",
          sourceRoute: "/v1/live/interrupt",
          sourceMode: "live",
          sourceMetadata: {
            http_method: request.method,
            http_path: request.url,
            route: "/v1/live/interrupt",
            correlation_id: correlationId,
            actor_id: GATEWAY_ACTOR_ID
          }
        });
        host.emitGatewayControlEnvelope({
          request,
          body,
          sessionId: target.session_id,
          taskId: target.control?.message_id ?? target.request_id ?? requestId,
          type: "task.cancel",
          intent: "gateway.live.interrupt",
          route: "/v1/live/interrupt",
          action: "live.interrupt",
          status: "applied",
          requestId,
          correlationId,
          payload: {
            content,
            route: target.route,
            request_id: target.request_id ?? requestId,
            duplicate: target.duplicate === true,
            control: target.control
          }
        });
        sendJson(response, 200, {
          schema_version: GATEWAY_CONTROL_RESPONSE_SCHEMA_VERSION,
          correlation_id: correlationId,
          status: "applied",
          session_id: target.session_id,
          route: target.route,
          request_id: target.request_id ?? requestId,
          duplicate: target.duplicate === true,
          control: target.control
        });
      } catch (error) {
        throw interruptHttpError(error);
      }
      return;
    }

    throw new HttpError(404, "Unknown route.");
  }

  export async function handleSessionsImpl(host: GatewayHost, request: IncomingMessage, response: ServerResponse, url: URL, sessionId?: string, child?: string, childId?: string): Promise<void> {
    if (request.method === "GET" && !sessionId) {
      const limit = integerParam(url, "limit", 25);
      sendJson(response, 200, buildWorkspaceSnapshot(host.runtime, {
        limit,
        approvals: host.approvalQueueView(undefined, limit)
      }));
      return;
    }

    if (request.method === "POST" && !sessionId) {
      const body = await readJsonBody(request);
      const objective = stringField(body, "objective");
      const mode = runModeField(body.mode);
      const execute = body.execute !== false && body.plan_only !== true;
      if (!execute || mode === "full_swarm") {
        const planned = await host.runtime.createPlan(objective);
        if (execute) {
          const run = host.startPlannedExecution(planned);
          sendJson(response, 202, { run, session: sessionSnapshot(host.runtime, planned.session.session_id, host.approvalQueueView(planned.session.session_id, 80)), plan: planned.plan });
        } else {
          sendJson(response, 201, { session: sessionSnapshot(host.runtime, planned.session.session_id, host.approvalQueueView(planned.session.session_id, 80)), plan: planned.plan });
        }
        return;
      }

      const run = await host.startRuntimeRun(objective, mode);
      sendJson(response, 202, { run, session: run.session_id ? sessionSnapshot(host.runtime, run.session_id, host.approvalQueueView(run.session_id, 80)) : undefined });
      return;
    }

    if (!sessionId) {
      throw new HttpError(404, "Session id is required.");
    }

    if (request.method === "GET" && !child) {
      sendJson(response, 200, sessionSnapshot(host.runtime, sessionId, host.approvalQueueView(sessionId, 80)));
      return;
    }

    if (request.method === "GET" && child === "events") {
      host.openEventStream(request, response, sessionId, "runtime");
      return;
    }

    if (request.method === "GET" && child === "work-events") {
      host.openEventStream(request, response, sessionId, "work");
      return;
    }

    if (request.method === "POST" && child === "messages") {
      const body = await readJsonBody(request);
      try {
        const content = stringField(body, "content");
        const requestId = optionalString(body.request_id ?? body.requestId);
        const correlationId = optionalString(body.correlation_id ?? body.correlationId) ?? requestId ?? `live_${randomUUID()}`;
        const target = await host.runtime.sendUserMessage(content, {
          sessionId,
          requestId,
          correlationId,
          source: "gateway",
          sourceId: "http",
          sourceRoute: `/v1/sessions/${sessionId}/messages`,
          sourceMode: "live",
          sourceMetadata: {
            http_method: request.method,
            http_path: request.url,
            route: `/v1/sessions/${sessionId}/messages`,
            requested_session_id: sessionId,
            correlation_id: correlationId,
            actor_id: GATEWAY_ACTOR_ID
          }
        });
        sendJson(response, 200, {
          schema_version: GATEWAY_CONTROL_RESPONSE_SCHEMA_VERSION,
          correlation_id: correlationId,
          status: "applied",
          session_id: target.session_id,
          route: target.route,
          request_id: target.request_id ?? requestId,
          duplicate: target.duplicate === true,
          control: target.control
        });
      } catch (error) {
        throw liveReplyHttpError(error);
      }
      return;
    }

    if (request.method === "POST" && child === "interrupt") {
      const body = await readJsonBody(request);
      try {
        const content = optionalString(body.content) ?? "User requested an interrupt through the Swarm Gateway.";
        const requestId = optionalString(body.request_id ?? body.requestId);
        const correlationId = optionalString(body.correlation_id ?? body.correlationId) ?? requestId ?? `live_${randomUUID()}`;
        const target = host.runtime.requestInterrupt(content, {
          sessionId,
          requestId,
          correlationId,
          source: "gateway",
          sourceId: "http",
          sourceRoute: `/v1/sessions/${sessionId}/interrupt`,
          sourceMode: "live",
          sourceMetadata: {
            http_method: request.method,
            http_path: request.url,
            route: `/v1/sessions/${sessionId}/interrupt`,
            requested_session_id: sessionId,
            correlation_id: correlationId,
            actor_id: GATEWAY_ACTOR_ID
          }
        });
        host.emitGatewayControlEnvelope({
          request,
          body,
          sessionId: target.session_id,
          taskId: target.control?.message_id ?? target.request_id ?? requestId,
          type: "task.cancel",
          intent: "gateway.live.interrupt",
          route: `/v1/sessions/${sessionId}/interrupt`,
          action: "live.interrupt",
          status: "applied",
          requestId,
          correlationId,
          payload: {
            content,
            requested_session_id: sessionId,
            route: target.route,
            request_id: target.request_id ?? requestId,
            duplicate: target.duplicate === true,
            control: target.control
          }
        });
        sendJson(response, 200, {
          schema_version: GATEWAY_CONTROL_RESPONSE_SCHEMA_VERSION,
          correlation_id: correlationId,
          status: "applied",
          session_id: target.session_id,
          route: target.route,
          request_id: target.request_id ?? requestId,
          duplicate: target.duplicate === true,
          control: target.control
        });
      } catch (error) {
        throw interruptHttpError(error);
      }
      return;
    }

    if (request.method === "POST" && child === "execute") {
      const planned = plannedSessionFromStore(host.runtime, sessionId);
      sendJson(response, 202, { run: host.startPlannedExecution(planned), session: sessionSnapshot(host.runtime, sessionId, host.approvalQueueView(sessionId, 80)) });
      return;
    }

    if (request.method === "POST" && child === "fork") {
      const body = await readJsonBody(request);
      const planned = await host.runtime.forkSession(sessionId, optionalString(body.message));
      sendJson(response, 201, { session: sessionSnapshot(host.runtime, planned.session.session_id, host.approvalQueueView(planned.session.session_id, 80)), plan: planned.plan });
      return;
    }

    if (request.method === "GET" && child === "replay") {
      sendJson(response, 200, { session_id: sessionId, replay: host.runtime.replaySession(sessionId) });
      return;
    }

    if (request.method === "GET" && child === "graph") {
      sendJson(response, 200, host.runtime.getTaskGraph(sessionId));
      return;
    }

    if (request.method === "GET" && child === "tasks" && childId) {
      sendJson(response, 200, host.runtime.getTaskDetail(sessionId, childId));
      return;
    }

    if (request.method === "GET" && child === "trace") {
      sendJson(response, 200, { session_id: sessionId, trace: host.runtime.traceStore.list(sessionId) });
      return;
    }

    if (request.method === "GET" && child === "blackboard") {
      sendJson(response, 200, { session_id: sessionId, entries: host.runtime.listBlackboardEntries(sessionId) });
      return;
    }

    if (request.method === "GET" && child === "approvals") {
      sendJson(response, 200, host.approvalQueueView(sessionId, integerParam(url, "limit", 80)));
      return;
    }

    if (request.method === "GET" && child === "audit") {
      sendJson(response, 200, { session_id: sessionId, audit: host.runtime.auditStore.list(sessionId, integerParam(url, "limit", 100)) });
      return;
    }

    if (request.method === "GET" && child === "usage") {
      // The ledger counts each model call once; summary adds raw counters, whose token rows overlap.
      const entries = priceLedger(readLedger(host.runtime.database.db, "this device", { sessionId }), mergedPrices(loadSwarmSettings(host.runtime.workspaceRoot()).usage.prices));
      sendJson(response, 200, {
        session_id: sessionId,
        usage: host.runtime.usageStore.list(sessionId, integerParam(url, "limit", 100)),
        summary: host.runtime.usageStore.summarize(sessionId),
        ledger: { entries, total: totalOf(entries) }
      });
      return;
    }

    throw new HttpError(404, "Unknown session route.");
  }

  export async function startRuntimeRunImpl(host: GatewayHost, objective: string, mode: RunMode): Promise<GatewayRun> {
    host.assertNoActiveRun();
    const run = createRun(objective, mode);
    host.runs.set(run.run_id, run);

    const sessionPromise = host.waitForNextSession(objective);
    const execution = host.runtime.run(objective, { mode });
    void execution.then((result) => {
      finishRun(run, "completed", result);
    }).catch((error: unknown) => {
      finishRun(run, "failed", undefined, errorMessage(error));
      host.runtime.events.emitEvent({ type: "error", message: errorMessage(error) });
    });

    const started = await Promise.race([
      sessionPromise.then((event) => ({ type: "session" as const, event })),
      execution.then((result) => ({ type: "final" as const, result })).catch((error: unknown) => ({ type: "error" as const, error })),
      delay(15_000).then(() => ({ type: "timeout" as const }))
    ]);

    if (started.type === "session") {
      run.session_id = started.event.session_id;
      run.status = started.event.status === "created" ? "starting" : "running";
      run.updated_at = new Date().toISOString();
    } else if (started.type === "final") {
      run.session_id = started.result.session_id;
      finishRun(run, "completed", started.result);
    } else if (started.type === "error") {
      finishRun(run, "failed", undefined, errorMessage(started.error));
      throw new HttpError(500, run.error ?? "Run failed before a session was created.");
    }

    return run;
  }

  export function startPlannedExecutionImpl(host: GatewayHost, planned: PlannedSession): GatewayRun {
    host.assertNoActiveRun();
    const run = createRun(planned.session.objective, "full_swarm");
    run.session_id = planned.session.session_id;
    run.status = "running";
    run.updated_at = new Date().toISOString();
    host.runs.set(run.run_id, run);
    void host.runtime.execute(planned).then((result) => {
      finishRun(run, "completed", result);
      host.runtime.events.emitEvent({
        type: "session",
        session_id: planned.session.session_id,
        status: host.runtime.sessionStore.get(planned.session.session_id)?.status ?? "completed",
        objective: planned.session.objective
      });
    }).catch((error: unknown) => {
      finishRun(run, "failed", undefined, errorMessage(error));
      host.runtime.events.emitEvent({ type: "error", message: errorMessage(error) });
    });
    return run;
  }

  export function assertNoActiveRunImpl(host: GatewayHost): void {
    const active = [...host.runs.values()].find((run) => run.status === "starting" || run.status === "running");
    if (active) {
      throw new HttpError(409, `Swarm Gateway already has an active run: ${active.run_id}`);
    }
  }

  export function waitForNextSessionImpl(host: GatewayHost, objective: string): Promise<Extract<RuntimeEvent, { type: "session" }>> {
    return new Promise((resolve) => {
      const unsubscribe = host.runtime.events.onEvent((event) => {
        if (event.type === "session" && (!event.objective || event.objective === objective)) {
          unsubscribe();
          resolve(event);
        }
      });
    });
  }
