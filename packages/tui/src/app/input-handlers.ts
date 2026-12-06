import type { useInput } from "@swarm/tui-renderer";
import type { SwarmAppContext } from "./context.js";
import { applyChatInputKey } from "../chat-input-controller.js";
import { approvalInputDecision } from "../approval-input.js";
import { editOnboardFieldInput } from "../onboard-input.js";
import { paneOrder, ticketDetailText, rowHandle } from "../tickets/view-model.js";
import { conversationRenderedLineCount, conversationViewportAfterScroll, detailOpenInputIntent, detailOpenTargetForPane, fullscreenConversationRows, resetConversationViewport, shouldOpenDetailFromInput } from "../conversation-layout.js";
import { buildTranscriptSearchIndex, closeTranscriptSearch, currentTranscriptSearchMatch, stepTranscriptSearch, updateTranscriptSearch } from "../transcript-search.js";
import { messageCursorReducer, selectableMessageIndexes } from "../message-folding.js";
import { isCustomProviderInput, normalizeActionLogControlCharacter, tuiKeyEventForInput } from "./helpers.js";

export function handleMainUseInput(
  ctx: SwarmAppContext,
  character: string | undefined,
  key: Parameters<Parameters<typeof useInput>[0]>[1]
): void {
  const { actionLogRows, appendChatMessage, approval, busy, chatInputState, detailOpen, emitTuiFocusTransition, executePendingPlan, exit, focusDecisionForInput, handleActionLogInput, handleApprovalInput, handleChatFocusInput, handleConversationScrollInput, handleDetailInput, handleOnboardInput, handleTicketsPaneInput, handleTranscriptSearchInput, handleViewInput, keysOpen, latestDetailSource, logTuiExitTelemetry, mainPane, onboard, openSelectedActionDetail, openTaskDetail, openTranscriptSearch, pendingPlan, pushError, runtime, selectedActionIndex, setDetailOpen, setKeysOpen, setLastSessionId, setPendingPlan, setShowActivityRail, transcriptSearch } = ctx;

    if (detailOpen) {
      if (key.escape || (key.ctrl && (character === "o" || character === "c")) || character === "q") {
        emitTuiFocusTransition(
          focusDecisionForInput(character, key, { focusBefore: "detail", hasFocusedTarget: true }),
          tuiKeyEventForInput(character, key)
        );
        setDetailOpen(false);
        return;
      }
      // An approval that arrives while the detail is open shows at its foot and takes its keys there.
      if (approval && handleApprovalInput(character, key)) {
        return;
      }
      handleDetailInput(key);
      return;
    }

    if (keysOpen) {
      if (key.escape || character === "q" || character === "?" || (key.ctrl && character === "c")) {
        setKeysOpen(false);
        return;
      }
      if (approval) {
        handleApprovalInput(character, key);
      }
      return;
    }

    if (key.ctrl && (character === "r" || character === "R") && busy) {
      setShowActivityRail((prev) => !prev);
      return;
    }

    // In a view Esc goes back to the conversation, so it never denies an approval by accident.
    if (approval && !(mainPane !== "chat" && key.escape) && handleApprovalInput(character, key)) {
      return;
    }

    if (handleViewInput(character, key)) {
      return;
    }

    if (mainPane === "tickets" && !onboard.enabled && handleTicketsPaneInput(character, key)) {
      return;
    }

    if (onboard.enabled) {
      if (key.ctrl && character === "c") {
        logTuiExitTelemetry("onboarding");
        exit();
        return;
      }
      handleOnboardInput(character, key);
      return;
    }

    if (key.ctrl && character === "c") {
      if (busy && runtime) {
        try {
          const target = runtime.requestInterrupt("User pressed Ctrl+C. Stop unstarted work and reassess the current objective before continuing.");
          logTuiExitTelemetry("interrupt-requested");
          setLastSessionId(target.session_id);
          appendChatMessage({ role: "system", brief: `Interrupt requested for ${target.session_id}. Swarm will reassess at the next safe boundary.` });
        } catch (error) {
          pushError(error);
        }
        return;
      }
      logTuiExitTelemetry("exit");
      exit();
      return;
    }

    if (mainPane === "chat" && key.ctrl && (character === "f" || character === "F")) {
      openTranscriptSearch();
      return;
    }

    if (handleChatFocusInput(character, key)) {
      return;
    }

    if (detailOpenInputIntent({ character, key }) === "explicit") {
      const target = detailOpenTargetForPane({
        pane: mainPane,
        actionCount: actionLogRows.length,
        hasLatestDetail: latestDetailSource !== "none"
      });
      if (target === "selected-action") {
        const row = actionLogRows[selectedActionIndex] ?? actionLogRows.at(-1);
        emitTuiFocusTransition(
          focusDecisionForInput(character, key, { focusBefore: "action-log", hasFocusedTarget: actionLogRows.length > 0 }),
          tuiKeyEventForInput(character, key),
          row?.id
        );
        openSelectedActionDetail(true);
        return;
      }
      if (target === "latest") {
        emitTuiFocusTransition(
          focusDecisionForInput(character, key, { focusBefore: "input", hasFocusedTarget: true }),
          tuiKeyEventForInput(character, key)
        );
        setDetailOpen(true);
      }
      return;
    }

    if (key.return && chatInputState.current.input.value.trim().length === 0 && !transcriptSearch.active) {
      emitTuiFocusTransition(
        focusDecisionForInput(character, key, { focusBefore: "input", hasFocusedTarget: latestDetailSource !== "none" }),
        tuiKeyEventForInput(character, key)
      );
      return;
    }

    if (key.ctrl && character === "t") {
      openTaskDetail();
      return;
    }

    if (handleTranscriptSearchInput(character, key)) {
      return;
    }

    if (!busy && pendingPlan) {
      const normalized = normalizeActionLogControlCharacter(character);
      if (normalized === "y") {
        void executePendingPlan();
        return;
      }
      if (normalized === "n") {
        appendChatMessage({ role: "system", brief: "Plan cancelled." });
        setPendingPlan(undefined);
        return;
      }
    }

    if (handleActionLogInput(character, key)) {
      return;
    }

    if (handleConversationScrollInput(character, key)) {
      return;
    }

    // Normal text editing is owned by ChatInputArea so typing does not re-render the transcript.
  
}

