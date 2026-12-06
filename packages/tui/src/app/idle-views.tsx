import React from "react";
import { Box, Text } from "@swarm/tui-renderer";
import { OpenAIProvider } from "@swarm/providers";
import { SwarmRuntime } from "@swarm/runtime";
import type { BlackboardEntry, RunAttempt, WorkspaceLease } from "@swarm/protocol";
import type { WorkerRecord } from "@swarm/storage";
import type { SymphonyDaemonRecord } from "@swarm/symphony";
import type { MainPaneId } from "../main-panes.js";
import { commandOutputPreview, indentPreview } from "@swarm/tooling/extensions";
import { summarizeTaskWritePolicies } from "../work-state.js";
import { ConversationFirstPane } from "../components/ConversationFirstPane.js";
import { sectionLabel, statusTone, toneColor, visualTokenColor, type TuiColorRef } from "../theme.js";
import { compactWorkSnapshotLines } from "../work-snapshot-display.js";
import { formatSwarmTopologySummary, type SwarmSurfaceProjection } from "../swarm-surface.js";
import { type ApprovalStoreRecord, type ChatMessage, type CompactIdleRowData, customFieldOrder, fieldOrder, type OnboardState, type RecentSessionRow, type RouteState, type TaskState, type ToolResultState } from "./types.js";
import { dangerColor, fieldLabel, firstLine, isCustomProviderInput, maskField, mutedColor, pendingColor, roleColor, shortId, shortPath, statusIcon, successColor } from "./helpers.js";
import { compactIdleApprovalRow, compactIdleAttemptRow, compactIdleBlackboardRow, compactIdleDaemonRow, compactIdleLeaseRow, compactIdleOutputRow, compactIdleRowParts, compactIdleSessionRow, compactIdleWorkerRow, orderCompactIdleRows } from "./compact-rows.js";
import { formatTaskStatePolicyHint } from "./formatters.js";

export function compactPreview(value: string | undefined): React.ReactElement | null {
  const preview = commandOutputPreview(value, 1, 240) ?? value;
  const line = firstLine(preview ?? "", 92);
  return line ? <Text color={mutedColor()} wrap="truncate">{indentPreview(line, "  ")}</Text> : null;
}

export function OnboardView({ state }: { state: OnboardState }): React.ReactElement {
  const readiness = new OpenAIProvider().readiness();
  const visibleFields = state.custom || isCustomProviderInput(state.values.provider) ? customFieldOrder : fieldOrder;
  return (
    <Box flexDirection="column" width="100%">
      <Box borderStyle="single" paddingX={1} width="100%">
        <Text color={visualTokenColor("brand.focus")}>Swarm Onboarding</Text>
        <Text color={mutedColor()}>  Enter/Tab next. Use a provider id, custom-openai:id, or custom-claude:id.</Text>
      </Box>
      <Box borderStyle="round" flexDirection="column" paddingX={1} marginTop={1} width="100%">
        {readiness.map((item, index) => (
          <Text key={`${item.modelRef}:${index}`} color={item.configured ? successColor() : pendingColor()}>
            {item.modelRef}: {item.configured ? "configured" : item.reason}
          </Text>
        ))}
      </Box>
      <Box borderStyle="round" flexDirection="column" paddingX={1} marginTop={1} width="100%">
        {visibleFields.map((field) => (
          <Text key={field} color={field === state.field ? visualTokenColor("role.user") : undefined}>
            {fieldLabel(field)}: {maskField(field, state.values[field])}
          </Text>
        ))}
      </Box>
      {state.error && (
        <Box marginTop={1}>
          <Text color={dangerColor()}>{state.error}</Text>
        </Box>
      )}
    </Box>
  );
}

