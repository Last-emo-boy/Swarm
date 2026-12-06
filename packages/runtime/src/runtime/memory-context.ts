import type { RuntimeHost } from "./types.js";
import type { BlackboardEntry, SwarmSession } from "@swarm/protocol";
import { SessionContextStore, type SessionContextBudget } from "@swarm/storage";
import type { SessionOutcome } from "../events.js";
import type { ExecutionResult } from "../orchestrator.js";
import type { FileLockEvent, WorkspaceChangeMetadata } from "@swarm/protocol";
import { sanitizeKey, isRecord, uniqueStrings, formatWorkspaceChangeForFreshness } from "../common-utilities.js";
import { TUI_CHAT_CONTEXT_BUDGET } from "./types.js";

  export function renderDurableContextForSessionImpl(host: RuntimeHost, sessionId: string, budget: Partial<SessionContextBudget> = {}): string {
    const sessionMemory = host.sessionContextStore.renderForSession(sessionId, budget);
    const entries = host.blackboardStore.query(sessionId, { tag: "durable-context" });
    const durableEntries = entries
      .filter((entry) => entry.key.startsWith("durable_context."))
      .slice(-8)
      .map((entry) => {
        const value = isRecord(entry.value) ? entry.value : {};
        if (value.kind === "skill") {
          return [
            `Active skill: ${String(value.title ?? value.name ?? entry.key)}`,
            typeof value.description === "string" ? value.description : undefined,
            typeof value.content === "string" ? value.content : undefined
          ].filter(Boolean).join("\n");
        }
        return JSON.stringify(entry.value, null, 2);
      });
    if (!sessionMemory && durableEntries.length === 0) {
      return "";
    }
    return [
      sessionMemory ? `WorkSession context memory:\n${sessionMemory}` : undefined,
      durableEntries.length ? `Pinned durable context:\n${durableEntries.join("\n\n")}` : undefined
    ].filter(Boolean).join("\n\n");
  }

  export function renderAgentMemoryForActorImpl(host: RuntimeHost, actorId: string): string {
    return host.agentMemoryStore.renderForPrompt(actorId);
  }

  export function recordAgentMemoryFromWorkerResultImpl(host: RuntimeHost, input: {
    actorId: string;
    sessionId: string;
    parentSessionId: string;
    taskId: string;
    sourceEnvelopeId: string;
    correlationId?: string;
    status: string;
    summary: string;
    content: string;
    capability: string;
    specId: string;
    outcome?: SessionOutcome;
  }): void {
    try {
      host.agentMemoryStore.append({
        actor_id: input.actorId,
        session_id: input.sessionId,
        task_id: input.taskId,
        kind: input.status === "failed" ? "failure_pattern" : "task_experience",
        content: input.content,
        summary: `${input.status}: ${input.summary}`,
        tags: ["worker", input.status, input.capability, input.specId],
        trusted_tools: input.outcome?.tests_run?.length ? ["code.test"] : [],
        source_envelope_id: input.sourceEnvelopeId,
        correlation_id: input.correlationId,
        retention_policy: "long_term",
        metadata: {
          parent_session_id: input.parentSessionId,
          worker_session_id: input.sessionId,
          capability: input.capability,
          agent_spec_id: input.specId,
          changed_files: input.outcome?.changed_files,
          tests_run: input.outcome?.tests_run,
          final_summary: input.outcome?.final_summary
        }
      });
    } catch (error) {
      host.events.emitEvent({
        type: "log",
        level: "warn",
        message: `Agent memory write skipped for ${input.actorId}: ${error instanceof Error ? error.message : String(error)}`
      });
    }
  }

  export function renderTuiChatMemoryForPromptImpl(host: RuntimeHost, sessionId: string): string {
    return host.sessionContextStore.renderForSession(sessionId, TUI_CHAT_CONTEXT_BUDGET);
  }

  export function mirrorResultToTuiChatMemoryImpl(host: RuntimeHost, tuiChatSessionId: string | undefined, objective: string, result: ExecutionResult, status: SwarmSession["status"]): void {
    const sessionId = tuiChatSessionId?.trim();
    if (!sessionId || sessionId === result.session_id) {
      return;
    }
    host.ensureTuiChatSession(sessionId);
    host.recordSessionContext(sessionId, "user", "user", objective, {
      source: "runtime.run",
      route: "coding_loop",
      child_session_id: result.session_id
    });
    host.recordSessionContext(sessionId, "final", "assistant", result.content, {
      source: "runtime.run",
      route: "coding_loop",
      child_session_id: result.session_id,
      status,
      outcome: result.outcome
    });
  }

  export function renderAgentDurableContextImpl(host: RuntimeHost, parentSessionId: string, priorWorkerSessionId?: string): string {
    const sections = [host.renderDurableContextForSession(parentSessionId)];
    const priorWorkerContext = host.renderPriorWorkerSessionContext(priorWorkerSessionId);
    if (priorWorkerContext) {
      sections.push(priorWorkerContext);
    }
    return sections.filter(Boolean).join("\n\n");
  }

  export function renderPriorWorkerSessionContextImpl(host: RuntimeHost, workerSessionId?: string): string {
    if (!workerSessionId) {
      return "";
    }
    const workerMemory = host.renderDurableContextForSession(workerSessionId, {
      maxTokens: 4_500,
      keepRecentEntries: 8,
      summaryMaxTokens: 900
    });
    const row = host.sessionStore.get(workerSessionId);
    return [
      `Previous worker session transcript (${workerSessionId}).`,
      row?.objective ? `Objective: ${row.objective}` : undefined,
      "Treat this as internal historical context from the prior worker run. Refresh current workspace facts before relying on it.",
      workerMemory || undefined
    ].filter(Boolean).join("\n");
  }

  export function renderWorkspaceFreshnessContractImpl(host: RuntimeHost, input: {
    sessionId: string;
    fileScope?: string[];
    reason?: string;
  }): string {
    const workspace = host.workspaceForSession(input.sessionId);
    const changes = host.listWorkspaceChanges(input.sessionId).slice(-12).map((entry) => entry.value);
    const scopedFiles = uniqueStrings(input.fileScope ?? []);
    return [
      "Workspace freshness contract:",
      `- Reason: ${input.reason ?? "continuing from prior session memory"}.`,
      `- Workspace: ${workspace}.`,
      scopedFiles.length
        ? `- File scope to refresh before relying on memory: ${scopedFiles.join(", ")}.`
        : "- No fixed file scope is known; discover and read the relevant current files before acting.",
      changes.length
        ? `- Recorded changes in this session: ${changes.slice(-6).map(formatWorkspaceChangeForFreshness).join("; ")}.`
        : "- No recorded workspace changes are available for this session; inspect current files instead of assuming they are unchanged.",
      "- Treat previous task packets, compacted memory, and worker results as historical clues, not current facts.",
      "- Before editing or giving a code-state conclusion, refresh the current workspace with Read/Grep/Glob/git.status/git.diff or an equivalent tool for the relevant files.",
      "- If refreshed facts differ from memory, follow the current workspace state and mention the stale assumption briefly."
    ].join("\n");
  }

  export function recordSessionContextImpl(host: RuntimeHost, sessionId: string | undefined, kind: Parameters<SessionContextStore["append"]>[0]["kind"], role: Parameters<SessionContextStore["append"]>[0]["role"], content: string | undefined, metadata: Record<string, unknown> = {}): void {
    const normalizedSessionId = sessionId?.trim();
    const normalizedContent = content?.trim();
    if (!normalizedSessionId || !normalizedContent) {
      return;
    }
    host.sessionContextStore.append({
      session_id: normalizedSessionId,
      kind,
      role,
      content: normalizedContent,
      metadata
    });
    host.sessionContextStore.compact(normalizedSessionId);
  }

  export function recordWorkspaceChangeImpl(host: RuntimeHost, sessionId: string, change: WorkspaceChangeMetadata): void {
    const normalizedSessionId = sessionId || change.sessionId || "unknown";
    host.events.emitEvent({ type: "workspace_change", session_id: normalizedSessionId, change });
    host.writeBlackboardEvidence(normalizedSessionId, {
      key: `change.${sanitizeKey(change.path)}.${change.taskId ?? "tool"}`,
      type: "evidence",
      value: change,
      tags: ["workspace-change", change.operation, change.path],
      created_by: { agent_id: "tool.file", role: "tool" }
    });
  }

  export function recordFileLockImpl(host: RuntimeHost, event: FileLockEvent): void {
    host.events.emitEvent({ type: "file_lock", event });
    if (!event.sessionId) {
      return;
    }
    host.writeBlackboardEvidence(event.sessionId, {
      key: `lock.${sanitizeKey(event.path)}.${event.status}.${event.taskId ?? "tool"}`,
      type: "decision",
      value: event,
      tags: ["file-lock", event.status, event.path],
      created_by: { agent_id: "tool.file", role: "tool" }
    });
  }