export function handleViewInputImpl(ctx: SwarmAppContext, character: string | undefined, key: { ctrl?: boolean; meta?: boolean; escape?: boolean }): boolean {
  const { chatInputState, mainPane, onboard, setConversationViewport, setMainPane } = ctx;

    if (mainPane === "chat" || onboard.enabled || key.ctrl || key.meta) {
      return false;
    }
    if (character === "/") {
      chatInputState.current = applyChatInputKey(chatInputState.current, "/", {}).state;
      setMainPane("chat");
      setConversationViewport(resetConversationViewport());
      return true;
    }
    if (mainPane !== "tickets" && (key.escape || character === "q")) {
      setMainPane("chat");
      setConversationViewport(resetConversationViewport());
      return true;
    }
    return false;
  
}

export function handleTicketsPaneInputImpl(ctx: SwarmAppContext, character: string | undefined, key: { upArrow?: boolean; downArrow?: boolean; return?: boolean; escape?: boolean; ctrl?: boolean }): boolean {
  const { appendChatMessage, messages, pushError, recordCommandDetail, refreshTickets, setDetailOpen, setMainPane, setTicketSelection, ticketSelection, ticketSnapshot, ticketsController } = ctx;

    if (key.ctrl) return false;
    const rows = paneOrder(ticketSnapshot?.rows ?? []);
    if (key.escape || character === "q") {
      setMainPane("chat");
      return true;
    }
    if (key.upArrow || character === "k") {
      setTicketSelection((index) => Math.max(0, index - 1));
      return true;
    }
    if (key.downArrow || character === "j") {
      setTicketSelection((index) => Math.min(Math.max(0, rows.length - 1), index + 1));
      return true;
    }
    const row = rows[Math.min(ticketSelection, rows.length - 1)];
    if (!row) return true;
    const tickets = ticketsController();
    if (key.return) {
      void tickets.messages(rowHandle(row)).then((messages) => {
        recordCommandDetail(ticketDetailText(row, messages));
        setDetailOpen(true);
      }, pushError);
      return true;
    }
    if (character === "s" && row.group !== "ended") {
      void tickets.stop(rowHandle(row)).then(() => {
        appendChatMessage({ role: "system", brief: `Stopped ticket ${row.short}: ${row.title}.` });
        refreshTickets();
      }, pushError);
      return true;
    }
    if (character === "r") {
      void tickets.retry(rowHandle(row)).then(async () => {
        appendChatMessage({ role: "system", brief: `Retrying ticket ${row.short}: ${row.title}.` });
        if (!row.device) await tickets.ensureHost();
        refreshTickets();
      }).catch(pushError);
      return true;
    }
    return true;
  
}

