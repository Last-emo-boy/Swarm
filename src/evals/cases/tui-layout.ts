import { resolve } from "node:path";
import { editInput, isDeleteInput } from "@swarm/tui";
import { nextMainPane } from "@swarm/tui";
import { commandOutputPreview, formatToolOutputPreview } from "@swarm/tooling/extensions";
import { decideResumeExecution } from "@swarm/tui";
import { emptyIdlePaneSnapshot, idlePaneSnapshotSignature, symphonyDaemonRecordsSignature } from "@swarm/tui";
import { applySandboxModeCommand, buildSandboxReport } from "@swarm/tui";
import { applyTaskAttemptToTuiState, applyWorkRecordToTuiState, summarizeTaskWritePolicies, type TuiWorkState } from "@swarm/tui";
import { appendTuiLoopActivity, appendTuiRuntimeEvent, sameRuntimeEventDisplay, TUI_EVENT_BUFFER_LIMIT } from "@swarm/tui";
import { detailOpenTargetForPane, inlineInspectorTargetForPane, tuiFocusTransitionForInput } from "@swarm/tui";
import { buildLatestRunDiagnosis } from "@swarm/runtime";
import type { SymphonyDaemonRecord } from "@swarm/symphony";
import type { EvalCaseResult } from "../helpers.js";

export function checkTuiSandboxControlBehavior(): EvalCaseResult {
  const show = applySandboxModeCommand("workspace-write");
  const readOnly = applySandboxModeCommand("workspace-write", "read-only");
  const workspaceWrite = applySandboxModeCommand("read-only", "workspace-write");
  let invalid = "";
  try {
    applySandboxModeCommand("workspace-write", "yolo");
  } catch (error) {
    invalid = error instanceof Error ? error.message : String(error);
  }
  const ok = show.mode === "workspace-write"
    && !show.changed
    && readOnly.mode === "read-only"
    && readOnly.changed
    && workspaceWrite.mode === "workspace-write"
    && workspaceWrite.changed
    && invalid.includes("Usage: /sandbox");
  return ok
    ? { name: "TUI sandbox control behavior works", status: "pass", message: "/sandbox shows, switches, and rejects invalid sandbox modes" }
    : {
        name: "TUI sandbox control behavior works",
        status: "fail",
        message: `show=${show.mode}/${show.changed} ro=${readOnly.mode}/${readOnly.changed} rw=${workspaceWrite.mode}/${workspaceWrite.changed} invalid=${invalid}`
      };
}

export function checkTuiSandboxReportBehavior(): EvalCaseResult {
  const workspace = resolve("eval-workspace");
  const extra = resolve("shared-read-root");
  const readOnly = buildSandboxReport({
    mode: "read-only",
    permissionMode: "ask",
    workspace,
    additionalDirectories: [extra]
  });
  const workspaceWrite = buildSandboxReport({
    mode: "workspace-write",
    permissionMode: "full-auto",
    workspace
  });
  const ok = readOnly.brief.includes("Sandbox: read-only.")
    && readOnly.brief.includes("Permission mode: ask.")
    && readOnly.detail.includes("Scope: current TUI session only")
    && readOnly.detail.includes("workspace writes, local shell execution, package install, delegation")
    && readOnly.detail.includes(`- additional: ${extra}`)
    && readOnly.detail.includes("swarm run --sandbox workspace-write|read-only")
    && workspaceWrite.brief.includes("Sandbox: workspace-write.")
    && workspaceWrite.detail.includes("permission mode decides whether write-like actions are allowed")
    && workspaceWrite.detail.includes("- additional: none");
  return ok
    ? { name: "TUI sandbox report explains scope and write gates", status: "pass", message: "/sandbox can render detailed mode, scope, read-root, and permission interaction guidance" }
    : {
        name: "TUI sandbox report explains scope and write gates",
        status: "fail",
        message: `readOnly=${JSON.stringify(readOnly)} workspaceWrite=${JSON.stringify(workspaceWrite)}`
      };
}

