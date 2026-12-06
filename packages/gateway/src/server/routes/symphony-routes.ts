import type { GatewayHost } from "./types.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { URL } from "node:url";
import type { WorkItem } from "@swarm/protocol";
import type { SessionRow } from "@swarm/storage";
import type { SymphonyScheduler } from "@swarm/symphony";
import { createSymphonyActionFact } from "@swarm/protocol";
import { SYMPHONY_SESSION_SOURCES, workItemKey } from "@swarm/symphony";
import { HttpError, integerParam, readJsonBody, sendJson } from "../gateway-http.js";
import { GATEWAY_RESPONSE_SCHEMA_VERSION, type GatewaySymphonyActionResult } from "./types.js";
import { isTerminalSessionStatus, optionalString, parseWorkItem, positiveBodyInteger, sessionSnapshot, symphonyOperatorAction, unsupportedSymphonyActionRecovery } from "./http-helpers.js";

  export async function handleSymphonyImpl(host: GatewayHost, request: IncomingMessage, response: ServerResponse, url: URL, action?: string, child?: string): Promise<void> {
    if (request.method === "GET" && (!action || action === "status")) {
      const { getSymphonyStatus } = await import("@swarm/symphony");
      const result = getSymphonyStatus({
        runtime: host.runtime,
        workflowPath: optionalString(url.searchParams.get("workflow_path") ?? url.searchParams.get("workflow")),
        limit: integerParam(url, "limit", 100)
      });
      if (!result.workflow.ok) {
        throw new HttpError(400, `${result.workflow.error.code}: ${result.workflow.error.message}`);
      }
      sendJson(response, 200, result);
      return;
    }

    if (request.method === "POST" && action === "cleanup") {
      const body = await readJsonBody(request);
      const { cleanupSymphonyWorkspaces } = await import("@swarm/symphony");
      const result = await cleanupSymphonyWorkspaces({
        runtime: host.runtime,
        workflowPath: optionalString(body.workflow_path),
        execute: body.execute === true,
        limit: positiveBodyInteger(body.limit)
      });
      if (!result.workflow.ok) {
        throw new HttpError(400, `${result.workflow.error.code}: ${result.workflow.error.message}`);
      }
      sendJson(response, result.execute ? 202 : 200, result);
      return;
    }

    if (request.method === "POST" && (action === "actions" || action === "action")) {
      await host.handleSymphonyOperatorAction(request, response);
      return;
    }

    if (request.method === "POST" && (action === "tick" || action === "run-once")) {
      const body = await readJsonBody(request);
      const scheduler = await host.getSymphonyScheduler({
        workflowPath: optionalString(body.workflow_path),
        createWorkspace: body.create_workspace !== false,
        execute: action === "run-once" || body.execute === true,
        maxRunnerTurns: positiveBodyInteger(body.max_runner_turns ?? body.max_turns),
        maxRunnerToolCalls: positiveBodyInteger(body.max_runner_tool_calls ?? body.max_tool_calls)
      });
      const result = await scheduler.tick();
      if (!result.workflow.ok) {
        throw new HttpError(400, `${result.workflow.error.code}: ${result.workflow.error.message}`);
      }
      sendJson(response, 202, {
        workflow: result.workflow.workflow,
        candidates: result.candidates,
        dispatched: result.dispatched.map((item) => ({
          status: item.status,
          reason: item.reason,
          work_item: item.work_item,
          session: item.session ? sessionSnapshot(host.runtime, item.session.session_id, host.approvalQueueView(item.session.session_id, 80)) : undefined,
          workspace_path: item.workspace_path,
          prompt: item.prompt,
          attempt: item.attempt
        })),
        skipped: result.skipped,
        failed: result.failed,
        preflight: result.preflight,
        runs: result.runs,
        scheduler: result.snapshot
      });
      return;
    }

    if (request.method === "POST" && action === "preview") {
      const body = await readJsonBody(request);
      const { createSymphonyPreview } = await import("@swarm/symphony");
      const result = await createSymphonyPreview({
        runtime: host.runtime,
        workflowPath: optionalString(body.workflow_path),
        createWorkspace: body.create_workspace !== false
      });
      if (!result.workflow.ok) {
        throw new HttpError(400, `${result.workflow.error.code}: ${result.workflow.error.message}`);
      }
      sendJson(response, 201, {
        workflow: result.workflow.workflow,
        items: result.items,
        sessions: result.sessions.map((item) => ({
          session: sessionSnapshot(host.runtime, item.session.session_id, host.approvalQueueView(item.session.session_id, 80)),
          workspace_path: item.workspace_path,
          prompt: item.prompt
        }))
      });
      return;
    }

    if (action === "daemon") {
      await host.handleSymphonyDaemon(request, response, url, child);
      return;
    }

    throw new HttpError(404, "Unknown symphony route.");
  }

  export async function handleSymphonyOperatorActionImpl(host: GatewayHost, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = await readJsonBody(request);
    const action = symphonyOperatorAction(body.action);
    const reason = optionalString(body.reason) ?? `operator_${action}`;
    const actionId = optionalString(body.action_id ?? body.actionId) ?? `symphony_${action}_${randomUUID()}`;
    const correlationId = optionalString(body.correlation_id ?? body.correlationId) ?? actionId;
    const idempotencyKey = optionalString(body.idempotency_key ?? body.idempotencyKey) ?? actionId;
    const cached = host.symphonyActionCache.get(idempotencyKey);
    if (cached) {
      sendJson(response, cached.status, cached.response);
      return;
    }
    const target = host.requireSymphonyActionTarget(body);
    const targetWorkItemKey = target.workItem ? workItemKey(target.workItem) : undefined;
    const requestedAt = new Date().toISOString();
    const gatewayEnvelope = host.emitGatewayControlEnvelope({
      request,
      body,
      sessionId: target.row.session_id,
      swarmId: target.row.swarm_id,
      taskId: `symphony.operator.${action}`,
      type: action === "cancel" ? "task.cancel" : "task.progress",
      intent: `gateway.symphony.${action}`,
      route: "/v1/symphony/actions",
      action: `symphony.${action}`,
      status: action === "cancel" ? "requested" : "not_supported",
      correlationId,
      idempotencyKey,
      payload: {
        action_id: actionId,
        action,
        reason,
        session_id: target.row.session_id,
        work_item_key: targetWorkItemKey,
        previous_status: target.row.status
      }
    });
    if (action !== "cancel") {
      const recovery = unsupportedSymphonyActionRecovery(action);
      const actionFact = createSymphonyActionFact({
        action_id: actionId,
        correlation_id: correlationId,
        gateway_envelope_id: gatewayEnvelope.id,
        action,
        status: "not_supported",
        target: {
          session_id: target.row.session_id,
          work_item_key: targetWorkItemKey
        },
        actor: { kind: "gateway", id: "gateway.symphony.operator" },
        reason,
        message: recovery.message,
        recovery: recovery.recovery,
        error_code: "SYMPHONY_ACTION_NOT_SUPPORTED",
        replay: [
          { status: "requested", at: requestedAt, message: reason },
          { status: "not_supported", at: requestedAt, message: recovery.message }
        ]
      });
      const attempt = host.runtime.runAttemptStore.upsert({
        session_id: target.row.session_id,
        task_id: `symphony.operator.${action}`,
        runner_id: "gateway.symphony.operator",
        kind: "swarm_task",
        status: "failed",
        attempt: 0,
        title: `Symphony operator ${action}`,
        terminal_reason: recovery.message,
        error_code: "SYMPHONY_ACTION_NOT_SUPPORTED",
        recovery_suggestion: recovery.recovery,
        metadata: {
          action_id: actionId,
          correlation_id: correlationId,
          gateway_envelope_id: gatewayEnvelope.id,
          action,
          action_status: actionFact.status,
          action_fact: actionFact,
          reason,
          work_item: target.workItem,
          work_item_key: targetWorkItemKey
        }
      });
      const persistedActionFact = { ...actionFact, attempt_id: attempt.attempt_id };
      const entry = host.runtime.blackboardStore.write({
        swarm_id: target.row.swarm_id,
        session_id: target.row.session_id,
        task_id: `symphony.operator.${action}`,
        key: `symphony.operator.${action}.${actionId}`,
        type: "decision",
        value: {
          action_id: actionId,
          correlation_id: correlationId,
          gateway_envelope_id: gatewayEnvelope.id,
          action,
          status: "not_supported",
          reason,
          message: recovery.message,
          recovery: recovery.recovery,
          action_fact: persistedActionFact,
          work_item: target.workItem,
          work_item_key: targetWorkItemKey,
          attempt
        },
        created_by: { agent_id: "gateway", role: "operator" },
        tags: ["gateway", "symphony", "operator", action, "not_supported"]
      });
      host.runtime.events.emitEvent({ type: "blackboard", entry });
      host.runtime.events.emitEvent({
        type: "tool_result",
        session_id: target.row.session_id,
        task_id: `symphony.operator.${action}`,
        title: `Symphony operator ${action}`,
        action: `symphony.${action}`,
        summary: recovery.message,
        content: recovery.recovery,
        status: "failed",
        errorCode: "SYMPHONY_ACTION_NOT_SUPPORTED",
        recoverySuggestion: recovery.recovery,
        metadata: {
          action_id: actionId,
          correlation_id: correlationId,
          gateway_envelope_id: gatewayEnvelope.id,
          action_fact: persistedActionFact
        }
      });
      const responseBody = {
        schema_version: GATEWAY_RESPONSE_SCHEMA_VERSION,
        action_id: actionId,
        correlation_id: correlationId,
        gateway_envelope_id: gatewayEnvelope.id,
        action,
        status: "not_supported",
        session_id: target.row.session_id,
        work_item_key: targetWorkItemKey,
        action_fact: persistedActionFact,
        attempt,
        error: {
          status: 501,
          code: "SYMPHONY_ACTION_NOT_SUPPORTED",
          message: recovery.message
        },
        recovery: recovery.recovery
      } satisfies GatewaySymphonyActionResult;
      host.symphonyActionCache.set(idempotencyKey, { response: responseBody, status: 501 });
      sendJson(response, 501, responseBody);
      return;
    }

    const alreadyTerminal = isTerminalSessionStatus(target.row.status);
    const liveStopRequested = alreadyTerminal
      ? false
      : host.runtime.interruptWorkSession(target.row.session_id, reason);
    if (!alreadyTerminal) {
      host.runtime.sessionStore.setStatus(target.row.session_id, "cancelled");
    }
    const appliedAt = new Date().toISOString();
    const actionFact = createSymphonyActionFact({
      action_id: actionId,
      correlation_id: correlationId,
      gateway_envelope_id: gatewayEnvelope.id,
      action,
      status: alreadyTerminal ? "rejected" : "applied",
      target: {
        session_id: target.row.session_id,
        work_item_key: targetWorkItemKey
      },
      actor: { kind: "gateway", id: "gateway.symphony.operator" },
      reason,
      message: alreadyTerminal
        ? `Symphony session ${target.row.session_id} is already ${target.row.status}.`
        : `Symphony session ${target.row.session_id} cancelled.`,
      previous_status: target.row.status,
      next_status: alreadyTerminal ? target.row.status : "cancelled",
      live_stop_requested: liveStopRequested,
      replay: [
        { status: "requested", at: requestedAt, message: reason },
        { status: "accepted", at: requestedAt, message: `Target session ${target.row.session_id} resolved.` },
        {
          status: alreadyTerminal ? "rejected" : "applied",
          at: appliedAt,
          message: alreadyTerminal ? `Session already terminal: ${target.row.status}.` : "Session status set to cancelled."
        }
      ]
    });
    const attempt = host.runtime.runAttemptStore.upsert({
      session_id: target.row.session_id,
      task_id: "symphony.operator.cancel",
      runner_id: "gateway.symphony.operator",
      kind: "swarm_task",
      status: "cancelled",
      attempt: 0,
      title: "Symphony operator cancel",
      terminal_reason: reason,
      metadata: {
        action_id: actionId,
        correlation_id: correlationId,
        gateway_envelope_id: gatewayEnvelope.id,
        action,
        action_status: actionFact.status,
        action_fact: actionFact,
        reason,
        previous_status: target.row.status,
        work_item: target.workItem,
        work_item_key: targetWorkItemKey,
        live_stop_requested: liveStopRequested,
        already_terminal: alreadyTerminal
      }
    });
    const persistedActionFact = { ...actionFact, attempt_id: attempt.attempt_id };
    const entry = host.runtime.blackboardStore.write({
      swarm_id: target.row.swarm_id,
      session_id: target.row.session_id,
      task_id: "symphony.operator.cancel",
      key: `symphony.operator.cancel.${actionId}`,
      type: "decision",
      value: {
        action_id: actionId,
        correlation_id: correlationId,
        gateway_envelope_id: gatewayEnvelope.id,
        action,
        reason,
        previous_status: target.row.status,
        next_status: alreadyTerminal ? target.row.status : "cancelled",
        status: actionFact.status,
        action_fact: persistedActionFact,
        work_item: target.workItem,
        work_item_key: targetWorkItemKey,
        live_stop_requested: liveStopRequested,
        attempt
      },
      created_by: { agent_id: "gateway", role: "operator" },
      tags: ["gateway", "symphony", "operator", "cancel"]
    });
    host.runtime.events.emitEvent({ type: "blackboard", entry });
    host.runtime.events.emitEvent({
      type: "tool_result",
      session_id: target.row.session_id,
      task_id: "symphony.operator.cancel",
      title: "Symphony operator cancel",
      action: "symphony.cancel",
      summary: alreadyTerminal
        ? `Symphony session ${target.row.session_id} is already ${target.row.status}.`
        : `Symphony session ${target.row.session_id} cancelled.`,
      content: reason,
      status: "success",
      metadata: {
        action_id: actionId,
        correlation_id: correlationId,
        gateway_envelope_id: gatewayEnvelope.id,
        action_fact: persistedActionFact
      }
    });
    if (!alreadyTerminal) {
      host.runtime.events.emitEvent({
        type: "session",
        session_id: target.row.session_id,
        status: "cancelled",
        objective: target.row.objective
      });
    }
    const responseBody = {
      schema_version: GATEWAY_RESPONSE_SCHEMA_VERSION,
      action_id: actionId,
      correlation_id: correlationId,
      gateway_envelope_id: gatewayEnvelope.id,
      action,
      status: alreadyTerminal ? "already_terminal" : "cancelled",
      session_id: target.row.session_id,
      previous_status: target.row.status,
      next_status: alreadyTerminal ? target.row.status : "cancelled",
      work_item_key: targetWorkItemKey,
      live_stop_requested: liveStopRequested,
      action_fact: persistedActionFact,
      attempt,
      session: sessionSnapshot(host.runtime, target.row.session_id, host.approvalQueueView(target.row.session_id, 80))
    } satisfies GatewaySymphonyActionResult & { session: Record<string, unknown> };
    host.symphonyActionCache.set(idempotencyKey, { response: responseBody, status: alreadyTerminal ? 200 : 202 });
    sendJson(response, alreadyTerminal ? 200 : 202, responseBody);
  }

  export function requireSymphonyActionTargetImpl(host: GatewayHost, body: Record<string, unknown>): {
    row: SessionRow;
    workItem?: WorkItem;
  } {
    const sessionId = optionalString(body.session_id ?? body.sessionId);
    const targetKey = optionalString(body.work_item_key ?? body.workItemKey);
    if (sessionId) {
      const row = host.runtime.sessionStore.get(sessionId);
      const workItem = row ? parseWorkItem(row.source_json) : undefined;
      if (!row || !workItem || !SYMPHONY_SESSION_SOURCES.includes(workItem.source as typeof SYMPHONY_SESSION_SOURCES[number])) {
        throw new HttpError(404, `Unknown Symphony session: ${sessionId}`);
      }
      return { row, workItem };
    }
    if (targetKey) {
      const rows = host.runtime.sessionStore.listBySources([...SYMPHONY_SESSION_SOURCES], 1_000);
      for (const row of rows) {
        const workItem = parseWorkItem(row.source_json);
        if (workItem && workItemKey(workItem) === targetKey) {
          return { row, workItem };
        }
      }
      throw new HttpError(404, `Unknown Symphony work item: ${targetKey}`);
    }
    throw new HttpError(400, "Missing string field: session_id or work_item_key");
  }

  export async function handleSymphonyDaemonImpl(host: GatewayHost, request: IncomingMessage, response: ServerResponse, url: URL, action?: string): Promise<void> {
    if (request.method === "GET" && !action) {
      const daemonId = optionalString(url.searchParams.get("daemon_id") ?? url.searchParams.get("id"));
      sendJson(response, 200, daemonId
        ? { daemon: host.requireSymphonyDaemonRecord(daemonId) }
        : { daemons: host.symphonyDaemons.listRecords() });
      return;
    }

    if (request.method === "POST" && action === "start") {
      const body = await readJsonBody(request);
      const result = await host.symphonyDaemons.start({
        workflowPath: optionalString(body.workflow_path),
        createWorkspace: body.create_workspace !== false,
        execute: body.execute === true,
        maxRunnerTurns: positiveBodyInteger(body.max_runner_turns ?? body.max_turns),
        maxRunnerToolCalls: positiveBodyInteger(body.max_runner_tool_calls ?? body.max_tool_calls),
        maxTicks: positiveBodyInteger(body.max_ticks)
      });
      if (!result.ok) {
        throw new HttpError(400, `${result.error.code}: ${result.error.message}`);
      }
      sendJson(response, result.created ? 202 : 200, { daemon: result.daemon });
      return;
    }

    if (request.method === "POST" && action === "stop") {
      const body = await readJsonBody(request);
      const daemonId = optionalString(body.daemon_id) ?? optionalString(url.searchParams.get("daemon_id") ?? url.searchParams.get("id"));
      const stopped = host.symphonyDaemons.requestStop({
        daemonId,
        reason: optionalString(body.reason) ?? "operator_stop",
        cancelRunning: body.cancel_running === true
      });
      sendJson(response, 202, { daemons: stopped });
      return;
    }

    throw new HttpError(404, "Unknown symphony daemon route.");
  }

  export async function getSymphonySchedulerImpl(host: GatewayHost, input: {
    workflowPath?: string;
    createWorkspace?: boolean;
    execute?: boolean;
    maxRunnerTurns?: number;
    maxRunnerToolCalls?: number;
  }): Promise<SymphonyScheduler> {
    const key = JSON.stringify({
      workflowPath: input.workflowPath ?? "WORKFLOW.md",
      createWorkspace: input.createWorkspace !== false,
      execute: input.execute === true,
      maxRunnerTurns: input.maxRunnerTurns,
      maxRunnerToolCalls: input.maxRunnerToolCalls
    });
    const existing = host.symphonySchedulers.get(key);
    if (existing) {
      return existing;
    }
    const { SymphonyScheduler } = await import("@swarm/symphony");
    const scheduler = new SymphonyScheduler({
      runtime: host.runtime,
      workflowPath: input.workflowPath,
      createWorkspace: input.createWorkspace !== false,
      execute: input.execute === true,
      maxRunnerTurns: input.maxRunnerTurns,
      maxRunnerToolCalls: input.maxRunnerToolCalls
    });
    host.symphonySchedulers.set(key, scheduler);
    return scheduler;
  }

  export function requireSymphonyDaemonRecordImpl(host: GatewayHost, daemonId: string): unknown {
    const daemon = host.symphonyDaemons.getRecord(daemonId);
    if (!daemon) {
      throw new HttpError(404, `Unknown Symphony daemon: ${daemonId}`);
    }
    return daemon;
  }