export function handleDetailInputImpl(ctx: SwarmAppContext, key: { upArrow?: boolean; downArrow?: boolean; pageUp?: boolean; pageDown?: boolean }): void {
  const { detailHeight, latestDetail, setDetailScroll } = ctx;

    const lines = latestDetail.split(/\r?\n/);
    if (key.upArrow) {
      setDetailScroll((value) => Math.max(0, value - 1));
    } else if (key.downArrow) {
      setDetailScroll((value) => Math.min(Math.max(0, lines.length - detailHeight), value + 1));
    } else if (key.pageUp) {
      setDetailScroll((value) => Math.max(0, value - detailHeight));
    } else if (key.pageDown) {
      setDetailScroll((value) => Math.min(Math.max(0, lines.length - detailHeight), value + detailHeight));
    }
  
}

export function handleActionLogInputImpl(ctx: SwarmAppContext, character: string | undefined, key: { ctrl?: boolean; pageUp?: boolean; pageDown?: boolean; upArrow?: boolean; downArrow?: boolean; return?: boolean }): boolean {
  const { actionLogPageRows, actionLogRows, chatInputState, emitTuiFocusTransition, focusDecisionForInput, mainPane, openSelectedActionDetail, selectedActionIndex, setActionLogScrollOffset, setDetailScroll, setLatestDetailSource, setSelectedActionIndex } = ctx;

    if (mainPane !== "log") {
      return false;
    }
    const normalized = normalizeActionLogControlCharacter(character);
    const inputIsEmpty = chatInputState.current.input.value.length === 0;
    if (inputIsEmpty && key.upArrow) {
      setSelectedActionIndex((value) => Math.max(0, value - 1));
      setLatestDetailSource("none");
      setDetailScroll(0);
      return true;
    }
    if (inputIsEmpty && key.downArrow) {
      setSelectedActionIndex((value) => Math.min(Math.max(0, actionLogRows.length - 1), value + 1));
      setLatestDetailSource("none");
      setDetailScroll(0);
      return true;
    }
    const detailIntent = detailOpenInputIntent({ character, key });
    if (inputIsEmpty && shouldOpenDetailFromInput({ intent: detailIntent, hasFocusedTarget: actionLogRows.length > 0 })) {
      const row = actionLogRows[selectedActionIndex] ?? actionLogRows.at(-1);
      emitTuiFocusTransition(
        focusDecisionForInput(character, key, { focusBefore: "action-log", hasFocusedTarget: actionLogRows.length > 0 }),
        tuiKeyEventForInput(character, key),
        row?.id
      );
      openSelectedActionDetail(true);
      return true;
    }
    if (key.pageUp || (key.ctrl && normalized === "b")) {
      setActionLogScrollOffset((value) => value + actionLogPageRows);
      return true;
    }
    if (key.pageDown || (key.ctrl && normalized === "f")) {
      setActionLogScrollOffset((value) => Math.max(0, value - actionLogPageRows));
      return true;
    }
    return false;
  
}

