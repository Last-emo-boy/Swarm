import type { ParsedSlashCommand } from "@swarm/tooling/extensions";
import type { SwarmAppContext } from "./context.js";
import type { SlashCommandResult } from "./types.js";
import { loadSwarmSettings } from "@swarm/config";
import { resetDebugLogger } from "@swarm/runtime";
import { readTaskOutput } from "@swarm/storage";
import type { GeneratedPlan } from "@swarm/protocol";
import { restoreSessionFromRow } from "@swarm/gateway/sessions";
import { formatToolOutputPreview } from "@swarm/tooling/extensions";
import { buildResumeCommandResult, decideResumeExecution } from "../resume-control.js";
import { usageView } from "../usage-view.js";
import { formatExecutionResultDisplay } from "../result-display.js";
import { formatSessionMemory, formatWorkSnapshot } from "../work-snapshot-display.js";
import { appendDetailShortcut } from "../shortcuts.js";
import { buildResumePrompt, createChatSessionId, leaseRowsForTarget, parseBlackboardQuery, parseResumeTarget } from "./helpers.js";
import { formatApprovalRecord, formatAuditRecord, formatBlackboardEntry, formatRunAttempt, formatWorkspaceLease } from "./formatters.js";

export async function runSlashSession(
  ctx: SwarmAppContext,
  command: string,
  args: string[],
  parsed?: ParsedSlashCommand
): Promise<SlashCommandResult | undefined> {
  const { appendChatMessage, approval, chatSessionId, clearDetailState, createRuntime, executeSlashTool, lastActionLogEventSignatureRef, lastSessionId, pushError, recordAiDetail, replaceChatTranscript, runSandboxMode, runSlashCommand, runtime, setBusy, setEvents, setHandoffs, setLastSessionId, setLatestResultCard, setLoopActivityTimeline, setPendingPlan, setRuntime, setSymphonyDaemons, setTaskWorkState, setToolResults, setWorkers, symphonyDaemonManager, taskStates, toolResults } = ctx;

if (command === "session") {
      if (args[0] === "new") {
        chatSessionId.current = createChatSessionId();
        resetDebugLogger();
        setPendingPlan(undefined);
        setEvents([]);
        replaceChatTranscript([]);
        lastActionLogEventSignatureRef.current = undefined;
        clearDetailState();
        setTaskWorkState({ taskStates: new Map(), taskTotal: 0, taskCompleted: 0 });
        setToolResults([]);
            setWorkers(new Map());
        setHandoffs(new Map());
        setLastSessionId(undefined);
        if (runtime) {
          void symphonyDaemonManager.current?.stopAll("session_new", true);
          symphonyDaemonManager.current = undefined;
          runtime.dispose();
          setRuntime(createRuntime());
        }
        setSymphonyDaemons([]);
        return { brief: "Started a new chat state." };
      }
      if (args[0]) {
        if (!runtime) throw new Error("Runtime is not ready.");
        const snapshot = runtime.getWorkSnapshot(args[0]);
        const detail = formatWorkSnapshot(snapshot);
        return { brief: appendDetailShortcut(`${snapshot.session.session_id}: ${snapshot.session.status}, attempts=${snapshot.attempts.length}, changed=${snapshot.changed_files.length}`), detail };
      }
      const rows = runtime?.listRecentSessionsForWorkspace(10) ?? [];
      const detail = rows.length
        ? rows.map((row) => `${row.session_id} [${row.status}] ${row.updated_at} ${row.objective}`).join("\n")
        : "No sessions yet.";
      return { brief: appendDetailShortcut(`${rows.length} recent sessions`), detail };
    }

if (command === "memory") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const sessionId = args[0] ?? lastSessionId ?? runtime.listRecentSessionsForWorkspace(1)[0]?.session_id;
      if (!sessionId) throw new Error("Usage: /memory [session_id]");
      const snapshot = runtime.getWorkSnapshot(sessionId);
      const detail = formatSessionMemory({
        snapshot,
        memory: runtime.sessionContextStore.renderForSession(sessionId),
        freshness: runtime.renderWorkspaceFreshnessContract({
          sessionId,
          fileScope: snapshot.changed_files,
          reason: "showing remembered context for resume"
        })
      });
      const summary = snapshot.context_summary
        ? `entries=${snapshot.context_summary.entries}, compactions=${snapshot.context_summary.compactions}`
        : "no saved memory";
      return { brief: appendDetailShortcut(`Memory for ${sessionId}: ${summary}`), detail };
    }

