/**
 * Unified cleanroom Channel Adapter contract types shared across Feishu, QQ, WeChat, WebChat, and Gateway.
 * Defines structured RichCards, interactive card action callbacks, reactions, and scope diagnostics.
 */
import { z } from "zod/v4";

export const CardToneSchema = z.enum(["info", "decide", "done", "fail", "warn"]);
export type CardTone = z.infer<typeof CardToneSchema>;

export const RichCardFieldSchema = z.object({
  label: z.string().trim().min(1).max(60),
  value: z.string().trim().max(400)
}).strict();
export type RichCardField = z.infer<typeof RichCardFieldSchema>;

export const RichCardLinkSchema = z.object({
  label: z.string().trim().min(1).max(60),
  url: z.url()
}).strict();
export type RichCardLink = z.infer<typeof RichCardLinkSchema>;

export const RichCardActionSchema = z.object({
  id: z.string().trim().min(1).max(80),
  label: z.string().trim().min(1).max(40),
  style: z.enum(["primary", "danger", "default"]).default("default"),
  approvalId: z.string().trim().min(1).optional(),
  approvalCode: z.string().trim().min(1).optional(),
  decision: z.enum(["approved", "rejected"]).optional(),
  payload: z.record(z.string(), z.string()).optional()
}).strict();
export type RichCardAction = z.infer<typeof RichCardActionSchema>;

export const RichCardSchema = z.object({
  id: z.string().trim().min(1).optional(),
  tone: CardToneSchema.default("info"),
  title: z.string().trim().min(1).max(160),
  subtitle: z.string().trim().max(240).optional(),
  lines: z.array(z.string()).default([]),
  fields: z.array(RichCardFieldSchema).default([]),
  moreLines: z.array(z.string()).default([]),
  moreLabel: z.string().trim().max(60).optional(),
  links: z.array(RichCardLinkSchema).default([]),
  actions: z.array(RichCardActionSchema).default([]),
  /** When true, card may be delivered in group chats (e.g., approval request); otherwise cards target direct/owner chats. */
  allowInGroup: z.boolean().default(false)
}).strict();
export type RichCard = z.infer<typeof RichCardSchema>;

export interface CardActionEvent {
  source: string;
  actionId: string;
  operatorId: string;
  operatorName?: string;
  messageId?: string;
  chatId?: string;
  approvalId?: string;
  approvalCode?: string;
  decision?: "approved" | "rejected";
  card?: RichCard;
  raw?: Record<string, unknown>;
}

export interface CardActionResult {
  handled: boolean;
  authorized: boolean;
  toast: string;
  status?: "approved" | "rejected" | "expired" | "unchanged";
  updatedCard?: Record<string, unknown>;
  syntheticMessageId?: string;
  syntheticText?: string;
}

export interface ChannelScopeItem {
  scope: string;
  domain: string;
  why: string;
  optional?: boolean;
}

export interface ChannelScopeAudit {
  source: string;
  ok: boolean;
  granted: string[];
  missing: ChannelScopeItem[];
  consoleUrl?: string;
  note?: string;
}

export interface ChannelAdapterCapabilities {
  reactions: boolean;
  cards: boolean;
  interactiveApprovals: boolean;
  threads: boolean;
  directMessages: boolean;
  attachments: boolean;
  workspaceTools: boolean;
}
