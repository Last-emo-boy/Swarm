import { CONVERSATION_MAX_INPUT_ROWS, CONVERSATION_MIN_TRANSCRIPT_ROWS, CONVERSATION_PROMPT_CHROME_ROWS, type ConversationFirstLayout, type ConversationMessage, type ConversationViewportState } from "./types.js";
import { conversationAppendRenderedLineCount, renderConversationLines } from "./row-formatters.js";
import { clampConversationBottomRows, isUnseenCountableAssistantMessage, latestUserPrompt, normalizeConversationScrollOffset, stickyPromptForWindow, windowConversationLines } from "./wrap-measure.js";

export function buildConversationFirstLayout(input: {
  messages: ConversationMessage[];
  activity: string[];
  rows: number;
  columns?: number;
  busy: boolean;
  hasResult: boolean;
  scrollOffset?: number;
  newMessageCount?: number;
  unseenStartIndex?: number;
}): ConversationFirstLayout {
  const baseTranscriptLimit = conversationTranscriptLimit(input.rows, input.busy, input.hasResult);
  const activityLimit = conversationActivityLimit(input.rows, input.busy, input.hasResult);
  const rendered = renderConversationLines(input.messages, input.columns, {
    unseenStartIndex: input.unseenStartIndex,
    newMessageCount: input.newMessageCount
  });
  const requestedScrollOffset = normalizeConversationScrollOffset(rendered.length, baseTranscriptLimit, input.scrollOffset ?? 0);
  let transcriptLimit = Math.max(1, baseTranscriptLimit);
  let scrollOffset = normalizeConversationScrollOffset(rendered.length, transcriptLimit, input.scrollOffset ?? 0);
  let windowed = windowConversationLines(rendered, transcriptLimit, scrollOffset);
  const stickyPrompt = scrollOffset > 0
    ? stickyPromptForWindow(input.messages, rendered, windowed.start, windowed.end)
    : undefined;
  if (stickyPrompt) {
    transcriptLimit = Math.max(1, transcriptLimit - 1);
    scrollOffset = normalizeConversationScrollOffset(rendered.length, transcriptLimit, input.scrollOffset ?? 0);
    windowed = windowConversationLines(rendered, transcriptLimit, scrollOffset);
  }
  const bottomPill = scrollOffset > 0
    ? unseenTranscriptPill(input.newMessageCount ?? 0)
    : undefined;
  return {
    transcript: windowed.lines,
    activity: activityLimit > 0 ? input.activity.slice(-activityLimit) : [],
    transcriptLimit,
    activityLimit,
    scrollOffset,
    hiddenBelow: windowed.hiddenBelow,
    stickyPrompt,
    bottomPill
  };
}

export function conversationTranscriptLimit(rows: number, busy: boolean, hasResult: boolean): number {
  return Math.max(4, Math.floor(rows));
}

export function conversationActivityLimit(rows: number, busy: boolean, hasResult: boolean): number {
  return busy ? 1 : 0;
}

export function conversationInputCapacity(input: {
  bottomRows: number;
}): { maxInputRows: number; maxCompletionRows: number } {
  const availableRows = Math.max(1, Math.floor(input.bottomRows) - 2);
  return {
    maxCompletionRows: Math.max(0, availableRows - 1),
    maxInputRows: CONVERSATION_MAX_INPUT_ROWS
  };
}

export function conversationPromptRows(completionRows: number): number {
  return CONVERSATION_PROMPT_CHROME_ROWS + Math.max(0, completionRows);
}

/** The activity line above the prompt while a run is busy, and the worker list Ctrl+R shows over it. */
export function conversationBottomStatusRows(input: { busy?: boolean; workerRows?: number }): number {
  return input.busy ? 1 + Math.max(0, input.workerRows ?? 0) : 0;
}

