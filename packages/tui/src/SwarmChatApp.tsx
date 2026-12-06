import type { SwarmAppContext } from "./app/context.js";
import { appendRuntimeLogEventImpl, appendRuntimeTranscriptEventImpl, emitTuiFocusTransitionImpl, focusDecisionForInputImpl, logTuiExitTelemetryImpl, logTuiInputTelemetryImpl, refreshTicketsImpl, subscribeTuiRuntimeEvents } from "./app/runtime-effects.js";
import type { ParsedSlashCommand } from "@swarm/tooling/extensions";
import { runSlashCore } from "./app/slash-core.js";
import { runSlashSession } from "./app/slash-session.js";
import { runSlashExtensions } from "./app/slash-extensions.js";
import { runSlashTools } from "./app/slash-tools.js";
import { handleMainUseInput, handleViewInputImpl, handleTicketsPaneInputImpl, handleDetailInputImpl, handleActionLogInputImpl, handleConversationScrollInputImpl, handleTranscriptSearchInputImpl, handleChatFocusInputImpl, handleOnboardInputImpl, handleApprovalInputImpl } from "./app/input-handlers.js";
import { submitObjectiveImpl, executePendingPlanImpl, advanceOnboardImpl, saveOnboardingImpl, handleSlashCommandImpl, runPluginSlashCommandImpl, runCustomSlashCommandImpl, executeSlashToolImpl, renderTaskDetailImpl, openStatusItemImpl } from "./app/session-actions.js";
import { resolve } from "node:path";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Box, Text, useApp, useInput, useStdout } from "@swarm/tui-renderer";
import { ensureSwarmHome, loadSwarmSettings } from "@swarm/config";
import { OpenAIProvider } from "@swarm/providers";
import { SwarmRuntime } from "@swarm/runtime";
import type { RuntimeEvent } from "@swarm/runtime";
import { buildPermissionReport, buildReadRootPreflightReport } from "@swarm/runtime";
import type { RunMode, RunSandboxMode } from "@swarm/runtime";
import type { PlannedSession } from "@swarm/runtime";
import type { ResultCard as RuntimeResultCard } from "@swarm/runtime";
import type { ToolApprovalRequest } from "@swarm/protocol";
import type { WorkerRecord } from "@swarm/storage";
import type { HandoffSessionRecord } from "@swarm/storage";
import "@swarm/superagent/directory";
import { SymphonyDaemonManager, type SymphonyDaemonRecord } from "@swarm/symphony";
import { mainPaneLabels, type MainPaneId } from "./main-panes.js";
import { ChatCommandCandidates, ChatInputArea, emptyChatCompletionState, type ChatCompletionState, type ChatInputTelemetryEvent } from "./ChatInputArea.js";
import { createChatInputControllerState, type ChatInputControllerState } from "./chat-input-controller.js";
import { emptyIdlePaneSnapshot, idlePaneSnapshotSignature, readIdlePaneSnapshot, symphonyDaemonRecordsSignature, type IdlePaneSnapshot } from "./idle-pane-snapshot.js";
import { messageToActionRow, renderActionRowDetail, type TuiActionRow } from "./action-log.js";
import type { TuiWorkState } from "./work-state.js";
import { ActionLog } from "./components/ActionLog.js";
import { ApprovalOverlay, approvalCardRows, approvalExpandedRows, type ApprovalOverlayDecision } from "./components/ApprovalOverlay.js";
import { PlanApprovalOverlay } from "./components/PlanApprovalOverlay.js";
import { ConversationFirstPane } from "./components/ConversationFirstPane.js";
import { ConversationFullscreenLayout, ConversationStatusLine } from "./components/ConversationFullscreenLayout.js";
import { ConversationHeader } from "./components/ConversationHeader.js";
import { StatusLine } from "./components/StatusLine.js";
import { buildStatusLine, type StatusItemId } from "./status-line.js";
import { usageStatus } from "./usage-view.js";
import { TicketsPane } from "./components/TicketsPane.js";
import { ViewFrame, viewBodyRows } from "./components/ViewFrame.js";
import { TuiTickets, type TicketSnapshot } from "./tickets/controller.js";
import { TuiMesh } from "./mesh-commands.js";
import { paneOrder, ticketsPillValue } from "./tickets/view-model.js";
import { visualTokenColor } from "./theme.js";
import { appendTranscriptMessage, applyRuntimeEventToTranscript } from "./conversation-transcript.js";
import { conversationBottomStatusRows, conversationPromptRows, conversationBottomRows as conversationBottomRowsForTerminal, conversationInputCapacity, conversationRenderedLineCount, conversationViewportAfterAppend, detailTitleForSource, fullscreenConversationRows, resetConversationViewport, tuiFocusTransitionForInput, resolveTuiDensity, type TuiDensityPreference, type ConversationViewportState, type TuiFocusTransitionDecision } from "./conversation-layout.js";
import { type PluginRecord } from "@swarm/tooling/extensions";
import { type CustomCommandRecord } from "@swarm/tooling/extensions";
import { getGlobalLspManager, type LspStatusReport } from "@swarm/tooling/lsp";
import { buildTranscriptSearchIndex, closeTranscriptSearch, createTranscriptSearchState, currentTranscriptSearchMatch, refreshTranscriptSearch, updateTranscriptSearch, type TranscriptSearchState } from "./transcript-search.js";
import { appendDetailShortcut, KEYS_VIEW } from "./shortcuts.js";
import { createMessageCursorState, messageCursorReducer, selectedConversationMessage, type MessageCursorState } from "./message-folding.js";
import { displayWidth } from "@swarm/tui-renderer";
import { type ChatMessage, CONVERSATION_HEADER_ROWS, LOOP_ACTIVITY_TIMELINE_LIMIT, type LoopActivityState, type OnboardState, type Props, type RouteState, type SlashCommandResult, type ToolResultState } from "./app/types.js";
import { approvalSessionRuleKey, createChatSessionId, createOnboardState, customSlashCommandCandidates, detailPreview, displayWorkspace, formatConversationActivityLine, headerModeSpans, mergeWorkerRecords, pluginSlashCommandCandidates, renderConversationMessageDetail, routeStateFromControllerEvent, runtimeAgentLabel, safeSwarmSurface, safeWorkSnapshot, shouldOfferAiDetail, workerListLines } from "./app/helpers.js";
import { formatKernelStatusView, formatLspStatusReport, lspStatusReportSignature } from "./app/formatters.js";
import { IdleKernelView, OnboardView } from "./app/idle-views.js";

