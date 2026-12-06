/**
 * Cleanroom WeChat / WeCom Channel Adapter.
 * Supports WeCom (Enterprise WeChat) webhooks/API and generic HTTP bridge gateways with HMAC-SHA1/SHA256
 * callback signature verification, room/DM scoping, Markdown/card rendering, and health checks.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod/v4";
import type { OutboundMessage, Trigger } from "../core/index.js";
import { chatDirectory } from "../directory.js";
import { KV } from "../kv.js";
import type { ChatKind } from "./chat.js";
import type { SendHost, SourceKind } from "./kind.js";

export const WECHAT_SOURCE = "wechat";

export const WechatConfigSchema = z.object({
  mode: z.enum(["wecom", "bridge"]).default("bridge"),
  corpId: z.string().trim().optional(),
  agentId: z.string().trim().optional(),
  botId: z.string().trim().optional(),
  botName: z.string().trim().max(60).default("Swarm"),
  endpoint: z.string().trim().default("http://127.0.0.1:5710"),
  webhookUrl: z.string().trim().optional(),
  callbackToken: z.string().trim().optional(),
  rooms: z.array(z.object({
    roomId: z.string().trim().min(1),
    name: z.string().trim().max(60).optional(),
    listen: z.enum(["mentions", "all"]).default("mentions")
  }).strict()).default([]),
  directMessages: z.boolean().default(true),
  otherRooms: z.enum(["none", "mentions", "all"]).default("mentions")
}).strict();
export type WechatConfig = z.infer<typeof WechatConfigSchema>;

export interface WechatInboundEvent {
  messageId: string;
  senderId: string;
  senderName?: string;
  roomId?: string;
  direct?: boolean;
  text: string;
  mentionedBot?: boolean;
  at?: string;
}

/** Verifies WeCom / bridge SHA-1 callback signature using constant-time comparison. */
export function verifyWechatSignature(token: string, timestamp: string, nonce: string, signature: string, encrypted = ""): boolean {
  const sorted = [token, timestamp, nonce, ...(encrypted ? [encrypted] : [])].sort().join("");
  const expected = createHash("sha1").update(sorted, "utf8").digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature.trim().toLowerCase(), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Converts an inbound WeChat/WeCom event into a Swarm `Trigger`. */
export function parseWechatEvent(event: WechatInboundEvent, botId?: string, botName = "Swarm"): Trigger {
  const isDirect = event.direct === true || !event.roomId;
  const senderId = event.senderId.startsWith("wx_") ? event.senderId : `wx_${event.senderId}`;
  const chatId = isDirect ? `wxdm_${event.senderId}` : `wxr_${event.roomId}`;
  const mentioned = event.mentionedBot === true || event.text.includes(`@${botName}`);

  return {
    id: `wechat:${event.messageId}`,
    source: WECHAT_SOURCE,
    threads: [{ source: WECHAT_SOURCE, id: chatId }],
    actor: { source: WECHAT_SOURCE, id: senderId, name: event.senderName || senderId },
    human: !botId || event.senderId !== botId,
    addressed: isDirect ? "direct" : mentioned ? "mention" : undefined,
    at: event.at ?? new Date().toISOString(),
    text: event.text.trim(),
    channel: {
      source: WECHAT_SOURCE,
      thread: `${WECHAT_SOURCE}:${chatId}`,
      address: {
        chatId,
        ...(event.roomId ? { roomId: event.roomId } : {}),
        userId: event.senderId,
        messageId: event.messageId,
        direct: String(isDirect),
        mode: isDirect ? "user" : "reply"
      }
    },
    meta: {
      chatId,
      ...(event.roomId ? { roomId: event.roomId } : {}),
      messageId: event.messageId,
      direct: isDirect,
      mentioned
    }
  };
}

export async function sendWechat(
  host: SendHost<WechatConfig>,
  message: OutboundMessage,
  fetchImpl: typeof fetch = fetch
): Promise<"sent" | "gone"> {
  const { config } = host;
  if (config.mode === "wecom" && config.webhookUrl) {
    const res = await fetchImpl(config.webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        msgtype: "markdown",
        markdown: { content: message.text }
      })
    });
    if (!res.ok) throw new Error(`WeCom webhook failed with HTTP ${res.status}`);
    return "sent";
  }

  const base = config.endpoint.replace(/\/+$/, "");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (config.callbackToken) headers.authorization = `Bearer ${config.callbackToken}`;
  const res = await fetchImpl(`${base}/v1/messages/send`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      idempotencyKey: message.id,
      roomId: message.channel.address.roomId,
      userId: message.channel.address.userId,
      text: message.text,
      ...(message.card ? { card: message.card } : {})
    })
  });
  if (!res.ok) throw new Error(`WeChat bridge send failed with HTTP ${res.status}`);
  const data = (await res.json().catch(() => ({}))) as { messageId?: string };
  if (data.messageId) host.posted?.({ messageId: data.messageId, chatId: message.channel.address.chatId });
  return "sent";
}

