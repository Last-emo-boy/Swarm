import { buildWorkRecordFromRuntimeEvent, buildWorkRunRecord, type WorkProtocolRecord } from "../work-protocol.js";
import type { HeadlessArtifactIndex, HeadlessStreamRecord } from "./types.js";
import { artifactEntry, normalizeArtifactPath, stripUndefined, uniqueArtifactEntries } from "./helpers.js";

export function buildHeadlessArtifactIndex(input: {
  sessionId?: string;
  workspace: string;
  reportPath?: string;
  telemetryPath?: string;
  trajectoryPath?: string;
  resultArtifactPath?: string;
  debugLogPath?: string;
  evalSummaryPath?: string;
  stdoutPath?: string;
  stderrPath?: string;
  diffSummaryPath?: string;
}): HeadlessArtifactIndex {
  return {
    schema_version: "swarm.artifact-index.v1",
    session_id: input.sessionId,
    workspace: normalizeArtifactPath(input.workspace),
    artifacts: uniqueArtifactEntries([
      artifactEntry("report", input.reportPath),
      artifactEntry("telemetry", input.telemetryPath),
      artifactEntry("trajectory", input.trajectoryPath),
      artifactEntry("result", input.resultArtifactPath),
      artifactEntry("debug_log", input.debugLogPath),
      artifactEntry("eval_summary", input.evalSummaryPath),
      artifactEntry("stdout", input.stdoutPath),
      artifactEntry("stderr", input.stderrPath),
      artifactEntry("diff_summary", input.diffSummaryPath)
    ])
  };
}

export function buildHeadlessStreamRecord(
  input:
    | Omit<Extract<HeadlessStreamRecord, { type: "run_start" }>, "schema_version" | "work">
    | Omit<Extract<HeadlessStreamRecord, { type: "runtime_event" }>, "schema_version" | "work">
    | Omit<Extract<HeadlessStreamRecord, { type: "run_signal" }>, "schema_version" | "work">
    | Omit<Extract<HeadlessStreamRecord, { type: "run_end" }>, "schema_version" | "work">
): HeadlessStreamRecord {
  const record = {
    schema_version: "swarm.headless.stream.v1",
    ...input
  } as HeadlessStreamRecord;
  if (record.work) {
    return record;
  }
  return {
    ...record,
    work: buildWorkRecordForHeadlessStream(record)
  } as HeadlessStreamRecord;
}

export function headlessStreamJson(record: HeadlessStreamRecord): string {
  return JSON.stringify(stripUndefined(record));
}

function buildWorkRecordForHeadlessStream(record: HeadlessStreamRecord): WorkProtocolRecord {
  if (record.type === "runtime_event") {
    return buildWorkRecordFromRuntimeEvent(record.event, record.at);
  }
  if (record.type === "run_start") {
    return buildWorkRunRecord({
      at: record.at,
      phase: "start",
      objective: record.objective,
      workspace: record.workspace,
      mode: record.mode,
      permissionMode: record.permission_mode,
      sandboxMode: record.sandbox_mode,
      toolPolicy: record.tool_policy,
      additionalReadDirectories: record.additional_read_directories,
      operation: record.operation,
      resumeSessionId: record.resume_session_id
    });
  }
  if (record.type === "run_signal") {
    return buildWorkRunRecord({
      at: record.at,
      phase: "signal",
      sessionId: record.session_id,
      message: record.message
    });
  }
  return buildWorkRunRecord({
    at: record.at,
    phase: "end",
    sessionId: record.session_id,
    status: record.status,
    objective: record.report.objective,
    workspace: record.report.workspace,
    mode: record.report.mode,
    permissionMode: record.report.permission_mode,
    sandboxMode: record.report.sandbox_mode,
    toolPolicy: record.report.tool_policy,
    additionalReadDirectories: record.report.additional_read_directories,
    operation: record.report.operation,
    resumeSessionId: record.report.resume_session_id
  });
}