export function IdleKernelView(input: {
  pane: MainPaneId;
  rows: number;
  columns: number;
  messages: ChatMessage[];
  toolOutputs: ToolResultState[];
  sessions: RecentSessionRow[];
  attempts: RunAttempt[];
  leases: WorkspaceLease[];
  approvals: ApprovalStoreRecord[];
  workers: WorkerRecord[];
  blackboard: BlackboardEntry[];
  swarmSurface?: SwarmSurfaceProjection;
  symphonyDaemons: SymphonyDaemonRecord[];
  lastSessionId?: string;
  lastRoute?: RouteState;
  lastSnapshot?: ReturnType<SwarmRuntime["getWorkSnapshot"]>;
  /** The run's tasks, for the overview's Work section. */
  work?: { taskStates: Map<string, TaskState>; taskCompleted: number; taskTotal: number };
}): React.ReactElement {
  if (input.pane === "chat") {
    return (
      <ConversationFirstPane
        messages={input.messages}
        rows={input.rows}
      />
    );
  }
  const activeDaemons = input.symphonyDaemons.filter((daemon) => daemon.status === "running" || daemon.status === "stopping");
  return (
    <Box flexDirection="column" width="100%">
      {input.pane === "overview" && <IdleOverviewPane input={input} rows={input.rows} activeDaemons={activeDaemons} lastSnapshot={input.lastSnapshot} />}
      {input.pane === "output" && <IdleOutputPane rows={input.rows} outputs={input.toolOutputs} />}
      {input.pane === "sessions" && <IdleSessionsPane rows={input.rows} sessions={input.sessions} leases={input.leases} lastSessionId={input.lastSessionId} />}
      {input.pane === "attempts" && <IdleAttemptsPane rows={input.rows} attempts={input.attempts} />}
      {input.pane === "agents" && <IdleActivityPane rows={input.rows} workers={input.workers} approvals={input.approvals} daemons={activeDaemons} swarmSurface={input.swarmSurface} />}
      {input.pane === "blackboard" && <IdleBlackboardPane rows={input.rows} blackboard={input.blackboard} messages={input.messages} />}
    </Box>
  );
}

function PaneSection({
  title,
  children,
  marginTop = 1
}: {
  title: string;
  children: React.ReactNode;
  marginTop?: number;
}): React.ReactElement {
  return (
    <Box flexDirection="column" width="100%" marginTop={marginTop}>
      <Text wrap="truncate" color={visualTokenColor("text.primary")} bold>{sectionLabel(title)}</Text>
      {children}
    </Box>
  );
}

function IdleOverviewPane({ input, rows, activeDaemons, lastSnapshot }: {
  input: Parameters<typeof IdleKernelView>[0];
  rows: number;
  activeDaemons: SymphonyDaemonRecord[];
  lastSnapshot?: ReturnType<SwarmRuntime["getWorkSnapshot"]>;
}): React.ReactElement {
  const recentMessages = rows >= 48 ? 3 : rows >= 36 ? 2 : 1;
  return (
    <>
      <PaneSection title="Status">
        <Text color={mutedColor()}>
          {`sessions=${input.sessions.length} attempts=${input.attempts.length} outputs=${input.toolOutputs.length} approvals=${input.approvals.length} symphony=${activeDaemons.length} last=${shortId(input.lastSessionId ?? "-")}`}
        </Text>
        {input.lastRoute && (
          <Text color={visualTokenColor("role.gateway")} wrap="truncate">
            route={input.lastRoute.mode}{typeof input.lastRoute.confidence === "number" ? ` ${Math.round(input.lastRoute.confidence * 100)}%` : ""} {firstLine(input.lastRoute.reason, 90)}
          </Text>
        )}
        {input.swarmSurface && (
          <Text color={input.swarmSurface.summary.conflicts ? pendingColor() : visualTokenColor("role.swarm")} wrap="truncate">
            swarm {formatSwarmTopologySummary(input.swarmSurface)}
          </Text>
        )}
      </PaneSection>

      <PaneSection title="Work">
        <OverviewWork work={input.work} toolOutputs={input.toolOutputs} />
      </PaneSection>

      {(input.approvals.length > 0 || activeDaemons.length > 0) && (
        <PaneSection title="Attention">
          {input.approvals.slice(0, 2).map((approval) => (
            <Text key={approval.approval_id} wrap="truncate" color={pendingColor()}>
              approval {approval.risk_class}/{approval.risk} {approval.action} {firstLine(approval.target, 60)}
            </Text>
          ))}
          {activeDaemons.slice(0, 2).map((daemon) => (
            <Text key={daemon.daemon_id} wrap="truncate" color={visualTokenColor("role.swarm")}>
              daemon {shortId(daemon.daemon_id)} [{daemon.status}] ticks={daemon.tick_count}
            </Text>
          ))}
        </PaneSection>
      )}

      {input.lastSessionId && (
        <PaneSection title="Latest Session">
          {lastSnapshot
            ? compactWorkSnapshotLines(lastSnapshot).slice(0, 2).map((line) => (
                <Text key={line} wrap="truncate" color={mutedColor()}>
                  {line}
                </Text>
              ))
            : <Text color={mutedColor()}>No snapshot available.</Text>}
        </PaneSection>
      )}

      <PaneSection title="Recent Messages">
        {input.messages.length ? input.messages.slice(-recentMessages).map((message, index) => (
          <Box key={`${message.role}-${index}`} flexDirection="column">
            <Text wrap="truncate" color={roleColor(message.role)}>
              {message.role}: {message.brief}
            </Text>
          </Box>
        )) : <Text color={mutedColor()}>(none)</Text>}
      </PaneSection>

      {input.toolOutputs.length > 0 && (
        <PaneSection title="Latest Output">
          {input.toolOutputs.slice(-1).map((result, index) => {
            return (
              <Box key={`${result.task_id}-${index}`} flexDirection="column">
                <Text wrap="truncate">
                  {statusIcon(result.status ?? "completed")} {result.action} {firstLine(result.summary, 88)}{result.outputRef ? " (saved)" : ""}
                </Text>
                {result.recoverySuggestion && <Text color={pendingColor()} wrap="truncate">{indentPreview(firstLine(result.recoverySuggestion, 88), "  ")}</Text>}
                {compactPreview(result.content)}
              </Box>
            );
          })}
        </PaneSection>
      )}
    </>
  );
}

