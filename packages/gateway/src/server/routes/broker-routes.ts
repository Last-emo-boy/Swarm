/**
 * Gateway Platform State & Broker HTTP Routes (`/v1/broker/*`).
 * Exposes Spaces, AES-256-GCM Credential Vault (always redacted on GET), Capability Table,
 * Single-Action Approvals, Taint Inspection, and Outbound Egress Policy Checks.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { getSwarmPaths } from "@swarm/config";
import {
  ActionApprovalBroker,
  CredentialVault,
  IdempotencyLedger,
  SpaceConfigSchema,
  SpaceRegistry,
  TaintTracker,
  createDefaultCapabilityTable,
  evaluateEgress,
  type CapabilityTable,
  type TaintLabel
} from "@swarm/broker";
import { KnowledgeDistiller, KnowledgeLibrary } from "@swarm/knowledge";
import { HarnessFailoverManager } from "@swarm/tooling/harness";
import { HttpError, readJsonBody, sendJson } from "../gateway-http.js";

export interface GatewayWebChatRecord {
  id: string;
  roomId: string;
  direction: "inbound" | "outbound";
  authorId: string;
  authorName: string;
  text: string;
  card?: Record<string, unknown>;
  at: string;
}

export interface GatewayPlatformContext {
  spaces: SpaceRegistry;
  vault: CredentialVault;
  capabilities: CapabilityTable;
  approvals: ActionApprovalBroker;
  idempotency: IdempotencyLedger;
  taintTracker: TaintTracker;
  knowledge: KnowledgeLibrary;
  distiller: KnowledgeDistiller;
  harnessFailover: HarnessFailoverManager;
  webchatRooms: Map<string, GatewayWebChatRecord[]>;
  dispose(): void;
}

export interface CreatePlatformOptions {
  stateRoot?: string;
  spaces?: SpaceRegistry;
  vault?: CredentialVault;
  capabilities?: CapabilityTable;
  approvals?: ActionApprovalBroker;
  idempotency?: IdempotencyLedger;
  taintTracker?: TaintTracker;
  knowledge?: KnowledgeLibrary;
  harnessFailover?: HarnessFailoverManager;
}

/** Instantiates or binds the Gateway's cleanroom Broker, Knowledge, and Failover platform state. */
export function createGatewayPlatformContext(options: CreatePlatformOptions = {}): GatewayPlatformContext {
  const root = options.stateRoot ?? join(getSwarmPaths().stateDir, "platform");
  const ownsKnowledge = !options.knowledge;
  const ownsApprovals = !options.approvals;

  const spaces = options.spaces ?? new SpaceRegistry({ storePath: join(root, "spaces.json") });
  const vault = options.vault ?? new CredentialVault({
    dataDir: join(root, "vault"),
    masterKeyPath: join(root, "keys", "master.key")
  });
  const capabilities = options.capabilities ?? createDefaultCapabilityTable();
  const approvals = options.approvals ?? new ActionApprovalBroker({ storePath: join(root, "approvals.json") });
  const idempotency = options.idempotency ?? new IdempotencyLedger({ storePath: join(root, "idempotency.json") });
  const taintTracker = options.taintTracker ?? new TaintTracker({ storePath: join(root, "taint.json") });
  const knowledge = options.knowledge ?? new KnowledgeLibrary({ rootDir: join(root, "knowledge") });
  const distiller = new KnowledgeDistiller(knowledge);
  const harnessFailover = options.harnessFailover ?? new HarnessFailoverManager({ storePath: join(root, "harness-failover.json") });

  return {
    spaces,
    vault,
    capabilities,
    approvals,
    idempotency,
    taintTracker,
    knowledge,
    distiller,
    harnessFailover,
    webchatRooms: new Map(),
    dispose() {
      if (ownsApprovals) approvals.dispose();
      if (ownsKnowledge) knowledge.close();
    }
  };
}

