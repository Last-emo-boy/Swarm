import type React from "react";
import type { SwarmSettings } from "@swarm/config";
import type { ToolApprovalRequest } from "@swarm/protocol";
import type { PlannedSession, ResultCard as RuntimeResultCard, RunMode, RunSandboxMode, RuntimeEvent, SwarmRuntime } from "@swarm/runtime";
import type { HandoffSessionRecord, WorkerRecord } from "@swarm/storage";
import type { SymphonyDaemonManager, SymphonyDaemonRecord } from "@swarm/symphony";
import type { CustomCommandRecord, ParsedSlashCommand, PluginRecord } from "@swarm/tooling/extensions";
import type { LspStatusReport } from "@swarm/tooling/lsp";
import type { TuiActionRow } from "../action-log.js";
import type { ChatInputControllerState } from "../chat-input-controller.js";
import type { ApprovalOverlayDecision } from "../components/ApprovalOverlay.js";
import type { ConversationViewportState, TuiDensity, TuiDensityPreference, TuiFocusTransitionDecision } from "../conversation-layout.js";
import type { MainPaneId } from "../main-panes.js";
import type { TuiMesh } from "../mesh-commands.js";
import type { MessageCursorState } from "../message-folding.js";
import type { StatusItemId } from "../status-line.js";
import type { TicketSnapshot, TuiTickets } from "../tickets/controller.js";
import type { TranscriptSearchState } from "../transcript-search.js";
import type { TuiWorkState } from "../work-state.js";
import type { ChatMessage, LoopActivityState, OnboardState, RouteState, SlashCommandResult, TaskState, ToolResultState } from "./types.js";

type SetState<T> = React.Dispatch<React.SetStateAction<T>>;
type RefObj<T> = React.MutableRefObject<T>;

export interface SwarmAppContext {
  // State values & derived measurements
  actionLogPageRows: number;
  actionLogRows: TuiActionRow[];
  approval: ToolApprovalRequest | undefined;
  busy: boolean;
  detailHeight: number;
  detailOpen: boolean;
  events: RuntimeEvent[];
  handoffs: Map<string, HandoffSessionRecord>;
  keysOpen: boolean;
  lastRoute: RouteState | undefined;
  lastSessionId: string | undefined;
  latestDetail: string;
  latestDetailSource: "none" | "ai" | "task" | "command" | "event";
  latestResultCard: RuntimeResultCard | undefined;
  lspStatusReport: LspStatusReport | undefined;
  mainPane: MainPaneId;
  messageCursor: MessageCursorState;
  messages: ChatMessage[];
  onboard: OnboardState;
  pendingPlan: PlannedSession | undefined;
  runMode: RunMode;
  runSandboxMode: RunSandboxMode;
  runtime: SwarmRuntime | undefined;
  screenDensity: TuiDensity;
  selectedActionIndex: number;
  settingsSnapshot: SwarmSettings;
  symphonyDaemons: SymphonyDaemonRecord[];
  taskCompleted: number;
  taskStates: Map<string, TaskState>;
  taskTotal: number;
  terminalColumns: number;
  terminalRows: number;
  ticketSelection: number;
  ticketSnapshot: TicketSnapshot | undefined;
  toolResults: ToolResultState[];
  transcriptFocus: boolean;
  transcriptSearch: TranscriptSearchState;
  tuiDensity: TuiDensityPreference;
  workers: Map<string, WorkerRecord>;

  // Refs
  chatInputState: RefObj<ChatInputControllerState>;
  chatSessionId: RefObj<string>;
  lastActionLogEventSignatureRef: RefObj<string | undefined>;
  symphonyDaemonManager: RefObj<SymphonyDaemonManager | undefined>;

  // Setters
  setActionLogScrollOffset: SetState<number>;
  setApprovalExpanded: SetState<boolean>;
  setBusy: SetState<boolean>;
  setConversationViewport: SetState<ConversationViewportState>;
  setDetailOpen: SetState<boolean>;
  setDetailScroll: SetState<number>;
  setEvents: SetState<RuntimeEvent[]>;
  setHandoffs: SetState<Map<string, HandoffSessionRecord>>;
  setKeysOpen: SetState<boolean>;
  setLastSessionId: SetState<string | undefined>;
  setLatestDetail: SetState<string>;
  setLatestDetailSource: SetState<"none" | "ai" | "task" | "command" | "event">;
  setLatestResultCard: SetState<RuntimeResultCard | undefined>;
  setLoopActivityTimeline: SetState<LoopActivityState[]>;
  setMainPane: SetState<MainPaneId>;
  setMessageCursor: SetState<MessageCursorState>;
  setOnboard: SetState<OnboardState>;
  setPendingPlan: SetState<PlannedSession | undefined>;
  setRunMode: SetState<RunMode>;
  setRunSandboxMode: SetState<RunSandboxMode>;
  setRuntime: SetState<SwarmRuntime | undefined>;
  setSelectedActionIndex: SetState<number>;
  setShowActivityRail: SetState<boolean>;
  setSymphonyDaemons: SetState<SymphonyDaemonRecord[]>;
  setTaskWorkState: SetState<TuiWorkState>;
  setTicketSelection: SetState<number>;
  setToolResults: SetState<ToolResultState[]>;
  setTranscriptFocus: SetState<boolean>;
  setTranscriptSearch: SetState<TranscriptSearchState>;
  setTuiDensity: SetState<TuiDensityPreference>;
  setWorkers: SetState<Map<string, WorkerRecord>>;

