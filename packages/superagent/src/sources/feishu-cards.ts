/**
 * Cleanroom Feishu Interactive Card JSON 2.0 renderer and button callback handler.
 * Renders Swarm `RichCard` payloads into Feishu Card 2.0 (header color tones, two-column key-value grid,
 * collapsible long-tail details, link buttons, and interactive Approve/Reject buttons) with a 28 KB ceiling.
 */
import type { ActionApprovalBroker, ActionApprovalStatus } from "@swarm/broker";
import { RichCardSchema, type CardActionEvent, type CardActionResult, type CardTone, type RichCard } from "./adapter-contract.js";

export const FEISHU_CARD_MAX_BYTES = 28_000;
export const CARD_TAP_PREFIX = "cardtap-";

const TONE_COLOR: Record<CardTone, string> = {
  info: "blue",
  decide: "orange",
  done: "green",
  fail: "red",
  warn: "yellow"
};

const SETTLED_COLOR: Record<ActionApprovalStatus, string> = {
  pending: "orange",
  approved: "green",
  rejected: "grey",
  expired: "grey"
};

const SETTLED_BADGE: Record<ActionApprovalStatus, string> = {
  pending: "待处理",
  approved: "已批准",
  rejected: "已拒绝",
  expired: "已失效"
};

const COMPACT_VALUE_MAX_CHARS = 20;

export interface CardSettlement {
  status: ActionApprovalStatus;
  decidedBy?: string;
  at?: string;
}

/** Parses a loose unknown object into a validated `RichCard`, or undefined if not card-shaped. */
export function parseRichCard(raw: unknown): RichCard | undefined {
  const parsed = RichCardSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Renders a `RichCard` into a Feishu Interactive Card JSON 2.0 object.
 * Returns `null` when the serialized payload exceeds `FEISHU_CARD_MAX_BYTES` so callers fall back to plain Markdown.
 */
export function renderFeishuCard(card: RichCard, settlement?: CardSettlement): Record<string, unknown> | null {
  const elements: Record<string, unknown>[] = [];

  if (card.lines.length > 0) {
    elements.push({
      tag: "markdown",
      content: card.lines.slice(0, 40).join("\n")
    });
  }

  // Group compact label-value pairs into 2-column rows; long values span full width.
  let pendingHalf: Array<{ label: string; value: string }> = [];
  const flushHalf = (): void => {
    if (pendingHalf.length === 0) return;
    elements.push({
      tag: "column_set",
      flex_mode: "bisect",
      columns: pendingHalf.map((field) => ({
        tag: "column",
        width: "weighted",
        weight: 1,
        elements: [
          { tag: "markdown", content: `**${field.label}**\n${field.value}` }
        ]
      }))
    });
    pendingHalf = [];
  };

  for (const field of card.fields) {
    if (field.value.length <= COMPACT_VALUE_MAX_CHARS && !field.value.includes("\n")) {
      pendingHalf.push(field);
      if (pendingHalf.length === 2) flushHalf();
    } else {
      flushHalf();
      elements.push({
        tag: "markdown",
        content: `**${field.label}**: ${field.value}`
      });
    }
  }
  flushHalf();

  if (card.moreLines.length > 0) {
    elements.push({
      tag: "collapsible_panel",
      expanded: false,
      header: {
        title: {
          tag: "plain_text",
          content: card.moreLabel ?? `详细内容 (${card.moreLines.length} 行)`
        }
      },
      elements: [
        { tag: "markdown", content: card.moreLines.slice(0, 80).join("\n") }
      ]
    });
  }

  if (settlement && settlement.status !== "pending") {
    const meta = [
      `状态：**${SETTLED_BADGE[settlement.status]}**`,
      ...(settlement.decidedBy ? [`操作人：${settlement.decidedBy}`] : []),
      ...(settlement.at ? [`时间：${settlement.at.slice(0, 19).replace("T", " ")}Z`] : [])
    ].join(" · ");
    elements.push({ tag: "hr" }, { tag: "markdown", content: meta });
  } else if (card.actions.length > 0) {
    elements.push({
      tag: "column_set",
      flex_mode: "none",
      columns: card.actions.map((action) => ({
        tag: "column",
        width: "auto",
        elements: [
          {
            tag: "button",
            text: { tag: "plain_text", content: action.label },
            type: action.style === "primary" ? "primary" : action.style === "danger" ? "danger" : "default",
            value: {
              action_id: action.id,
              ...(action.approvalId ? { approval_id: action.approvalId } : {}),
              ...(action.approvalCode ? { approval_code: action.approvalCode } : {}),
              ...(action.decision ? { decision: action.decision } : {}),
              ...(action.payload ?? {})
            }
          }
        ]
      }))
    });
  }

  if (card.links.length > 0) {
    elements.push({
      tag: "column_set",
      flex_mode: "none",
      columns: card.links.map((link) => ({
        tag: "column",
        width: "auto",
        elements: [
          {
            tag: "button",
            text: { tag: "plain_text", content: link.label },
            type: "default",
            behaviors: [{ type: "open_url", default_url: link.url }]
          }
        ]
      }))
    });
  }

  const template = settlement ? SETTLED_COLOR[settlement.status] : TONE_COLOR[card.tone];
  const titleText = settlement && settlement.status !== "pending"
    ? `${card.title}（${SETTLED_BADGE[settlement.status]}）`
    : card.title;

  const doc: Record<string, unknown> = {
    schema: "2.0",
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template,
      title: { tag: "plain_text", content: titleText },
      ...(card.subtitle ? { subtitle: { tag: "plain_text", content: card.subtitle } } : {})
    },
    body: { elements }
  };

  if (Buffer.byteLength(JSON.stringify(doc), "utf8") > FEISHU_CARD_MAX_BYTES) {
    return null;
  }
  return doc;
}