export async function handleBrokerRoutes(
  platform: GatewayPlatformContext,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  sub?: string,
  id?: string,
  action?: string
): Promise<void> {
  if (sub === "spaces") {
    if (request.method === "GET") {
      sendJson(response, 200, { spaces: platform.spaces.list() });
      return;
    }
    if (request.method === "POST") {
      const body = await readJsonBody(request);
      const parsed = SpaceConfigSchema.safeParse(body);
      if (!parsed.success) {
        throw new HttpError(400, `Invalid space configuration: ${parsed.error.issues[0]?.message ?? "validation failed"}`);
      }
      const space = platform.spaces.upsert(parsed.data);
      sendJson(response, 200, { space });
      return;
    }
  }

  if (sub === "credentials") {
    if (request.method === "GET") {
      const spaceId = url.searchParams.get("space") ?? undefined;
      sendJson(response, 200, { credentials: platform.vault.listRedacted(spaceId) });
      return;
    }
    if (request.method === "POST") {
      const body = await readJsonBody(request);
      const spaceId = typeof body.spaceId === "string" ? body.spaceId.trim() : "";
      const kind = typeof body.kind === "string" ? body.kind.trim() : "";
      const record = body.record && typeof body.record === "object" && !Array.isArray(body.record)
        ? (body.record as Record<string, unknown>)
        : undefined;
      if (!spaceId || !kind || !record) {
        throw new HttpError(400, "spaceId, kind, and record object are required.");
      }
      platform.vault.set(spaceId, kind, record);
      sendJson(response, 200, { saved: true, credentials: platform.vault.listRedacted(spaceId) });
      return;
    }
    if (request.method === "DELETE") {
      const spaceId = url.searchParams.get("space") ?? id ?? "";
      const kind = url.searchParams.get("kind") ?? action ?? "";
      if (!spaceId || !kind) throw new HttpError(400, "space and kind are required.");
      const deleted = platform.vault.delete(spaceId, kind);
      sendJson(response, 200, { deleted });
      return;
    }
  }

  if (sub === "capabilities" && request.method === "GET") {
    sendJson(response, 200, { capabilities: platform.capabilities.list() });
    return;
  }

  if (sub === "approvals") {
    if (request.method === "GET" && !id) {
      const status = url.searchParams.get("status") as "pending" | "approved" | "rejected" | "expired" | null;
      const taskId = url.searchParams.get("taskId") ?? undefined;
      sendJson(response, 200, {
        approvals: platform.approvals.list({ ...(status ? { status } : {}), ...(taskId ? { taskId } : {}) })
      });
      return;
    }
    if (request.method === "POST" && !id) {
      const body = await readJsonBody(request);
      const taskId = typeof body.taskId === "string" ? body.taskId.trim() : "";
      const tool = typeof body.tool === "string" ? body.tool.trim() : "";
      const summary = typeof body.summary === "string" ? body.summary.trim() : "";
      const fingerprint = typeof body.fingerprint === "string" ? body.fingerprint.trim() : `${tool}:${Date.now()}`;
      if (!taskId || !tool || !summary) {
        throw new HttpError(400, "taskId, tool, and summary are required.");
      }
      const { approval } = platform.approvals.request({
        taskId,
        tool,
        fingerprint,
        summary,
        spaceId: typeof body.spaceId === "string" ? body.spaceId : undefined,
        ttlMs: typeof body.ttlMs === "number" ? body.ttlMs : undefined
      });
      sendJson(response, 201, { approval });
      return;
    }
    if (request.method === "POST" && id && (action === "approve" || action === "reject")) {
      const body: Record<string, unknown> = await readJsonBody(request).catch(() => ({}));
      const decidedBy = typeof body.decidedBy === "string" && body.decidedBy.trim() ? body.decidedBy.trim() : "dashboard_owner";
      const note = typeof body.note === "string" ? body.note : undefined;
      const decision = action === "approve" ? "approved" : "rejected";
      const res = platform.approvals.decide(id, decision, decidedBy, note);
      if (!res.approval) throw new HttpError(404, `Approval "${id}" not found.`);
      sendJson(response, 200, res);
      return;
    }
  }

  if (sub === "taint") {
    if (request.method === "GET" && !id) {
      sendJson(response, 200, { taint: platform.taintTracker.snapshot() });
      return;
    }
    if (request.method === "GET" && id) {
      sendJson(response, 200, { taskId: id, labels: platform.taintTracker.labelsOf(id) });
      return;
    }
    if (request.method === "POST" && id) {
      const body = await readJsonBody(request);
      const labels = Array.isArray(body.labels) ? (body.labels.map(String) as TaintLabel[]) : [];
      const updated = platform.taintTracker.taint(id, labels);
      sendJson(response, 200, { taskId: id, labels: updated });
      return;
    }
  }

  if (sub === "egress" && id === "check" && request.method === "POST") {
    const body = await readJsonBody(request);
    const targetUrl = typeof body.url === "string" ? body.url : "";
    const method = typeof body.method === "string" ? body.method : "GET";
    const ownerWrite = Boolean(body.ownerWrite);
    const allowedPostEndpoints = Array.isArray(body.allowedPostEndpoints) ? body.allowedPostEndpoints.map(String) : undefined;
    const allowedInternalHosts = Array.isArray(body.allowedInternalHosts) ? body.allowedInternalHosts.map(String) : undefined;
    const decision = evaluateEgress(targetUrl, method, { ownerWrite, allowedPostEndpoints, allowedInternalHosts });
    sendJson(response, 200, { url: targetUrl, method, ...decision });
    return;
  }

  throw new HttpError(404, "Unknown /v1/broker route.");
}
