/**
 * Cleanroom native WebChat Channel Adapter & in-process room hub.
 * Powers the Swarm Gateway Web Dashboard chat console using the exact same `SourceKind` / `ChatKind` /
 * `SourceChannel` contract as Feishu, QQ, and WeChat — with native RichCard support and zero external deps.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod/v4";
import type { OutboundMessage, Trigger } from "../core/index.js";
import { chatDirectory } from "../directory.js";
import { KV } from "../kv.js";
import type { ChatKind } from "./chat.js";
import type { SourceKind } from "./kind.js";

export const WEBCHAT_SOURCE = "webchat";

export const WebchatConfigSchema = z.object({
  botName: z.string().trim().max(60).default("Swarm"),
  defaultRoom: z.string().trim().min(1).default("general"),
  maxHistoryPerRoom: z.number().int().min(10).max(2000).default(200)
}).strict();
export type WebchatConfig = z.infer<typeof WebchatConfigSchema>;

export interface WebChatMessage {
  id: string;
  roomId: string;
  direction: "inbound" | "outbound";
  authorId: string;
  authorName: string;
  text: string;
  card?: Record<string, unknown>;
  at: string;
}

export type WebChatListener = (message: WebChatMessage) => void;

export class WebChatHub {
  private readonly rooms = new Map<string, WebChatMessage[]>();
  private readonly listeners = new Set<WebChatListener>();

  constructor(private readonly maxHistory = 200) {}

  private push(message: WebChatMessage): WebChatMessage {
    const list = this.rooms.get(message.roomId) ?? [];
    list.push(message);
    if (list.length > this.maxHistory) list.splice(0, list.length - this.maxHistory);
    this.rooms.set(message.roomId, list);
    for (const listener of this.listeners) listener(message);
    return message;
  }

  /** Submits an inbound message from a human user in the Web Dashboard and returns its Trigger. */
  submit(input: {
    roomId?: string;
    userId: string;
    userName?: string;
    text: string;
  }): { message: WebChatMessage; trigger: Trigger } {
    const roomId = input.roomId?.trim() || "general";
    const id = `wc_${randomUUID().slice(0, 12)}`;
    const at = new Date().toISOString();
    const authorId = input.userId.startsWith("web_") ? input.userId : `web_${input.userId}`;
    const authorName = input.userName?.trim() || input.userId;
    const message = this.push({
      id,
      roomId,
      direction: "inbound",
      authorId,
      authorName,
      text: input.text.trim(),
      at
    });
    const chatId = `wcroom_${roomId}`;
    const trigger: Trigger = {
      id: `webchat:${id}`,
      source: WEBCHAT_SOURCE,
      threads: [{ source: WEBCHAT_SOURCE, id: chatId }],
      actor: { source: WEBCHAT_SOURCE, id: authorId, name: authorName },
      human: true,
      addressed: "direct",
      at,
      text: message.text,
      channel: {
        source: WEBCHAT_SOURCE,
        thread: `${WEBCHAT_SOURCE}:${chatId}`,
        address: { chatId, roomId, messageId: id, direct: "true", mode: "reply" }
      },
      meta: { chatId, roomId, messageId: id, direct: true }
    };
    return { message, trigger };
  }

  /** Records an outbound agent reply or RichCard into the room buffer and notifies live subscribers. */
  deliver(outbound: OutboundMessage): WebChatMessage {
    const roomId = outbound.channel.address.roomId || outbound.channel.address.chatId?.replace(/^wcroom_/, "") || "general";
    return this.push({
      id: outbound.id,
      roomId,
      direction: "outbound",
      authorId: "web_swarm",
      authorName: "Swarm",
      text: outbound.text,
      ...(outbound.card ? { card: outbound.card } : {}),
      at: new Date().toISOString()
    });
  }

  history(roomId = "general", limit = 50): WebChatMessage[] {
    const list = this.rooms.get(roomId) ?? [];
    return list.slice(-Math.max(1, limit));
  }

  listRooms(): string[] {
    return [...this.rooms.keys()].sort();
  }

  subscribe(listener: WebChatListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
}

export const defaultWebChatHub = new WebChatHub();

export const webchatChatKind: ChatKind = {
  source: WEBCHAT_SOURCE,
  platform: "WebChat",
  agent: (_deployment, config) => {
    const parsed = WebchatConfigSchema.safeParse(config);
    return { id: "web_swarm", name: parsed.success ? parsed.data.botName : "Swarm", ownIds: ["web_swarm"] };
  },
  directory: chatDirectory({
    source: WEBCHAT_SOURCE,
    direct: (state) => state.get(KV.sources.labels(WEBCHAT_SOURCE)) as Record<string, boolean> | undefined,
    personKey: (id) => id.startsWith("web_"),
    chatKey: (id) => id.startsWith("wcroom_")
  }),
  thread: (chatId) => ({ source: WEBCHAT_SOURCE, id: chatId }),
  chat: (chatId) => ({ source: WEBCHAT_SOURCE, thread: `${WEBCHAT_SOURCE}:${chatId}`, address: { chatId, roomId: chatId.replace(/^wcroom_/, ""), mode: "chat" } }),
  user: (userId) => ({ source: WEBCHAT_SOURCE, thread: `${WEBCHAT_SOURCE}:wcroom_${userId}`, address: { chatId: `wcroom_${userId}`, roomId: userId, userId, direct: "true", mode: "user" } }),
  update: (chatId, messageId, direct, inChat) => ({
    source: WEBCHAT_SOURCE,
    thread: `${WEBCHAT_SOURCE}:${chatId}`,
    address: { chatId, roomId: chatId.replace(/^wcroom_/, ""), messageId, direct: String(direct), mode: inChat ? "chat" : "reply" }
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
  probe: async () => {}
};

export function createWebchatKind(hub: WebChatHub = defaultWebChatHub): SourceKind<WebchatConfig> {
  return {
    kind: WEBCHAT_SOURCE,
    title: "WebChat (Gateway Dashboard)",
    schema: WebchatConfigSchema,
    health: ["webchat"],
    scope: () => ({ listened: true, observed: false, row: "direct" }),
    channel: {
      capabilities: {
        reactions: false,
        cards: true,
        interactiveApprovals: true,
        threads: true,
        directMessages: true,
        attachments: false,
        workspaceTools: false
      },
      send: async (host, message) => {
        const posted = hub.deliver(message);
        host.posted?.({ messageId: posted.id, chatId: message.channel.address.chatId });
        return "sent";
      },
      link: (address) => ({ url: `/dashboard?room=${encodeURIComponent(address.roomId ?? "general")}`, label: "WebChat" })
    },
    chat: webchatChatKind,
    policy: {
      schema: z.object({
        allowed: z.array(z.object({ id: z.string().regex(/^web_.+$/), name: z.string().trim().max(100).optional() }).strict()).default([])
      }).strict(),
      explicit: "Messages submitted via the authenticated Web Dashboard are explicit requests."
    }
  };
}

export const webchatKind = createWebchatKind(defaultWebChatHub);