export function handleConversationScrollInputImpl(ctx: SwarmAppContext, character: string | undefined, key: { ctrl?: boolean; pageUp?: boolean; pageDown?: boolean }): boolean {
  const { chatInputState, conversationBottomRows, conversationTextColumns, mainPane, messages, setConversationViewport, terminalRows } = ctx;

    if (mainPane !== "chat") {
      return false;
    }
    if (chatInputState.current.input.value.length > 0) {
      return false;
    }
    const normalized = normalizeActionLogControlCharacter(character);
    const viewportLines = fullscreenConversationRows(terminalRows, conversationBottomRows());
    const pageRows = Math.max(4, viewportLines - 2);
    if (key.ctrl && normalized === "e") {
      setConversationViewport(resetConversationViewport());
      return true;
    }
    const delta = key.pageUp || (key.ctrl && normalized === "b")
      ? pageRows
      : key.pageDown || (key.ctrl && normalized === "f")
        ? -pageRows
        : undefined;
    if (delta === undefined) {
      return false;
    }
    setConversationViewport((state) => {
      return conversationViewportAfterScroll({
        state,
        totalLines: conversationRenderedLineCount(messages, conversationTextColumns(), {
          unseenStartIndex: state.unseenStartIndex,
          newMessageCount: state.newMessageCount
        }),
        viewportLines,
        delta
      });
    });
    return true;
  
}

export function handleTranscriptSearchInputImpl(ctx: SwarmAppContext, character: string | undefined, key: { ctrl?: boolean; meta?: boolean; return?: boolean; escape?: boolean; backspace?: boolean; delete?: boolean; upArrow?: boolean; downArrow?: boolean }): boolean {
  const { jumpToConversationMessage, messages, setMessageCursor, setTranscriptFocus, setTranscriptSearch, transcriptSearch } = ctx;

    const normalized = normalizeActionLogControlCharacter(character);
    if (!transcriptSearch.active) {
      return false;
    }
    const index = buildTranscriptSearchIndex(messages);
    if (key.escape || (key.ctrl && normalized === "c")) {
      setTranscriptSearch((state) => closeTranscriptSearch(state));
      return true;
    }
    if (key.return) {
      const match = currentTranscriptSearchMatch(transcriptSearch);
      if (match) {
        jumpToConversationMessage(match.messageIndex);
        setMessageCursor((state) => messageCursorReducer(state, { type: "select", index: match.messageIndex }, messages));
        setTranscriptFocus(true);
      }
      setTranscriptSearch((state) => closeTranscriptSearch(state));
      return true;
    }
    if (key.downArrow || (key.ctrl && normalized === "n")) {
      setTranscriptSearch((state) => stepTranscriptSearch(state, 1));
      return true;
    }
    if (key.upArrow || (key.ctrl && normalized === "p")) {
      setTranscriptSearch((state) => stepTranscriptSearch(state, -1));
      return true;
    }
    if (key.backspace || (key.delete && !character)) {
      setTranscriptSearch((state) => updateTranscriptSearch(state, index, state.query.slice(0, -1)));
      return true;
    }
    if (character && !key.ctrl && !key.meta) {
      setTranscriptSearch((state) => updateTranscriptSearch(state, index, `${state.query}${character}`));
      return true;
    }
    return true;
  
}