if (command === "resume" || command === "continue") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const target = parseResumeTarget(runtime, lastSessionId, parsed, args, command);
      const sessionId = target.sessionId;
      if (!sessionId) throw new Error(command === "continue" ? "Usage: /continue [message]" : "Usage: /resume [session_id] [message]");
      const row = runtime.sessionStore.get(sessionId);
      if (!row) throw new Error(`Unknown session: ${sessionId}`);
      const execution = decideResumeExecution({
        command,
        sessionId,
        hasStoredPlan: Boolean(row.plan_json),
        instruction: target.instruction
      });
      const detail = runtime.renderResumePreflight({
        sessionId,
        instruction: execution.instruction,
        sandboxMode: runSandboxMode,
        command,
        route: execution.route
      });
      setBusy(true);
        setLoopActivityTimeline([]);
      setLatestResultCard(undefined);
      appendChatMessage({ role: "system", brief: `Resuming ${sessionId}.` });
      const storedPlan = row.plan_json;
      const runPromise = execution.route === "stored_plan"
        ? runtime.execute({ session: restoreSessionFromRow(row), plan: JSON.parse(storedPlan!) as GeneratedPlan })
        : runtime.executeWorkSession({
            session_id: sessionId,
            prompt: buildResumePrompt(runtime, sessionId, execution.instruction),
            sandboxMode: runSandboxMode
          });
      void runPromise.then((result) => {
        const display = formatExecutionResultDisplay(result, runtime);
        setLatestResultCard(result.result_card);
        recordAiDetail(display.detail);
        setLastSessionId(result.session_id);
        appendChatMessage({
          role: "assistant",
          brief: display.brief,
          detail: display.detail,
          preview: display.preview
        });
      }).catch((error: unknown) => {
        pushError(error);
      }).finally(() => setBusy(false));
      return buildResumeCommandResult({
        command,
        sessionId,
        route: execution.route,
        detail
      });
    }

if (command === "replay") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const sessionId = args[0] ?? lastSessionId;
      if (!sessionId) throw new Error("Usage: /replay <session_id>");
      const detail = runtime.replaySession(sessionId);
      return { brief: appendDetailShortcut(`Replay loaded for ${sessionId}`), detail };
    }

if (command === "fork") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const sessionId = args[0];
      if (!sessionId) throw new Error("Usage: /fork <session_id> [message]");
      const planned = await runtime.forkSession(sessionId, args.slice(1).join(" ").trim() || undefined);
      setPendingPlan(planned);
      setLastSessionId(planned.session.session_id);
      return {
        brief: `Fork planned as ${planned.session.session_id}. Use the normal execution controls to run it.`,
        detail: JSON.stringify(planned.plan, null, 2)
      };
    }

if (command === "tasks") {
      if (args[0] && runtime) {
        const rows = runtime.taskStateStore.list(args[0]);
        const detail = rows.length
          ? rows.map((task) => `${task.task_id} [${task.status}] #${task.attempt} ${task.title}${task.last_error ? ` - ${task.last_error}` : ""}`).join("\n")
          : "No persisted task state for this session.";
        return { brief: appendDetailShortcut(`${rows.length} persisted task states`), detail };
      }
      const rows = [...taskStates.entries()];
      const detail = rows.length
        ? rows.map(([id, state]) => `${id} [${state.status}${state.attempt ? ` attempt ${state.attempt}` : ""}] ${state.title}`).join("\n")
        : "No active task state in this chat.";
      return { brief: appendDetailShortcut(`${rows.length} task states`), detail };
    }

