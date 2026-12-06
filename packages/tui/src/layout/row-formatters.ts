import { renderMarkdownLines } from "../markdown-rendering.js";
import type { TuiColorRef } from "../theme.js";
import { toolGroupSummary } from "../conversation-transcript.js";
import { type ConversationLine, type ConversationLineSpan, type ConversationMessage, type ConversationRenderEntry, type ConversationRenderOptions, isToolRow, TOOL_INDENT, VERB_WIDTH } from "./types.js";
import { conversationMessageContent, detailLines, firstNonEmptyLine, formatSeconds, isConversationMessageExpanded, markdownBodyColor, markSelectedLines, startsBlock, toolGlyph, toolGroupFoldKey, wrapConversationLine } from "./wrap-measure.js";

export function conversationRenderedLineCount(
  messages: ConversationMessage[],
  columns?: number,
  options?: ConversationRenderOptions
): number {
  return renderConversationLines(messages, columns, options).length;
}

export function conversationMessageRenderedLineCount(message: ConversationMessage, columns?: number): number {
  return renderConversationLines([message], columns).length;
}

export function renderConversationMessageLines(
  message: ConversationMessage,
  columns?: number,
  options: ConversationRenderOptions = {},
  messageIndex = 0
): ConversationLine[] {
  return renderConversationMessage(message, messageIndex, options)
    .flatMap((line) => wrapConversationLine(line, columns));
}

export function conversationAppendRenderedLineCount(input: {
  message: ConversationMessage;
  columns?: number;
  startsUnseenSection?: boolean;
}): number {
  return conversationMessageRenderedLineCount(input.message, input.columns) + (input.startsUnseenSection ? 1 : 0);
}

/**
 * How the transcript renders: a run of two or more tool calls that something follows (the answer, the next prompt) is
 * settled and folds into one line until it is expanded, or holds the selected or searched row.
 */
export function conversationRenderPlan(
  messages: readonly ConversationMessage[],
  options: { expandedMessageKeys?: ReadonlySet<string>; reveal?: ReadonlyArray<number | undefined> } = {}
): ConversationRenderEntry[] {
  const entries: ConversationRenderEntry[] = [];
  let index = 0;
  while (index < messages.length) {
    if (isToolRow(messages[index])) {
      let end = index;
      while (end + 1 < messages.length && isToolRow(messages[end + 1])) {
        end += 1;
      }
      if (end > index && end + 1 < messages.length) {
        const indices = Array.from({ length: end - index + 1 }, (_, offset) => index + offset);
        const revealed = options.reveal?.some((target) => target !== undefined && target > index && target <= end) ?? false;
        entries.push({
          kind: "group",
          first: index,
          indices,
          expanded: revealed || Boolean(options.expandedMessageKeys?.has(toolGroupFoldKey(messages[index]!, index)))
        });
        index = end + 1;
        continue;
      }
    }
    entries.push({ kind: "message", index });
    index += 1;
  }
  return entries;
}

/** The lines of a folded or unfolded group of tool calls: its summary line, then its rows when unfolded. */
export function renderToolGroupLines(
  messages: readonly ConversationMessage[],
  entry: Extract<ConversationRenderEntry, { kind: "group" }>,
  columns: number | undefined,
  options: ConversationRenderOptions = {}
): ConversationLine[] {
  const rows = entry.indices.map((index) => messages[index]!);
  const summary = toolGroupSummary(rows);
  const failures = [
    summary.failed ? `${summary.failed} failed` : "",
    summary.denied ? `${summary.denied} denied` : ""
  ].filter(Boolean).join(" · ");
  const marker = entry.expanded ? "▾" : "▸";
  const text = `${TOOL_INDENT}${marker} ${summary.text}${failures ? ` · ${failures}` : ""}`;
  const header: ConversationLine = {
    key: `group:${entry.first}`,
    role: "system",
    messageIndex: entry.first,
    text,
    kind: "paragraph",
    continuationPrefix: `${TOOL_INDENT}  `,
    spans: [
      { text: `${TOOL_INDENT}${marker} `, color: "text.muted" },
      { text: summary.text, color: "text.muted" },
      ...(failures ? [{ text: ` · ${failures}`, color: "status.danger" } satisfies ConversationLineSpan] : [])
    ]
  };
  const lines = [header, ...(entry.expanded ? entry.indices.flatMap((index) =>
    renderConversationMessage(messages[index]!, index, options, { spaced: false })) : [])];
  return markSelectedLines([header], entry.first, options).concat(lines.slice(1))
    .flatMap((line) => wrapConversationLine(line, columns));
}

