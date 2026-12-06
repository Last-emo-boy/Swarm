import type { MarkdownLine } from "../markdown-rendering.js";
import { displayWidth, sliceByDisplayWidth } from "@swarm/tui-renderer";
import type { TuiColorRef } from "../theme.js";
import { splitSearchHighlightText } from "@swarm/tui-renderer";
import { CONVERSATION_MIN_TRANSCRIPT_ROWS, CONVERSATION_PROMPT_CHROME_ROWS, type ConversationLine, type ConversationLineSpan, type ConversationMessage, type ConversationRenderOptions, TOOL_INDENT } from "./types.js";

export function normalizeConversationScrollOffset(totalLines: number, viewportLines: number, scrollOffset: number): number {
  const maxOffset = Math.max(0, totalLines - Math.max(1, viewportLines));
  return Math.max(0, Math.min(maxOffset, Math.floor(scrollOffset)));
}

export function conversationMessageFoldKey(message: ConversationMessage, index: number): string {
  return [
    index,
    message.role,
    message.kind ?? "message",
    message.title ?? "",
    message.id ?? message.brief.slice(0, 120)
  ].join("|");
}

export function isFoldableConversationMessage(message: ConversationMessage): boolean {
  return message.kind === "thinking" ||
    message.kind === "tool_use" ||
    message.kind === "tool_result" ||
    message.kind === "approval" ||
    message.kind === "progress";
}

/** The fold key of the tool-call group that starts at `index`. */
export function toolGroupFoldKey(message: ConversationMessage, index: number): string {
  return `group|${conversationMessageFoldKey(message, index)}`;
}

/** User turns and answers start a block, set off from what came before by a blank line. */
export function startsBlock(message: ConversationMessage): boolean {
  if (message.role === "user") {
    return true;
  }
  return message.role === "assistant" && (message.kind === undefined || message.kind === "message");
}

export function toolGlyph(message: ConversationMessage): { text: string; color: TuiColorRef } {
  if (message.tool?.approval === "denied" || message.status === "error") {
    return { text: "✗", color: "status.danger" };
  }
  if (message.tool?.approval === "pending" || message.status === "pending") {
    return { text: "?", color: "status.pending" };
  }
  if (message.status === "warning") {
    return { text: "!", color: "status.warning" };
  }
  if (message.status === "success") {
    return { text: "✓", color: "status.success" };
  }
  return { text: "○", color: "status.running" };
}

/** An expanded row's detail, indented under it and kept short; Ctrl+O shows all of it. */
export function detailLines(message: ConversationMessage, index: number): ConversationLine[] {
  const detail = (message.detail ?? message.preview ?? "").split(/\r?\n/u);
  const shown = detail.slice(0, 12);
  const more = detail.length - shown.length;
  return [...shown, ...(more > 0 ? [`… ${more} more lines (Ctrl+O)`] : [])].map((text, lineIndex) => ({
    key: `detail:${index}:${lineIndex}`,
    role: message.role,
    messageIndex: index,
    text: `${TOOL_INDENT}    ${text}`,
    continuationPrefix: `${TOOL_INDENT}    `,
    kind: "code",
    dim: true,
    spans: [{ text: `${TOOL_INDENT}    ${text}`, color: "text.muted" }]
  }));
}

export function formatSeconds(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

export function conversationMessageContent(message: ConversationMessage): string {
  if (message.role !== "assistant") {
    return message.brief;
  }
  return extractFullOutput(message.detail) ?? message.detail ?? message.preview ?? message.brief;
}

export function latestUserPrompt(messages: ConversationMessage[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === "user" && message.brief.trim()) {
      return compactStickyPrompt(message.brief);
    }
  }
  return undefined;
}

function compactStickyPrompt(value: string): string {
  const singleLine = value.replace(/\s+/gu, " ").trim();
  return singleLine.length > 160 ? `${singleLine.slice(0, 157).trimEnd()}...` : singleLine;
}

export function stickyPromptForWindow(messages: ConversationMessage[], rendered: ConversationLine[], windowStart: number, windowEnd: number): string | undefined {
  if (windowStart <= 0) {
    return undefined;
  }
  const bounds = renderedLineBoundsByMessage(rendered);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    const bound = bounds.get(index);
    if (message?.role !== "user" || !bound || !message.brief.trim()) {
      continue;
    }
    if (bound.first < windowEnd && bound.last >= windowStart) {
      return undefined;
    }
    if (bound.last < windowStart) {
      return compactStickyPrompt(message.brief);
    }
  }
  return undefined;
}

function renderedLineBoundsByMessage(lines: ConversationLine[]): Map<number, { first: number; last: number }> {
  const result = new Map<number, { first: number; last: number }>();
  lines.forEach((line, index) => {
    if (line.messageIndex === undefined) {
      return;
    }
    const existing = result.get(line.messageIndex);
    if (existing) {
      existing.last = index;
    } else {
      result.set(line.messageIndex, { first: index, last: index });
    }
  });
  return result;
}