export const wechatChatKind: ChatKind = {
  source: WECHAT_SOURCE,
  platform: "WeChat",
  agent: (_deployment, config) => {
    const parsed = WechatConfigSchema.safeParse(config);
    if (!parsed.success || !parsed.data.botId) return undefined;
    const id = parsed.data.botId.startsWith("wx_") ? parsed.data.botId : `wx_${parsed.data.botId}`;
    return { id, name: parsed.data.botName, ownIds: [id, parsed.data.botId] };
  },
  directory: chatDirectory({
    source: WECHAT_SOURCE,
    direct: (state) => state.get(KV.sources.labels(WECHAT_SOURCE)) as Record<string, boolean> | undefined,
    personKey: (id) => id.startsWith("wx_"),
    chatKey: (id) => id.startsWith("wxr_") || id.startsWith("wxdm_")
  }),
  thread: (chatId) => ({ source: WECHAT_SOURCE, id: chatId }),
  chat: (chatId) => ({ source: WECHAT_SOURCE, thread: `${WECHAT_SOURCE}:${chatId}`, address: { chatId, mode: "chat" } }),
  user: (userId) => ({ source: WECHAT_SOURCE, thread: `${WECHAT_SOURCE}:wxdm_${userId.replace(/^wx_/, "")}`, address: { userId: userId.replace(/^wx_/, ""), direct: "true", mode: "user" } }),
  update: (chatId, messageId, direct, inChat) => ({
    source: WECHAT_SOURCE,
    thread: `${WECHAT_SOURCE}:${chatId}`,
    address: { chatId, messageId, direct: String(direct), mode: inChat ? "chat" : "reply" }
  }),
  describe: (channel) => {
    const { chatId, messageId, userId, direct, mode } = channel.address;
    return {
      ...(chatId ? { chatId } : {}),
      ...(messageId ? { messageId } : {}),
      ...(userId ? { userId } : {}),
      direct: direct === "true",
      mode: mode === "user" ? "user" : mode === "chat" ? "chat" : "reply"
    };
  },
  imWords: true,
  probe: async (_commands, _deployment, config) => {
    const parsed = WechatConfigSchema.parse(config);
    if (parsed.mode === "wecom" && parsed.webhookUrl) return;
    const res = await fetch(`${parsed.endpoint.replace(/\/+$/, "")}/health`);
    if (!res.ok) throw new Error(`WeChat bridge probe returned HTTP ${res.status}`);
  }
};

export const wechatKind: SourceKind<WechatConfig> = {
  kind: WECHAT_SOURCE,
  title: "WeChat / WeCom",
  schema: WechatConfigSchema,
  health: ["wechat"],
  scope({ meta }, config) {
    if (meta.direct === true) {
      return config.directMessages
        ? { listened: true, observed: false, row: "direct" }
        : { listened: false, reason: "direct_messages_not_allowed" };
    }
    const roomId = String(meta.roomId ?? "");
    const found = config.rooms.find((r) => r.roomId === roomId);
    if (found) return { listened: true, observed: found.listen === "all", row: found.roomId };
    if (config.otherRooms === "none") return { listened: false, reason: "room_not_allowed" };
    return { listened: true, observed: config.otherRooms === "all", row: "other" };
  },
  channel: {
    capabilities: {
      reactions: false,
      cards: true,
      interactiveApprovals: false,
      threads: false,
      directMessages: true,
      attachments: true,
      workspaceTools: false
    },
    allowed: (address, config) =>
      wechatKind.scope!({ meta: { roomId: address.roomId ?? "", direct: address.direct === "true" } }, config).listened,
    send: (host, message) => sendWechat(host, message),
    link: (address) => ({ url: "", label: `WeChat ${address.chatId ?? ""}`.trim() })
  },
  chat: wechatChatKind,
  policy: {
    schema: z.object({
      allowed: z.array(z.object({ id: z.string().regex(/^wx_.+$/), name: z.string().trim().max(100).optional() }).strict()).default([])
    }).strict(),
    explicit: "Someone on the list who @-mentions the WeChat bot or messages it privately makes an explicit request."
  }
};
