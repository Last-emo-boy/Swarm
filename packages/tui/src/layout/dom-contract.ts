import type { ConversationDomLayoutIssue, ConversationDomNode, ConversationDomNodeRole, ConversationDomOverflow, ConversationRendererContract, ConversationRendererZone, ConversationRendererZoneName, DetailOpenInputIntent, DetailOpenTarget, InlineInspectorTarget, TuiDensity, TuiDensityPreference, TuiFocusOwner, TuiFocusTransitionDecision, TuiScreenMode } from "./types.js";

export function conversationRendererContract(input: {
  rows: number;
  columns?: number;
  bottomRows: number;
  completionOverlayRows?: number;
  pane?: string;
  showInspector?: boolean;
  approval?: boolean;
  pendingPlan?: boolean;
}): ConversationRendererContract {
  const rows = Math.max(1, Math.floor(input.rows));
  const columns = Math.max(1, Math.floor(input.columns ?? 80));
  const maxBottomRows = Math.max(0, rows - 1);
  const bottomRows = maxBottomRows <= 0
    ? 0
    : Math.max(1, Math.min(Math.floor(input.bottomRows), maxBottomRows));
  const scrollableRows = Math.max(1, rows - bottomRows);
  const viewport = rendererZone("viewport", 0, 0, columns, rows);
  const scrollRegion = rendererZone("scrollRegion", 0, 0, columns, scrollableRows);
  const bottomChrome = rendererZone("bottomChrome", 0, scrollRegion.bottomExclusive, columns, bottomRows);
  const completionRows = input.completionOverlayRows === undefined
    ? 0
    : Math.max(1, Math.min(Math.floor(input.completionOverlayRows), scrollRegion.height));
  const completionOverlay = completionRows > 0
    ? rendererZone("completionOverlay", 0, scrollRegion.bottomExclusive - completionRows, columns, completionRows)
    : undefined;
  const inspector = shouldOwnInlineInspector({
    pane: input.pane ?? "chat",
    columns,
    showInspector: input.showInspector,
    approval: input.approval,
    pendingPlan: input.pendingPlan
  })
    ? rendererZone("inspector", inspectorLeft(columns), scrollRegion.top, inspectorWidth(columns), scrollRegion.height)
    : undefined;
  const nodes = conversationDomNodes({
    columns,
    rows,
    scrollRegion,
    bottomChrome,
    completionOverlay,
    inspector
  });

  return {
    rows,
    columns,
    activePaneDebugName: conversationPaneDebugName(input.pane ?? "chat"),
    focusOwnerId: "composer",
    zones: {
      viewport,
      scrollRegion,
      bottomChrome,
      ...(completionOverlay ? { completionOverlay } : {}),
      ...(inspector ? { inspector } : {})
    },
    nodes
  };
}

export function conversationPaneDebugName(pane: string | undefined): string {
  const normalized = (pane ?? "chat")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return `pane:${normalized || "chat"}`;
}

export function validateConversationDomLayout(
  contract: ConversationRendererContract
): ConversationDomLayoutIssue[] {
  const issues: ConversationDomLayoutIssue[] = [];
  const nodes = conversationDomNodeList(contract);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (const node of nodes) {
    if (node.parentId) {
      const parent = byId.get(node.parentId);
      if (!parent || !domNodeContains(parent, node)) {
        issues.push({
          kind: "containment",
          nodeId: node.id,
          otherNodeId: node.parentId,
          message: `${node.id} must fit inside ${node.parentId}`
        });
      }
    }
  }

  const focusOwner = byId.get(contract.focusOwnerId);
  if (!focusOwner || !focusOwner.focusable) {
    issues.push({
      kind: "focus",
      nodeId: contract.focusOwnerId,
      message: `${contract.focusOwnerId} must be a focusable renderer node`
    });
  }

  for (const node of nodes) {
    if (node.id === "scrollback" && rectsOverlap(node, contract.nodes.composer)) {
      issues.push({
        kind: "overlap",
        nodeId: node.id,
        otherNodeId: "composer",
        message: "scrollback must not overlap composer"
      });
    }
    if (node.role === "overlay" && rectsOverlap(node, contract.nodes.composer)) {
      issues.push({
        kind: "overlap",
        nodeId: node.id,
        otherNodeId: "composer",
        message: "overlay must not cover composer"
      });
    }
    if (node.role === "inspector" && node.focusable) {
      issues.push({
        kind: "focus",
        nodeId: node.id,
        message: "inline inspector must not own prompt focus"
      });
    }
  }

  return issues;
}