function renderConversationMessage(
  message: ConversationMessage,
  index: number,
  options: ConversationRenderOptions,
  layout: { spaced?: boolean } = {}
): ConversationLine[] {
  const lines = isToolRow(message)
    ? renderToolRow(message, index, options)
    : message.kind && message.kind !== "message" && message.kind !== "command"
      ? renderNoticeRow(message, index, options)
      : renderTextMessage(message, index);
  if (lines.length === 0) {
    return [];
  }
  const spaced = (layout.spaced ?? true) && index > 0 && startsBlock(message)
    ? [{ key: `${message.role}:${index}:space`, role: message.role, messageIndex: index, text: "", kind: "blank" as const }, ...lines]
    : lines;
  return markSelectedLines(spaced, index, options);
}

function renderTextMessage(message: ConversationMessage, index: number): ConversationLine[] {
  const markdownLines = renderMarkdownLines(conversationMessageContent(message));
  const baseKey = `${message.role}:${index}`;
  const marker = message.role === "user"
    ? "› "
    : message.role === "system"
      ? message.status === "error" ? "✗ " : message.status === "warning" ? "! " : "· "
      : "";
  const markerColor: TuiColorRef = message.role === "user"
    ? "brand.focus"
    : message.status === "error" ? "status.danger" : message.status === "warning" ? "status.warning" : "text.muted";
  const indent = " ".repeat(marker.length);
  const lines: ConversationLine[] = markdownLines.map((line, lineIndex) => {
    if (line.kind === "blank") {
      return { key: `${baseKey}:${lineIndex}`, role: message.role, messageIndex: index, text: "", kind: "blank" };
    }
    const prefix = lineIndex === 0 ? marker : indent;
    return {
      key: `${baseKey}:${lineIndex}`,
      role: message.role,
      messageIndex: index,
      text: `${prefix}${line.text}`,
      firstPrefixText: prefix,
      continuationPrefix: line.kind === "list" ? `${indent}${line.text.match(/^\s*/u)?.[0] ?? ""}  ` : indent,
      spans: [
        ...(prefix ? [{ text: prefix, color: lineIndex === 0 ? markerColor : "text.muted", bold: lineIndex === 0 } satisfies ConversationLineSpan] : []),
        { text: line.text, color: markdownBodyColor(message.role, line, "text.primary"), dim: line.dim }
      ],
      kind: line.kind,
      bold: line.bold,
      dim: line.dim
    };
  });
  if (message.footer) {
    const color: TuiColorRef = message.footer.status === "error"
      ? "status.danger"
      : message.footer.status === "warning" ? "status.warning" : "text.muted";
    lines.push({
      key: `${baseKey}:footer`,
      role: message.role,
      messageIndex: index,
      text: message.footer.text,
      kind: "paragraph",
      continuationPrefix: "",
      spans: [{ text: message.footer.text, color }]
    });
  }
  return lines;
}