export function conversationBottomRows(input: {
  terminalRows: number;
  contentRows: number;
  approval?: boolean;
  /** The rows the approval card takes; without them it gets the old fixed share of the screen. */
  approvalRows?: number;
  pendingPlan?: boolean;
}): number {
  const terminalRows = Math.max(1, Math.floor(input.terminalRows));
  if (input.approval) {
    return clampConversationBottomRows(input.approvalRows ?? Math.max(8, Math.floor(terminalRows * 0.45)), terminalRows);
  }
  if (input.pendingPlan) {
    return clampConversationBottomRows(3, terminalRows);
  }
  return clampConversationBottomRows(
    Math.max(CONVERSATION_PROMPT_CHROME_ROWS, input.contentRows),
    terminalRows
  );
}

export function fullscreenConversationRows(terminalRows: number, bottomRows: number): number {
  return Math.max(CONVERSATION_MIN_TRANSCRIPT_ROWS, Math.floor(terminalRows) - Math.max(0, Math.floor(bottomRows)));
}

export function nextConversationScrollOffset(input: {
  totalLines: number;
  viewportLines: number;
  currentOffset: number;
  delta: number;
}): number {
  return normalizeConversationScrollOffset(
    input.totalLines,
    input.viewportLines,
    input.currentOffset + input.delta
  );
}

export function conversationHiddenBelowCount(input: {
  totalLines: number;
  viewportLines: number;
  scrollOffset: number;
}): number {
  return normalizeConversationScrollOffset(input.totalLines, input.viewportLines, input.scrollOffset);
}

export function conversationScrollOffsetAfterAppend(currentOffset: number, appendedLines: number): number {
  if (currentOffset <= 0) {
    return 0;
  }
  return currentOffset + Math.max(0, appendedLines);
}

export function conversationNewMessageCountAfterAppend(input: {
  currentOffset: number;
  currentCount: number;
  message: ConversationMessage;
}): number {
  if (input.message.role === "user" || input.currentOffset <= 0) {
    return 0;
  }
  return isUnseenCountableAssistantMessage(input.message)
    ? Math.max(0, input.currentCount) + 1
    : Math.max(0, input.currentCount);
}

export function stickyPromptForMessages(messages: ConversationMessage[]): string | undefined {
  return latestUserPrompt(messages);
}

export function unseenTranscriptPill(newMessageCount: number): string {
  return newMessageCount > 0
    ? `${newMessageCount} new message${newMessageCount === 1 ? "" : "s"}`
    : "Jump to bottom";
}

export function resetConversationViewport(): ConversationViewportState {
  return {
    scrollOffset: 0,
    newMessageCount: 0,
    unseenStartIndex: undefined
  };
}

export function conversationViewportAfterAppend(input: {
  state: ConversationViewportState;
  message: ConversationMessage;
  messageIndex: number;
  columns?: number;
}): ConversationViewportState {
  if (input.message.role === "user") {
    return resetConversationViewport();
  }
  const shouldTrackUnseen = input.state.scrollOffset > 0;
  const startsUnseenSection = shouldTrackUnseen && input.state.unseenStartIndex === undefined;
  return {
    scrollOffset: conversationScrollOffsetAfterAppend(
      input.state.scrollOffset,
      conversationAppendRenderedLineCount({
        message: input.message,
        columns: input.columns,
        startsUnseenSection
      })
    ),
    newMessageCount: conversationNewMessageCountAfterAppend({
      currentOffset: input.state.scrollOffset,
      currentCount: input.state.newMessageCount,
      message: input.message
    }),
    unseenStartIndex: shouldTrackUnseen
      ? input.state.unseenStartIndex ?? input.messageIndex
      : undefined
  };
}

export function conversationViewportAfterScroll(input: {
  state: ConversationViewportState;
  totalLines: number;
  viewportLines: number;
  delta: number;
}): ConversationViewportState {
  const scrollOffset = nextConversationScrollOffset({
    totalLines: input.totalLines,
    viewportLines: input.viewportLines,
    currentOffset: input.state.scrollOffset,
    delta: input.delta
  });
  return scrollOffset === 0
    ? resetConversationViewport()
    : { ...input.state, scrollOffset };
}
