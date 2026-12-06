import React from "react";
import { Box, Text, displayWidth } from "@swarm/tui-renderer";
import type { RunMode, RunSandboxMode } from "@swarm/runtime";
import type { WorkSnapshot } from "@swarm/protocol";
import type { WorkerRecord } from "@swarm/storage";
import type { SymphonyDaemonRecord } from "@swarm/symphony";
import type { SlashCommandSpec } from "@swarm/tooling/extensions";
import type { TuiActionRow } from "../action-log.js";
import type { TuiWorkState } from "../work-state.js";
import { ChatCommandCandidates, ChatInputArea, type ChatCompletionState, type ChatInputTelemetryEvent } from "../ChatInputArea.js";
import type { ChatInputControllerState } from "../chat-input-controller.js";
import { ActionLog } from "../components/ActionLog.js";
import { ConversationFirstPane } from "../components/ConversationFirstPane.js";
import { ConversationFullscreenLayout, ConversationStatusLine } from "../components/ConversationFullscreenLayout.js";
import { ConversationHeader } from "../components/ConversationHeader.js";
import { StatusLine } from "../components/StatusLine.js";
import { TicketsPane } from "../components/TicketsPane.js";
import { ViewFrame, viewBodyRows } from "../components/ViewFrame.js";
import { detailTitleForSource, fullscreenConversationRows, type ConversationViewportState } from "../conversation-layout.js";
import type { IdlePaneSnapshot } from "../idle-pane-snapshot.js";
import { mainPaneLabels, type MainPaneId } from "../main-panes.js";
import type { MessageCursorState } from "../message-folding.js";
import { KEYS_VIEW } from "../shortcuts.js";
import { buildStatusLine, type StatusItemId } from "../status-line.js";
import type { SwarmSurfaceProjection } from "../swarm-surface.js";
import { visualTokenColor } from "../theme.js";
import type { TicketSnapshot } from "../tickets/controller.js";
import { paneOrder, ticketsPillValue } from "../tickets/view-model.js";
import type { TranscriptSearchState } from "../transcript-search.js";
import { displayWorkspace, formatConversationActivityLine, headerModeSpans, mergeWorkerRecords, workerListLines } from "./helpers.js";
import { IdleKernelView, OnboardView } from "./idle-views.js";
import { CONVERSATION_HEADER_ROWS, type ChatMessage, type LoopActivityState, type OnboardState, type RouteState, type ToolResultState } from "./types.js";

export function DetailOverlayView(props: {
  latestDetail: string;
  latestDetailSource: "none" | "command" | "task" | "event" | "ai";
  detailScroll: number;
  lastSessionId?: string;
  terminalColumns: number;
  terminalRows: number;
  decisionCard?: React.ReactElement;
  decisionCardRows?: number;
}): React.ReactElement {
  const lines = (props.latestDetail || "No detail output yet.").split(/\r?\n/u);
  const bodyRows = viewBodyRows(props.terminalRows, props.decisionCardRows);
  const first = Math.min(props.detailScroll + 1, lines.length);
  const last = Math.min(props.detailScroll + bodyRows, lines.length);
  return (
    <ViewFrame
      title={detailTitleForSource(props.latestDetailSource === "none" ? undefined : props.latestDetailSource)}
      summary={`lines ${first}-${last} of ${lines.length}${props.lastSessionId ? ` · ${props.lastSessionId}` : ""}`}
      columns={props.terminalColumns}
      height={props.terminalRows}
      keys="↑↓ scroll · PgUp/PgDn page · Esc back"
      bottom={props.decisionCard}
      bottomRows={props.decisionCardRows}
    >
      {lines.slice(props.detailScroll, props.detailScroll + bodyRows).map((line, index) => (
        <Text key={`${props.detailScroll + index}`} wrap="truncate" color={visualTokenColor("text.primary")}>{line || " "}</Text>
      ))}
    </ViewFrame>
  );
}