export function checkTuiResumeExecutionControlBehavior(): EvalCaseResult {
  const noPlan = decideResumeExecution({
    command: "continue",
    sessionId: "sess_plain",
    hasStoredPlan: false,
    instruction: " tighten verification "
  });
  const storedPlan = decideResumeExecution({
    command: "resume",
    sessionId: "sess_plan",
    hasStoredPlan: true,
    instruction: "   "
  });
  let rejected = "";
  try {
    decideResumeExecution({
      command: "resume",
      sessionId: "sess_plan",
      hasStoredPlan: true,
      instruction: "focus on the flaky tests"
    });
  } catch (error) {
    rejected = error instanceof Error ? error.message : String(error);
  }
  const ok = noPlan.route === "coding_loop"
    && noPlan.instruction === "tighten verification"
    && storedPlan.route === "stored_plan"
    && storedPlan.instruction === ""
    && rejected.includes("Cannot apply a new instruction while resuming stored plan sess_plan")
    && rejected.includes("/fork sess_plan <message>");
  return ok
    ? { name: "TUI resume control blocks silent message loss on stored plans", status: "pass", message: "stored-plan resumes reject new instructions while coding-loop resumes keep trimmed free-form instructions" }
    : {
        name: "TUI resume control blocks silent message loss on stored plans",
        status: "fail",
        message: `noPlan=${JSON.stringify(noPlan)} storedPlan=${JSON.stringify(storedPlan)} rejected=${rejected}`
      };
}

export function checkTuiOutputPreviewBehavior(): EvalCaseResult {
  const preview = commandOutputPreview(["line1", "line2", "line3", "line4"].join("\n"), 2, 80);
  const ok = preview === "line1\nline2\n... [2 lines truncated]";
  return ok
    ? { name: "TUI inline output preview behavior works", status: "pass", message: "multi-line tool output is clipped with an omitted-line marker" }
    : { name: "TUI inline output preview behavior works", status: "fail", message: `unexpected preview: ${preview ?? "-"}` };
}

export function checkTuiOutputListPreviewBehavior(): EvalCaseResult {
  const rendered = formatToolOutputPreview({
    task_id: "task-1",
    attempt: 2,
    action: "shell",
    status: "success",
    summary: "ran command",
    outputRef: "/tmp/full-output.txt",
    content: "alpha\nbeta\ngamma"
  });
  const ok = rendered.includes("task-1#2 shell [success]: ran command")
    && rendered.includes("Saved: /tmp/full-output.txt")
    && rendered.includes("  alpha");
  return ok
    ? { name: "TUI recent output list preview behavior works", status: "pass", message: "recent output lists status, full-output ref, and inline content preview" }
    : { name: "TUI recent output list preview behavior works", status: "fail", message: rendered };
}

export function checkTuiEventBufferBehavior(): EvalCaseResult {
  const duplicateActivity = {
    type: "loop_activity" as const,
    session_id: "session-1",
    phase: "running_tool" as const,
    message: "Running shell.exec npm test",
    turn: 1,
    tool: "shell.exec",
    task_id: "task-1"
  };
  const changedActivity = { ...duplicateActivity, message: "Running shell.exec npm run check" };
  const first = appendTuiRuntimeEvent([], duplicateActivity);
  const deduped = appendTuiRuntimeEvent(first, { ...duplicateActivity });
  const changed = appendTuiRuntimeEvent(deduped, changedActivity);
  const timelineFirst = appendTuiLoopActivity([], duplicateActivity, 3);
  const timelineDeduped = appendTuiLoopActivity(timelineFirst, { ...duplicateActivity }, 3);
  const timelineChanged = appendTuiLoopActivity(timelineDeduped, changedActivity, 3);
  let capped = changed;
  for (let index = 0; index < TUI_EVENT_BUFFER_LIMIT + 8; index += 1) {
    capped = appendTuiRuntimeEvent(capped, {
      type: "progress",
      completed: index,
      total: TUI_EVENT_BUFFER_LIMIT + 8
    });
  }
  const last = capped[capped.length - 1];
  const ok = first.length === 1
    && deduped === first
    && changed.length === 2
    && sameRuntimeEventDisplay(duplicateActivity, { ...duplicateActivity })
    && !sameRuntimeEventDisplay(duplicateActivity, changedActivity)
    && timelineFirst.length === 1
    && timelineDeduped === timelineFirst
    && timelineChanged.length === 2
    && capped.length === TUI_EVENT_BUFFER_LIMIT
    && last?.type === "progress"
    && last.completed === TUI_EVENT_BUFFER_LIMIT + 7;
  return ok
    ? { name: "TUI event buffer skips duplicate redraw events", status: "pass", message: "consecutive duplicate runtime events keep the same array while changed events append and the buffer remains capped" }
    : {
        name: "TUI event buffer skips duplicate redraw events",
        status: "fail",
        message: `first=${first.length} dedupedSame=${deduped === first} changed=${changed.length} timeline=${timelineFirst.length}/${timelineDeduped === timelineFirst}/${timelineChanged.length} same=${sameRuntimeEventDisplay(duplicateActivity, { ...duplicateActivity })} capped=${capped.length} last=${last?.type === "progress" ? last.completed : "-"}`
      };
}