/** Helper to construct a standard Swarm approval `RichCard` with Approve/Reject interactive buttons. */
export function buildApprovalCard(input: {
  approvalId: string;
  approvalCode: string;
  tool: string;
  summary: string;
  taskId: string;
  spaceId?: string;
}): RichCard {
  return RichCardSchema.parse({
    id: input.approvalId,
    tone: "decide",
    title: `操作审批 · ${input.approvalCode}`,
    subtitle: input.tool,
    lines: [input.summary],
    fields: [
      { label: "审批码", value: input.approvalCode },
      { label: "任务 ID", value: input.taskId },
      ...(input.spaceId ? [{ label: "空间", value: input.spaceId }] : [])
    ],
    actions: [
      {
        id: "approve",
        label: "批准",
        style: "primary",
        approvalId: input.approvalId,
        approvalCode: input.approvalCode,
        decision: "approved"
      },
      {
        id: "reject",
        label: "拒绝",
        style: "danger",
        approvalId: input.approvalId,
        approvalCode: input.approvalCode,
        decision: "rejected"
      }
    ],
    allowInGroup: true
  });
}

/**
 * Parses an incoming Feishu `card.action.trigger` Event 2.0 payload or direct card callback JSON
 * into a normalized `CardActionEvent`. Returns `undefined` for non-card events (such as `im.message.receive_v1`).
 */
