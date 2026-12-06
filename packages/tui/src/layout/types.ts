import type { MarkdownLine } from "../markdown-rendering.js";
import type { TuiColorRef, TuiTone } from "../theme.js";

export type ConversationMessage = {
  role: "user" | "assistant" | "system";
  brief: string;
  detail?: string;
  preview?: string;
  kind?: "message" | "command" | "tool_use" | "tool_result" | "thinking" | "approval" | "progress";
  title?: string;
  status?: "running" | "pending" | "success" | "warning" | "error" | "info";
  /** Names a row that is updated in place, such as a tool call by its task id or a subagent by its worker id. */
  id?: string;
  /** A tool call or subagent row: what it does, and how it went. */
  tool?: TranscriptTool;
  /** One line under an answer: what the run changed and checked, or how it ended when it did not complete. */
  footer?: { text: string; status: "success" | "warning" | "error" | "info" };
};

export type TranscriptTool = {
  /** What the call does in a word (Read, Edit, Bash, Agent…), and what it acts on. */
  verb: string;
  target: string;
  /** Whether it asked for approval and what was decided. */
  approval?: "pending" | "approved" | "denied";
  /** Why it failed or stopped, in a few words. */
  note?: string;
  startedAt?: number;
  ms?: number;
};

export type ConversationLineSpan = {
  text: string;
  color?: TuiColorRef;
  backgroundColor?: TuiColorRef;
  tone?: TuiTone;
  bold?: boolean;
  dim?: boolean;
  underline?: boolean;
};

export type ConversationLine = {
  key: string;
  role: ConversationMessage["role"];
  messageIndex?: number;
  text: string;
  spans?: ConversationLineSpan[];
  kind: "label" | MarkdownLine["kind"] | "divider";
  firstPrefixText?: string;
  continuationPrefix?: string;
  bold?: boolean;
  dim?: boolean;
  selected?: boolean;
  tone?: TuiTone;
  backgroundColor?: TuiColorRef;
  underline?: boolean;
};

export type ConversationFirstLayout = {
  transcript: ConversationLine[];
  activity: string[];
  transcriptLimit: number;
  activityLimit: number;
  scrollOffset: number;
  hiddenBelow: number;
  stickyPrompt?: string;
  bottomPill?: string;
};

export type ConversationViewportState = {
  scrollOffset: number;
  newMessageCount: number;
  unseenStartIndex?: number;
};

export type DetailOpenTarget = "latest" | "selected-action" | "none";

export type DetailOpenInputIntent = "explicit" | "focused" | "submit" | "none";

export type TuiDensity = "compact" | "default" | "comfortable";

export type TuiDensityPreference = TuiDensity | "auto";

export type TuiFocusOwner = "input" | "detail" | "action-log" | "footer" | "message" | "onboarding" | "approval";

export type TuiFocusTransitionReason =
  | "startup"
  | "empty-enter"
  | "submit"
  | "explicit-open-detail"
  | "focused-open-detail"
  | "close-detail"
  | "select-action"
  | "select-footer"
  | "select-message"
  | "debug-hydration"
  | "unknown";

export type TuiFocusTransitionDecision = {
  focusBefore: TuiFocusOwner;
  focusAfter: TuiFocusOwner;
  detailBefore: boolean;
  detailAfter: boolean;
  paneBefore: string;
  paneAfter: string;
  detailSource?: "none" | "ai" | "command" | "task" | "event";
  reason: TuiFocusTransitionReason;
  allowed: boolean;
  blockedReason?: string;
};

export type InlineInspectorTarget = {
  enabled: boolean;
  source: "ai" | "command" | "task" | "event";
  title: string;
};

export type TuiScreenMode = {
  density: TuiDensity;
  compactStatus: boolean;
  showCurrentAction: boolean;
  showInspector: boolean;
  primarySurface: "conversation" | "trace" | "operator";
};

export type ConversationRendererZoneName =
  | "viewport"
  | "scrollRegion"
  | "bottomChrome"
  | "completionOverlay"
  | "inspector";

export type ConversationDomNodeRole =
  | "root"
  | "conversation"
  | "scrollback"
  | "statusBar"
  | "composer"
  | "inspector"
  | "overlay"
  | "detailPane";

export type ConversationDomOverflow = "visible" | "hidden" | "scroll";

export type ConversationRendererZone = {
  name: ConversationRendererZoneName;
  debugName: string;
  left: number;
  top: number;
  width: number;
  height: number;
  rightExclusive: number;
  bottomExclusive: number;
};

export type ConversationDomNode = {
  id: string;
  role: ConversationDomNodeRole;
  debugName: string;
  left: number;
  top: number;
  width: number;
  height: number;
  rightExclusive: number;
  bottomExclusive: number;
  zIndex: number;
  focusable: boolean;
  overflow: ConversationDomOverflow;
  parentId?: string;
};

export type ConversationRendererContract = {
  rows: number;
  columns: number;
  activePaneDebugName: string;
  focusOwnerId: string;
  zones: {
    viewport: ConversationRendererZone;
    scrollRegion: ConversationRendererZone;
    bottomChrome: ConversationRendererZone;
    completionOverlay?: ConversationRendererZone;
    inspector?: ConversationRendererZone;
  };
  nodes: {
    root: ConversationDomNode;
    conversation: ConversationDomNode;
    scrollback: ConversationDomNode;
    statusBar?: ConversationDomNode;
    composer: ConversationDomNode;
    inspector?: ConversationDomNode;
    overlay?: ConversationDomNode;
    detailPane?: ConversationDomNode;
  };
};

export type ConversationDomLayoutIssue = {
  kind: "overlap" | "containment" | "focus";
  nodeId: string;
  otherNodeId?: string;
  message: string;
};

/** The rule above the prompt, the prompt line and the status line. */
export const CONVERSATION_PROMPT_CHROME_ROWS = 3;

export const CONVERSATION_MIN_TRANSCRIPT_ROWS = 4;

export const CONVERSATION_MAX_INPUT_ROWS = 4;

/** A row of the transcript to render: one message, or a turn's settled tool calls folded into one line (or unfolded). */
export type ConversationRenderEntry =
  | { kind: "message"; index: number }
  | { kind: "group"; first: number; indices: number[]; expanded: boolean };

export const isToolRow = (message: ConversationMessage | undefined): boolean => message?.kind === "tool_use" && Boolean(message.tool);

export const TOOL_INDENT = "  ";

export const VERB_WIDTH = 7;

export type ConversationRenderOptions = {
  unseenStartIndex?: number;
  newMessageCount?: number;
  expandedMessageKeys?: ReadonlySet<string>;
  selectedMessageIndex?: number;
  searchMatchMessageIndex?: number;
  searchMatchQuery?: string;
};