function rendererZone(
  name: ConversationRendererZoneName,
  left: number,
  top: number,
  width: number,
  height: number
): ConversationRendererZone {
  const normalizedLeft = Math.max(0, Math.floor(left));
  const normalizedTop = Math.max(0, Math.floor(top));
  const normalizedWidth = Math.max(0, Math.floor(width));
  const normalizedHeight = Math.max(0, Math.floor(height));
  return {
    name,
    debugName: `zone:${name}`,
    left: normalizedLeft,
    top: normalizedTop,
    width: normalizedWidth,
    height: normalizedHeight,
    rightExclusive: normalizedLeft + normalizedWidth,
    bottomExclusive: normalizedTop + normalizedHeight
  };
}

function conversationDomNodes(input: {
  columns: number;
  rows: number;
  scrollRegion: ConversationRendererZone;
  bottomChrome: ConversationRendererZone;
  completionOverlay?: ConversationRendererZone;
  inspector?: ConversationRendererZone;
}): ConversationRendererContract["nodes"] {
  const root = conversationDomNode({
    id: "root",
    role: "root",
    left: 0,
    top: 0,
    width: input.columns,
    height: input.rows,
    zIndex: 0,
    overflow: "hidden"
  });
  const conversationWidth = input.inspector
    ? Math.max(1, input.inspector.left - 1)
    : input.columns;
  const conversation = conversationDomNode({
    id: "conversation",
    role: "conversation",
    left: 0,
    top: input.scrollRegion.top,
    width: conversationWidth,
    height: input.scrollRegion.height,
    zIndex: 1,
    overflow: "hidden",
    parentId: "root"
  });
  const scrollback = conversationDomNode({
    id: "scrollback",
    role: "scrollback",
    left: conversation.left,
    top: conversation.top,
    width: conversation.width,
    height: conversation.height,
    zIndex: 1,
    overflow: "scroll",
    parentId: "conversation"
  });
  const statusBar = input.bottomChrome.height > 1
    ? conversationDomNode({
      id: "statusBar",
      role: "statusBar",
      left: 0,
      top: input.bottomChrome.top,
      width: input.columns,
      height: Math.max(0, input.bottomChrome.height - 1),
      zIndex: 2,
      overflow: "hidden",
      parentId: "root"
    })
    : undefined;
  const composer = conversationDomNode({
    id: "composer",
    role: "composer",
    left: 0,
    top: Math.max(input.bottomChrome.top, input.bottomChrome.bottomExclusive - 1),
    width: input.columns,
    height: input.bottomChrome.height > 0 ? 1 : 0,
    zIndex: 3,
    focusable: true,
    overflow: "hidden",
    parentId: "root"
  });
  const inspector = input.inspector
    ? conversationDomNode({
      id: "inspector",
      role: "inspector",
      left: input.inspector.left,
      top: input.inspector.top,
      width: input.inspector.width,
      height: input.inspector.height,
      zIndex: 2,
      overflow: "hidden",
      parentId: "root"
    })
    : undefined;
  const overlay = input.completionOverlay
    ? conversationDomNode({
      id: "overlay",
      role: "overlay",
      left: input.completionOverlay.left,
      top: input.completionOverlay.top,
      width: conversation.width,
      height: input.completionOverlay.height,
      zIndex: 4,
      overflow: "hidden",
      parentId: "root"
    })
    : undefined;

  return {
    root,
    conversation,
    scrollback,
    ...(statusBar ? { statusBar } : {}),
    composer,
    ...(inspector ? { inspector } : {}),
    ...(overlay ? { overlay } : {})
  };
}

function conversationDomNode(input: {
  id: string;
  role: ConversationDomNodeRole;
  left: number;
  top: number;
  width: number;
  height: number;
  zIndex: number;
  focusable?: boolean;
  overflow: ConversationDomOverflow;
  parentId?: string;
}): ConversationDomNode {
  const left = Math.max(0, Math.floor(input.left));
  const top = Math.max(0, Math.floor(input.top));
  const width = Math.max(0, Math.floor(input.width));
  const height = Math.max(0, Math.floor(input.height));
  return {
    id: input.id,
    role: input.role,
    debugName: `node:${input.id}`,
    left,
    top,
    width,
    height,
    rightExclusive: left + width,
    bottomExclusive: top + height,
    zIndex: input.zIndex,
    focusable: Boolean(input.focusable),
    overflow: input.overflow,
    ...(input.parentId ? { parentId: input.parentId } : {})
  };
}

