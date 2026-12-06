import type React from "react";
import { batch } from "@swarm/tui-renderer";
import { buildWorkRecordFromRuntimeEvent, type RuntimeEvent, type SwarmRuntime } from "@swarm/runtime";
import type { HandoffSessionRecord, WorkerRecord } from "@swarm/storage";
import { SymphonyDaemonManager } from "@swarm/symphony";
import { runtimeEventToActionRow, type TuiActionRow } from "../action-log.js";
import type { ChatInputTelemetryEvent } from "../ChatInputArea.js";
import { conversationViewportAfterAppend, tuiFocusTransitionForInput, type TuiFocusTransitionDecision } from "../conversation-layout.js";
import { applyRuntimeEventToTranscript } from "../conversation-transcript.js";
import type { TicketSnapshot } from "../tickets/controller.js";
import { buildTranscriptSearchIndex, refreshTranscriptSearch } from "../transcript-search.js";
import { appendTuiLoopActivity, appendTuiRuntimeEvent, runtimeEventDisplaySignature } from "../tui-event-buffer.js";
import { applyTaskAttemptToTuiState, applyWorkRecordToTuiState, type TuiWorkState } from "../work-state.js";
import { routeStateFromControllerEvent, runtimeAgentLabel } from "./helpers.js";
import { LOOP_ACTIVITY_TIMELINE_LIMIT, type ChatMessage, type LoopActivityState, type RouteState, type ToolResultState } from "./types.js";
import type { SwarmAppContext } from "./context.js";

type SetState<T> = React.Dispatch<React.SetStateAction<T>>;

export interface RuntimeEventEffectHandlers {
  symphonyDaemonManager: React.MutableRefObject<SymphonyDaemonManager | undefined>;
  setEvents: SetState<RuntimeEvent[]>;
  appendRuntimeLogEvent: (event: RuntimeEvent) => void;
  appendRuntimeTranscriptEvent: (event: RuntimeEvent) => void;
  setTaskWorkState: SetState<TuiWorkState>;
  setLoopActivityTimeline: SetState<LoopActivityState[]>;
  setLastRoute: SetState<RouteState | undefined>;
  setToolResults: SetState<ToolResultState[]>;
  setDetailOpen: SetState<boolean>;
  setLatestDetailSource: SetState<"none" | "ai" | "task" | "command" | "event">;
  setLastSessionId: SetState<string | undefined>;
  setWorkers: SetState<Map<string, WorkerRecord>>;
  setHandoffs: SetState<Map<string, HandoffSessionRecord>>;
}