function IdleOutputPane({ rows, outputs }: { rows: number; outputs: ToolResultState[] }): React.ReactElement {
  const outputLimit = rows >= 48 ? 5 : rows >= 36 ? 3 : 2;
  const outputRows = orderCompactIdleRows(outputs.map((result, index) => compactIdleOutputRow(result, index))).slice(0, outputLimit);
  return (
    <PaneSection title="Command Output">
      {outputRows.length ? outputRows.map(({ row, source }) => (
        <Box key={row.key} flexDirection="column">
          <CompactIdleRow row={row} />
          {source.recoverySuggestion && <Text color={pendingColor()} wrap="truncate">{indentPreview(firstLine(source.recoverySuggestion, 92), "  ")}</Text>}
          {source.outputRef && <Text color={mutedColor()} wrap="truncate">{indentPreview(`full: ${shortPath(source.outputRef)}`, "  ")}</Text>}
          {compactPreview(source.content)}
        </Box>
      )) : <Text color={mutedColor()}>(none)</Text>}
    </PaneSection>
  );
}

function CompactIdleRow({ row }: { row: CompactIdleRowData }): React.ReactElement {
  const parts = compactIdleRowParts(row);
  const tone = row.tone ?? statusTone(row.status);
  const color = toneColor(tone);
  return (
      <Text wrap="truncate">
        <Text color={color}>{parts.badge}</Text>
        <Text> {parts.id} {parts.title}</Text>
        {parts.status ? <Text color={color}> [{parts.status}]</Text> : null}
      {parts.meta.length ? <Text color={mutedColor()}> · {parts.meta.join(" · ")}</Text> : null}
    </Text>
  );
}

function IdleSessionsPane({ rows, sessions, leases, lastSessionId }: {
  rows: number;
  sessions: RecentSessionRow[];
  leases: WorkspaceLease[];
  lastSessionId?: string;
}): React.ReactElement {
  const sessionLimit = rows >= 48 ? 8 : rows >= 36 ? 5 : 3;
  const leaseLimit = rows >= 48 ? 3 : 1;
  const sessionRows = orderCompactIdleRows(sessions.map((session, index) => compactIdleSessionRow(session, lastSessionId, index))).slice(0, sessionLimit);
  const leaseRows = orderCompactIdleRows(leases.map((lease, index) => compactIdleLeaseRow(lease, index))).slice(0, leaseLimit);
  return (
    <>
      <PaneSection title="Recent Sessions">
        {lastSessionId && <Text color={mutedColor()}>last={shortId(lastSessionId)}</Text>}
        {sessionRows.length ? sessionRows.map((row) => (
          <CompactIdleRow key={row.key} row={row} />
        )) : <Text color={mutedColor()}>(none)</Text>}
      </PaneSection>

      <PaneSection title="Workspace Leases">
        {leaseRows.length ? leaseRows.map((row) => (
          <CompactIdleRow key={row.key} row={row} />
        )) : <Text color={mutedColor()}>(none)</Text>}
      </PaneSection>
    </>
  );
}

