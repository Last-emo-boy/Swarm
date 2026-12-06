/**
 * Cleanroom QQ Channel Adapter (OneBot v11 / HTTP JSON bridge).
 * Implements Swarm's `SourceKind` + `ChatKind` + `SourceChannel` contract with group/DM scoping,
 * CQ-code mention/image/file parsing, idempotent outbound messaging, and login health probing.
 */
import { z } from "zod/v4";
import type { OutboundMessage, Trigger } from "../core/index.js";
import { chatDirectory } from "../directory.js";
import { KV } from "../kv.js";
import type { ChatKind } from "./chat.js";
import type { AttachmentRef, SendHost, SourceKind } from "./kind.js";

export const QQ_SOURCE = "qq";

export const QqConfigSchema = z.object({
  endpoint: z.string().trim().default("http://127.0.0.1:5700"),
  accessToken: z.string().trim().optional(),
  botQq: z.string().regex(/^\d{5,15}$/).optional(),
  botName: z.string().trim().max(60).default("Swarm"),
  groups: z.array(z.object({
    groupId: z.string().regex(/^\d{5,15}$/),
    name: z.string().trim().max(60).optional(),
    listen: z.enum(["mentions", "all"]).default("mentions")
  }).strict()).default([]),
  directMessages: z.boolean().default(true),
  otherGroups: z.enum(["none", "mentions", "all"]).default("mentions")
}).strict();
export type QqConfig = z.infer<typeof QqConfigSchema>;

export interface OneBotMessageEvent {
  post_type?: string;
  message_type: "group" | "private";
  message_id: number | string;
  user_id: number | string;
  group_id?: number | string;
  raw_message?: string;
  message?: string;
  time?: number;
  sender?: { nickname?: string; card?: string };
}

const CQ_AT = /\[CQ:at,qq=(\d+|all)(?:,name=([^\]]*))?\]/g;
const CQ_IMAGE = /\[CQ:image,[^\]]*(?:file|url)=([^,\]]+)[^\]]*\]/g;
const CQ_FILE = /\[CQ:file,[^\]]*(?:file|name)=([^,\]]+)[^\]]*\]/g;

/** Extracts image and file references from OneBot CQ-code text. */
export function qqAttachments(text: string): AttachmentRef[] {
  const out: AttachmentRef[] = [];
  for (const match of text.matchAll(CQ_IMAGE)) {
    if (match[1]) out.push({ file_key: match[1], type: "image" });
  }
  for (const match of text.matchAll(CQ_FILE)) {
    if (match[1]) out.push({ file_key: match[1], type: "file", name: match[1] });
  }
  return out;
}

/** Converts a OneBot v11 message event into a Swarm `Trigger`. */
export function parseQqEvent(event: OneBotMessageEvent, botQq?: string): Trigger | undefined {
  if (event.post_type && event.post_type !== "message") return undefined;
  const userId = `qq_${String(event.user_id)}`;
  const isDirect = event.message_type === "private";
  const groupId = !isDirect && event.group_id !== undefined ? `qqg_${String(event.group_id)}` : undefined;
  const chatId = groupId ?? `qqdm_${String(event.user_id)}`;
  const raw = String(event.raw_message ?? event.message ?? "");

  const mentions: Array<{ id: string; name: string }> = [];
  let mentionedBot = false;
  const cleanText = raw.replace(CQ_AT, (_whole, targetQq: string, name?: string) => {
    if (botQq && targetQq === botQq) mentionedBot = true;
    const label = name?.trim() || targetQq;
    mentions.push({ id: targetQq === "all" ? "all" : `qq_${targetQq}`, name: label });
    return `@${label}`;
  }).trim();

  const messageId = String(event.message_id);
  const at = event.time ? new Date(event.time * 1000).toISOString() : new Date().toISOString();
  const senderName = event.sender?.card?.trim() || event.sender?.nickname?.trim() || userId;

  return {
    id: `qq:${messageId}`,
    source: QQ_SOURCE,
    threads: [{ source: QQ_SOURCE, id: chatId }],
    actor: { source: QQ_SOURCE, id: userId, name: senderName },
    human: !botQq || String(event.user_id) !== botQq,
    addressed: isDirect ? "direct" : mentionedBot ? "mention" : undefined,
    at,
    text: cleanText,
    channel: {
      source: QQ_SOURCE,
      thread: `${QQ_SOURCE}:${chatId}`,
      address: {
        chatId,
        ...(groupId ? { groupId: String(event.group_id) } : {}),
        userId: String(event.user_id),
        messageId,
        direct: String(isDirect),
        mode: isDirect ? "user" : "reply"
      }
    },
    meta: {
      chatId,
      ...(groupId ? { groupId: String(event.group_id) } : {}),
      messageId,
      direct: isDirect,
      mentioned: mentionedBot,
      mentions
    }
  };
}

