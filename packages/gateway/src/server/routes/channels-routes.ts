/**
 * Gateway Multi-Channel & Harness Failover HTTP Routes (`/v1/channels/*`, `/v1/harnesses/failover`).
 * Exposes channel adapter inventory (Feishu, QQ, WeChat, WebChat), Feishu Card 2.0 interactive approval callback,
 * WebChat room messaging, and Harness failover priority management.
 */
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError, readJsonBody, sendJson } from "../gateway-http.js";
import type { GatewayPlatformContext, GatewayWebChatRecord } from "./broker-routes.js";

const CHANNEL_CATALOG = [
  {
    id: "feishu",
    label: "Feishu / Lark",
    capabilities: { reactions: true, cards: true, interactiveApprovals: true, threads: true, directMessages: true, attachments: true, workspaceTools: true },
    consoleUrl: "https://open.feishu.cn/app"
  },
  {
    id: "qq",
    label: "QQ (OneBot v11)",
    capabilities: { reactions: false, cards: false, interactiveApprovals: false, threads: false, directMessages: true, attachments: true, workspaceTools: false }
  },
  {
    id: "wechat",
    label: "WeChat / WeCom",
    capabilities: { reactions: false, cards: true, interactiveApprovals: false, threads: false, directMessages: true, attachments: true, workspaceTools: false }
  },
  {
    id: "webchat",
    label: "WebChat (Gateway Dashboard)",
    capabilities: { reactions: false, cards: true, interactiveApprovals: true, threads: true, directMessages: true, attachments: false, workspaceTools: false }
  }
] as const;

export async function handleChannelRoutes(
  platform: GatewayPlatformContext,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  channelId?: string,
  action?: string
): Promise<void> {
  if (request.method === "GET" && !channelId) {
    const creds = platform.vault.listRedacted();
    const channels = CHANNEL_CATALOG.map((item) => ({
      ...item,
      configuredSpaces: creds.filter((c) => c.kind === item.id).map((c) => c.spaceId),
      rooms: item.id === "webchat" ? [...platform.webchatRooms.keys()].sort() : undefined
    }));
    sendJson(response, 200, { channels });
    return;
  }

  // Feishu Card 2.0 interactive button callback endpoint (`card.action.trigger`)
  if (channelId === "feishu" && action === "card-action" && request.method === "POST") {
    const body = await readJsonBody(request);
    if (typeof body.challenge === "string") {
      sendJson(response, 200, { challenge: body.challenge });
      return;
    }
    const container = (body.event && typeof body.event === "object" && !Array.isArray(body.event))
      ? (body.event as Record<string, unknown>)
      : body;
    const val = (container.action as { value?: Record<string, unknown> } | undefined)?.value ?? container;
    const approvalTarget = String(val.approval_id ?? val.approval_code ?? val.approvalId ?? val.approvalCode ?? "").trim();
    const decision = val.decision === "approved" || val.decision === "rejected" ? val.decision : undefined;
    const operatorId = String(
      (container.operator as { open_id?: string } | undefined)?.open_id ?? container.operatorId ?? "feishu_owner"
    );
    if (!approvalTarget || !decision) {
      throw new HttpError(400, "approval_id/approval_code and decision ('approved' | 'rejected') are required.");
    }
    const result = platform.approvals.decide(approvalTarget, decision, operatorId);
    if (!result.approval) {
      throw new HttpError(404, `Approval "${approvalTarget}" not found.`);
    }
    const badge = result.approval.status === "approved" ? "已批准" : result.approval.status === "rejected" ? "已拒绝" : "已失效";
    const template = result.approval.status === "approved" ? "green" : "grey";
    sendJson(response, 200, {
      toast: { type: "success", content: `${badge} (${result.approval.code})` },
      card: {
        type: "raw",
        data: {
          schema: "2.0",
          header: {
            template,
            title: { tag: "plain_text", content: `操作审批 · ${result.approval.code}（${badge}）` }
          },
          body: {
            elements: [
              { tag: "markdown", content: result.approval.summary },
              { tag: "markdown", content: `状态：**${badge}** · 操作人：${result.approval.decidedBy ?? operatorId}` }
            ]
          }
        }
      },
      approval: result.approval,
      changed: result.changed
    });
    return;
  }

  // Native WebChat messaging endpoint for the Dashboard Console
  if (channelId === "webchat" && action === "messages") {
    const roomId = (url.searchParams.get("room") ?? "general").trim() || "general";
    if (request.method === "GET") {
      sendJson(response, 200, {
        roomId,
        rooms: [...platform.webchatRooms.keys()].sort(),
        messages: platform.webchatRooms.get(roomId) ?? []
      });
      return;
    }
    if (request.method === "POST") {
      const body = await readJsonBody(request);
      const targetRoom = typeof body.roomId === "string" && body.roomId.trim() ? body.roomId.trim() : roomId;
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text) throw new HttpError(400, "Message text is required.");
      const direction = body.direction === "outbound" ? "outbound" : "inbound";
      const rec: GatewayWebChatRecord = {
        id: `wc_${randomUUID().slice(0, 12)}`,
        roomId: targetRoom,
        direction,
        authorId: typeof body.authorId === "string" ? body.authorId : direction === "outbound" ? "web_swarm" : "web_owner",
        authorName: typeof body.authorName === "string" ? body.authorName : direction === "outbound" ? "Swarm" : "Owner",
        text,
        ...(body.card && typeof body.card === "object" ? { card: body.card as Record<string, unknown> } : {}),
        at: new Date().toISOString()
      };
      const list = platform.webchatRooms.get(targetRoom) ?? [];
      list.push(rec);
      if (list.length > 200) list.splice(0, list.length - 200);
      platform.webchatRooms.set(targetRoom, list);
      sendJson(response, 201, { message: rec });
      return;
    }
  }

  throw new HttpError(404, "Unknown /v1/channels route.");
}

export async function handleHarnessFailoverRoutes(
  platform: GatewayPlatformContext,
  request: IncomingMessage,
  response: ServerResponse,
  sub?: string
): Promise<void> {
  if (sub !== "failover") {
    throw new HttpError(404, "Unknown /v1/harnesses route.");
  }
  if (request.method === "GET") {
    sendJson(response, 200, platform.harnessFailover.snapshot());
    return;
  }
  if (request.method === "PUT" || request.method === "POST") {
    const body = await readJsonBody(request);
    if (Array.isArray(body.priority)) {
      platform.harnessFailover.setPriority(body.priority.map(String));
    }
    if (typeof body.markHealthy === "string" && body.markHealthy.trim()) {
      platform.harnessFailover.markHealthy(body.markHealthy.trim());
    }
    sendJson(response, 200, platform.harnessFailover.snapshot());
    return;
  }
  throw new HttpError(405, "Method not allowed.");
}