export function checkTuiTaskWritePolicySummaryBehavior(): EvalCaseResult {
  let state: TuiWorkState = {
    taskStates: new Map(),
    taskCompleted: 0,
    taskTotal: 0
  };
  state = applyWorkRecordToTuiState(state, {
    schema_version: "swarm.work.v1",
    kind: "task",
    at: new Date(0).toISOString(),
    task_id: "task_read",
    phase: "running",
    title: "Read target file",
    capability: "Read",
    write_policy: "read_only",
    status: "running"
  });
  state = applyWorkRecordToTuiState(state, {
    schema_version: "swarm.work.v1",
    kind: "task",
    at: new Date(0).toISOString(),
    task_id: "task_write",
    phase: "running",
    title: "Write target file",
    capability: "Write",
    write_policy: "scoped_write",
    file_scope: ["src/out.ts"],
    status: "running"
  });
  state = applyWorkRecordToTuiState(state, {
    schema_version: "swarm.work.v1",
    kind: "task",
    at: new Date(0).toISOString(),
    task_id: "task_self_improve",
    phase: "running",
    title: "Patch Swarm",
    capability: "Edit",
    write_policy: "workspace_write",
    status: "running"
  });
  state = applyTaskAttemptToTuiState(state, {
    task_id: "task_write",
    title: "Write target file",
    status: "started",
    attempt: 2
  });
  const summary = summarizeTaskWritePolicies(state.taskStates);
  const writeTask = state.taskStates.get("task_write");
  const ok = state.taskTotal === 3
    && summary.readOnly === 1
    && summary.scopedWrite === 1
    && summary.workspaceWrite === 1
    && summary.mutating === 2
    && summary.scopedTargets.join(",") === "src/out.ts"
    && writeTask?.attempt === 2
    && writeTask?.capability === "Write"
    && writeTask?.writePolicy === "scoped_write"
    && writeTask?.fileScope?.join(",") === "src/out.ts";
  return ok
    ? { name: "TUI work state summarizes task write policies", status: "pass", message: "task state preserves capability/policy/scope metadata and produces a stable read-only vs mutating summary" }
    : {
        name: "TUI work state summarizes task write policies",
        status: "fail",
        message: `state=${JSON.stringify([...state.taskStates.entries()])} summary=${JSON.stringify(summary)}`
      };
}

export function checkTuiCommandOutputDetailRegressionBehavior(): EvalCaseResult {
  const inline = inlineInspectorTargetForPane({
    pane: "overview",
    selectedAction: false,
    latestDetailSource: "command",
    latestDetail: true
  });
  const explicitOpen = detailOpenTargetForPane({ pane: "chat", actionCount: 0, hasLatestDetail: true });
  const noOpen = detailOpenTargetForPane({ pane: "chat", actionCount: 0, hasLatestDetail: false });
  const emptyEnter = tuiFocusTransitionForInput({
    key: { return: true },
    detailOpen: false,
    pane: "chat",
    latestDetailSource: "command",
    hasFocusedTarget: true
  });
  const diagnosis = buildLatestRunDiagnosis({
    latestDetail: { source: "command", title: "Command Output", route: "coding_loop", sessionId: "-" },
    events: [{
      type: "tui_focus",
      key_event: "return",
      focus_before: emptyEnter.focusBefore,
      focus_after: emptyEnter.focusAfter,
      detail_before: emptyEnter.detailBefore,
      detail_after: emptyEnter.detailAfter,
      detail_source: emptyEnter.detailSource,
      detail_reason: emptyEnter.reason,
      allowed: emptyEnter.allowed,
      blocked_reason: emptyEnter.blockedReason,
      pane_before: emptyEnter.paneBefore,
      pane_after: emptyEnter.paneAfter,
      route: "coding_loop",
      session_id: "-"
    }]
  });
  const ok = inline.enabled === false
    && explicitOpen === "latest"
    && noOpen === "none"
    && emptyEnter.reason === "empty-enter"
    && emptyEnter.allowed === false
    && emptyEnter.detailAfter === false
    && emptyEnter.paneAfter === "chat"
    && diagnosis.detail.includes("source=command")
    && diagnosis.detail.includes("title=Command Output")
    && diagnosis.detail.includes("route=work (raw=coding_loop)")
    && diagnosis.detail.includes("key=return reason=empty-enter allowed=false")
    && diagnosis.detail.includes("blocked=empty Enter submits input only");
  return ok
    ? { name: "TUI command-output detail eval blocks auto-open regression", status: "pass", message: "command output remains explicit while diagnosis records the anomaly metadata" }
    : { name: "TUI command-output detail eval blocks auto-open regression", status: "fail", message: `inline=${JSON.stringify(inline)} explicitOpen=${explicitOpen} noOpen=${noOpen} emptyEnter=${JSON.stringify(emptyEnter)} diagnosis=${diagnosis.detail}` };
}

