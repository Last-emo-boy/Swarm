import type { RuntimeHost } from "./types.js";
import { randomUUID } from "node:crypto";
import type { ReviewResult, SwarmSession, WorkItem } from "@swarm/protocol";
import type { ExecutionResult } from "../orchestrator.js";
import { CodingAgentLoop } from "../coding-agent-loop.js";
import type { ExecutionRoute, RunOptions, RunSandboxMode } from "../execution-router.js";
import type { ToolResult } from "@swarm/protocol";
import { sessionStatusFromExecutionStatus } from "../execution-status.js";
import { renderHostEnvironmentPrompt } from "../host-context.js";
import { buildResultCard } from "../result-card.js";
import { buildResumePrompt as buildResumePromptReport, renderResumePreflight as renderResumePreflightReport } from "../resume-report.js";
import { buildReadRootPreflightReport } from "../permission-report.js";
import { parseJsonObject, firstLine } from "../common-utilities.js";
import { hasRunToolPolicy, hasRunWorkspaceReadPolicy, hasRunPromptCustomization, hasRunSkillActivation, hasRunSandboxPolicy } from "../run-options.js";
import { createLocalPolicy } from "../policy-configuration.js";
import { renderActivatedSkillsForPrompt, chatPromptWithMemory } from "../agent-task-construction.js";
import { hydrateToolResultForReport } from "../tool-result-report.js";
import { postChangeExecutionStatus, normalizeReviewJson, normalizeVerificationToolResult, guardReviewResult } from "../review-verification.js";
import { CHAT_MAX_OUTPUT_TOKENS, CONTROL_PLANE_MAX_OUTPUT_TOKENS, type LoopSessionSourceOptions } from "./types.js";

  export function emitReadRootPreflightImpl(host: RuntimeHost, objective: string, sandboxMode?: RunOptions["sandboxMode"]): void {
    const report = buildReadRootPreflightReport({
      objective,
      permissions: host.settings.permissions,
      sandboxMode,
      workspace: host.workspace
    });
    if (report) {
      host.events.emitEvent({ type: "log", level: "warn", message: report.brief });
    }
  }

  export async function executeWorkSessionImpl(host: RuntimeHost, input: {
    session_id: string;
    prompt: string;
    workspace_path?: string;
    maxTurns?: number;
    maxToolCalls?: number;
    sandboxMode?: RunOptions["sandboxMode"];
    allowedTools?: RunOptions["allowedTools"];
    disallowedTools?: RunOptions["disallowedTools"];
    additionalReadDirectories?: RunOptions["additionalReadDirectories"];
    systemPrompt?: RunOptions["systemPrompt"];
    appendSystemPrompt?: RunOptions["appendSystemPrompt"];
    skills?: RunOptions["skills"];
  }): Promise<ExecutionResult> {
    const row = host.sessionStore.get(input.session_id);
    if (!row) {
      throw new Error(`Unknown session: ${input.session_id}`);
    }
    const workspace = input.workspace_path
      ?? (row.workspace_lease_id ? host.workspaceLeaseStore.get(row.workspace_lease_id)?.workspace_path : undefined)
      ?? host.workspaceLeaseStore.getBySession(input.session_id)?.workspace_path
      ?? host.workspace;
    const workspaceIndex = await host.getWorkspaceIndex();
    host.activateRunSkills(input.session_id, input.skills, "headless resume/run skill option");
    host.sessionStore.setStatus(input.session_id, "running");
    const loop = new CodingAgentLoop({
      workspace,
      settings: host.settings,
      provider: host.provider,
      events: host.events,
      approvalHandler: host.approvalHandler,
      workerStore: host.workerStateStore,
      toolReplacementStore: host.toolContentReplacementStore,
      workspaceIndex,
      checkpoint: host.lastCheckpoint,
      invokeAgent: (request) => host.invokeAgent(request),
      agentControl: host.createRuntimeAgentControlTools(),
      swarm: host.swarmTools,
      listModelCapabilities: () => host.listCapabilities({ modelVisible: true }),
      invokeCapability: (capabilityId, args, sessionId, options) => host.invokeCapability(capabilityId, args, sessionId, options),
      durableContext: () => host.renderDurableContextForSession(input.session_id),
      agentMemoryContext: () => host.renderAgentMemoryForActor("main_swarm"),
      sessionId: input.session_id,
      maxTurns: input.maxTurns,
      maxToolCalls: input.maxToolCalls,
      writePolicy: input.sandboxMode === "read-only" ? "read_only" : undefined,
      allowedTools: input.allowedTools,
      disallowedTools: input.disallowedTools,
      systemPrompt: input.systemPrompt,
      appendSystemPrompt: input.appendSystemPrompt,
      onSessionStart: (sessionId, loopObjective) => {
        host.activeCodingLoopSessionId = sessionId;
        host.events.emitEvent({ type: "session", session_id: sessionId, status: "running", objective: loopObjective });
        host.usageStore.append({
          session_id: sessionId,
          kind: "wall_time",
          amount: 0,
          unit: "ms",
          metadata: { event: "session_resume", existing_work_session: true }
        });
      },
      onWorkspaceChange: (change) => host.recordWorkspaceChange(change.sessionId ?? input.session_id, change),
      onFileLock: (event) => host.recordFileLock(event)
    });
    host.activeCodingLoop = loop;
    host.activeCodingLoopSessionId = input.session_id;
    host.sessionWorkspaceOverrides.set(input.session_id, workspace);
    const restoreAdditionalReadDirectories = host.applyRuntimeAdditionalReadDirectories(input.additionalReadDirectories);
    try {
      const result = await loop.run(input.prompt);
      if (host.disposed) {
        return result;
      }
      const resultCard = buildResultCard({
        result,
        route: "work",
        snapshot: host.getWorkSnapshot(input.session_id),
        checkpoint: host.lastCheckpoint,
        cache: host.latestPromptCache
      });
      if (result.status === "stopped") {
        host.sessionStore.setFinalOutput(input.session_id, result.content, "cancelled");
        host.sessionStore.setStatus(input.session_id, "cancelled");
        host.events.emitEvent({ type: "session", session_id: input.session_id, status: "cancelled", objective: row.objective });
        return {
          ...result,
          result_card: resultCard
        };
      }
      const status = sessionStatusFromExecutionStatus(result.status);
      host.sessionStore.setFinalOutput(input.session_id, result.content, status);
      host.events.emitEvent({ type: "session", session_id: input.session_id, status, objective: row.objective });
      return {
        ...result,
        result_card: resultCard
      };
    } catch (error) {
      host.sessionStore.setStatus(input.session_id, "failed");
      host.events.emitEvent({ type: "session", session_id: input.session_id, status: "failed", objective: row.objective });
      throw error;
    } finally {
      if (host.activeCodingLoop === loop) {
        host.activeCodingLoop = undefined;
        host.activeCodingLoopSessionId = undefined;
      }
      host.sessionWorkspaceOverrides.delete(input.session_id);
      restoreAdditionalReadDirectories();
    }
  }

  export function buildResumePromptImpl(host: RuntimeHost, sessionId: string, instruction = ""): string {
    const snapshot = host.getWorkSnapshot(sessionId);
    return buildResumePromptReport({
      sessionId,
      snapshot,
      instruction,
      freshness: host.renderWorkspaceFreshnessContract({
        sessionId,
        fileScope: snapshot.changed_files,
        reason: "resuming a previous WorkSession"
      }),
      liveControlDirectives: host.liveControlDirectives(sessionId),
      memory: host.sessionContextStore.renderForSession(sessionId),
      replay: host.replaySession(sessionId)
    });
  }

  export function renderResumePreflightImpl(host: RuntimeHost, input: {
    sessionId: string;
    instruction?: string;
    sandboxMode?: RunSandboxMode;
    command?: "resume" | "continue";
    route?: "stored_plan" | "coding_loop";
  }): string {
    const snapshot = host.getWorkSnapshot(input.sessionId);
    const row = host.sessionStore.get(input.sessionId);
    return renderResumePreflightReport({
      sessionId: input.sessionId,
      snapshot,
      instruction: input.instruction,
      sandboxMode: input.sandboxMode,
      command: input.command,
      route: input.route,
      hasStoredPlan: Boolean(row?.plan_json),
      finalOutput: row?.final_output ?? undefined,
      freshness: host.renderWorkspaceFreshnessContract({
        sessionId: input.sessionId,
        fileScope: snapshot.changed_files,
        reason: "preflighting a session resume"
      }),
      liveControlDirectives: host.liveControlDirectives(input.sessionId)
    });
  }

  export async function executeRouteImpl(host: RuntimeHost, objective: string, route: ExecutionRoute, options: RunOptions = {}, sessionSource: LoopSessionSourceOptions = {}): Promise<ExecutionResult> {
    if (route.mode === "full_swarm" && (
      hasRunToolPolicy(options) ||
      hasRunWorkspaceReadPolicy(options) ||
      hasRunPromptCustomization(options) ||
      hasRunSkillActivation(options) ||
      hasRunSandboxPolicy(options)
    )) {
      route = {
        ...route,
        mode: "coding_loop",
        reason: `${route.reason}; demoted to coding_loop because per-run tool, read-directory, prompt, skill activation, and read-only sandbox policy is enforced by the coding loop.`
      };
    }
    host.events.emitEvent({
      type: "log",
      level: "info",
      message: `Execution route: ${route.mode} (${Math.round(route.confidence * 100)}%) - ${route.reason}`
    });
    if (route.mode === "full_swarm") {
      host.lastCheckpoint = await host.createCheckpoint(objective, route.reason);
      const planned = await host.createPlan(objective);
      try {
        const result = await host.execute(planned);
        const resultCard = buildResultCard({
          result,
          route: "team",
          snapshot: host.getWorkSnapshot(result.session_id),
          checkpoint: host.lastCheckpoint,
          cache: host.latestPromptCache
        });
        host.events.emitEvent({
          type: "session",
          session_id: planned.session.session_id,
          status: host.sessionStore.get(planned.session.session_id)?.status ?? "completed",
          objective: planned.session.objective
        });
        return { ...result, result_card: resultCard };
      } catch (error) {
        host.events.emitEvent({
          type: "session",
          session_id: planned.session.session_id,
          status: host.sessionStore.get(planned.session.session_id)?.status ?? "failed",
          objective: planned.session.objective
        });
        throw error;
      }
    }
    if (route.mode === "chat") {
      const tuiChatSessionId = options.tuiChatSessionId?.trim();
      const sessionId = tuiChatSessionId || `chat_${randomUUID()}`;
      if (tuiChatSessionId) {
        host.ensureTuiChatSession(sessionId);
      } else {
        host.ensureLoopSession(sessionId, objective);
      }
      const activatedSkills = host.activateRunSkills(sessionId, options.skills, "headless chat skill option");
      const chatMemory = host.renderTuiChatMemoryForPrompt(sessionId);
      host.recordSessionContext(sessionId, "user", "user", objective, {
        source: "runtime.run",
        route: "chat"
      });
      const chatSystemPrompt = [
        options.systemPrompt !== undefined ? options.systemPrompt : [
          "You are Swarm, a local coding CLI assistant.",
          "Answer the user's question directly.",
          "Do not claim you inspected or modified workspace files unless tool results were provided.",
          "Keep the answer concise and practical.",
          renderHostEnvironmentPrompt(host.workspace, host.settings.permissions.additionalDirectories)
        ].join(" "),
        options.appendSystemPrompt,
        activatedSkills.length ? renderActivatedSkillsForPrompt(activatedSkills) : undefined
      ].filter(Boolean).join("\n\n");
      const content = await host.provider.generateText({
        model: host.provider.workerModel,
        system: [{
          text: chatSystemPrompt,
          cache: true
        }],
        user: chatPromptWithMemory(objective, chatMemory),
        usage: { sessionId, taskId: `${sessionId}_chat`, purpose: "chat" },
        maxOutputTokens: CHAT_MAX_OUTPUT_TOKENS
      });
      const result: ExecutionResult = {
        session_id: sessionId,
        content,
        outcome: {
          changed_files: [],
          intermediate_artifacts: [],
          tests_run: [],
          final_summary: content.split(/\r?\n/).find((line) => line.trim())?.trim().slice(0, 180) ?? "Completed"
        }
      };
      result.result_card = buildResultCard({
        result,
        route: "ask",
        snapshot: host.getWorkSnapshot(sessionId),
        cache: host.latestPromptCache
      });
      host.sessionStore.setFinalOutput(sessionId, content, "completed");
      host.events.emitEvent({ type: "session", session_id: sessionId, status: "completed", objective });
      host.events.emitEvent({ type: "final", session_id: result.session_id, content, outcome: result.outcome, status: "completed", checkpoint: host.lastCheckpoint });
      return result;
    }
    host.lastCheckpoint = await host.createCheckpoint(objective, route.reason);
    const workspaceIndex = await host.getWorkspaceIndex();
    const loop = new CodingAgentLoop({
      workspace: host.workspace,
      settings: host.settings,
      provider: host.provider,
      events: host.events,
      approvalHandler: host.approvalHandler,
      workerStore: host.workerStateStore,
      toolReplacementStore: host.toolContentReplacementStore,
      workspaceIndex,
      checkpoint: host.lastCheckpoint,
      invokeAgent: (request) => host.invokeAgent(request),
      agentControl: host.createRuntimeAgentControlTools(),
      swarm: host.swarmTools,
      listModelCapabilities: () => host.listCapabilities({ modelVisible: true }),
      invokeCapability: (capabilityId, args, sessionId, options) => host.invokeCapability(capabilityId, args, sessionId, options),
      durableContext: (sessionId) => host.renderDurableContextForSession(sessionId),
      agentMemoryContext: () => host.renderAgentMemoryForActor("main_swarm"),
      maxTurns: options.maxTurns,
      maxToolCalls: options.maxToolCalls,
      expectedSideEffects: route.expected_side_effects,
      writePolicy: options.sandboxMode === "read-only" ? "read_only" : undefined,
      allowedTools: options.allowedTools,
      disallowedTools: options.disallowedTools,
      systemPrompt: options.systemPrompt,
      appendSystemPrompt: options.appendSystemPrompt,
      onSessionStart: (sessionId, loopObjective) => {
        host.activeCodingLoopSessionId = sessionId;
        host.ensureLoopSession(sessionId, loopObjective, undefined, {
          ...sessionSource,
          sourceId: sessionSource.sourceId ?? (sessionSource.source === "self" ? sessionId : undefined)
        });
        host.activateRunSkills(sessionId, options.skills, "headless run skill option");
      },
      onWorkspaceChange: (change) => host.recordWorkspaceChange(change.sessionId ?? "unknown", change),
      onFileLock: (event) => host.recordFileLock(event)
    });
    host.activeCodingLoop = loop;
    host.activeCodingLoopSessionId = undefined;
    try {
      const result = await loop.run(objective);
      if (host.disposed) {
        return result;
      }
      const resultStatus = sessionStatusFromExecutionStatus(result.status);
      host.sessionStore.setFinalOutput(result.session_id, result.content, resultStatus);
      const resultCard = buildResultCard({
        result,
        route: "work",
        snapshot: host.getWorkSnapshot(result.session_id),
        checkpoint: host.lastCheckpoint,
        cache: host.latestPromptCache
      });
      if (resultStatus !== "completed") {
        host.mirrorResultToTuiChatMemory(options.tuiChatSessionId, objective, result, resultStatus);
        host.events.emitEvent({ type: "session", session_id: result.session_id, status: resultStatus, objective });
        return { ...result, result_card: resultCard };
      }
      const postCheck = await host.runPostChangeChecks(result.session_id, objective, result.outcome);
      if (!postCheck) {
        host.mirrorResultToTuiChatMemory(options.tuiChatSessionId, objective, result, "completed");
        host.events.emitEvent({ type: "session", session_id: result.session_id, status: "completed", objective });
        return { ...result, result_card: resultCard };
      }
      const content = [
        result.content,
        "",
        "Swarm Review",
        postCheck.review.summary,
        "",
        "Swarm Verification",
        postCheck.verification.summary
      ].join("\n");
      const postStatus = postChangeExecutionStatus(postCheck);
      const postSessionStatus = sessionStatusFromExecutionStatus(postStatus);
      const baseOutcome = result.outcome ?? { changed_files: [], intermediate_artifacts: [], tests_run: [], final_summary: firstLine(content) };
      const outcome = {
        ...baseOutcome,
        tests_run: [...new Set([...baseOutcome.tests_run, postCheck.verification.summary])]
      };
      host.events.emitEvent({ type: "final", session_id: result.session_id, content, outcome, status: postStatus, checkpoint: host.lastCheckpoint });
      host.sessionStore.setFinalOutput(result.session_id, content, postSessionStatus);
      host.mirrorResultToTuiChatMemory(options.tuiChatSessionId, objective, {
        ...result,
        status: postStatus,
        content,
        outcome
      }, postSessionStatus);
      host.events.emitEvent({ type: "session", session_id: result.session_id, status: postSessionStatus, objective });
      return {
        ...result,
        status: postStatus,
        content,
        outcome,
        result_card: buildResultCard({
          result: { ...result, status: postStatus, content, outcome },
          route: "work",
          snapshot: host.getWorkSnapshot(result.session_id),
          checkpoint: host.lastCheckpoint,
          cache: host.latestPromptCache
        })
      };
    } finally {
      if (host.activeCodingLoop === loop) {
        host.activeCodingLoop = undefined;
        host.activeCodingLoopSessionId = undefined;
      }
    }
  }

  export function ensureLoopSessionImpl(host: RuntimeHost, sessionId: string, objective: string, parentSessionId?: string, options: LoopSessionSourceOptions = {}): void {
    const timestamp = new Date().toISOString();
    const policy = createLocalPolicy(host.settings);
    const source: WorkItem = {
      source: options.source ?? (parentSessionId ? "worker" : sessionId.startsWith("chat_") ? "user" : "user"),
      source_id: options.sourceId ?? parentSessionId,
      human_id: sessionId,
      title: firstLine(objective) || objective.slice(0, 120),
      description: objective,
      labels: options.labels ?? (parentSessionId ? ["worker"] : ["interactive"]),
      state: "active",
      metadata: {
        parent_session_id: parentSessionId,
        mode: options.mode ?? (sessionId.startsWith("chat_") || sessionId.startsWith("chat-")
          ? "chat"
          : sessionId.startsWith("worker_loop_")
            ? "worker_loop"
            : "coding_loop")
      }
    };
    const lease = host.workspaceLeaseStore.createForLocalSession({
      session_id: sessionId,
      workspace: parentSessionId ? host.workspaceForSession(parentSessionId) : host.workspace,
      parent_session_id: parentSessionId
    });
    const session: SwarmSession = {
      swarm_id: parentSessionId ? `swarm_${parentSessionId}` : `swarm_${sessionId}`,
      session_id: sessionId,
      user_request_id: parentSessionId ?? `user_req_${randomUUID()}`,
      source,
      parent_session_id: parentSessionId,
      workspace_lease_id: lease.lease_id,
      objective,
      status: "running",
      coordinator: { agent_id: "main_swarm", role: parentSessionId ? "worker-controller" : "controller" },
      participants: [],
      created_at: timestamp,
      updated_at: timestamp,
      policy
    };
    host.sessionStore.createIfMissing(session);
    host.ownedSessionIds.add(sessionId);
    host.sessionStore.updateMetadata(sessionId, { source, parent_session_id: parentSessionId, workspace_lease_id: lease.lease_id });
    host.events.emitEvent({ type: "session", session_id: sessionId, status: "running", objective, parent_session_id: parentSessionId });
    host.usageStore.append({
      session_id: sessionId,
      kind: "wall_time",
      amount: 0,
      unit: "ms",
      metadata: { event: "session_start", parent_session_id: parentSessionId }
    });
  }

  export async function runPostChangeChecksImpl(host: RuntimeHost, sessionId: string, objective: string, outcome?: { changed_files: string[]; tests_run: string[]; intermediate_artifacts: string[] }): Promise<{ review: ReviewResult; verification: { status: "success" | "partial" | "failed"; summary: string; content?: string; worker_id?: string } } | undefined> {
    if (!outcome?.changed_files.length) {
      return undefined;
    }
    const context = JSON.stringify({
      objective,
      changed_files: outcome.changed_files,
      tests_run: outcome.tests_run,
      intermediate_artifacts: outcome.intermediate_artifacts,
      recent_changes: host.listWorkspaceChanges(sessionId).slice(-20).map((entry) => entry.value)
    }, null, 2);

    host.events.emitEvent({ type: "review_started", session_id: sessionId, objective });
    const reviewTool = await host.invokeAgent({
      parent_session_id: sessionId,
      requested_by: "main_swarm",
      capability: "code.review",
      task: "Review the current workspace changes for correctness, regressions, missing tests, and user-goal fit. Prioritize findings; do not rubber-stamp. If you find any bug, regression, unsupported claim, or verification gap, report it clearly with severity and evidence.",
      context,
      preferred_agent_spec_id: "reviewer",
      preferred_mode: "call_subagent",
      spawn_reason: "automatic post-change review"
    });
    const review = await host.normalizeReviewResult(reviewTool, sessionId);
    host.events.emitEvent({ type: "review_completed", session_id: sessionId, result: review });
    host.writeBlackboardEvidence(sessionId, {
      key: `review.coding_loop.${Date.now()}`,
      type: "critique",
      value: review,
      tags: ["review", review.verdict],
      created_by: { agent_id: "reviewer", role: "reviewer" }
    });

    host.events.emitEvent({ type: "verification_started", session_id: sessionId, objective });
    const verificationTool = await host.invokeAgent({
      parent_session_id: sessionId,
      requested_by: "main_swarm",
      capability: "verify",
      task: "Verify the workspace changes by proving they work, not by confirming files exist. Prefer code.test/code.lint for commands in read-only verification. If no command is suitable, use read-only inspection and state the verification gap. Treat not-a-git-repository as a skipped git check, not a failure.",
      context: [
        context,
        "",
        "Review result:",
        JSON.stringify(review, null, 2)
      ].join("\n"),
      preferred_agent_spec_id: "verifier",
      preferred_mode: "call_subagent",
      spawn_reason: "automatic post-change verification"
    });
    const verification = await normalizeVerificationToolResult(verificationTool);
    host.events.emitEvent({ type: "verification_completed", session_id: sessionId, result: verification });
    host.writeBlackboardEvidence(sessionId, {
      key: `verify.coding_loop.${Date.now()}`,
      type: "evidence",
      value: verification,
      tags: ["verify", verification.status],
      created_by: { agent_id: "verifier", role: "verifier" }
    });
    return { review, verification };
  }

  export async function normalizeReviewResultImpl(host: RuntimeHost, tool: ToolResult, sessionId: string): Promise<ReviewResult> {
    const hydratedTool = await hydrateToolResultForReport(tool);
    try {
      const response = await host.provider.generateText({
        model: host.provider.workerModel,
        system: [{
          text: [
            "Convert an internal Swarm review-agent result into exactly one JSON object.",
            "Keys: target_task_id, reviewer, verdict, score, issues, summary.",
            "verdict must be approve, reject, or needs_revision.",
            "score must be a number from 0 to 100.",
            "issues must be an array of {severity, message, evidence, suggested_fix}.",
            "Do not include Markdown fences or prose outside JSON."
          ].join(" "),
          cache: true
        }],
        user: JSON.stringify({ session_id: sessionId, tool: hydratedTool }, null, 2),
        usage: { sessionId, purpose: "review_normalization" },
        responseFormat: "json_object",
        maxOutputTokens: CONTROL_PLANE_MAX_OUTPUT_TOKENS
      });
      const parsed = parseJsonObject(response);
      return guardReviewResult(normalizeReviewJson(parsed, sessionId), hydratedTool, sessionId);
    } catch {
      return guardReviewResult({
        target_task_id: "coding_loop",
        reviewer: { agent_id: "reviewer", role: "reviewer" },
        verdict: hydratedTool.status === "failed" ? "reject" : "needs_revision",
        score: hydratedTool.status === "failed" ? 0 : 70,
        issues: hydratedTool.status === "failed" ? [{ severity: "high", message: hydratedTool.summary }] : undefined,
        summary: hydratedTool.summary
      }, hydratedTool, sessionId);
    }
  }