export function handleChatFocusInputImpl(ctx: SwarmAppContext, character: string | undefined, key: { ctrl?: boolean; meta?: boolean; return?: boolean; escape?: boolean; upArrow?: boolean; downArrow?: boolean; pageUp?: boolean; pageDown?: boolean; tab?: boolean; backspace?: boolean; delete?: boolean }): boolean {
  const { approval, chatInputState, emitTuiFocusTransition, focusDecisionForInput, leaveTranscript, mainPane, messageCursor, messages, openSelectedMessageDetail, openTranscriptSearch, pendingPlan, selectMessage, setKeysOpen, setMessageCursor, setTranscriptFocus, transcriptFocus, transcriptSearch } = ctx;

    if (mainPane !== "chat" || transcriptSearch.active || approval || pendingPlan) {
      return false;
    }
    const candidates = selectableMessageIndexes(messages, messageCursor.expandedKeys);
    if (!transcriptFocus) {
      if (chatInputState.current.input.value.length > 0 || key.ctrl || key.meta) {
        return false;
      }
      if (character === "?") {
        setKeysOpen(true);
        return true;
      }
      if (key.escape && candidates.length > 0) {
        setTranscriptFocus(true);
        selectMessage(candidates.at(-1)!);
        return true;
      }
      return false;
    }
    const selected = messageCursor.selectedIndex !== undefined && candidates.includes(messageCursor.selectedIndex)
      ? messageCursor.selectedIndex
      : candidates.at(-1);
    const position = selected === undefined ? -1 : candidates.indexOf(selected);
    if (key.escape || candidates.length === 0) {
      leaveTranscript();
      return Boolean(key.escape);
    }
    if (key.upArrow || character === "k" || character === "[") {
      selectMessage(candidates[Math.max(0, position - 1)]!);
      return true;
    }
    if (key.downArrow || character === "j" || character === "]") {
      if (position >= candidates.length - 1) {
        leaveTranscript();
      } else {
        selectMessage(candidates[position + 1]!);
      }
      return true;
    }
    if (key.return || character === "x") {
      setMessageCursor((state) => messageCursorReducer({ ...state, selectedIndex: selected }, { type: "toggle" }, messages));
      return true;
    }
    if (character === "o" || (key.ctrl && character === "o")) {
      emitTuiFocusTransition(
        focusDecisionForInput(character, key, { focusBefore: "message", hasFocusedTarget: true }),
        tuiKeyEventForInput(character, key),
        selected === undefined ? undefined : `message:${selected}`
      );
      openSelectedMessageDetail();
      return true;
    }
    if (character === "/") {
      openTranscriptSearch();
      return true;
    }
    if (character === "?") {
      setKeysOpen(true);
      return true;
    }
    if (key.pageUp || key.pageDown || key.ctrl || key.meta) {
      return false;
    }
    // Typing goes back to the prompt, with what was typed in it.
    if ((character && !key.tab) || key.backspace || key.delete) {
      chatInputState.current = applyChatInputKey(chatInputState.current, character, key).state;
      leaveTranscript();
      return true;
    }
    return false;
  
}

export function handleOnboardInputImpl(ctx: SwarmAppContext, character: string | undefined, key: { return?: boolean; tab?: boolean; backspace?: boolean; delete?: boolean; ctrl?: boolean; meta?: boolean }): void {
  const { advanceOnboard, setOnboard } = ctx;

    if (key.return || key.tab) {
      advanceOnboard();
      return;
    }

    setOnboard((state) => {
      const edited = editOnboardFieldInput(state.values[state.field], character, key);
      if (!edited.handled) {
        return state;
      }
      return {
        ...state,
        custom: state.field === "provider" ? isCustomProviderInput(edited.value) : state.custom,
        values: { ...state.values, [state.field]: edited.value },
        error: undefined
      };
    });
  
}

export function handleApprovalInputImpl(ctx: SwarmAppContext, character: string | undefined, key: { ctrl?: boolean; escape?: boolean }): boolean {
  const { resolveApprovalDecision, setApprovalExpanded } = ctx;

    if (character === "?" && !key.ctrl) {
      setApprovalExpanded((expanded) => !expanded);
      return true;
    }
    const decision = approvalInputDecision(character ?? "", key);
    if (!decision.handled) {
      return false;
    }
    resolveApprovalDecision({
      approved: decision.approved,
      rememberForSession: decision.rememberForSession
    });
    return true;
  
}