export function subscribeTuiRuntimeEvents(
  runtime: SwarmRuntime,
  handlers: RuntimeEventEffectHandlers
): () => void {
  handlers.symphonyDaemonManager.current = new SymphonyDaemonManager(runtime);
  const unsubscribe = runtime.events.onEvent((event) => {
    // Coalesce this event's many setState calls into a single reconcile+paint;
    // an EventEmitter callback runs outside React's batching, so without this
    // each setState would drive the whole render pipeline independently.
    batch(() => {
      handlers.setEvents((previous) => appendTuiRuntimeEvent(previous, event));
      handlers.appendRuntimeLogEvent(event);
      handlers.appendRuntimeTranscriptEvent(event);
      const work = buildWorkRecordFromRuntimeEvent(event, new Date().toISOString());
      if (work.kind === "task") {
        handlers.setTaskWorkState((previous) => applyWorkRecordToTuiState(previous, work));
      }

      if (event.type === "task_attempt") {
        handlers.setTaskWorkState((previous) => applyTaskAttemptToTuiState(previous, event));
      }
      if (event.type === "progress") {
        handlers.setTaskWorkState((previous) => previous.taskCompleted === event.completed && previous.taskTotal === event.total
          ? previous
          : { ...previous, taskCompleted: event.completed, taskTotal: event.total });
      }
      if (event.type === "loop_activity") {
        handlers.setLoopActivityTimeline((previous) => appendTuiLoopActivity(previous, event, LOOP_ACTIVITY_TIMELINE_LIMIT));
      }
      if (event.type === "controller") {
        const route = routeStateFromControllerEvent(event);
        if (route) {
          handlers.setLastRoute(route);
        }
      }
      if (event.type === "tool_result") {
        handlers.setToolResults((prev) => [
          ...prev.slice(-20),
          {
            task_id: event.task_id,
            title: event.title,
            action: event.action,
            summary: event.summary,
            content: event.content,
            status: event.status,
            outputRef: event.outputRef,
            attempt: event.attempt,
            errorCode: event.errorCode,
            recoverySuggestion: event.recoverySuggestion,
            agentLabel: event.agent ? runtimeAgentLabel(event.agent) : undefined,
            workerId: event.agent?.worker_id
          }
        ]);
        handlers.setDetailOpen(false);
        handlers.setLatestDetailSource("none");
      }
      if (event.type === "plan") {
        handlers.setLastSessionId(event.session_id);
        handlers.setTaskWorkState({ taskStates: new Map(), taskTotal: event.plan.tasks.length, taskCompleted: 0 });
        handlers.setToolResults([]);
      }
      if (event.type === "final") {
        handlers.setLastSessionId(event.session_id);
      }
      if (event.type === "workspace_change") {
        handlers.setLastSessionId(event.session_id);
      }
      if (event.type === "worker") {
        handlers.setWorkers((prev) => {
          const next = new Map(prev);
          next.set(event.worker.worker_id, event.worker);
          return next;
        });
      }
      if (event.type === "agent_run_started" || event.type === "agent_run_completed") {
        handlers.setWorkers((prev) => {
          const next = new Map(prev);
          next.set(event.worker.worker_id, event.worker);
          return next;
        });
      }
      if (event.type === "handoff_started" || event.type === "handoff_returned" || event.type === "handoff_taken_back") {
        handlers.setHandoffs((prev) => {
          const next = new Map(prev);
          next.set(event.handoff.handoff_id, event.handoff);
          return next;
        });
      }
    });
  });
  return () => {
    unsubscribe();
    const manager = handlers.symphonyDaemonManager.current;
    handlers.symphonyDaemonManager.current = undefined;
    void manager?.stopAll("tui_runtime_disposed", true);
    runtime.dispose();
  };
}

export function emitTuiFocusTransitionImpl(
  runtimeRef: React.MutableRefObject<SwarmRuntime | undefined>,
  ctx: Pick<SwarmAppContext, "lastRoute" | "latestResultCard" | "lastSessionId">,
  decision: TuiFocusTransitionDecision,
  keyEvent: Extract<RuntimeEvent, { type: "tui_focus" }>["key_event"],
  actionId?: string
): void {
  runtimeRef.current?.events.emitEvent({
    type: "tui_focus",
    key_event: keyEvent,
    focus_before: decision.focusBefore,
    focus_after: decision.focusAfter,
    detail_before: decision.detailBefore,
    detail_after: decision.detailAfter,
    detail_source: decision.detailSource,
    detail_reason: decision.reason,
    allowed: decision.allowed,
    blocked_reason: decision.blockedReason,
    pane_before: decision.paneBefore,
    pane_after: decision.paneAfter,
    route: ctx.lastRoute?.mode ?? ctx.latestResultCard?.route,
    session_id: ctx.lastSessionId,
    action_id: actionId
  });
}

export function focusDecisionForInputImpl(
  ctx: Pick<SwarmAppContext, "detailOpen" | "mainPane" | "latestDetailSource">,
  character: string | undefined,
  key: { ctrl?: boolean; return?: boolean; escape?: boolean },
  options: {
    focusBefore?: TuiFocusTransitionDecision["focusBefore"];
    hasFocusedTarget?: boolean;
  } = {}
): TuiFocusTransitionDecision {
  return tuiFocusTransitionForInput({
    character,
    key,
    focusBefore: options.focusBefore,
    detailOpen: ctx.detailOpen,
    pane: ctx.mainPane,
    latestDetailSource: ctx.latestDetailSource,
    hasFocusedTarget: options.hasFocusedTarget
  });
}