function IdleAttemptsPane({ rows, attempts }: { rows: number; attempts: RunAttempt[] }): React.ReactElement {
  const attemptLimit = rows >= 48 ? 8 : rows >= 36 ? 5 : 3;
  const attemptRows = orderCompactIdleRows(attempts.map((attempt, index) => compactIdleAttemptRow(attempt, index))).slice(0, attemptLimit);
  const attemptById = new Map(attempts.map((attempt) => [attempt.attempt_id, attempt]));
  return (
    <PaneSection title="Recent Attempts">
      {attemptRows.length ? attemptRows.map((row) => {
        const attempt = attemptById.get(row.key);
        return (
        <Box key={row.key} flexDirection="column">
          <CompactIdleRow row={row} />
          {attempt?.recovery_suggestion && <Text color={pendingColor()} wrap="truncate">  Recovery: {firstLine(attempt.recovery_suggestion, 92)}</Text>}
        </Box>
        );
      }) : <Text color={mutedColor()}>(none)</Text>}
    </PaneSection>
  );
}

function IdleActivityPane({ rows, workers, approvals, daemons, swarmSurface }: {
  rows: number;
  workers: WorkerRecord[];
  approvals: ApprovalStoreRecord[];
  daemons: SymphonyDaemonRecord[];
  swarmSurface?: SwarmSurfaceProjection;
}): React.ReactElement {
  const workerLimit = rows >= 48 ? 6 : 3;
  const approvalLimit = rows >= 48 ? 4 : rows >= 36 ? 3 : 2;
  const daemonLimit = rows >= 48 ? 4 : rows >= 36 ? 3 : 2;
  const workerRows = orderCompactIdleRows(workers.map((worker, index) => compactIdleWorkerRow(worker, index))).slice(0, workerLimit);
  const workerById = new Map(workers.map((worker) => [worker.worker_id, worker]));
  const approvalRows = orderCompactIdleRows(approvals.map((approval, index) => compactIdleApprovalRow(approval, index))).slice(0, approvalLimit);
  const daemonRows = orderCompactIdleRows(daemons.map((daemon, index) => compactIdleDaemonRow(daemon, index))).slice(0, daemonLimit);
  return (
    <>
      <SwarmSurfacePanel surface={swarmSurface} limit={rows >= 48 ? 5 : 3} />

      <PaneSection title="Active Work">
        {workerRows.length ? workerRows.map((row) => {
          const worker = workerById.get(row.key);
          return (
            <Box key={row.key} flexDirection="column">
              <CompactIdleRow row={row} />
              {worker?.last_result && <Text wrap="truncate" color={mutedColor()}>{indentPreview(firstLine(worker.last_result, 90), "  ")}</Text>}
              {worker?.blocked_reason && <Text wrap="truncate" color={pendingColor()}>{indentPreview(firstLine(worker.blocked_reason, 90), "  ")}</Text>}
            </Box>
          );
        }) : <Text color={mutedColor()}>(none)</Text>}
      </PaneSection>

      <PaneSection title="Approvals">
        {approvalRows.length ? approvalRows.map((row) => (
          <CompactIdleRow key={row.key} row={row} />
        )) : <Text color={mutedColor()}>(none)</Text>}
      </PaneSection>

      <PaneSection title="Background Work">
        {daemonRows.length ? daemonRows.map((row) => (
          <CompactIdleRow key={row.key} row={row} />
        )) : <Text color={mutedColor()}>(none)</Text>}
      </PaneSection>
    </>
  );
}