export function checkTuiDeleteBehavior(): EvalCaseResult {
  const rawDelete = editInput("abc", 1, "\x1b[3~", {});
  const inkDelete = editInput("abc", 1, "[3~", {});
  const ok = rawDelete.handled && rawDelete.state.value === "ac" && rawDelete.state.cursor === 1
    && inkDelete.handled && inkDelete.state.value === "ac" && inkDelete.state.cursor === 1
    && isDeleteInput("\x1b[3~", {})
    && isDeleteInput("[3~", {});
  return ok
    ? { name: "TUI delete behavior handles forward delete", status: "pass", message: "delete removes the character under the cursor" }
    : { name: "TUI delete behavior handles forward delete", status: "fail", message: "delete did not remove the character under cursor consistently" };
}

export function checkTuiMainPaneCycleBehavior(): EvalCaseResult {
  const forward = nextMainPane("overview", 1);
  const backward = nextMainPane("overview", -1);
  const wraps = nextMainPane("blackboard", 1);
  const ok = forward === "output"
    && backward === "log"
    && wraps === "chat";
  return ok
    ? { name: "TUI main pane order behavior works", status: "pass", message: "explicit /view pane order wraps predictably without default Ctrl+N/P chrome" }
    : { name: "TUI main pane order behavior works", status: "fail", message: `forward=${forward} backward=${backward} wraps=${wraps}` };
}

export function checkTuiIdleSnapshotSignatureBehavior(): EvalCaseResult {
  const emptyA = emptyIdlePaneSnapshot();
  const emptyB = emptyIdlePaneSnapshot();
  const snapshotA = {
    ...emptyA,
    sessions: [
      {
        session_id: "session-1",
        swarm_id: "swarm-1",
        objective: "do work",
        status: "running" as const,
        policy_json: "{}",
        participants_json: "[]",
        created_at: "2026-05-07T00:00:00.000Z",
        updated_at: "2026-05-07T00:00:01.000Z"
      }
    ]
  };
  const snapshotB = {
    ...emptyB,
    sessions: [
      {
        ...snapshotA.sessions[0],
        objective: "different display text with same freshness fields"
      }
    ]
  };
  const snapshotChanged = {
    ...snapshotA,
    sessions: [
      {
        ...snapshotA.sessions[0],
        status: "completed" as const,
        updated_at: "2026-05-07T00:00:02.000Z"
      }
    ]
  };
  const daemon: SymphonyDaemonRecord = {
    daemon_id: "daemon-1",
    daemon_key: "key-1",
    status: "running",
    create_workspace: true,
    execute: false,
    tick_count: 1,
    created_at: "2026-05-07T00:00:00.000Z",
    started_at: "2026-05-07T00:00:00.000Z",
    updated_at: "2026-05-07T00:00:01.000Z",
    next_tick_at: "2026-05-07T00:01:01.000Z",
    history: []
  };
  const sameIdle = idlePaneSnapshotSignature(emptyA) === idlePaneSnapshotSignature(emptyB)
    && idlePaneSnapshotSignature(snapshotA) === idlePaneSnapshotSignature(snapshotB);
  const changedIdle = idlePaneSnapshotSignature(snapshotA) !== idlePaneSnapshotSignature(snapshotChanged);
  const sameDaemons = symphonyDaemonRecordsSignature([daemon]) === symphonyDaemonRecordsSignature([{ ...daemon }]);
  const changedDaemons = symphonyDaemonRecordsSignature([daemon]) !== symphonyDaemonRecordsSignature([{ ...daemon, tick_count: 2, updated_at: "2026-05-07T00:01:01.000Z" }]);
  const ok = sameIdle && changedIdle && sameDaemons && changedDaemons;
  return ok
    ? { name: "TUI idle pane polling ignores unchanged snapshots", status: "pass", message: "stable signatures prevent no-op Kernel and Symphony poll updates" }
    : { name: "TUI idle pane polling ignores unchanged snapshots", status: "fail", message: `sameIdle=${sameIdle} changedIdle=${changedIdle} sameDaemons=${sameDaemons} changedDaemons=${changedDaemons}` };
}