export type QqFetch = typeof fetch;

async function callOneBot(
  config: QqConfig,
  action: string,
  body: Record<string, unknown>,
  fetchImpl: QqFetch = fetch
): Promise<Record<string, unknown>> {
  const base = config.endpoint.replace(/\/+$/, "");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (config.accessToken) headers.authorization = `Bearer ${config.accessToken}`;
  const res = await fetchImpl(`${base}/${action}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error(`OneBot ${action} failed with HTTP ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

/** Sends an outbound Swarm message to a QQ group or direct user via OneBot v11 HTTP API. */
export async function sendQq(
  host: SendHost<QqConfig>,
  message: OutboundMessage,
  fetchImpl: QqFetch = fetch
): Promise<"sent" | "gone"> {
  const { groupId, userId, direct, mode } = message.channel.address;
  const isPrivate = direct === "true" || mode === "user" || !groupId;
  const action = isPrivate ? "send_private_msg" : "send_group_msg";
  const payload = isPrivate
    ? { user_id: Number(userId), message: message.text }
    : { group_id: Number(groupId), message: message.text };
  if (isPrivate && !userId) throw new Error("Missing QQ user_id");
  const answer = await callOneBot(host.config, action, payload, fetchImpl);
  const remoteId = (answer.data as { message_id?: number | string } | undefined)?.message_id;
  if (remoteId !== undefined) {
    host.posted?.({ messageId: String(remoteId), chatId: message.channel.address.chatId });
  }
  return "sent";
}

export const qqChatKind: ChatKind = {
  source: QQ_SOURCE,
  platform: "QQ",
  agent: (_deployment, config) => {
    const parsed = QqConfigSchema.safeParse(config);
    if (!parsed.success || !parsed.data.botQq) return undefined;
    const id = `qq_${parsed.data.botQq}`;
    return { id, name: parsed.data.botName, ownIds: [id, parsed.data.botQq] };
  },
  directory: chatDirectory({
    source: QQ_SOURCE,
    direct: (state) => state.get(KV.sources.labels(QQ_SOURCE)) as Record<string, boolean> | undefined,
    personKey: (id) => /^qq_\d+$/.test(id),
    chatKey: (id) => /^qq(?:g|dm)_\d+$/.test(id)
  }),
  thread: (chatId) => ({ source: QQ_SOURCE, id: chatId }),
  chat: (chatId) => ({ source: QQ_SOURCE, thread: `${QQ_SOURCE}:${chatId}`, address: { chatId, mode: "chat" } }),
  user: (userId) => ({ source: QQ_SOURCE, thread: `${QQ_SOURCE}:qqdm_${userId.replace(/^qq_/, "")}`, address: { userId: userId.replace(/^qq_/, ""), direct: "true", mode: "user" } }),
  update: (chatId, messageId, direct, inChat) => ({
    source: QQ_SOURCE,
    thread: `${QQ_SOURCE}:${chatId}`,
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
    const parsed = QqConfigSchema.parse(config);
    await callOneBot(parsed, "get_login_info", {});
  }
};

export const qqKind: SourceKind<QqConfig> = {
  kind: QQ_SOURCE,
  title: "QQ (OneBot v11)",
  schema: QqConfigSchema,
  health: ["qq"],
  scope({ meta }, config) {
    if (meta.direct === true) {
      return config.directMessages
        ? { listened: true, observed: false, row: "direct" }
        : { listened: false, reason: "direct_messages_not_allowed" };
    }
    const rawGroup = String(meta.groupId ?? "");
    const found = config.groups.find((g) => g.groupId === rawGroup);
    if (found) return { listened: true, observed: found.listen === "all", row: found.groupId };
    if (config.otherGroups === "none") return { listened: false, reason: "group_not_allowed" };
    return { listened: true, observed: config.otherGroups === "all", row: "other" };
  },
  channel: {
    capabilities: {
      reactions: false,
      cards: false,
      interactiveApprovals: false,
      threads: false,
      directMessages: true,
      attachments: true,
      workspaceTools: false
    },
    allowed: (address, config) =>
      qqKind.scope!({ meta: { groupId: address.groupId ?? "", direct: address.direct === "true" } }, config).listened,
    send: (host, message) => sendQq(host, message),
    link: (address) => ({ url: "", label: `QQ ${address.chatId ?? ""}`.trim() })
  },
  chat: qqChatKind,
  policy: {
    schema: z.object({
      allowed: z.array(z.object({ id: z.string().regex(/^qq_\d+$/), name: z.string().trim().max(100).optional() }).strict()).default([])
    }).strict(),
    explicit: "Someone on the list who @-mentions the QQ bot or messages it privately makes an explicit request."
  }
};
