import type { AgentResultPayload, GeneratedPlan, ReviewResult, SwarmSession, ToolAction, ToolApprovalRequest } from "@swarm/protocol";
import { createEnvelope } from "@swarm/protocol";
import type { BlackboardStore } from "@swarm/storage";
import { loadSwarmSettings } from "@swarm/config";
import { createToolApprovalRequest, decideToolPermission, normalizeToolAction, sandboxedToolTaskInputs } from "@swarm/tooling/tools";
import type { RuntimeEvents, SessionOutcome } from "../events.js";
import type { EnvelopeRouter } from "../router.js";
import { arrayOfStrings, collectPathsFromValue, isRecord, isSwarmInternalPath, renderWritePreflight } from "./helpers.js";

export type OrchestratorGateHost = {
  router: EnvelopeRouter;
  blackboard: BlackboardStore;
  events: RuntimeEvents;
  workspace: string;
  approvalHandler?: (request: ToolApprovalRequest) => Promise<boolean>;
};

const TOOL_CAPABILITIES = new Set([
  "LS", "Read", "Glob", "Grep", "Write", "Edit", "NotebookEdit",
  "TodoWrite", "Bash", "exec", "WebSearch", "WebFetch", "Agent", "Task",
  "BlackboardWrite", "BlackboardSearch", "BlackboardRead", "BlackboardList",
  "tool.file.list", "tool.file.read", "tool.file.glob", "tool.file.grep",
  "tool.file.stat", "tool.file.write", "tool.file.edit", "tool.shell.exec",
  "todo.write",
  "blackboard.write", "blackboard.search", "blackboard.read", "blackboard.list",
  "web.search", "web.fetch",
  "code.test", "code.lint",
  "git.status", "git.diff", "git.log", "git.branch",
  "package.install", "agent.delegate"
]);

export function tryNormalizeOrchestratorToolAction(inputs: Record<string, unknown>, capability: string): ToolAction | undefined {
  if (!TOOL_CAPABILITIES.has(capability) && !inputs.action) {
    return undefined;
  }
  return normalizeToolAction(inputs, capability);
}

export function applyOrchestratorReviewGuards(
  host: OrchestratorGateHost,
  reviewResult: ReviewResult,
  plan: GeneratedPlan,
  session: SwarmSession
): ReviewResult {
  const expectsWorkspaceChanges = plan.intent === "modify_workspace" || plan.intent === "create_project";
  if (!expectsWorkspaceChanges || reviewResult.verdict !== "approve") {
    return reviewResult;
  }
  const outcome = collectOrchestratorSessionOutcome(host, session.session_id, "");
  if (outcome.changed_files.length > 0) {
    if (outcome.tests_run.length > 0) {
      return reviewResult;
    }
    return {
      ...reviewResult,
      verdict: "needs_revision",
      score: Math.min(reviewResult.score, 70),
      summary: "Workspace changes were made, but no verification step was recorded.",
      issues: [
        ...(reviewResult.issues ?? []),
        {
          severity: "medium",
          message: "No verification command or git diff was recorded for a modify/create request.",
          suggested_fix: "Run a focused test, lint, build, or git.diff task after editing files."
        }
      ]
    };
  }
  return {
    ...reviewResult,
    verdict: "needs_revision",
    score: Math.min(reviewResult.score, 60),
    summary: "Workspace-change request produced no changed files.",
    issues: [
      ...(reviewResult.issues ?? []),
      {
        severity: "high",
        message: "No workspace files were changed for a modify/create request.",
        suggested_fix: "Add file.write or file.edit tasks that create or update the requested workspace files, then run verification."
      }
    ]
  };
}

export async function runOrchestratorReview(host: OrchestratorGateHost, session: SwarmSession): Promise<ReviewResult> {
  const context = host.blackboard.list(session.session_id);
  const outcome = collectOrchestratorSessionOutcome(host, session.session_id, "");
  const envelope = createEnvelope({
    swarm_id: session.swarm_id,
    session_id: session.session_id,
    task_id: "task_review_all",
    from: { agent_id: "orchestrator", role: "coordinator" },
    to: { capability: "review.general" },
    type: "review.request",
    intent: "review.swarm_results",
    payload: {
      target_task_id: "all",
      context,
      outcome
    }
  });

  const response = await host.router.request<ReviewResult>(envelope, {
    expect: ["review.result", "error"],
    timeout_ms: session.policy.timeout_ms
  });

  if (response.type !== "review.result") {
    throw new Error("Review failed");
  }

  const reviewResult = response.payload as ReviewResult;
  const entry = host.blackboard.write({
    swarm_id: session.swarm_id,
    session_id: session.session_id,
    task_id: "task_review_all",
    key: "review.final",
    type: "critique",
    value: reviewResult,
    created_by: response.from,
    tags: ["review"]
  });
  host.events.emitEvent({ type: "blackboard", entry });
  host.events.emitEvent({ type: "log", level: "info", message: `Review verdict: ${reviewResult.verdict} (score: ${reviewResult.score})` });
  return reviewResult;
}