function conversationDomNodeList(contract: ConversationRendererContract): ConversationDomNode[] {
  return [
    contract.nodes.root,
    contract.nodes.conversation,
    contract.nodes.scrollback,
    contract.nodes.statusBar,
    contract.nodes.composer,
    contract.nodes.inspector,
    contract.nodes.overlay,
    contract.nodes.detailPane
  ].filter((node): node is ConversationDomNode => node !== undefined);
}

function domNodeContains(parent: ConversationDomNode, child: ConversationDomNode): boolean {
  return child.left >= parent.left &&
    child.top >= parent.top &&
    child.rightExclusive <= parent.rightExclusive &&
    child.bottomExclusive <= parent.bottomExclusive;
}

function rectsOverlap(
  first: Pick<ConversationDomNode, "left" | "top" | "rightExclusive" | "bottomExclusive">,
  second: Pick<ConversationDomNode, "left" | "top" | "rightExclusive" | "bottomExclusive">
): boolean {
  return first.left < second.rightExclusive &&
    first.rightExclusive > second.left &&
    first.top < second.bottomExclusive &&
    first.bottomExclusive > second.top;
}

function inspectorWidth(columns: number): number {
  if (columns < 128) {
    return 0;
  }
  return Math.min(60, Math.max(40, Math.floor(columns * 0.34)));
}

function inspectorLeft(columns: number): number {
  const width = inspectorWidth(columns);
  return width > 0 ? Math.max(0, columns - width) : columns;
}

function shouldOwnInlineInspector(input: {
  pane: string;
  columns: number;
  showInspector?: boolean;
  approval?: boolean;
  pendingPlan?: boolean;
}): boolean {
  if (input.showInspector !== undefined) {
    return input.showInspector;
  }
  return tuiScreenMode({
    pane: input.pane,
    columns: input.columns,
    busy: false,
    hasApproval: Boolean(input.approval),
    hasPendingPlan: Boolean(input.pendingPlan)
  }).showInspector;
}

export function detailOpenTargetForPane(input: {
  pane: string;
  actionCount: number;
  hasLatestDetail: boolean;
}): DetailOpenTarget {
  if (input.pane === "log" && input.actionCount > 0) {
    return "selected-action";
  }
  return input.hasLatestDetail ? "latest" : "none";
}

export function detailOpenInputIntent(input: {
  character?: string;
  key: { ctrl?: boolean; return?: boolean };
}): DetailOpenInputIntent {
  const normalized = normalizeDetailOpenCharacter(input.character);
  if (input.key.ctrl && normalized === "o") {
    return "explicit";
  }
  if (!input.key.ctrl && normalized === "o") {
    return "focused";
  }
  if (input.key.return) {
    return "submit";
  }
  return "none";
}

export function shouldOpenDetailFromInput(input: {
  intent: DetailOpenInputIntent;
  hasFocusedTarget: boolean;
}): boolean {
  return input.intent === "explicit" || (input.intent === "focused" && input.hasFocusedTarget);
}