function extractFullOutput(detail: string | undefined): string | undefined {
  if (!detail) {
    return undefined;
  }
  const marker = "\n\nFull Output\n";
  const markerIndex = detail.indexOf(marker);
  if (markerIndex < 0) {
    return undefined;
  }
  const output = detail.slice(markerIndex + marker.length).trim();
  return output || undefined;
}

export function markdownBodyColor(role: ConversationMessage["role"], line: MarkdownLine, defaultColor: TuiColorRef): TuiColorRef {
  if (line.kind === "heading") {
    return "brand.focus";
  }
  if (line.kind === "code" || line.kind === "quote" || line.kind === "divider") {
    return "text.muted";
  }
  if (line.kind === "table" && line.dim) {
    return "text.muted";
  }
  if (role === "assistant") {
    return "role.assistant";
  }
  return defaultColor;
}

export function isConversationMessageExpanded(
  message: ConversationMessage,
  index: number,
  options: ConversationRenderOptions
): boolean {
  return isFoldableConversationMessage(message) &&
    Boolean(options.expandedMessageKeys?.has(conversationMessageFoldKey(message, index)));
}

function isSelectedConversationMessage(index: number, options: ConversationRenderOptions): boolean {
  return options.selectedMessageIndex === index || options.searchMatchMessageIndex === index;
}

export function applyConversationDynamicLineState(
  lines: ConversationLine[],
  index: number,
  options: ConversationRenderOptions
): ConversationLine[] {
  return markSelectedLines(lines, index, options);
}

export function markSelectedLines(lines: ConversationLine[], index: number, options: ConversationRenderOptions): ConversationLine[] {
  const selected = isSelectedConversationMessage(index, options);
  const searchHighlighted = options.searchMatchMessageIndex === index && Boolean(options.searchMatchQuery?.trim());
  if (!selected && !searchHighlighted) {
    return lines;
  }
  return lines.map((line) => {
    if (line.kind === "blank") {
      return line;
    }
    const selectedLine = selected ? { ...line, selected: true, backgroundColor: "surface.selection" } : line;
    return searchHighlighted ? highlightConversationLine(selectedLine, options.searchMatchQuery) : selectedLine;
  });
}

function highlightConversationLine(line: ConversationLine, query: string | undefined): ConversationLine {
  if (!query?.trim() || !line.text.trim()) {
    return line;
  }
  const baseSpans = line.spans?.length
    ? line.spans
    : [{
      text: line.text,
      tone: line.tone,
      backgroundColor: line.backgroundColor,
      bold: line.bold,
      dim: line.dim
    } satisfies ConversationLineSpan];
  let matched = false;
  const spans = baseSpans.flatMap((span) => splitSearchHighlightText(span.text, query).map((segment) => {
    if (!segment.match) {
      return span.text === segment.text ? span : { ...span, text: segment.text };
    }
    matched = true;
    return {
      ...span,
      text: segment.text,
      backgroundColor: "surface.searchMatch" as const,
      underline: true,
      dim: false
    };
  }));
  return matched ? { ...line, spans } : line;
}

export function firstNonEmptyLine(value: string | undefined): string {
  return value?.split(/\r?\n/).find((line) => line.trim())?.trim() ?? "";
}

export function isUnseenCountableAssistantMessage(message: ConversationMessage): boolean {
  if (message.role !== "assistant") {
    return false;
  }
  return message.kind === undefined || message.kind === "message";
}

export function wrapConversationLine(line: ConversationLine, columns: number | undefined): ConversationLine[] {
  const width = Math.max(12, Math.floor(columns ?? 100));
  const continuationPrefix = continuationPrefixForLine(line);
  const chunks = line.firstPrefixText && line.text.startsWith(line.firstPrefixText)
    ? hardWrapPrefixedConversationText(line.text, line.firstPrefixText, continuationPrefix, width)
    : hardWrapConversationText(line.text, width, continuationPrefix);
  let offset = 0;
  return chunks.map((text, index) => {
    // A continuation row starts with its indent, which is not part of the line's text: the next search starts where this
    // row's own text ends, or a styled row after it would lose as many characters as the indent is wide.
    const content = text.trimStart();
    const chunkOffset = line.text.indexOf(content, offset);
    const start = chunkOffset >= 0 ? chunkOffset : offset;
    offset = start + content.length;
    return {
      ...line,
      key: index === 0 ? line.key : `${line.key}:wrap:${index}`,
      text,
      spans: line.spans ? sliceLineSpans(line.spans, line.text, start, text) : undefined
    };
  });
}