if (command === "graph") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const sessionId = args[0] ?? lastSessionId;
      if (!sessionId) throw new Error("Usage: /graph [session_id]");
      const graph = runtime.getTaskGraph(sessionId);
      const edgeLines = graph.edges.length
        ? graph.edges.map((edge) => `${edge.task_id} <- ${edge.depends_on_task_id}`)
        : ["(no dependency edges)"];
      const detail = [
        `${sessionId}: ${graph.tasks.length} tasks`,
        "",
        "Tasks",
        ...graph.tasks.map((task) => `${task.task_id} [${task.status}] #${task.attempt} deps=${task.dependencies.join(",") || "-"} ${task.title}`),
        "",
        "Edges",
        ...edgeLines
      ].join("\n");
      return { brief: appendDetailShortcut(`${graph.tasks.length} task graph nodes for ${sessionId}`), detail };
    }

if (command === "task") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const taskId = args[0];
      const sessionId = args[1] ?? lastSessionId;
      if (!taskId || !sessionId) throw new Error("Usage: /task <task_id> [session_id]");
      const detail = JSON.stringify(runtime.getTaskDetail(sessionId, taskId), null, 2);
      return { brief: appendDetailShortcut(`Task ${taskId}`), detail };
    }

if (command === "trace") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const sessionId = args[0];
      if (!sessionId) throw new Error("Usage: /trace <session_id>");
      const trace = runtime.traceStore.list(sessionId);
      const detail = trace.length
        ? trace.map((env) => `${env.created_at} ${env.type} ${env.from.agent_id ?? env.from.role ?? "?"} -> ${Array.isArray(env.to) ? env.to.length : env.to.agent_id ?? env.to.capability ?? env.to.role ?? "?"} ${env.task_id ?? ""} ${env.trace?.trace_id ?? ""}/${env.trace?.span_id ?? ""}`).join("\n")
        : "No trace envelopes for this session.";
      return { brief: appendDetailShortcut(`${trace.length} trace envelopes`), detail };
    }

if (command === "attempts") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const sessionId = args[0] ?? lastSessionId;
      const rows = sessionId
        ? runtime.runAttemptStore.list(sessionId, 120)
        : runtime.listRecentAttemptsForWorkspace(50);
      const detail = rows.length
        ? rows.map(formatRunAttempt).join("\n\n")
        : sessionId
          ? `No run attempts recorded for ${sessionId}.`
          : "No run attempts recorded.";
      return {
        brief: appendDetailShortcut(`${rows.length} attempts${sessionId ? ` for ${sessionId}` : " in this workspace"}`),
        detail
      };
    }

if (command === "leases") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const target = args[0] ?? lastSessionId;
      const rows = target
        ? leaseRowsForTarget(runtime, target)
        : runtime.listRecentLeasesForWorkspace(50);
      const detail = rows.length
        ? rows.map(formatWorkspaceLease).join("\n\n")
        : target
          ? `No workspace leases recorded for ${target}.`
          : "No workspace leases recorded.";
      return {
        brief: appendDetailShortcut(`${rows.length} workspace leases${target ? ` for ${target}` : " in this workspace"}`),
        detail
      };
    }

if (command === "span") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const id = args[0];
      if (!id) throw new Error("Usage: /span <trace_id|span_id>");
      const sessions = runtime.listRecentSessionsForWorkspace(50);
      const trace = sessions.flatMap((session) => runtime.traceStore.list(session.session_id))
        .filter((env) => env.trace?.trace_id === id || env.trace?.span_id === id || env.id === id);
      const audit = runtime.auditStore.listByTrace(id);
      const detail = [
        `Trace/span ${id}`,
        "",
        "Envelopes",
        ...(trace.length ? trace.map((env) => `${env.created_at} ${env.type} ${env.session_id} ${env.task_id ?? ""} ${env.intent}`) : ["(none)"]),
        "",
        "Audit",
        ...(audit.length ? audit.map(formatAuditRecord) : ["(none)"])
      ].join("\n");
      return { brief: appendDetailShortcut(`${trace.length} envelopes, ${audit.length} audit records`), detail };
    }