export type { CompactIdleRowData } from "./app/types.js";
export { headerModeSpans } from "./app/helpers.js";
export { formatCompactIdleRow, formatCompactIdleRows } from "./app/compact-rows.js";
export { formatKernelStatusView } from "./app/formatters.js";

export function SwarmChatApp({ forceOnboarding = false }: Props): React.ReactElement {
  const { exit } = useApp();
  const { rows: stdoutRows, columns: stdoutColumns } = useStdout();
  const [settingsSnapshot, setSettingsSnapshot] = useState(() => {
    ensureSwarmHome();
    return loadSwarmSettings();
  });
  const startupReadiness = useMemo(() => new OpenAIProvider().readiness(), []);
  const needsOnboarding = forceOnboarding || startupReadiness.some((item) => !item.configured);
  const initialProblem = startupReadiness.find((item) => !item.configured);
  // A new conversation is empty, and shows how to start; only missing provider setup is said up front.
  const initialMessages: ChatMessage[] = needsOnboarding
    ? [{ role: "system", brief: `Provider setup required.${initialProblem?.role ? ` ${initialProblem.role}: ${initialProblem.reason}` : ""}` }]
    : [];
  const approvalResolver = useRef<((approved: boolean) => void) | undefined>();
  const sessionApprovalAllow = useRef<Set<string>>(new Set());
  const chatSessionId = useRef(createChatSessionId());
  const symphonyDaemonManager = useRef<SymphonyDaemonManager | undefined>();
  const [approval, setApproval] = useState<ToolApprovalRequest | undefined>();
  const [runtime, setRuntime] = useState<SwarmRuntime | undefined>(() => (needsOnboarding ? undefined : createRuntime()));
  const runtimeRef = useRef<SwarmRuntime | undefined>(runtime);
  const [messages, setMessages] = useState<ChatMessage[]>(initialMessages);
  const [events, setEvents] = useState<RuntimeEvent[]>([]);
  const [actionLogRows, setActionLogRows] = useState<TuiActionRow[]>(() => initialMessages.map((message, index) => messageToActionRow(message, index)));
  const [pendingPlan, setPendingPlan] = useState<PlannedSession | undefined>();
  const [busy, setBusy] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailScroll, setDetailScroll] = useState(0);
  const [latestDetail, setLatestDetail] = useState("");
  const [latestDetailSource, setLatestDetailSource] = useState<"none" | "ai" | "task" | "command" | "event">("none");
  const [onboard, setOnboard] = useState<OnboardState>(() => createOnboardState(needsOnboarding));
  const [taskWorkState, setTaskWorkState] = useState<TuiWorkState>(() => ({
    taskStates: new Map(),
    taskTotal: 0,
    taskCompleted: 0
  }));
  const taskStates = taskWorkState.taskStates;
  const taskTotal = taskWorkState.taskTotal;
  const taskCompleted = taskWorkState.taskCompleted;
  const [toolResults, setToolResults] = useState<ToolResultState[]>([]);
  const [loopActivityTimeline, setLoopActivityTimeline] = useState<LoopActivityState[]>([]);
  const [workers, setWorkers] = useState<Map<string, WorkerRecord>>(new Map());
  const [handoffs, setHandoffs] = useState<Map<string, HandoffSessionRecord>>(new Map());
  const [symphonyDaemons, setSymphonyDaemons] = useState<SymphonyDaemonRecord[]>([]);
  const [lspStatusReport, setLspStatusReport] = useState<LspStatusReport | undefined>();
  const [lastSessionId, setLastSessionId] = useState<string | undefined>();
  const [lastRoute, setLastRoute] = useState<RouteState | undefined>();
  const [latestResultCard, setLatestResultCard] = useState<RuntimeResultCard | undefined>();
  const [runMode, setRunMode] = useState<RunMode>("auto");
  const [runSandboxMode, setRunSandboxMode] = useState<RunSandboxMode>("workspace-write");
  const [tuiDensity, setTuiDensity] = useState<TuiDensityPreference>("auto");
  const [mainPane, setMainPane] = useState<MainPaneId>("chat");
  // Phase-1 conversation-result-first layout: optional read-only worker rail (Ctrl+R).
  const [showActivityRail, setShowActivityRail] = useState(false);
  const [conversationViewport, setConversationViewport] = useState<ConversationViewportState>(() => resetConversationViewport());
  const [actionLogScrollOffset, setActionLogScrollOffset] = useState(0);
  const [selectedActionIndex, setSelectedActionIndex] = useState(0);
  const [idlePaneSnapshot, setIdlePaneSnapshot] = useState<IdlePaneSnapshot>(() => emptyIdlePaneSnapshot());
  const idlePaneSnapshotSignatureRef = useRef(idlePaneSnapshotSignature(idlePaneSnapshot));
  const [completionRows, setCompletionRows] = useState(0);
  const [chatCompletion, setChatCompletion] = useState<ChatCompletionState>(() => emptyChatCompletionState());
  const [approvalExpanded, setApprovalExpanded] = useState(false);
  // Where keys go in the conversation: the prompt types, the transcript picks and folds rows (Esc on an empty prompt).
  const [transcriptFocus, setTranscriptFocus] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const [transcriptSearch, setTranscriptSearch] = useState<TranscriptSearchState>(() => createTranscriptSearchState());
  const [messageCursor, setMessageCursor] = useState<MessageCursorState>(() => createMessageCursorState());
  const symphonyDaemonRecordsSignatureRef = useRef(symphonyDaemonRecordsSignature(symphonyDaemons));
  const lspStatusReportSignatureRef = useRef<string | undefined>();
  const chatInputState = useRef<ChatInputControllerState>(createChatInputControllerState());
  const lastActionLogEventSignatureRef = useRef<string | undefined>(undefined);
  const previousActionLogLengthRef = useRef(actionLogRows.length);
  const [motionTick, setMotionTick] = useState(0);
  const ticketsRef = useRef<TuiTickets | undefined>(undefined);
  const meshRef = useRef<TuiMesh | undefined>(undefined);
  const [ticketSnapshot, setTicketSnapshot] = useState<TicketSnapshot | undefined>(undefined);
  const ticketSignatureRef = useRef("");
  const [usageLine, setUsageLine] = useState<ReturnType<typeof usageStatus>>({ budgetsReached: [] });
  const usageSignatureRef = useRef("");
  const busySinceRef = useRef<number | undefined>(undefined);
  const [ticketSelection, setTicketSelection] = useState(0);

  const terminalRows = stdoutRows || 32;
  const terminalColumns = stdoutColumns || 100;
  const screenDensity = resolveTuiDensity({ density: tuiDensity, pane: mainPane, columns: terminalColumns });
  const detailHeight = viewBodyRows(terminalRows);
  const actionLogPageRows = Math.max(4, terminalRows - 12 - completionRows);
  const shouldAnimate = !detailOpen && !onboard.enabled && (busy || Boolean(approval) || Boolean(pendingPlan));
  const extensionCommandCandidates = runtime
    ? [
      ...customSlashCommandCandidates(runtime.listCustomCommands()),
      ...pluginSlashCommandCandidates(runtime.listPlugins())
    ]
    : [];
  runtimeRef.current = runtime;
  const appCtx: SwarmAppContext = { actionLogPageRows, actionLogRows, advanceOnboard, appendChatMessage, appendChatTranscriptMessage, appendReadRootPreflightMessage, approval, buildPermissionsCommandResult, busy, chatInputState, chatSessionId, clearDetailState, conversationBottomRows, conversationTextColumns, createRuntime, detailHeight, detailOpen, emitTuiFocusTransition, events, executePendingPlan, executeSlashTool, exit, focusDecisionForInput, handleActionLogInput, handleApprovalInput, handleChatFocusInput, handleConversationScrollInput, handleDetailInput, handleOnboardInput, handleSlashCommand, handleTicketsPaneInput, handleTranscriptSearchInput, handleViewInput, handoffs, jumpToConversationMessage, keysOpen, lastActionLogEventSignatureRef, lastRoute, lastSessionId, latestDetail, latestDetailSource, latestResultCard, leaveTranscript, logTuiExitTelemetry, lspStatusReport, mainPane, meshController, messageCursor, messages, onboard, openSelectedActionDetail, openSelectedMessageDetail, openTaskDetail, openTranscriptSearch, pendingPlan, pushError, recordAiDetail, recordCommandDetail, recordEventDetail, refreshSettingsSurface, refreshSymphonyDaemonState, refreshTickets, renderLspStatusDetail, replaceChatTranscript, requestToolApproval, requireSymphonyDaemonManager, resolveApprovalDecision, runCustomSlashCommand, runMode, runPluginSlashCommand, runSandboxMode, runSlashCommand, runtime, saveOnboarding, screenDensity, selectMessage, selectedActionIndex, setActionLogScrollOffset, setApprovalExpanded, setBusy, setConversationViewport, setDetailOpen, setDetailScroll, setEvents, setHandoffs, setKeysOpen, setLastSessionId, setLatestDetail, setLatestDetailSource, setLatestResultCard, setLoopActivityTimeline, setMainPane, setMessageCursor, setOnboard, setPendingPlan, setRunMode, setRunSandboxMode, setRuntime, setSelectedActionIndex, setShowActivityRail, setSymphonyDaemons, setTaskWorkState, setTicketSelection, setToolResults, setTranscriptFocus, setTranscriptSearch, setTuiDensity, setWorkers, settingsSnapshot, symphonyDaemonManager, symphonyDaemons, taskCompleted, taskStates, taskTotal, terminalColumns, terminalRows, ticketSelection, ticketSnapshot, ticketsController, toolResults, transcriptFocus, transcriptSearch, tuiDensity, updateLspStatusReport, workers };

  function refreshSettingsSurface(targetRuntime = runtime): ReturnType<typeof loadSwarmSettings> {
    targetRuntime?.reloadSettings();
    const nextSettings = loadSwarmSettings();
    setSettingsSnapshot(nextSettings);
    return nextSettings;
  }

  function buildPermissionsCommandResult(settings = loadSwarmSettings()): SlashCommandResult {
    const report = buildPermissionReport({
      permissions: settings.permissions,
      sandboxMode: runSandboxMode,
      workspace: runtime?.workspaceRoot() ?? process.cwd(),
      recentApprovals: runtime?.listRecentApprovalsForWorkspace(8) ?? []
    });
    return {
      brief: appendDetailShortcut(report.brief),
      detail: report.detail
    };
  }

  useEffect(() => {
    if (!runtime) {
      return;
    }
    return subscribeTuiRuntimeEvents(runtime, {
      symphonyDaemonManager,
      setEvents,
      appendRuntimeLogEvent,
      appendRuntimeTranscriptEvent,
      setTaskWorkState,
      setLoopActivityTimeline,
      setLastRoute,
      setToolResults,
      setDetailOpen,
      setLatestDetailSource,
      setLastSessionId,
      setWorkers,
      setHandoffs
    });
  }, [runtime]);

  useEffect(() => {
    if (!runtime) {
      refreshIdlePaneSnapshot(emptyIdlePaneSnapshot());
      refreshSymphonyDaemons([]);
      return;
    }
    const timer = setInterval(() => {
      refreshIdlePaneSnapshot(readIdlePaneSnapshot(runtime));
      refreshSymphonyDaemons(symphonyDaemonManager.current?.listRecords() ?? []);
    }, 1_000);
    refreshIdlePaneSnapshot(readIdlePaneSnapshot(runtime));
    timer.unref?.();
    return () => clearInterval(timer);
  }, [runtime]);

  useEffect(() => {
    busySinceRef.current = busy ? Date.now() : undefined;
  }, [busy]);

  // Each approval card opens folded; `?` unfolds that one only.
  useEffect(() => {
    setApprovalExpanded(false);
  }, [approval]);

  // Reached budgets and today's spend for the status line: read when a run starts or ends and every 15 seconds, with
  // the settings as they are now.
  useEffect(() => {
    if (!runtime) return;
    const refresh = () => {
      let next: ReturnType<typeof usageStatus> = { budgetsReached: [] };
      try {
        next = usageStatus(loadSwarmSettings(runtime.workspaceRoot()), runtime.database.db);
      } catch (error) {
        runtime.debug?.warn("usage", `usage status read failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      const signature = JSON.stringify(next);
      if (signature !== usageSignatureRef.current) {
        usageSignatureRef.current = signature;
        setUsageLine(next);
      }
    };
    refresh();
    const timer = setInterval(refresh, 15_000);
    timer.unref?.();
    return () => clearInterval(timer);
  }, [runtime, busy]);

  // Tickets: their state every two seconds, and replies to tickets filed here appended to the transcript.
  useEffect(() => {
    const timer = setInterval(refreshTickets, 2_000);
    timer.unref?.();
    refreshTickets();
    return () => {
      clearInterval(timer);
      void ticketsRef.current?.close();
      meshRef.current?.close();
    };
  }, []);

  useEffect(() => {
    if (!runtime) {
      lspStatusReportSignatureRef.current = undefined;
      setLspStatusReport(undefined);
      return;
    }
    const activeRuntime = runtime;
    let cancelled = false;
    async function refreshLspStatus(): Promise<void> {
      try {
        const report = await getGlobalLspManager(activeRuntime.workspaceRoot()).status();
        if (cancelled) {
          return;
        }
        updateLspStatusReport(report);
      } catch {
        if (!cancelled) {
          lspStatusReportSignatureRef.current = undefined;
          setLspStatusReport(undefined);
        }
      }
    }
    void refreshLspStatus();
    const timer = setInterval(() => {
      void refreshLspStatus();
    }, 5_000);
    timer.unref?.();
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [runtime]);

  useEffect(() => {
    if (!shouldAnimate) {
      return;
    }
    const timer = setInterval(() => {
      setMotionTick((value) => (value + 1) % 4);
    }, 120);
    timer.unref?.();
    return () => clearInterval(timer);
  }, [shouldAnimate]);

  useEffect(() => {
    refreshIdlePaneSnapshot(readIdlePaneSnapshot(runtime));
  }, [runtime, mainPane, messages.length, toolResults.length, lastSessionId]);

  useEffect(() => {
    const previousLength = previousActionLogLengthRef.current;
    previousActionLogLengthRef.current = actionLogRows.length;
    if (actionLogRows.length === 0) {
      setSelectedActionIndex(0);
      return;
    }
    if (actionLogRows.length > previousLength) {
      setSelectedActionIndex(actionLogRows.length - 1);
      return;
    }
    setSelectedActionIndex((value) => Math.min(value, actionLogRows.length - 1));
  }, [actionLogRows.length]);

  function refreshIdlePaneSnapshot(next: IdlePaneSnapshot): void {
    const signature = idlePaneSnapshotSignature(next);
    if (signature !== idlePaneSnapshotSignatureRef.current) {
      idlePaneSnapshotSignatureRef.current = signature;
      setIdlePaneSnapshot(next);
    }
  }

  function updateLspStatusReport(report: LspStatusReport): void {
    const signature = lspStatusReportSignature(report);
    if (signature !== lspStatusReportSignatureRef.current) {
      lspStatusReportSignatureRef.current = signature;
      setLspStatusReport(report);
    }
  }

  function refreshSymphonyDaemons(next: SymphonyDaemonRecord[]): void {
    const signature = symphonyDaemonRecordsSignature(next);
    if (signature !== symphonyDaemonRecordsSignatureRef.current) {
      symphonyDaemonRecordsSignatureRef.current = signature;
      setSymphonyDaemons(next);
    }
  }

  function meshController(): TuiMesh {
    meshRef.current ??= new TuiMesh({ notify: (brief) => appendChatMessage({ role: "system", brief }) });
    return meshRef.current;
  }

  function ticketsController(): TuiTickets {
    ticketsRef.current ??= new TuiTickets({ checkHarnesses: true, log: (message) => runtimeRef.current?.debug?.warn("superagent", message) });
    return ticketsRef.current;
  }

  function refreshTickets(): void {
    refreshTicketsImpl(appCtx, { ticketSignatureRef, runtimeRef, setTicketSnapshot });
  }

  /**
   * Keys every full-screen view shares: Esc or q back to the conversation (the tickets view handles its own), and / back
   * to the conversation with a command started.
   */
  function handleViewInput(character: string | undefined, key: { ctrl?: boolean; meta?: boolean; escape?: boolean }): boolean {
    return handleViewInputImpl(appCtx, character, key);
  }

  /** The tickets pane's keys: select, open, stop, retry, and back to the conversation. */
  function handleTicketsPaneInput(character: string | undefined, key: { upArrow?: boolean; downArrow?: boolean; return?: boolean; escape?: boolean; ctrl?: boolean }): boolean {
    return handleTicketsPaneInputImpl(appCtx, character, key);
  }

  function appendChatMessage(message: ChatMessage): void {
    setConversationViewport((state) => conversationViewportAfterAppend({
      state,
      message,
      messageIndex: messages.length,
      columns: conversationTextColumns()
    }));
    setMessages((previous) => [...previous, message]);
    setTranscriptSearch((state) => closeTranscriptSearch(state));
    setActionLogRows((previous) => [...previous, messageToActionRow(message, previous.length)]);
  }

  function appendChatTranscriptMessage(message: ChatMessage, options: { preserveSearch?: boolean } = {}): void {
    setMessages((previous) => {
      const next = appendTranscriptMessage(previous, message);
      if (next === previous) {
        return previous;
      }
      setConversationViewport((state) => conversationViewportAfterAppend({
        state,
        message,
        messageIndex: previous.length,
        columns: conversationTextColumns()
      }));
      setTranscriptSearch((state) => options.preserveSearch
        ? refreshTranscriptSearch(state, buildTranscriptSearchIndex(next))
        : closeTranscriptSearch(state));
      return next;
    });
  }

  function replaceChatTranscript(next: ChatMessage[]): void {
    setMessages(next);
    setConversationViewport(resetConversationViewport());
    setTranscriptSearch(createTranscriptSearchState());
    setMessageCursor(createMessageCursorState());
    setActionLogRows(next.map((message, index) => messageToActionRow(message, index)));
    setActionLogScrollOffset(0);
    lastActionLogEventSignatureRef.current = undefined;
  }

  function appendRuntimeLogEvent(event: RuntimeEvent): void {
    appendRuntimeLogEventImpl(appCtx, setActionLogRows, event);
  }

  function appendRuntimeTranscriptEvent(event: RuntimeEvent): void {
    appendRuntimeTranscriptEventImpl(appCtx, setMessages, event);
  }

  function emitTuiFocusTransition(
    decision: TuiFocusTransitionDecision,
    keyEvent: Extract<RuntimeEvent, { type: "tui_focus" }>["key_event"],
    actionId?: string
  ): void {
    emitTuiFocusTransitionImpl(runtimeRef, appCtx, decision, keyEvent, actionId);
  }

  function focusDecisionForInput(
    character: string | undefined,
    key: { ctrl?: boolean; return?: boolean; escape?: boolean },
    options: {
      focusBefore?: TuiFocusTransitionDecision["focusBefore"];
      hasFocusedTarget?: boolean;
    } = {}
  ): TuiFocusTransitionDecision {
    return focusDecisionForInputImpl(appCtx, character, key, options);
  }

  function logTuiInputTelemetry(event: ChatInputTelemetryEvent): void {
    logTuiInputTelemetryImpl(runtimeRef, appCtx, event);
  }

  function logTuiExitTelemetry(reason: "onboarding" | "interrupt-requested" | "exit"): void {
    logTuiExitTelemetryImpl(runtimeRef, appCtx, reason);
  }

  useInput((character, key) => handleMainUseInput(appCtx, character, key));

  async function submitObjective(objective: string): Promise<void> {
    return submitObjectiveImpl(appCtx, objective);
  }

  async function executePendingPlan(): Promise<void> {
    return executePendingPlanImpl(appCtx);
  }

  function pushError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    clearDetailState();
    appendChatMessage({ role: "system", brief: message, detail: message, preview: detailPreview(message) });
  }

  function recordAiDetail(detail: string): void {
    if (!shouldOfferAiDetail(detail)) {
      clearDetailState();
      return;
    }
    setLatestDetail(detail);
    setLatestDetailSource("ai");
    setDetailScroll(0);
    setDetailOpen(false);
  }

  function recordCommandDetail(detail: string, open = false): void {
    setLatestDetail(detail);
    setLatestDetailSource("command");
    setDetailScroll(0);
    setDetailOpen(open);
  }

  function recordEventDetail(detail: string): void {
    setLatestDetail(detail);
    setLatestDetailSource("event");
    setDetailScroll(0);
    setDetailOpen(false);
  }

  function appendReadRootPreflightMessage(objective: string): void {
    const report = buildReadRootPreflightReport({
      objective,
      permissions: settingsSnapshot.permissions,
      sandboxMode: runSandboxMode,
      workspace: runtime?.workspaceRoot() ?? process.cwd()
    });
    if (!report) {
      return;
    }
    recordEventDetail(report.detail);
    appendChatMessage({
      role: "system",
      kind: "progress",
      status: "warning",
      brief: report.brief,
      detail: report.detail,
      preview: detailPreview(report.detail),
      title: "Read-root preflight"
    });
  }

  function openTaskDetail(): void {
    setLatestDetail(renderTaskDetail());
    setLatestDetailSource("task");
    setDetailScroll(0);
    setDetailOpen(true);
  }

  function clearDetailState(): void {
    setDetailOpen(false);
    setLatestDetail("");
    setLatestDetailSource("none");
    setDetailScroll(0);
  }

  function handleDetailInput(key: { upArrow?: boolean; downArrow?: boolean; pageUp?: boolean; pageDown?: boolean }): void {
    return handleDetailInputImpl(appCtx, key);
  }

  function openSelectedActionDetail(fullscreen: boolean): void {
    const row = actionLogRows[selectedActionIndex] ?? actionLogRows.at(-1);
    if (!row) {
      return;
    }
    setLatestDetail(renderActionRowDetail(row));
    setLatestDetailSource("event");
    setDetailScroll(0);
    if (fullscreen) {
      setDetailOpen(true);
    }
  }

  function handleActionLogInput(character: string | undefined, key: { ctrl?: boolean; pageUp?: boolean; pageDown?: boolean; upArrow?: boolean; downArrow?: boolean; return?: boolean }): boolean {
    return handleActionLogInputImpl(appCtx, character, key);
  }

  function handleConversationScrollInput(character: string | undefined, key: { ctrl?: boolean; pageUp?: boolean; pageDown?: boolean }): boolean {
    return handleConversationScrollInputImpl(appCtx, character, key);
  }

  function handleTranscriptSearchInput(character: string | undefined, key: { ctrl?: boolean; meta?: boolean; return?: boolean; escape?: boolean; backspace?: boolean; delete?: boolean; upArrow?: boolean; downArrow?: boolean }): boolean {
    return handleTranscriptSearchInputImpl(appCtx, character, key);
  }

  /** Opens transcript search (Ctrl+F, / in the transcript, /search), with a query when one is given. */
  function openTranscriptSearch(query = ""): void {
    setTranscriptSearch(updateTranscriptSearch(createTranscriptSearchState(), buildTranscriptSearchIndex(messages), query));
  }

  /**
   * The conversation's two places for keys. The prompt types; on an empty prompt ? shows the keys and Esc moves to the
   * transcript, selecting its last row. There ↑↓ or j/k pick a row, Enter or x folds and unfolds it, o or Ctrl+O opens
   * its detail, / searches, ? shows the keys, and Esc or typing goes back to the prompt (what is typed lands there).
   */
  function handleChatFocusInput(character: string | undefined, key: { ctrl?: boolean; meta?: boolean; return?: boolean; escape?: boolean; upArrow?: boolean; downArrow?: boolean; pageUp?: boolean; pageDown?: boolean; tab?: boolean; backspace?: boolean; delete?: boolean }): boolean {
    return handleChatFocusInputImpl(appCtx, character, key);
  }

  function leaveTranscript(): void {
    setTranscriptFocus(false);
    setMessageCursor((state) => messageCursorReducer(state, { type: "clear" }, messages));
  }

  /** Selects a transcript row and scrolls just enough to show all of it. */
  function selectMessage(index: number): void {
    setMessageCursor((state) => messageCursorReducer(state, { type: "select", index }, messages));
    const options = { expandedMessageKeys: messageCursor.expandedKeys };
    const below = conversationRenderedLineCount(messages.slice(index + 1), conversationTextColumns(), options);
    const height = conversationRenderedLineCount(messages.slice(index, index + 1), conversationTextColumns(), options);
    const rows = fullscreenConversationRows(terminalRows - CONVERSATION_HEADER_ROWS, conversationBottomRows());
    setConversationViewport((state) => {
      const offset = state.scrollOffset > below
        ? below
        : state.scrollOffset < below + height - rows
          ? Math.max(0, below + height - rows)
          : state.scrollOffset;
      return offset === state.scrollOffset ? state : { ...state, scrollOffset: offset };
    });
  }

  function jumpToConversationMessage(messageIndex: number): void {
    const targetLines = conversationRenderedLineCount(messages.slice(messageIndex + 1), conversationTextColumns(), {
      expandedMessageKeys: messageCursor.expandedKeys
    });
    setConversationViewport((state) => ({
      ...state,
      scrollOffset: Math.max(0, targetLines)
    }));
  }

  function openSelectedMessageDetail(): void {
    const selected = selectedConversationMessage(messageCursor, messages);
    if (!selected) {
      return;
    }
    setLatestDetail(renderConversationMessageDetail(selected.index, selected.message));
    setLatestDetailSource("event");
    setDetailScroll(0);
    setDetailOpen(true);
  }

  function conversationTextColumns(): number {
    return Math.max(20, terminalColumns - 2);
  }

  function conversationBottomRows(): number {
    return conversationBottomRowsForTerminal({
      terminalRows: terminalRows - CONVERSATION_HEADER_ROWS,
      contentRows: conversationPromptRows(0) + completionRows + conversationBottomStatusRows({ busy, workerRows: busy && showActivityRail ? workerListLines([...workers.values()].filter((worker) => worker.status === "running")).length : 0 }),
      approval: Boolean(approval),
      approvalRows: approval ? (approvalExpanded ? approvalExpandedRows(approval) : approvalCardRows(approval)) : undefined,
      pendingPlan: Boolean(pendingPlan)
    });
  }

  function chatInputCapacity(): { maxInputRows: number; maxCompletionRows: number } {
    return conversationInputCapacity({ bottomRows: conversationBottomRows() });
  }

  function chatCompletionOverlayRows(rows: number, bottomRows: number): number {
    const transcriptRows = fullscreenConversationRows(rows, bottomRows);
    const remainingAbovePrompt = Math.max(0, rows - bottomRows - 1);
    return Math.max(1, Math.min(5, transcriptRows, remainingAbovePrompt));
  }

  function renderTaskDetail(): string {
    return renderTaskDetailImpl(appCtx);
  }

  /** Opens what a status-line item is about: the tickets pane, the usage of this session, or the approval records. */
  function openStatusItem(id: StatusItemId): void {
    return openStatusItemImpl(appCtx, id);
  }

  async function renderLspStatusDetail(): Promise<string> {
    const workspace = runtime?.workspaceRoot() ?? process.cwd();
    const report = await getGlobalLspManager(workspace).status();
    updateLspStatusReport(report);
    return formatLspStatusReport(report);
  }

  function handleOnboardInput(character: string | undefined, key: { return?: boolean; tab?: boolean; backspace?: boolean; delete?: boolean; ctrl?: boolean; meta?: boolean }): void {
    return handleOnboardInputImpl(appCtx, character, key);
  }

  function advanceOnboard(): void {
    return advanceOnboardImpl(appCtx);
  }

  async function saveOnboarding(): Promise<string> {
    return saveOnboardingImpl(appCtx);
  }

  async function handleSlashCommand(commandLine: string): Promise<void> {
    return handleSlashCommandImpl(appCtx, commandLine);
  }

  async function runSlashCommand(command: string, args: string[], parsed?: ParsedSlashCommand): Promise<SlashCommandResult> {
    return (await runSlashCore(appCtx, command, args, parsed))
      ?? (await runSlashSession(appCtx, command, args, parsed))
      ?? (await runSlashExtensions(appCtx, command, args, parsed))
      ?? (await runSlashTools(appCtx, command, args, parsed));
  }

  async function runPluginSlashCommand(command: {
      plugin: PluginRecord;
      contribution: PluginRecord["contributions"][number];
    }, rawArgs: string): Promise<SlashCommandResult> {
    return runPluginSlashCommandImpl(appCtx, command, rawArgs);
  }

  async function runCustomSlashCommand(command: CustomCommandRecord, rawArgs: string): Promise<SlashCommandResult> {
    return runCustomSlashCommandImpl(appCtx, command, rawArgs);
  }

  async function executeSlashTool(inputs: Record<string, unknown>): Promise<SlashCommandResult> {
    return executeSlashToolImpl(appCtx, inputs);
  }

  function createRuntime(): SwarmRuntime {
    const nextRuntime = new SwarmRuntime({ approvalHandler: requestToolApproval, debugSessionId: chatSessionId.current });
    nextRuntime.ensureTuiChatSession(chatSessionId.current);
    return nextRuntime;
  }

  function requireSymphonyDaemonManager(): SymphonyDaemonManager {
    if (!runtime) {
      throw new Error("Runtime is not ready.");
    }
    if (!symphonyDaemonManager.current) {
      symphonyDaemonManager.current = new SymphonyDaemonManager(runtime);
    }
    return symphonyDaemonManager.current;
  }

  function refreshSymphonyDaemonState(manager = symphonyDaemonManager.current): void {
    setSymphonyDaemons(manager?.listRecords() ?? []);
  }

  function requestToolApproval(request: ToolApprovalRequest): Promise<boolean> {
    if (sessionApprovalAllow.current.has(approvalSessionRuleKey(request, runtimeRef.current))) {
      return Promise.resolve(true);
    }
    approvalResolver.current?.(false);
    return new Promise((resolve) => {
      approvalResolver.current = resolve;
      setApproval(request);
    });
  }

  function resolveApprovalDecision(decision: ApprovalOverlayDecision): void {
    if (decision.rememberForSession && approval) {
      sessionApprovalAllow.current.add(approvalSessionRuleKey(approval, runtimeRef.current));
    }
    approvalResolver.current?.(decision.approved);
    approvalResolver.current = undefined;
    setApproval(undefined);
  }

  function handleApprovalInput(character: string | undefined, key: { ctrl?: boolean; escape?: boolean }): boolean {
    return handleApprovalInputImpl(appCtx, character, key);
  }

  // A decision that waits shows at the foot of whatever is on screen: in place of the prompt, or of a view's key row.
  const decisionCard = approval
    ? <ApprovalOverlay request={approval} onDecision={resolveApprovalDecision} expanded={approvalExpanded} maxRows={conversationBottomRows()} />
    : pendingPlan
      ? <PlanApprovalOverlay summary={pendingPlan.plan.summary} taskCount={pendingPlan.plan.tasks.length} />
      : undefined;
  const decisionCardRows = decisionCard ? conversationBottomRows() : undefined;

  if (detailOpen) {
    const lines = (latestDetail || "No detail output yet.").split(/\r?\n/u);
    const bodyRows = viewBodyRows(terminalRows, decisionCardRows);
    const first = Math.min(detailScroll + 1, lines.length);
    const last = Math.min(detailScroll + bodyRows, lines.length);
    return (
      <ViewFrame
        title={detailTitleForSource(latestDetailSource === "none" ? undefined : latestDetailSource)}
        summary={`lines ${first}-${last} of ${lines.length}${lastSessionId ? ` · ${lastSessionId}` : ""}`}
        columns={terminalColumns}
        height={terminalRows}
        keys="↑↓ scroll · PgUp/PgDn page · Esc back"
        bottom={decisionCard}
        bottomRows={decisionCardRows}
      >
        {lines.slice(detailScroll, detailScroll + bodyRows).map((line, index) => (
          <Text key={`${detailScroll + index}`} wrap="truncate" color={visualTokenColor("text.primary")}>{line || " "}</Text>
        ))}
      </ViewFrame>
    );
  }

  if (keysOpen) {
    const keyWidth = Math.max(...KEYS_VIEW.flatMap((group) => group.keys.map(([keys]) => displayWidth(keys)))) + 2;
    const lines = KEYS_VIEW.flatMap((group, index) => [
      ...(index ? [{ kind: "blank" as const, text: "" }] : []),
      { kind: "where" as const, text: group.where },
      ...group.keys.map(([keys, does]) => ({ kind: "key" as const, text: `${keys}${" ".repeat(Math.max(1, keyWidth - displayWidth(keys)))}${does}` }))
    ]);
    return (
      <ViewFrame
        title="Keys"
        columns={terminalColumns}
        height={terminalRows}
        keys="Esc back"
        bottom={decisionCard}
        bottomRows={decisionCardRows}
      >
        {lines.slice(0, viewBodyRows(terminalRows, decisionCardRows)).map((line, index) => (
          <Text
            key={`keys:${index}`}
            wrap="truncate"
            bold={line.kind === "where"}
            color={visualTokenColor(line.kind === "where" ? "text.primary" : "text.muted")}
          >
            {line.kind === "key" ? `  ${line.text}` : line.text || " "}
          </Text>
        ))}
      </ViewFrame>
    );
  }

  if (onboard.enabled) {
    return (
      <Box width={terminalColumns} height={terminalRows} flexDirection="column" overflow="hidden" paddingX={1}>
        <OnboardView state={onboard} />
      </Box>
    );
  }

  if (mainPane === "tickets") {
    return (
      <TicketsPane
        rows={paneOrder(ticketSnapshot?.rows ?? [])}
        selected={ticketSelection}
        columns={terminalColumns}
        height={terminalRows}
        summary={`${ticketsPillValue(ticketSnapshot?.status)}${ticketSnapshot?.unreachable?.length ? ` · ${ticketSnapshot.unreachable.join(", ")} unreachable` : ""}`}
        hosting={ticketsRef.current?.hosting() ?? false}
        bottom={decisionCard}
        bottomRows={decisionCardRows}
      />
    );
  }

  const latestSnapshot = runtime && lastSessionId ? safeWorkSnapshot(runtime, lastSessionId) : undefined;
  const swarmSurface = runtime ? safeSwarmSurface(runtime, 12) : undefined;
  const activeSearchMatch = currentTranscriptSearchMatch(transcriptSearch);
  const statusLine = (promptEmpty: boolean) => buildStatusLine({
    search: transcriptSearch.active
      ? {
        query: transcriptSearch.query.trim(),
        position: !transcriptSearch.query.trim() ? undefined : transcriptSearch.matches.length
          ? `${transcriptSearch.currentIndex + 1}/${transcriptSearch.matches.length}`
          : "no matches"
      }
      : undefined,
    budgetsReached: usageLine.budgetsReached,
    approvalsWaiting: idlePaneSnapshot.approvals.filter((record) => record.status === "pending").length - (approval ? 1 : 0),
    tickets: ticketSnapshot ? { needYou: ticketSnapshot.status.counts.person, working: ticketSnapshot.status.counts.working } : undefined,
    spentToday: usageLine.spentToday,
    promptEmpty,
    transcriptFocus
  });
  const renderStatusLine = ({ promptEmpty }: { promptEmpty: boolean }) => (
    <StatusLine {...statusLine(promptEmpty)} columns={terminalColumns} onItemClick={openStatusItem} />
  );
  const runningWorkerRecords = [...workers.values()].filter((worker) => worker.status === "running");
  const runningWorkers = runningWorkerRecords.length;
  const workerLines = busy && showActivityRail ? workerListLines(runningWorkerRecords) : [];
  const activityRows = 1 + workerLines.length;
  const activityLine = busy ? (
    <Box flexDirection="column" width="100%">
      {workerLines.map((line, index) => (
        <Text key={`worker:${index}`} wrap="truncate" color={visualTokenColor("text.muted")}>{line}</Text>
      ))}
      <ConversationStatusLine
      message={loopActivityTimeline.at(-1) ? formatConversationActivityLine(loopActivityTimeline.at(-1)!) : "Starting"}
      motionFrame={shouldAnimate ? motionTick : undefined}
      elapsedMs={busySinceRef.current ? Date.now() - busySinceRef.current : undefined}
      extra={[runningWorkers ? `${runningWorkers} worker${runningWorkers === 1 ? "" : "s"} (Ctrl+R)` : "", "Ctrl+C interrupts"].filter(Boolean).join(" · ")}
    />
    </Box>
  ) : undefined;
  if (mainPane === "chat") {
    const bottomRows = conversationBottomRows();
    const conversationRows = fullscreenConversationRows(terminalRows - CONVERSATION_HEADER_ROWS, bottomRows);
    const inputCapacity = chatInputCapacity();
    const bottom = decisionCard ?? (
      <ChatInputArea
        onSubmit={submitObjective}
        onCompletionRowsChange={setCompletionRows}
        onCompletionStateChange={setChatCompletion}
        controllerStateRef={chatInputState}
        extraCommands={extensionCommandCandidates}
        activity={activityLine}
        activityRows={activityRows}
        status={renderStatusLine}
        inputActive={!transcriptFocus && !transcriptSearch.active}
        yieldKey={(character, key, value) => value.length === 0 && !key.ctrl && !key.meta && (character === "?" || Boolean(key.escape))}
        onInputTelemetry={logTuiInputTelemetry}
        completionPlacement="overlay"
        maxRows={bottomRows}
        maxInputRows={inputCapacity.maxInputRows}
        columns={terminalColumns}
      />
    );
    const completionOverlay = !approval && !pendingPlan && chatCompletion.candidates.length > 0
      ? (
        <ChatCommandCandidates
          candidates={chatCompletion.candidates}
          selectedIndex={chatCompletion.selectedIndex}
          maxRows={chatCompletionOverlayRows(terminalRows, bottomRows)}
          columns={terminalColumns}
          overlay
        />
      )
      : undefined;
    return (
      <ConversationFullscreenLayout
        columns={terminalColumns}
        rows={terminalRows}
        bottomRows={bottomRows}
        headerRows={CONVERSATION_HEADER_ROWS}
        header={
          <ConversationHeader
            columns={terminalColumns}
            model={settingsSnapshot.models.worker || settingsSnapshot.models.planner || "no model"}
            workspace={displayWorkspace(process.cwd())}
            right={headerModeSpans({ runMode, permissionMode: settingsSnapshot.permissions.defaultMode, sandboxMode: runSandboxMode })}
          />
        }
        completionOverlay={completionOverlay}
        completionOverlayRows={chatCompletionOverlayRows(terminalRows, bottomRows)}
        scrollable={
          <ConversationFirstPane
            messages={messages}
            rows={conversationRows}
            columns={conversationTextColumns()}
            scrollOffset={conversationViewport.scrollOffset}
            newMessageCount={conversationViewport.newMessageCount}
            unseenStartIndex={conversationViewport.unseenStartIndex}
            expandedMessageKeys={messageCursor.expandedKeys}
            selectedMessageIndex={messageCursor.selectedIndex}
            searchMatchMessageIndex={activeSearchMatch?.messageIndex}
            searchMatchQuery={transcriptSearch.query}
            workspace={displayWorkspace(process.cwd())}
          />
        }
        bottom={bottom}
      />
    );
  }
  const viewBody = viewBodyRows(terminalRows, decisionCardRows);
  return (
    <ViewFrame
      title={mainPaneLabels[mainPane]}
      summary={mainPane === "log" ? `${actionLogRows.length} actions` : lastSessionId ? `session ${lastSessionId}` : undefined}
      columns={terminalColumns}
      height={terminalRows}
      keys={mainPane === "log" ? "↑↓ select · Enter details · PgUp/PgDn page · Esc back · / command" : "Esc back · / command"}
      bottom={decisionCard}
      bottomRows={decisionCardRows}
    >
      {mainPane === "log" ? (
        <ActionLog
          rows={actionLogRows}
          height={viewBody}
          columns={terminalColumns - 2}
          scrollOffset={actionLogScrollOffset}
          onScrollOffsetChange={setActionLogScrollOffset}
          motionFrame={shouldAnimate ? motionTick : undefined}
          selectedIndex={selectedActionIndex}
          header={false}
        />
      ) : (
        <IdleKernelView
          pane={mainPane}
          rows={viewBody}
          columns={terminalColumns - 2}
          messages={messages.slice(-4)}
          toolOutputs={toolResults.slice(-4)}
          sessions={idlePaneSnapshot.sessions}
          attempts={idlePaneSnapshot.attempts}
          leases={idlePaneSnapshot.leases}
          approvals={idlePaneSnapshot.approvals}
          workers={mergeWorkerRecords(workers, idlePaneSnapshot.workers, 6)}
          blackboard={idlePaneSnapshot.blackboard}
          swarmSurface={swarmSurface}
          symphonyDaemons={symphonyDaemons.slice(0, 4)}
          lastSessionId={lastSessionId}
          lastRoute={lastRoute}
          lastSnapshot={latestSnapshot}
          work={{ taskStates, taskCompleted, taskTotal }}
        />
      )}
    </ViewFrame>
  );
}