export function parseFeishuCardTriggerEvent(raw: unknown): CardActionEvent | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const header = obj.header && typeof obj.header === "object" ? obj.header as Record<string, unknown> : undefined;
  const eventType = typeof header?.event_type === "string" ? header.event_type : undefined;
  if (eventType && eventType !== "card.action.trigger") return undefined;

  const container = (obj.event && typeof obj.event === "object" && !Array.isArray(obj.event))
    ? obj.event as Record<string, unknown>
    : obj;
  const action = container.action && typeof container.action === "object" && !Array.isArray(container.action)
    ? container.action as Record<string, unknown>
    : undefined;
  const value = action?.value && typeof action.value === "object" && !Array.isArray(action.value)
    ? action.value as Record<string, unknown>
    : (eventType === "card.action.trigger" ? container : undefined);
  if (!value) return undefined;

  const approvalId = typeof value.approval_id === "string" ? value.approval_id
    : typeof value.approvalId === "string" ? value.approvalId : undefined;
  const approvalCode = typeof value.approval_code === "string" ? value.approval_code
    : typeof value.approvalCode === "string" ? value.approvalCode : undefined;
  const rawDecision = value.decision;
  const decision = rawDecision === "approved" || rawDecision === "rejected" ? rawDecision : undefined;
  const actionId = typeof value.action_id === "string" ? value.action_id
    : typeof value.actionId === "string" ? value.actionId
      : decision ?? "";
  if (!eventType && !approvalId && !approvalCode) return undefined;

  const operator = container.operator && typeof container.operator === "object"
    ? container.operator as Record<string, unknown>
    : undefined;
  const operatorId = typeof operator?.open_id === "string" ? operator.open_id
    : typeof operator?.user_id === "string" ? operator.user_id
      : typeof container.operatorId === "string" ? container.operatorId : "";
  if (!operatorId) return undefined;

  const context = container.context && typeof container.context === "object"
    ? container.context as Record<string, unknown>
    : undefined;
  const messageId = typeof context?.open_message_id === "string" ? context.open_message_id
    : typeof container.open_message_id === "string" ? container.open_message_id : undefined;
  const chatId = typeof context?.open_chat_id === "string" ? context.open_chat_id
    : typeof container.open_chat_id === "string" ? container.open_chat_id : undefined;

  return {
    source: "feishu",
    actionId: actionId || "card_action",
    operatorId,
    ...(typeof operator?.name === "string" ? { operatorName: operator.name } : {}),
    ...(messageId ? { messageId } : {}),
    ...(chatId ? { chatId } : {}),
    ...(approvalId ? { approvalId } : {}),
    ...(approvalCode ? { approvalCode } : {}),
    ...(decision ? { decision } : {}),
    raw: obj
  };
}

/**
 * Handles a Feishu `card.action.trigger` callback:
 * verifies the operator is authorized, settles the `ActionApprovalBroker` idempotently,
 * and returns a redrawn Card 2.0 object + toast message + synthetic inbound command.
 */
export function handleFeishuCardAction(
  broker: ActionApprovalBroker,
  event: CardActionEvent,
  isOwner: (operatorId: string) => boolean
): CardActionResult {
  const target = event.approvalId ?? event.approvalCode;
  if (!target || !event.decision) {
    return { handled: false, authorized: true, toast: "无效的卡片操作载荷" };
  }
  const existing = broker.get(target);
  if (!existing) {
    return { handled: true, authorized: true, toast: "未找到对应的审批记录或已清理", status: "expired" };
  }
  if (existing.ownerOnly && !isOwner(event.operatorId)) {
    return {
      handled: true,
      authorized: false,
      toast: "仅管理员（Owner）可操作此审批卡片",
      status: "unchanged"
    };
  }
  const { changed, approval } = broker.decide(target, event.decision, event.operatorName || event.operatorId);
  const finalRecord = approval ?? existing;
  const baseCard = event.card ?? buildApprovalCard({
    approvalId: finalRecord.id,
    approvalCode: finalRecord.code,
    tool: finalRecord.tool,
    summary: finalRecord.summary,
    taskId: finalRecord.taskId,
    spaceId: finalRecord.spaceId
  });
  const updatedCard = renderFeishuCard(baseCard, {
    status: finalRecord.status,
    decidedBy: finalRecord.decidedBy,
    at: finalRecord.decidedAt
  }) ?? undefined;

  const label = finalRecord.status === "approved" ? "批准" : finalRecord.status === "rejected" ? "拒绝" : "已失效";
  const toast = changed
    ? `已${label}（${finalRecord.code}）`
    : `该审批当前状态为「${SETTLED_BADGE[finalRecord.status]}」，无需重复操作`;

  return {
    handled: true,
    authorized: true,
    toast,
    status: finalRecord.status === "pending" ? "unchanged" : finalRecord.status,
    ...(updatedCard ? { updatedCard } : {}),
    syntheticMessageId: `${CARD_TAP_PREFIX}${finalRecord.code}-${Date.now()}`,
    syntheticText: `${label} ${finalRecord.code}`
  };
}