if (command === "approvals") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const sessionId = args[0] ?? lastSessionId;
      const rows = sessionId ? runtime.listApprovalsForSessionFamily(sessionId, 80) : runtime.listRecentApprovalsForWorkspace(80);
      const detail = rows.length ? rows.map(formatApprovalRecord).join("\n\n") : "No approvals recorded.";
      return { brief: appendDetailShortcut(`${rows.length} approvals${sessionId ? ` for ${sessionId}` : " in this workspace"}`), detail };
    }

if (command === "approval") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const approvalId = args[0];
      if (!approvalId) return runSlashCommand("approvals", [], parsed);
      const approval = runtime.approvalStore.get(approvalId);
      if (!approval) throw new Error(`Unknown approval: ${approvalId}`);
      return { brief: appendDetailShortcut(`${approval.approval_id}: ${approval.status}`), detail: formatApprovalRecord(approval) };
    }

if (command === "audit") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const sessionId = args[0] ?? lastSessionId;
      const rows = runtime.auditStore.list(sessionId, 100);
      const detail = rows.length ? rows.map(formatAuditRecord).join("\n") : "No audit records.";
      return { brief: appendDetailShortcut(`${rows.length} audit records${sessionId ? ` for ${sessionId}` : ""}`), detail };
    }

if (command === "budget" || command === "usage") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const sessionId = args[0] ?? lastSessionId;
      const session = sessionId ? runtime.sessionStore.get(sessionId) : undefined;
      const view = usageView({
        database: runtime.database.db,
        settings: loadSwarmSettings(runtime.workspaceRoot()),
        sessionId,
        policyBudget: sessionId ? (session?.policy_json ? JSON.stringify(JSON.parse(session.policy_json).budget ?? {}, null, 2) : "(no persisted session policy)") : undefined
      });
      return { brief: appendDetailShortcut(view.brief), detail: view.detail };
    }

if (command === "output") {
      const taskId = args[0];
      if (!taskId) {
        const detail = toolResults.length
          ? toolResults
              .map((result) => formatToolOutputPreview(result))
              .join("\n\n")
          : "No tool outputs in this chat.";
        const latest = toolResults[toolResults.length - 1];
        return {
          brief: latest
            ? `${toolResults.length} tool outputs. Latest: ${latest.action} ${latest.summary}.`
            : "No tool outputs in this chat.",
          detail
        };
      }
      const result = [...toolResults].reverse().find((item) => item.task_id === taskId);
      if (!result) {
        throw new Error(`No output found for task: ${taskId}`);
      }
      const detail = result.outputRef ? await readTaskOutput(result.outputRef) : result.content ?? result.summary;
      return {
        brief: `${result.action}: ${result.summary}.`,
        detail: [detail, result.recoverySuggestion ? `Recovery: ${result.recoverySuggestion}` : undefined].filter(Boolean).join("\n\n")
      };
    }

if (command === "diff") {
      return executeSlashTool({ action: "git.diff", cwd: "." });
    }

if (command === "changes") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const sessionId = args[0] ?? lastSessionId;
      const rows = runtime.listWorkspaceChanges(sessionId);
      const detail = rows.length
        ? rows.map(formatBlackboardEntry).join("\n\n")
        : "No workspace changes recorded.";
      return { brief: appendDetailShortcut(`${rows.length} workspace changes${sessionId ? ` for ${sessionId}` : ""}`), detail };
    }

if (command === "blackboard") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const first = args[0];
      const hasSessionArg = first?.startsWith("sess_") || first?.startsWith("loop_") || first?.startsWith("worker_loop_");
      const sessionId = hasSessionArg ? first : lastSessionId;
      const queryTokens = hasSessionArg ? args.slice(1) : args;
      const query = parseBlackboardQuery(queryTokens);
      const rows = runtime.listBlackboardEntries(sessionId, query).slice(0, 80);
      const detail = rows.length
        ? rows.map(formatBlackboardEntry).join("\n\n")
        : "No blackboard entries matched.";
      return { brief: appendDetailShortcut(`${rows.length} blackboard entries${sessionId ? ` for ${sessionId}` : ""}`), detail };
    }
  return undefined;
}