function SwarmSurfacePanel({ surface, limit = 4 }: { surface?: SwarmSurfaceProjection; limit?: number }): React.ReactElement | null {
  if (!surface) {
    return null;
  }
  const visibleLimit = Math.max(1, Math.min(limit, 6));
  const tone: TuiColorRef = surface.summary.conflicts > 0 ? "status.warning" : "role.swarm";
  const ownership = surface.ownership.slice(0, visibleLimit);
  const conflicts = surface.conflicts.slice(0, visibleLimit);
  return (
    <PaneSection title="Swarm Surface">
      <Text color={mutedColor()} wrap="truncate">
        {formatSwarmTopologySummary(surface)}
      </Text>
      {surface.actors.slice(0, visibleLimit).map((actor) => (
        <Text key={actor.actor_id} color={actor.heartbeat_state === "fresh" ? visualTokenColor("role.swarm") : pendingColor()} wrap="truncate">
          {actor.actor_id} [{actor.kind}/{actor.status}/{actor.heartbeat_state}] in={actor.mailbox.inbox_total}/{actor.mailbox.inbox_pending + actor.mailbox.inbox_failed} out={actor.mailbox.outbox_total}/{actor.mailbox.outbox_pending + actor.mailbox.outbox_failed}{actor.current_task_id ? ` task=${actor.current_task_id}` : ""}{actor.current_worker_id ? ` worker=${actor.current_worker_id}` : ""}
        </Text>
      ))}
      {ownership.length > 0 && (
        <Text color={mutedColor()} wrap="truncate">
          ownership {ownership.map((item) => `${item.kind}:${item.id}->${item.owner ?? "-"}`).join(" | ")}
        </Text>
      )}
      {conflicts.map((item) => (
        <Text key={`${item.kind}:${item.id}`} color={item.severity === "error" ? dangerColor() : pendingColor()} wrap="truncate">
          conflict {item.kind}:{item.id} {firstLine(item.summary, 72)}
        </Text>
      ))}
    </PaneSection>
  );
}

/** What the current run's tasks are doing and what they may write, or that nothing runs. */
function OverviewWork({ work, toolOutputs }: { work?: { taskStates: Map<string, TaskState>; taskCompleted: number; taskTotal: number }; toolOutputs: ToolResultState[] }): React.ReactElement {
  if (!work || work.taskTotal === 0) {
    return <Text color={mutedColor()}>No active background work.</Text>;
  }
  const latestTask = [...work.taskStates.entries()].at(-1);
  const policies = summarizeTaskWritePolicies(work.taskStates);
  const scope = policies.scopedTargets.slice(0, 3).join(", ") + (policies.scopedTargets.length > 3 ? ` +${policies.scopedTargets.length - 3} more` : "");
  return (
    <>
      <Text color={mutedColor()} wrap="truncate">tasks {work.taskCompleted}/{work.taskTotal} · tool outputs {toolOutputs.length}</Text>
      <Text color={mutedColor()} wrap="truncate">policies: ro {policies.readOnly} · scoped {policies.scopedWrite} · workspace {policies.workspaceWrite}</Text>
      {scope ? <Text color={mutedColor()} wrap="truncate">scope: {scope}</Text> : null}
      <Text color={mutedColor()} wrap="truncate">
        task: {latestTask ? `${statusIcon(latestTask[1].status)} ${latestTask[1].title || latestTask[0]}${formatTaskStatePolicyHint(latestTask[1])}` : "(waiting)"}
      </Text>
    </>
  );
}

function IdleBlackboardPane({ rows, blackboard, messages }: {
  rows: number;
  blackboard: BlackboardEntry[];
  messages: ChatMessage[];
}): React.ReactElement {
  const blackboardLimit = rows >= 48 ? 6 : rows >= 36 ? 4 : 3;
  const recentMessages = rows >= 48 ? 3 : rows >= 36 ? 2 : 1;
  const blackboardRows = orderCompactIdleRows(blackboard.map((entry, index) => compactIdleBlackboardRow(entry, index))).slice(0, blackboardLimit);
  return (
    <>
      <PaneSection title="Blackboard">
        {blackboardRows.length ? blackboardRows.map((row) => (
          <CompactIdleRow key={row.key} row={row} />
        )) : <Text color={mutedColor()}>(none)</Text>}
      </PaneSection>

      <PaneSection title="Recent Messages">
        {messages.length ? messages.slice(-recentMessages).map((message, index) => (
          <Text key={`${message.role}-${index}`} wrap="truncate" color={roleColor(message.role)}>
            {message.role}: {message.brief}
          </Text>
        )) : <Text color={mutedColor()}>(none)</Text>}
      </PaneSection>
    </>
  );
}