function renderToolRow(message: ConversationMessage, index: number, options: ConversationRenderOptions): ConversationLine[] {
  const tool = message.tool!;
  const glyph = toolGlyph(message);
  const suffix = [
    tool.approval === "approved" ? "approved" : tool.approval === "denied" ? "denied" : tool.approval === "pending" ? "waiting for approval" : "",
    tool.note ?? "",
    tool.ms !== undefined && tool.ms >= 2_000 ? formatSeconds(tool.ms) : ""
  ].filter(Boolean).join(" · ");
  const verb = tool.verb.padEnd(VERB_WIDTH);
  const lead = `${TOOL_INDENT}${glyph.text} `;
  const text = `${lead}${verb}${tool.target}${suffix ? ` · ${suffix}` : ""}`;
  const row: ConversationLine = {
    key: `tool:${index}`,
    role: message.role,
    messageIndex: index,
    text,
    firstPrefixText: lead,
    continuationPrefix: " ".repeat(lead.length + VERB_WIDTH),
    kind: "paragraph",
    spans: [
      { text: TOOL_INDENT },
      { text: `${glyph.text} `, color: glyph.color },
      { text: verb, color: "text.primary", bold: true },
      { text: tool.target, color: "text.primary" },
      ...(suffix ? [{ text: ` · ${suffix}`, color: message.status === "error" || tool.approval === "denied" ? "status.danger" : "text.muted" } satisfies ConversationLineSpan] : [])
    ]
  };
  if (!isConversationMessageExpanded(message, index, options)) {
    return [row];
  }
  return [row, ...detailLines(message, index)];
}

/** Thinking, approvals, progress and old-style results from sessions recorded before tool rows: one quiet line each. */
function renderNoticeRow(message: ConversationMessage, index: number, options: ConversationRenderOptions): ConversationLine[] {
  const expanded = isConversationMessageExpanded(message, index, options);
  const text = firstNonEmptyLine(message.preview ?? message.brief) || firstNonEmptyLine(message.detail) || message.brief;
  if (!text) {
    return [];
  }
  const glyph = message.status === "error" ? "✗" : message.status === "warning" ? "!" : message.status === "success" ? "✓" : "·";
  const color: TuiColorRef = message.status === "error" ? "status.danger" : message.status === "warning" ? "status.warning" : "text.muted";
  const lead = `${message.kind === "tool_result" || message.kind === "tool_use" ? TOOL_INDENT : ""}${glyph} `;
  const row: ConversationLine = {
    key: `${message.kind}:${index}`,
    role: message.role,
    messageIndex: index,
    text: `${lead}${text}`,
    firstPrefixText: lead,
    continuationPrefix: " ".repeat(lead.length),
    kind: "paragraph",
    spans: [{ text: lead, color }, { text, color: "text.muted" }]
  };
  return expanded ? [row, ...detailLines(message, index)] : [row];
}

export function renderConversationLines(
  messages: ConversationMessage[],
  columns?: number,
  options: ConversationRenderOptions = {}
): ConversationLine[] {
  const plan = conversationRenderPlan(messages, {
    expandedMessageKeys: options.expandedMessageKeys,
    reveal: [options.selectedMessageIndex, options.searchMatchMessageIndex]
  });
  const rawLines = plan.flatMap((entry) => entry.kind === "group"
    ? renderToolGroupLines(messages, entry, undefined, options)
    : renderConversationMessage(messages[entry.index]!, entry.index, options));
  const withDivider = insertUnseenDivider(rawLines, messages.length, options);
  return withDivider.flatMap((line) => wrapConversationLine(line, columns));
}

function insertUnseenDivider(
  lines: ConversationLine[],
  messageCount: number,
  options: ConversationRenderOptions
): ConversationLine[] {
  const unseenStartIndex = options.unseenStartIndex;
  const newMessageCount = Math.max(0, options.newMessageCount ?? 0);
  if (
    unseenStartIndex === undefined ||
    newMessageCount <= 0 ||
    unseenStartIndex < 0 ||
    unseenStartIndex >= messageCount
  ) {
    return lines;
  }
  const insertAt = lines.findIndex((line) =>
    line.messageIndex !== undefined && line.messageIndex >= unseenStartIndex
  );
  if (insertAt < 0) {
    return lines;
  }
  return [
    ...lines.slice(0, insertAt),
    unseenDividerLine(unseenStartIndex, newMessageCount),
    ...lines.slice(insertAt)
  ];
}

function unseenDividerLine(unseenStartIndex: number, newMessageCount: number): ConversationLine {
  const count = Math.max(1, newMessageCount);
  return {
    key: `transcript:unseen-divider:${unseenStartIndex}`,
    role: "system",
    text: `── ${count} new message${count === 1 ? "" : "s"} ──`,
    kind: "divider",
    dim: true
  };
}