export function tuiFocusTransitionForInput(input: {
  character?: string;
  key: { ctrl?: boolean; return?: boolean; escape?: boolean };
  focusBefore?: TuiFocusOwner;
  detailOpen: boolean;
  pane: string;
  latestDetailSource?: "none" | "ai" | "command" | "task" | "event";
  hasFocusedTarget?: boolean;
}): TuiFocusTransitionDecision {
  const focusBefore = input.focusBefore ?? (input.detailOpen ? "detail" : "input");
  const intent = detailOpenInputIntent({ character: input.character, key: input.key });
  const normalized = normalizeDetailOpenCharacter(input.character);
  const emptyEnter = intent === "submit" && !input.character;
  if (input.detailOpen && (input.key.escape || intent === "explicit" || (!input.key.ctrl && normalized === "q") || (input.key.ctrl && normalized === "c"))) {
    return {
      focusBefore,
      focusAfter: "input",
      detailBefore: true,
      detailAfter: false,
      paneBefore: input.pane,
      paneAfter: input.pane,
      detailSource: input.latestDetailSource,
      reason: "close-detail",
      allowed: true
    };
  }
  if (emptyEnter) {
    return {
      focusBefore,
      focusAfter: "input",
      detailBefore: input.detailOpen,
      detailAfter: false,
      paneBefore: input.pane,
      paneAfter: input.pane,
      detailSource: input.latestDetailSource,
      reason: "empty-enter",
      allowed: false,
      blockedReason: "empty Enter submits input only; it must not open Command Output or change panes"
    };
  }
  if (shouldOpenDetailFromInput({ intent, hasFocusedTarget: Boolean(input.hasFocusedTarget) })) {
    return {
      focusBefore,
      focusAfter: "detail",
      detailBefore: input.detailOpen,
      detailAfter: true,
      paneBefore: input.pane,
      paneAfter: input.pane,
      detailSource: input.latestDetailSource,
      reason: intent === "explicit" ? "explicit-open-detail" : "focused-open-detail",
      allowed: true
    };
  }
  return {
    focusBefore,
    focusAfter: focusBefore === "detail" ? "input" : focusBefore,
    detailBefore: input.detailOpen,
    detailAfter: input.detailOpen,
    paneBefore: input.pane,
    paneAfter: input.pane,
    detailSource: input.latestDetailSource,
    reason: intent === "submit" ? "submit" : "unknown",
    allowed: true
  };
}

export function inlineInspectorTargetForPane(input: {
  pane: string;
  selectedAction: boolean;
  latestDetailSource: "none" | "ai" | "command" | "task" | "event";
  latestDetail: boolean;
}): InlineInspectorTarget {
  if (input.latestDetail && (input.latestDetailSource === "ai" || input.latestDetailSource === "task")) {
    return {
      enabled: true,
      source: input.latestDetailSource,
      title: detailTitleForSource(input.latestDetailSource, true)
    };
  }
  if (input.pane === "log" && input.selectedAction) {
    return {
      enabled: true,
      source: "event",
      title: "Trace Detail"
    };
  }
  return {
    enabled: false,
    source: "event",
    title: "Inspector"
  };
}

export function tuiScreenMode(input: {
  pane: string;
  columns: number;
  busy: boolean;
  hasApproval: boolean;
  hasPendingPlan: boolean;
  hasResult?: boolean;
  hasRunBoard?: boolean;
  density?: TuiDensityPreference;
}): TuiScreenMode {
  const density = resolveTuiDensity({
    density: input.density,
    pane: input.pane,
    columns: input.columns
  });
  // The chat pane stays the conversation while work runs, waits for approval, and after a result: the transcript is
  // never replaced by the operator surface, which the other panes still show.
  const primarySurface = input.pane === "log"
    ? "trace"
    : input.pane === "chat"
      ? "conversation"
      : "operator";
  return {
    density,
    compactStatus: density === "compact",
    showCurrentAction: input.busy || input.hasApproval || input.hasPendingPlan || Boolean(input.hasRunBoard),
    showInspector: density !== "compact" && input.pane !== "chat" && !input.hasApproval && !input.hasPendingPlan && (
      density === "comfortable" ? input.columns >= 120 : input.columns >= 128
    ),
    primarySurface
  };
}

export function resolveTuiDensity(input: {
  density?: TuiDensityPreference;
  pane: string;
  columns: number;
}): TuiDensity {
  const preference = input.density ?? "auto";
  if (preference !== "auto") {
    return preference;
  }
  if (input.pane === "chat") {
    return "compact";
  }
  if (input.columns < 112) {
    return "compact";
  }
  if (input.columns < 150) {
    return "default";
  }
  return "comfortable";
}

export function detailTitleForSource(
  source: "none" | "ai" | "command" | "task" | "event" | undefined,
  inline = false
): string {
  if (source === "command") {
    return inline ? "Latest Output" : "Command Output";
  }
  if (source === "task") {
    return "Task Detail";
  }
  if (source === "event") {
    return inline ? "Trace Detail" : "Event Detail";
  }
  if (source === "ai") {
    return "Assistant Detail";
  }
  return "Inspector";
}

function normalizeDetailOpenCharacter(character: string | undefined): string {
  if (!character) {
    return "";
  }
  if (character === "\x0f") {
    return "o";
  }
  return character.toLowerCase();
}