export function logTuiInputTelemetryImpl(
  runtimeRef: React.MutableRefObject<SwarmRuntime | undefined>,
  ctx: Pick<SwarmAppContext, "mainPane" | "detailOpen" | "busy" | "approval" | "onboard">,
  event: ChatInputTelemetryEvent
): void {
  runtimeRef.current?.debug?.debug("tui-input", `${event.key} len=${event.promptLengthAfter} changed=${event.changed} submitted=${event.submitted}`, {
    key: event.key,
    inputLength: event.inputLength,
    promptLengthBefore: event.promptLengthBefore,
    promptLengthAfter: event.promptLengthAfter,
    cursorBefore: event.cursorBefore,
    cursorAfter: event.cursorAfter,
    changed: event.changed,
    submitted: event.submitted,
    completionOpen: event.completionOpen,
    source: event.source,
    pane: ctx.mainPane,
    detailOpen: ctx.detailOpen,
    busy: ctx.busy,
    approval: Boolean(ctx.approval),
    onboard: ctx.onboard.enabled
  });
}

export function logTuiExitTelemetryImpl(
  runtimeRef: React.MutableRefObject<SwarmRuntime | undefined>,
  ctx: Pick<SwarmAppContext, "mainPane" | "detailOpen" | "busy" | "approval" | "onboard" | "lastSessionId" | "lastRoute">,
  reason: "onboarding" | "interrupt-requested" | "exit"
): void {
  runtimeRef.current?.debug?.debug("tui-exit", `ctrl+c ${reason}`, {
    pane: ctx.mainPane,
    detailOpen: ctx.detailOpen,
    busy: ctx.busy,
    approval: Boolean(ctx.approval),
    onboard: ctx.onboard.enabled,
    session_id: ctx.lastSessionId,
    route: ctx.lastRoute?.mode
  });
}

export function refreshTicketsImpl(
  ctx: Pick<SwarmAppContext, "ticketsController" | "appendChatTranscriptMessage">,
  refs: {
    ticketSignatureRef: React.MutableRefObject<string>;
    runtimeRef: React.MutableRefObject<SwarmRuntime | undefined>;
    setTicketSnapshot: SetState<TicketSnapshot | undefined>;
  }
): void {
  void (async () => {
    const tickets = ctx.ticketsController();
    const snapshot = await tickets.snapshot();
    const signature = snapshot
      ? JSON.stringify([snapshot.status.running, snapshot.status.counts, snapshot.rows.map((row) => [row.id, row.label, row.updatedAt, row.question])])
      : "";
    if (signature !== refs.ticketSignatureRef.current) {
      refs.ticketSignatureRef.current = signature;
      refs.setTicketSnapshot(snapshot);
    }
    for (const reply of await tickets.newReplies()) {
      const handle = `${reply.device ? `${reply.device}:` : ""}${reply.ticketId?.slice(0, 8) ?? "?"}`;
      ctx.appendChatTranscriptMessage({
        role: "assistant",
        kind: "message",
        title: `ticket ${handle}`,
        brief: `ticket ${handle} · ${reply.text}`
      });
    }
  })().catch((error: unknown) => {
    refs.runtimeRef.current?.debug?.warn("superagent", `ticket refresh failed: ${error instanceof Error ? error.message : String(error)}`);
  });
}

export function appendRuntimeLogEventImpl(
  ctx: Pick<SwarmAppContext, "lastActionLogEventSignatureRef">,
  setActionLogRows: SetState<TuiActionRow[]>,
  event: RuntimeEvent
): void {
  const signature = runtimeEventDisplaySignature(event);
  if (ctx.lastActionLogEventSignatureRef.current === signature) {
    return;
  }
  ctx.lastActionLogEventSignatureRef.current = signature;
  setActionLogRows((previous) => [...previous, runtimeEventToActionRow(event, previous.length)]);
}

export function appendRuntimeTranscriptEventImpl(
  ctx: Pick<SwarmAppContext, "setConversationViewport" | "conversationTextColumns" | "setTranscriptSearch">,
  setMessages: SetState<ChatMessage[]>,
  event: RuntimeEvent
): void {
  setMessages((previous) => {
    const next = applyRuntimeEventToTranscript(previous, event);
    if (next === previous) {
      return previous;
    }
    if (next.length > previous.length) {
      ctx.setConversationViewport((state) => conversationViewportAfterAppend({
        state,
        message: next.at(-1)!,
        messageIndex: previous.length,
        columns: ctx.conversationTextColumns()
      }));
    }
    ctx.setTranscriptSearch((state) => refreshTranscriptSearch(state, buildTranscriptSearchIndex(next)));
    return next;
  });
}