export async function runOrchestratorAggregate(
  host: OrchestratorGateHost,
  session: SwarmSession,
  objective: string,
  outcome: SessionOutcome
): Promise<string> {
  const envelope = createEnvelope({
    swarm_id: session.swarm_id,
    session_id: session.session_id,
    task_id: "task_aggregate_final",
    from: { agent_id: "orchestrator", role: "coordinator" },
    to: { capability: "aggregation.summarize" },
    type: "task.assign",
    intent: "aggregation.summarize",
    payload: {
      objective,
      context: host.blackboard.list(session.session_id),
      outcome
    }
  });

  const response = await host.router.request<AgentResultPayload>(envelope, {
    expect: ["task.result", "error"],
    timeout_ms: session.policy.timeout_ms
  });

  if (response.type !== "task.result" || response.payload.status !== "completed") {
    throw new Error("Aggregation failed");
  }

  const content = response.payload.content ?? response.payload.summary;
  const entry = host.blackboard.write({
    swarm_id: session.swarm_id,
    session_id: session.session_id,
    task_id: "task_aggregate_final",
    key: "outcome.final_summary",
    type: "result",
    value: { content, outcome },
    created_by: response.from,
    tags: ["outcome", "final"]
  });
  host.events.emitEvent({ type: "blackboard", entry });
  return content;
}

export async function writeOrchestratorFinalArtifact(
  host: OrchestratorGateHost,
  session: SwarmSession,
  plan: GeneratedPlan,
  content: string,
  outcome: SessionOutcome
): Promise<string | undefined> {
  const artifactPath = plan.final_artifact?.path;
  if (!artifactPath) {
    return undefined;
  }
  const toolInputs = sandboxedToolTaskInputs(
    {
      action: "file.write",
      path: artifactPath,
      content
    },
    "tool.file.write"
  );
  await ensureOrchestratorToolApproval(
    host,
    toolInputs,
    "tool.file.write",
    session,
    "task_write_final_artifact"
  );

  const envelope = createEnvelope({
    swarm_id: session.swarm_id,
    session_id: session.session_id,
    task_id: "task_write_final_artifact",
    from: { agent_id: "orchestrator", role: "coordinator" },
    to: { capability: "tool.file.write" },
    type: "task.assign",
    intent: "tool.file.write",
    payload: {
      inputs: toolInputs
    }
  });

  const response = await host.router.request<AgentResultPayload>(envelope, {
    expect: ["task.result", "error"],
    timeout_ms: session.policy.timeout_ms
  });

  if (response.type === "task.result") {
    if (!isSwarmInternalPath(artifactPath) && !outcome.changed_files.includes(artifactPath)) {
      outcome.changed_files.push(artifactPath);
    }
    return artifactPath;
  }
  return undefined;
}

export function collectOrchestratorSessionOutcome(
  host: OrchestratorGateHost,
  sessionId: string,
  finalSummary: string
): SessionOutcome {
  const changedFiles = new Set<string>();
  const intermediateArtifacts = new Set<string>();
  const testsRun = new Set<string>();

  for (const entry of host.blackboard.list(sessionId)) {
    if ((entry.tags ?? []).some((tag) => ["code.test", "code.lint", "git.diff", "git.status"].includes(tag))) {
      testsRun.add((entry.tags ?? []).find((tag) => ["code.test", "code.lint", "git.diff", "git.status"].includes(tag)) ?? "verification");
    }
    const value = entry.value;
    if (isRecord(value)) {
      collectPathsFromValue(value.data, changedFiles, intermediateArtifacts, testsRun);
      collectPathsFromValue(value.artifacts, changedFiles, intermediateArtifacts, testsRun);
      if (typeof value.outputRef === "string") {
        intermediateArtifacts.add(value.outputRef);
      }
      if (isRecord(value.outcome)) {
        for (const path of arrayOfStrings(value.outcome.changed_files)) changedFiles.add(path);
        for (const path of arrayOfStrings(value.outcome.intermediate_artifacts)) intermediateArtifacts.add(path);
        for (const command of arrayOfStrings(value.outcome.tests_run)) testsRun.add(command);
      }
    }
  }

  return {
    changed_files: [...changedFiles].filter((path) => !isSwarmInternalPath(path)).sort(),
    intermediate_artifacts: [...intermediateArtifacts].sort(),
    tests_run: [...testsRun].sort(),
    final_summary: finalSummary
  };
}

export async function ensureOrchestratorToolApproval(
  host: OrchestratorGateHost,
  inputs: Record<string, unknown>,
  capability: string,
  session?: SwarmSession,
  taskId?: string
): Promise<void> {
  const action = tryNormalizeOrchestratorToolAction(inputs, capability);
  if (!action) {
    return;
  }

  const settings = loadSwarmSettings(host.workspace);
  const permissionDecision = decideToolPermission(action, settings, { workspace: host.workspace });
  if (permissionDecision.decision === "deny") {
    throw new Error(`Tool action denied by ~/.swarm/settings.json permissions: ${capability}`);
  }
  if (permissionDecision.decision !== "ask") {
    return;
  }

  const request = createToolApprovalRequest(action, permissionDecision);
  request.session_id = session?.session_id;
  request.task_id = taskId;
  if (action.type === "file.write" || action.type === "file.edit") {
    request.detail = [request.detail, await renderWritePreflight(action, host.workspace)].filter(Boolean).join("\n\n");
    request.summary_diff = request.detail;
  }
  host.events.emitEvent({ type: "approval", request, status: "pending" });
  if (!host.approvalHandler) {
    host.events.emitEvent({ type: "approval", request, status: "denied" });
    throw new Error(`Tool action requires approval but no approval handler is available: ${request.summary}`);
  }

  const approved = await host.approvalHandler(request);
  host.events.emitEvent({ type: "approval", request, status: approved ? "approved" : "denied" });
  if (!approved) {
    throw new Error(`Tool action denied: ${request.summary}`);
  }
}