export function KeysOverlayView(props: {
  terminalColumns: number;
  terminalRows: number;
  decisionCard?: React.ReactElement;
  decisionCardRows?: number;
}): React.ReactElement {
  const keyWidth = Math.max(...KEYS_VIEW.flatMap((group) => group.keys.map(([keys]) => displayWidth(keys)))) + 2;
  const lines = KEYS_VIEW.flatMap((group, index) => [
    ...(index ? [{ kind: "blank" as const, text: "" }] : []),
    { kind: "where" as const, text: group.where },
    ...group.keys.map(([keys, does]) => ({ kind: "key" as const, text: `${keys}${" ".repeat(Math.max(1, keyWidth - displayWidth(keys)))}${does}` }))
  ]);
  return (
    <ViewFrame
      title="Keys"
      columns={props.terminalColumns}
      height={props.terminalRows}
      keys="Esc back"
      bottom={props.decisionCard}
      bottomRows={props.decisionCardRows}
    >
      {lines.slice(0, viewBodyRows(props.terminalRows, props.decisionCardRows)).map((line, index) => (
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

export function OnboardScreenView(props: {
  terminalColumns: number;
  terminalRows: number;
  onboard: OnboardState;
}): React.ReactElement {
  return (
    <Box width={props.terminalColumns} height={props.terminalRows} flexDirection="column" overflow="hidden" paddingX={1}>
      <OnboardView state={props.onboard} />
    </Box>
  );
}

export function TicketsScreenView(props: {
  ticketSnapshot?: TicketSnapshot;
  ticketSelection: number;
  terminalColumns: number;
  terminalRows: number;
  hosting: boolean;
  decisionCard?: React.ReactElement;
  decisionCardRows?: number;
}): React.ReactElement {
  return (
    <TicketsPane
      rows={paneOrder(props.ticketSnapshot?.rows ?? [])}
      selected={props.ticketSelection}
      columns={props.terminalColumns}
      height={props.terminalRows}
      summary={`${ticketsPillValue(props.ticketSnapshot?.status)}${props.ticketSnapshot?.unreachable?.length ? ` · ${props.ticketSnapshot.unreachable.join(", ")} unreachable` : ""}`}
      hosting={props.hosting}
      bottom={props.decisionCard}
      bottomRows={props.decisionCardRows}
    />
  );
}

export function ChatPaneView(props: {
  terminalColumns: number;
  terminalRows: number;
  bottomRows: number;
  maxInputRows: number;
  completionOverlayRows: number;
  conversationTextColumns: number;
  model: string;
  runMode: RunMode;
  permissionMode: string;
  runSandboxMode: RunSandboxMode;
  messages: ChatMessage[];
  conversationViewport: ConversationViewportState;
  messageCursor: MessageCursorState;
  activeSearchMatchMessageIndex?: number;
  transcriptSearch: TranscriptSearchState;
  usageLine: { budgetsReached: readonly string[]; spentToday?: string };
  approvalsWaiting: number;
  ticketSnapshot?: TicketSnapshot;
  transcriptFocus: boolean;
  openStatusItem: (item: StatusItemId) => void;
  workers: Map<string, WorkerRecord>;
  busy: boolean;
  showActivityRail: boolean;
  loopActivityTimeline: LoopActivityState[];
  shouldAnimate: boolean;
  motionTick: number;
  busySince?: number;
  decisionCard?: React.ReactElement;
  showCompletionOverlay: boolean;
  chatCompletion: ChatCompletionState;
  submitObjective: (value: string) => void;
  setCompletionRows: (rows: number) => void;
  setChatCompletion: (state: ChatCompletionState) => void;
  chatInputState: React.MutableRefObject<ChatInputControllerState>;
  extensionCommandCandidates: SlashCommandSpec[];
  logTuiInputTelemetry: (event: ChatInputTelemetryEvent) => void;
}): React.ReactElement {
  const statusLine = (promptEmpty: boolean) => buildStatusLine({
    search: props.transcriptSearch.active
      ? {
        query: props.transcriptSearch.query.trim(),
        position: !props.transcriptSearch.query.trim() ? undefined : props.transcriptSearch.matches.length
          ? `${props.transcriptSearch.currentIndex + 1}/${props.transcriptSearch.matches.length}`
          : "no matches"
      }
      : undefined,
    budgetsReached: props.usageLine.budgetsReached,
    approvalsWaiting: props.approvalsWaiting,
    tickets: props.ticketSnapshot ? { needYou: props.ticketSnapshot.status.counts.person, working: props.ticketSnapshot.status.counts.working } : undefined,
    spentToday: props.usageLine.spentToday,
    promptEmpty,
    transcriptFocus: props.transcriptFocus
  });
  const renderStatusLine = ({ promptEmpty }: { promptEmpty: boolean }) => (
    <StatusLine {...statusLine(promptEmpty)} columns={props.terminalColumns} onItemClick={props.openStatusItem} />
  );
  const runningWorkerRecords = [...props.workers.values()].filter((worker) => worker.status === "running");
  const runningWorkers = runningWorkerRecords.length;
  const workerLines = props.busy && props.showActivityRail ? workerListLines(runningWorkerRecords) : [];
  const activityRows = 1 + workerLines.length;
  const activityLine = props.busy ? (
    <Box flexDirection="column" width="100%">
      {workerLines.map((line, index) => (
        <Text key={`worker:${index}`} wrap="truncate" color={visualTokenColor("text.muted")}>{line}</Text>
      ))}
      <ConversationStatusLine
        message={props.loopActivityTimeline.at(-1) ? formatConversationActivityLine(props.loopActivityTimeline.at(-1)!) : "Starting"}
        motionFrame={props.shouldAnimate ? props.motionTick : undefined}
        elapsedMs={props.busySince ? Date.now() - props.busySince : undefined}
        extra={[runningWorkers ? `${runningWorkers} worker${runningWorkers === 1 ? "" : "s"} (Ctrl+R)` : "", "Ctrl+C interrupts"].filter(Boolean).join(" · ")}
      />
    </Box>
  ) : undefined;
  const conversationRows = fullscreenConversationRows(props.terminalRows - CONVERSATION_HEADER_ROWS, props.bottomRows);
  const { chatInputState } = props;
  const bottom = props.decisionCard ?? (
    <ChatInputArea
      onSubmit={props.submitObjective}
      onCompletionRowsChange={props.setCompletionRows}
      onCompletionStateChange={props.setChatCompletion}
      controllerStateRef={chatInputState}
      extraCommands={props.extensionCommandCandidates}
      activity={activityLine}
      activityRows={activityRows}
      status={renderStatusLine}
      inputActive={!props.transcriptFocus && !props.transcriptSearch.active}
      yieldKey={(character, key, value) => value.length === 0 && !key.ctrl && !key.meta && (character === "?" || Boolean(key.escape))}
      onInputTelemetry={props.logTuiInputTelemetry}
      completionPlacement="overlay"
      maxRows={props.bottomRows}
      maxInputRows={props.maxInputRows}
      columns={props.terminalColumns}
    />
  );
  const completionOverlay = props.showCompletionOverlay
    ? (
      <ChatCommandCandidates
        candidates={props.chatCompletion.candidates}
        selectedIndex={props.chatCompletion.selectedIndex}
        maxRows={props.completionOverlayRows}
        columns={props.terminalColumns}
        overlay
      />
    )
    : undefined;
  return (
    <ConversationFullscreenLayout
      columns={props.terminalColumns}
      rows={props.terminalRows}
      bottomRows={props.bottomRows}
      headerRows={CONVERSATION_HEADER_ROWS}
      header={
        <ConversationHeader
          columns={props.terminalColumns}
          model={props.model}
          workspace={displayWorkspace(process.cwd())}
          right={headerModeSpans({ runMode: props.runMode, permissionMode: props.permissionMode, sandboxMode: props.runSandboxMode })}
        />
      }
      completionOverlay={completionOverlay}
      completionOverlayRows={props.completionOverlayRows}
      scrollable={
        <ConversationFirstPane
          messages={props.messages}
          rows={conversationRows}
          columns={props.conversationTextColumns}
          scrollOffset={props.conversationViewport.scrollOffset}
          newMessageCount={props.conversationViewport.newMessageCount}
          unseenStartIndex={props.conversationViewport.unseenStartIndex}
          expandedMessageKeys={props.messageCursor.expandedKeys}
          selectedMessageIndex={props.messageCursor.selectedIndex}
          searchMatchMessageIndex={props.activeSearchMatchMessageIndex}
          searchMatchQuery={props.transcriptSearch.query}
          workspace={displayWorkspace(process.cwd())}
        />
      }
      bottom={bottom}
    />
  );
}

export function SecondaryPaneView(props: {
  mainPane: Exclude<MainPaneId, "chat" | "tickets">;
  terminalColumns: number;
  terminalRows: number;
  decisionCard?: React.ReactElement;
  decisionCardRows?: number;
  actionLogRows: TuiActionRow[];
  actionLogScrollOffset: number;
  setActionLogScrollOffset: (offset: number) => void;
  shouldAnimate: boolean;
  motionTick: number;
  selectedActionIndex: number;
  messages: ChatMessage[];
  toolResults: ToolResultState[];
  idlePaneSnapshot: IdlePaneSnapshot;
  workers: Map<string, WorkerRecord>;
  swarmSurface?: SwarmSurfaceProjection;
  symphonyDaemons: SymphonyDaemonRecord[];
  lastSessionId?: string;
  lastRoute?: RouteState;
  latestSnapshot?: WorkSnapshot;
  taskStates: TuiWorkState["taskStates"];
  taskCompleted: number;
  taskTotal: number;
}): React.ReactElement {
  const { idlePaneSnapshot, workers, toolResults } = props;
  const viewBody = viewBodyRows(props.terminalRows, props.decisionCardRows);
  return (
    <ViewFrame
      title={mainPaneLabels[props.mainPane]}
      summary={props.mainPane === "log" ? `${props.actionLogRows.length} actions` : props.lastSessionId ? `session ${props.lastSessionId}` : undefined}
      columns={props.terminalColumns}
      height={props.terminalRows}
      keys={props.mainPane === "log" ? "↑↓ select · Enter details · PgUp/PgDn page · Esc back · / command" : "Esc back · / command"}
      bottom={props.decisionCard}
      bottomRows={props.decisionCardRows}
    >
      {props.mainPane === "log" ? (
        <ActionLog
          rows={props.actionLogRows}
          height={viewBody}
          columns={props.terminalColumns - 2}
          scrollOffset={props.actionLogScrollOffset}
          onScrollOffsetChange={props.setActionLogScrollOffset}
          motionFrame={props.shouldAnimate ? props.motionTick : undefined}
          selectedIndex={props.selectedActionIndex}
          header={false}
        />
      ) : (
        <IdleKernelView
          pane={props.mainPane}
          rows={viewBody}
          columns={props.terminalColumns - 2}
          messages={props.messages.slice(-4)}
          toolOutputs={toolResults.slice(-4)}
          sessions={idlePaneSnapshot.sessions}
          attempts={idlePaneSnapshot.attempts}
          leases={idlePaneSnapshot.leases}
          approvals={idlePaneSnapshot.approvals}
          workers={mergeWorkerRecords(workers, idlePaneSnapshot.workers, 6)}
          blackboard={idlePaneSnapshot.blackboard}
          swarmSurface={props.swarmSurface}
          symphonyDaemons={props.symphonyDaemons.slice(0, 4)}
          lastSessionId={props.lastSessionId}
          lastRoute={props.lastRoute}
          lastSnapshot={props.latestSnapshot}
          work={{ taskStates: props.taskStates, taskCompleted: props.taskCompleted, taskTotal: props.taskTotal }}
        />
      )}
    </ViewFrame>
  );
}
