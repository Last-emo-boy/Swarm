import type { GatewayHost } from "./types.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { URL } from "node:url";
import { approvalEnvelopeForRequest } from "@swarm/protocol";
import type { RuntimeEvent } from "@swarm/runtime";
import type { ToolApprovalRequest } from "@swarm/protocol";
import type { ApprovalRecord } from "@swarm/storage";
import { HttpError, integerParam, readJsonBody, sendJson } from "../gateway-http.js";
import { type ApprovalQueueView, GATEWAY_ACTOR_ID } from "./types.js";
import { eventSessionId, optionalString, sessionSnapshot } from "./http-helpers.js";

  export async function handleApprovalsImpl(host: GatewayHost, request: IncomingMessage, response: ServerResponse, url: URL, approvalId?: string, child?: string): Promise<void> {
    if (request.method === "GET" && !approvalId) {
      const sessionId = url.searchParams.get("session_id") ?? undefined;
      sendJson(response, 200, host.approvalQueueView(sessionId, integerParam(url, "limit", 100)));
      return;
    }

    if (!approvalId) {
      throw new HttpError(404, "Approval id is required.");
    }

    if (request.method === "GET" && !child) {
      sendJson(response, 200, host.approvalDetail(approvalId));
      return;
    }

    if (request.method === "POST" && child === "decision") {
      const body = await readJsonBody(request);
      const approved = body.approved === true || body.decision === "approved" || body.status === "approved";
      const decision = host.applyApprovalDecision(approvalId, approved);
      if (decision.session_id) {
        const approvalEnvelope = approvalEnvelopeForRequest(decision.request, decision.status, {
          actor_id: "gateway.local",
          actor_role: "http_gateway",
          decision_source: "gateway.approval.decision",
          swarm_id: host.runtime.sessionStore.get(decision.session_id)?.swarm_id,
          correlation_id: optionalString(body.correlation_id ?? body.correlationId),
          now: new Date().toISOString()
        });
        if (approvalEnvelope) {
          host.runtime.router.receive(approvalEnvelope);
        }
        host.emitGatewayControlEnvelope({
          request,
          body,
          sessionId: decision.session_id,
          taskId: approvalId,
          type: "blackboard.write",
          intent: "gateway.approval.decision",
          route: `/v1/approvals/${approvalId}/decision`,
          action: "approval.decision",
          status: decision.status,
          payload: {
            approval_id: approvalId,
            approved,
            decision: decision.status,
            session_id: decision.session_id,
            approval_envelope_id: approvalEnvelope?.id,
            governance: decision.request.governance
          }
        });
      }
      const { request: _request, ...responseBody } = decision;
      sendJson(response, 200, responseBody);
      return;
    }

    throw new HttpError(404, "Unknown approval route.");
  }

  export async function handleWorkersImpl(host: GatewayHost, request: IncomingMessage, response: ServerResponse, url: URL, workerId?: string, child?: string): Promise<void> {
    if (request.method === "GET" && !workerId) {
      const limit = integerParam(url, "limit", 50);
      const parent = url.searchParams.get("parent_session_id") ?? undefined;
      const workers = parent
        ? host.runtime.workerStateStore.listByParent(parent)
        : host.runtime.workerStateStore.listRecent(limit);
      const workerContracts = host.runtime.listWorkerContracts(parent, limit);
      sendJson(response, 200, {
        workers,
        worker_contracts: workerContracts,
        work_contract_summary: parent ? host.runtime.getWorkSnapshot(parent).work_contracts.summary : undefined
      });
      return;
    }

    if (request.method === "GET" && workerId && !child) {
      const worker = host.runtime.workerStateStore.get(workerId);
      if (!worker) {
        throw new HttpError(404, `Unknown worker: ${workerId}`);
      }
      const workerSession = worker.worker_session_id && host.runtime.sessionStore.get(worker.worker_session_id)
        ? sessionSnapshot(host.runtime, worker.worker_session_id, host.approvalQueueView(worker.worker_session_id, 80))
        : undefined;
      sendJson(response, 200, {
        worker,
        worker_contract: host.runtime.getWorkerContract(workerId),
        worker_session: workerSession
      });
      return;
    }

    if (request.method === "POST" && workerId && child === "stop") {
      const body = await readJsonBody(request);
      const worker = host.runtime.workerStateStore.get(workerId);
      if (!worker) {
        throw new HttpError(404, `Unknown worker: ${workerId}`);
      }
      const reason = optionalString(body.reason) ?? "Gateway stop requested.";
      host.emitGatewayControlEnvelope({
        request,
        body,
        sessionId: worker.parent_session_id,
        taskId: worker.worker_id,
        type: "task.cancel",
        intent: "gateway.worker.stop",
        route: `/v1/workers/${workerId}/stop`,
        action: "worker.stop",
        status: "requested",
        payload: {
          worker_id: worker.worker_id,
          worker_status: worker.status,
          worker_session_id: worker.worker_session_id,
          handoff_id: worker.handoff_id,
          reason
        }
      });
      host.runtime.stopWorker(workerId);
      sendJson(response, 202, { worker_id: workerId, status: "stop_requested" });
      return;
    }

    if (request.method === "POST" && workerId && child === "continue") {
      const body = await readJsonBody(request);
      const message = optionalString(body.message ?? body.instruction ?? body.prompt);
      if (!message) {
        throw new HttpError(400, "Missing string field: message");
      }
      const worker = host.runtime.workerStateStore.get(workerId);
      if (!worker) {
        throw new HttpError(404, `Unknown worker: ${workerId}`);
      }
      host.emitGatewayControlEnvelope({
        request,
        body,
        sessionId: worker.parent_session_id,
        taskId: worker.worker_id,
        type: "task.assign",
        intent: "gateway.worker.continue",
        route: `/v1/workers/${workerId}/continue`,
        action: "worker.continue",
        status: "requested",
        payload: {
          worker_id: worker.worker_id,
          worker_status: worker.status,
          worker_session_id: worker.worker_session_id,
          handoff_id: worker.handoff_id,
          message
        }
      });
      const result = await host.runtime.continueAgent(workerId, message);
      sendJson(response, 200, { worker_id: workerId, result });
      return;
    }

    throw new HttpError(404, "Unknown worker route.");
  }

  export async function handleHandoffsImpl(host: GatewayHost, request: IncomingMessage, response: ServerResponse, url: URL, handoffId?: string, child?: string): Promise<void> {
    if (request.method === "GET" && !handoffId) {
      const limit = integerParam(url, "limit", 50);
      const parent = url.searchParams.get("parent_session_id") ?? undefined;
      const handoffs = parent
        ? host.runtime.handoffStore.listByParent(parent)
        : host.runtime.listHandoffs(limit);
      sendJson(response, 200, {
        handoffs,
        handoff_contracts: host.runtime.listHandoffContracts(parent, limit),
        work_contract_summary: parent ? host.runtime.getWorkSnapshot(parent).work_contracts.summary : undefined
      });
      return;
    }

    if (request.method === "GET" && handoffId && !child) {
      const handoff = host.runtime.getHandoff(handoffId);
      if (!handoff) {
        throw new HttpError(404, `Unknown handoff: ${handoffId}`);
      }
      sendJson(response, 200, { handoff, handoff_contract: host.runtime.getHandoffContract(handoffId) });
      return;
    }

    if (request.method === "POST" && handoffId && child === "take-back") {
      const body = await readJsonBody(request);
      const existing = host.runtime.getHandoff(handoffId);
      if (!existing) {
        throw new HttpError(404, `Unknown handoff: ${handoffId}`);
      }
      if (existing.status !== "active") {
        sendJson(response, 202, existing);
        return;
      }
      const reason = optionalString(body.reason) ?? "Taken back through the Swarm Gateway.";
      const previousOwner = existing.owner_agent_id ?? `worker:${existing.worker_id}`;
      const envelope = host.emitGatewayControlEnvelope({
        request,
        body,
        sessionId: existing.parent_session_id,
        taskId: existing.handoff_id,
        type: "handoff.take_back",
        intent: "gateway.handoff.take_back",
        route: `/v1/handoffs/${handoffId}/take-back`,
        action: "handoff.take_back",
        status: "requested",
        replyTo: existing.accept_envelope_id ?? existing.request_envelope_id,
        correlationId: optionalString(body.correlation_id ?? body.correlationId) ?? existing.request_envelope_id ?? existing.accept_envelope_id ?? existing.handoff_id,
        to: { agent_id: previousOwner, role: "worker" },
        payload: {
          handoff_id: existing.handoff_id,
          worker_id: existing.worker_id,
          requester_agent_id: GATEWAY_ACTOR_ID,
          reason,
          previous_owner: previousOwner,
          resulting_owner: GATEWAY_ACTOR_ID,
          owner_agent_id: previousOwner,
          target_agent_spec_id: existing.target_agent_spec_id,
          protocol: "gateway_handoff_ownership_protocol"
        }
      });
      const handoff = host.runtime.handoffStore.takeBack(handoffId, {
        requester_agent_id: GATEWAY_ACTOR_ID,
        reason,
        envelope_id: envelope.id
      });
      const worker = host.runtime.workerStateStore.requestStop(handoff.worker_id);
      host.runtime.events.emitEvent({ type: "worker", worker, status: worker.status, message: "Handoff taken back through the Swarm Gateway." });
      host.runtime.events.emitEvent({ type: "handoff_taken_back", handoff });
      sendJson(response, 202, handoff);
      return;
    }

    throw new HttpError(404, "Unknown handoff route.");
  }

  export function waitForApprovalImpl(host: GatewayHost, request: ToolApprovalRequest): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      host.pendingApprovals.set(request.id, {
        request,
        resolve,
        created_at: new Date().toISOString()
      });
    });
  }

  export function pendingApprovalRequestsImpl(host: GatewayHost, sessionId?: string, limit = 100): ToolApprovalRequest[] {
    const sessionIds = host.sessionScopeIds(sessionId);
    return [...host.pendingApprovals.values()]
      .filter((item) => !sessionId || (item.request.session_id ? sessionIds.has(item.request.session_id) : false))
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, limit)
      .map((item) => item.request);
  }

  export function approvalQueueViewImpl(host: GatewayHost, sessionId?: string, limit = 100): ApprovalQueueView {
    const sessionIds = host.sessionScopeIds(sessionId);
    const pendingRequests = host.pendingApprovalRequests(sessionId, limit);
    const approvals = host.listApprovalsForSessions(sessionIds, limit);
    return {
      session_id: sessionId,
      session_ids: sessionId ? [...sessionIds] : undefined,
      pending_requests: pendingRequests,
      actionable_approval_ids: pendingRequests.map((request) => request.id),
      approvals,
      summary: {
        actionable_pending: pendingRequests.length,
        persisted_pending: approvals.filter((approval) => approval.status === "pending").length,
        approved: approvals.filter((approval) => approval.status === "approved").length,
        denied: approvals.filter((approval) => approval.status === "denied").length
      }
    };
  }

  export function listApprovalsForSessionsImpl(host: GatewayHost, sessionIds: Set<string>, limit: number): ApprovalRecord[] {
    if (sessionIds.size === 0) {
      return host.runtime.approvalStore.list(undefined, limit);
    }
    const records = [...sessionIds]
      .flatMap((sessionId) => host.runtime.approvalStore.list(sessionId, Math.max(limit * 2, limit)))
      .sort((left, right) => right.updated_at.localeCompare(left.updated_at) || right.approval_id.localeCompare(left.approval_id));
    const seen = new Set<string>();
    const deduped: ApprovalRecord[] = [];
    for (const record of records) {
      if (seen.has(record.approval_id)) {
        continue;
      }
      seen.add(record.approval_id);
      deduped.push(record);
      if (deduped.length >= limit) {
        break;
      }
    }
    return deduped;
  }

  export function sessionScopeIdsImpl(host: GatewayHost, sessionId?: string): Set<string> {
    if (!sessionId) {
      return new Set<string>();
    }
    return new Set(host.runtime.listSessionFamilySessionIds(sessionId, 1_000));
  }

  export function eventMatchesSessionImpl(host: GatewayHost, event: RuntimeEvent, sessionId?: string): boolean {
    if (!sessionId) {
      return true;
    }
    const eventId = eventSessionId(event);
    return eventId ? host.sessionScopeIds(sessionId).has(eventId) : false;
  }

  export function approvalDetailImpl(host: GatewayHost, approvalId: string): {
    approval: ApprovalRecord;
    actionable: boolean;
    pending_request?: ToolApprovalRequest;
    gateway_pending_created_at?: string;
  } {
    const approval = host.runtime.approvalStore.get(approvalId);
    const pending = host.pendingApprovals.get(approvalId);
    if (!approval && !pending) {
      throw new HttpError(404, `Unknown approval: ${approvalId}`);
    }
    return {
      approval: approval ?? {
        approval_id: pending!.request.id,
        session_id: pending!.request.session_id,
        task_id: pending!.request.task_id,
        action: pending!.request.action,
        summary: pending!.request.summary,
        detail: pending!.request.detail,
        risk: pending!.request.risk,
        risk_class: pending!.request.risk_class,
        target: pending!.request.target,
        status: "pending",
        challenge: pending!.request,
        created_at: pending!.created_at,
        updated_at: pending!.created_at
      },
      actionable: Boolean(pending),
      pending_request: pending?.request,
      gateway_pending_created_at: pending?.created_at
    };
  }

  export function applyApprovalDecisionImpl(host: GatewayHost, approvalId: string, approved: boolean): {
    approval_id: string;
    status: "approved" | "denied";
    session_id?: string;
    request: ToolApprovalRequest;
  } {
    const pending = host.pendingApprovals.get(approvalId);
    if (!pending) {
      const approval = host.runtime.approvalStore.get(approvalId);
      if (!approval) {
        throw new HttpError(404, `Unknown approval: ${approvalId}`);
      }
      if (approval.status === "pending") {
        throw new HttpError(409, `Approval is recorded as pending but is not actionable in this gateway process: ${approvalId}`);
      }
      throw new HttpError(409, `Approval is not pending in this gateway process: ${approvalId} current_status=${approval.status}`);
    }
    pending.resolve(approved);
    host.pendingApprovals.delete(approvalId);
    return {
      approval_id: approvalId,
      status: approved ? "approved" : "denied",
      session_id: pending.request.session_id,
      request: pending.request
    };
  }