function sliceLineSpans(spans: ConversationLineSpan[], fullText: string, start: number, chunkText: string): ConversationLineSpan[] | undefined {
  const chunkLength = chunkText.length;
  if (chunkLength <= 0) {
    return undefined;
  }
  const prefix = chunkText.match(/^\s*/u)?.[0] ?? "";
  const targetStart = Math.max(0, Math.min(fullText.length, start));
  const targetEnd = Math.min(fullText.length, targetStart + chunkLength - prefix.length);
  const result: ConversationLineSpan[] = [];
  let cursor = 0;
  if (prefix) {
    result.push({ text: prefix, tone: "muted" });
  }
  for (const span of spans) {
    const spanStart = cursor;
    const spanEnd = cursor + span.text.length;
    cursor = spanEnd;
    if (spanEnd <= targetStart || spanStart >= targetEnd) {
      continue;
    }
    const sliceStart = Math.max(targetStart, spanStart) - spanStart;
    const sliceEnd = Math.min(targetEnd, spanEnd) - spanStart;
    const nextText = span.text.slice(sliceStart, sliceEnd);
    if (nextText) {
      result.push({ ...span, text: nextText });
    }
  }
  return result.length > 0 ? result : undefined;
}

function continuationPrefixForLine(line: ConversationLine): string {
  if (line.continuationPrefix !== undefined) {
    return line.continuationPrefix;
  }
  if (line.kind === "blank" || line.kind === "label") {
    return "";
  }
  const leading = line.text.match(/^\s*/u)?.[0] ?? "";
  if (line.kind === "list") {
    return `${leading}  `;
  }
  if (line.kind === "paragraph" && leading.length === 0) {
    return "  ";
  }
  return leading;
}

function hardWrapPrefixedConversationText(text: string, firstPrefix: string, continuationPrefix: string, columns: number): string[] {
  if (displayWidth(text) <= columns) {
    return [text];
  }
  const body = text.slice(firstPrefix.length);
  if (!body) {
    return [text];
  }
  const rows: string[] = [];
  let remaining = body;
  let prefix = firstPrefix;
  while (remaining.length > 0) {
    const available = Math.max(1, columns - displayWidth(prefix));
    if (displayWidth(remaining) <= available) {
      rows.push(`${prefix}${remaining}`);
      break;
    }
    const breakAt = wrappingBreakIndex(remaining, available);
    const chunk = remaining.slice(0, breakAt).trimEnd();
    if (chunk) {
      rows.push(`${prefix}${chunk}`);
      remaining = remaining.slice(breakAt).trimStart();
    } else {
      const sliced = sliceByDisplayWidth(remaining, available);
      rows.push(`${prefix}${sliced.head}`);
      remaining = sliced.tail.trimStart();
    }
    const nextPrefixWidth = displayWidth(continuationPrefix);
    prefix = nextPrefixWidth < columns - 1 ? continuationPrefix : "";
  }
  return rows;
}

function hardWrapConversationText(text: string, columns: number, continuationPrefix: string): string[] {
  if (text.length === 0) {
    return [""];
  }
  if (displayWidth(text) <= columns) {
    return [text];
  }

  const rows: string[] = [];
  let remaining = text;
  let prefix = "";
  while (remaining.length > 0) {
    const available = Math.max(8, columns - displayWidth(prefix));
    if (displayWidth(remaining) <= available) {
      rows.push(`${prefix}${remaining}`);
      break;
    }
    const breakAt = wrappingBreakIndex(remaining, available);
    const chunk = remaining.slice(0, breakAt).trimEnd();
    if (chunk) {
      rows.push(`${prefix}${chunk}`);
      remaining = remaining.slice(breakAt).trimStart();
    } else {
      const sliced = sliceByDisplayWidth(remaining, available);
      rows.push(`${prefix}${sliced.head}`);
      remaining = sliced.tail.trimStart();
    }
    const nextPrefixWidth = displayWidth(continuationPrefix);
    prefix = nextPrefixWidth < columns - 1 ? continuationPrefix : "";
  }
  return rows;
}

function wrappingBreakIndex(value: string, available: number): number {
  let width = 0;
  let index = 0;
  let fallback = 0;
  for (const char of value) {
    const nextWidth = width + displayWidth(char);
    if (nextWidth > available) {
      break;
    }
    width = nextWidth;
    index += char.length;
    if (/\s/u.test(char) && width > Math.max(6, Math.floor(available * 0.45))) {
      fallback = index;
    }
  }
  return fallback;
}

export function windowConversationLines(lines: ConversationLine[], limit: number, scrollOffset: number): { lines: ConversationLine[]; hiddenBelow: number; start: number; end: number } {
  if (lines.length <= limit) {
    return { lines, hiddenBelow: 0, start: 0, end: lines.length };
  }
  const normalizedOffset = normalizeConversationScrollOffset(lines.length, limit, scrollOffset);
  const end = lines.length - normalizedOffset;
  const start = Math.max(0, end - limit);
  const hiddenBelow = lines.length - end;
  return {
    lines: lines.slice(start, end),
    hiddenBelow,
    start,
    end
  };
}

export function clampConversationBottomRows(rows: number, terminalRows: number): number {
  const maxBottomRows = Math.max(
    CONVERSATION_PROMPT_CHROME_ROWS,
    Math.min(
      Math.floor(Math.max(1, terminalRows) * 0.5),
      Math.max(CONVERSATION_PROMPT_CHROME_ROWS, terminalRows - CONVERSATION_MIN_TRANSCRIPT_ROWS)
    )
  );
  return Math.max(1, Math.min(Math.max(1, Math.floor(rows)), maxBottomRows));
}
