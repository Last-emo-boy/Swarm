import type { RunMode, RunSandboxMode } from "./execution-router.js";
import type { ExecutionResult } from "./orchestrator.js";
import { buildProtocolDebugTimeline } from "./protocol-debug-timeline.js";
import type { ProtocolReplayDiff } from "./protocol-replay.js";
import { loadSwarmVersion } from "@swarm/config";
import type { CapturedRuntimeEvent, HeadlessMcpConfig, HeadlessOperation, HeadlessPermissionMode, HeadlessPromptCustomization, HeadlessResumePreflight, HeadlessRunArtifacts, HeadlessRunBudget, HeadlessRunReport, HeadlessToolPolicy, ParityReleaseGateSummary } from "./headless/types.js";
import { buildHeadlessTelemetry } from "./headless/telemetry.js";
import { buildHeadlessTrajectory } from "./headless/trajectory.js";
import { buildHeadlessArtifactIndex } from "./headless/stream.js";
import { extractSessionId, SWARM_VERSION } from "./headless/helpers.js";

export type { HeadlessPermissionMode, HeadlessOperation, HeadlessRunBudget, HeadlessToolPolicy, HeadlessPromptCustomization, HeadlessMcpConfig, HeadlessResumePreflight, CapturedRuntimeEvent, HeadlessRunArtifacts, HeadlessArtifactKind, HeadlessArtifactIndex, ParityReleaseGateDimensionId, ParityReleaseGateStatus, ParityReleaseGateDimensionStatus, ParityReleaseGateDimension, ParityReleaseGateRedLine, ParityReleaseGateTriageItem, ParityReleaseGateSummary, HeadlessStreamRecord, HeadlessRunReport, HeadlessTelemetry, HeadlessPromptCacheTrend, HeadlessPromptCacheRoi, HeadlessPromptCacheImpact, HeadlessPromptCacheImpactSegment, HeadlessPromptCacheFact, HeadlessPromptCacheSlo, HeadlessTrajectory, HeadlessTrajectoryStep } from "./headless/types.js";
export { resolveHeadlessSessionId, buildHeadlessResumeHint, writeJsonArtifact } from "./headless/helpers.js";
export { buildHeadlessArtifactIndex, buildHeadlessStreamRecord, headlessStreamJson } from "./headless/stream.js";

export function buildHeadlessRunArtifacts(input: {
  objective: string;
  workspace: string;
  mode: RunMode;
  permissionMode?: HeadlessPermissionMode;
  sandboxMode?: RunSandboxMode;
  operation?: HeadlessOperation;
  resumeSessionId?: string;
  resumePreflight?: HeadlessResumePreflight;
  budget?: HeadlessRunBudget;
  toolPolicy?: HeadlessToolPolicy;
  additionalReadDirectories?: string[];
  promptCustomization?: HeadlessPromptCustomization;
  mcpConfig?: HeadlessMcpConfig;
  activatedSkills?: string[];
  startedAt: string;
  endedAt: string;
  durationMs: number;
  capturedEvents: CapturedRuntimeEvent[];
  result?: ExecutionResult;
  error?: Error;
  reportPath?: string;
  telemetryPath?: string;
  trajectoryPath?: string;
  debugLogPath?: string;
  evalSummaryPath?: string;
  stdoutPath?: string;
  stderrPath?: string;
  diffSummaryPath?: string;
  protocolReplayDiff?: ProtocolReplayDiff;
  releaseGate?: ParityReleaseGateSummary;
}): HeadlessRunArtifacts {
  const telemetry = buildHeadlessTelemetry(input);
  const protocolTimeline = buildProtocolDebugTimeline({ capturedEvents: input.capturedEvents, limit: 50 });
  const trajectory = buildHeadlessTrajectory(input, telemetry);
  const artifactIndex = buildHeadlessArtifactIndex({
    sessionId: input.result?.session_id ?? extractSessionId(input.capturedEvents),
    workspace: input.workspace,
    reportPath: input.reportPath,
    telemetryPath: input.telemetryPath,
    trajectoryPath: input.trajectoryPath,
    resultArtifactPath: input.result?.artifact_path,
    debugLogPath: input.debugLogPath,
    evalSummaryPath: input.evalSummaryPath,
    stdoutPath: input.stdoutPath,
    stderrPath: input.stderrPath,
    diffSummaryPath: input.diffSummaryPath
  });
  const report: HeadlessRunReport = {
    schema_version: "swarm.headless.v1",
    swarm_version: SWARM_VERSION,
    objective: input.objective,
    workspace: input.workspace,
    mode: input.mode,
    permission_mode: input.permissionMode,
    sandbox_mode: input.sandboxMode,
    operation: input.operation,
    resume_session_id: input.resumeSessionId,
    resume_preflight: input.resumePreflight,
    budget: input.budget,
    tool_policy: input.toolPolicy,
    additional_read_directories: input.additionalReadDirectories,
    prompt_customization: input.promptCustomization,
    mcp_config: input.mcpConfig,
    activated_skills: input.activatedSkills,
    started_at: input.startedAt,
    ended_at: input.endedAt,
    duration_ms: input.durationMs,
    status: input.result?.status ?? (input.error ? "failed" : "completed"),
    session_id: input.result?.session_id ?? extractSessionId(input.capturedEvents),
    telemetry,
    protocol_timeline: protocolTimeline,
    protocol_replay_diff: input.protocolReplayDiff,
    artifacts: {
      report_path: input.reportPath,
      telemetry_path: input.telemetryPath,
      trajectory_path: input.trajectoryPath,
      stdout_path: input.stdoutPath,
      stderr_path: input.stderrPath,
      diff_summary_path: input.diffSummaryPath
    },
    artifact_index: artifactIndex.artifacts.length ? artifactIndex : undefined,
    release_gate: input.releaseGate
  };

  if (input.result) {
    report.result = {
      content: input.result.content,
      artifact_path: input.result.artifact_path,
      outcome: input.result.outcome,
      result_card: input.result.result_card
    };
  }
  if (input.error) {
    report.error = { message: input.error.message };
  }

  return { report, telemetry, trajectory, artifactIndex };
}

export { loadSwarmVersion };