  // Callbacks & helpers
  exit: () => void;
  advanceOnboard: () => void;
  appendChatMessage: (message: ChatMessage) => void;
  appendChatTranscriptMessage: (message: ChatMessage, options?: { preserveSearch?: boolean }) => void;
  appendReadRootPreflightMessage: (objective: string) => void;
  buildPermissionsCommandResult: (settings?: SwarmSettings) => SlashCommandResult;
  clearDetailState: () => void;
  conversationBottomRows: () => number;
  conversationTextColumns: () => number;
  createRuntime: () => SwarmRuntime;
  emitTuiFocusTransition: (
    decision: TuiFocusTransitionDecision,
    keyEvent: Extract<RuntimeEvent, { type: "tui_focus" }>["key_event"],
    actionId?: string
  ) => void;
  executePendingPlan: () => Promise<void>;
  executeSlashTool: (inputs: Record<string, unknown>) => Promise<SlashCommandResult>;
  focusDecisionForInput: (
    character: string | undefined,
    key: { ctrl?: boolean; return?: boolean; escape?: boolean },
    options?: {
      focusBefore?: TuiFocusTransitionDecision["focusBefore"];
      hasFocusedTarget?: boolean;
    }
  ) => TuiFocusTransitionDecision;
  handleActionLogInput: (
    character: string | undefined,
    key: { ctrl?: boolean; pageUp?: boolean; pageDown?: boolean; upArrow?: boolean; downArrow?: boolean; return?: boolean }
  ) => boolean;
  handleApprovalInput: (character: string | undefined, key: { ctrl?: boolean; escape?: boolean }) => boolean;
  handleChatFocusInput: (
    character: string | undefined,
    key: {
      ctrl?: boolean;
      meta?: boolean;
      return?: boolean;
      escape?: boolean;
      upArrow?: boolean;
      downArrow?: boolean;
      pageUp?: boolean;
      pageDown?: boolean;
      tab?: boolean;
      backspace?: boolean;
      delete?: boolean;
    }
  ) => boolean;
  handleConversationScrollInput: (
    character: string | undefined,
    key: { ctrl?: boolean; pageUp?: boolean; pageDown?: boolean }
  ) => boolean;
  handleDetailInput: (key: { upArrow?: boolean; downArrow?: boolean; pageUp?: boolean; pageDown?: boolean }) => void;
  handleOnboardInput: (
    character: string | undefined,
    key: { return?: boolean; tab?: boolean; backspace?: boolean; delete?: boolean; ctrl?: boolean; meta?: boolean }
  ) => void;
  handleSlashCommand: (commandLine: string) => Promise<void>;
  handleTicketsPaneInput: (
    character: string | undefined,
    key: { upArrow?: boolean; downArrow?: boolean; return?: boolean; escape?: boolean; ctrl?: boolean }
  ) => boolean;
  handleTranscriptSearchInput: (
    character: string | undefined,
    key: {
      ctrl?: boolean;
      meta?: boolean;
      return?: boolean;
      escape?: boolean;
      backspace?: boolean;
      delete?: boolean;
      upArrow?: boolean;
      downArrow?: boolean;
    }
  ) => boolean;
  handleViewInput: (character: string | undefined, key: { ctrl?: boolean; meta?: boolean; escape?: boolean }) => boolean;
  jumpToConversationMessage: (messageIndex: number) => void;
  leaveTranscript: () => void;
  logTuiExitTelemetry: (reason: "onboarding" | "interrupt-requested" | "exit") => void;
  meshController: () => TuiMesh;
  openSelectedActionDetail: (fullscreen: boolean) => void;
  openSelectedMessageDetail: () => void;
  openTaskDetail: () => void;
  openTranscriptSearch: (query?: string) => void;
  pushError: (error: unknown) => void;
  recordAiDetail: (detail: string) => void;
  recordCommandDetail: (detail: string, open?: boolean) => void;
  recordEventDetail: (detail: string) => void;
  refreshSettingsSurface: (targetRuntime?: SwarmRuntime) => SwarmSettings;
  refreshSymphonyDaemonState: (manager?: SymphonyDaemonManager) => void;
  refreshTickets: () => void;
  renderLspStatusDetail: () => Promise<string>;
  replaceChatTranscript: (next: ChatMessage[]) => void;
  requestToolApproval: (request: ToolApprovalRequest) => Promise<boolean>;
  requireSymphonyDaemonManager: () => SymphonyDaemonManager;
  resolveApprovalDecision: (decision: ApprovalOverlayDecision) => void;
  runCustomSlashCommand: (command: CustomCommandRecord, rawArgs: string) => Promise<SlashCommandResult>;
  runPluginSlashCommand: (
    command: { plugin: PluginRecord; contribution: PluginRecord["contributions"][number] },
    rawArgs: string
  ) => Promise<SlashCommandResult>;
  runSlashCommand: (command: string, args: string[], parsed?: ParsedSlashCommand) => Promise<SlashCommandResult>;
  saveOnboarding: () => Promise<string>;
  selectMessage: (index: number) => void;
  ticketsController: () => TuiTickets;
  updateLspStatusReport: (report: LspStatusReport) => void;
  openStatusItem?: (id: StatusItemId) => void;
}
