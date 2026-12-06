import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { defaultSwarmSettings } from "@swarm/config";
import { formatHeadlessProgress, formatRuntimeEventBrief, formatWorkerBrief } from "@swarm/runtime";
import { workerDisplayLabel } from "@swarm/storage";
import { applyChatInputKey, chatInputCompletionCandidates, createChatInputControllerState } from "@swarm/tui";
import { createToolApprovalRequest, decideToolPermission, toolRequiresApproval } from "@swarm/tooling/tools";
import { normalizeToolAction } from "@swarm/tooling/tools";
import { buildHeadlessRunArtifacts } from "@swarm/runtime";
import { buildLatestRunDiagnosis } from "@swarm/runtime";
import { buildResultCard } from "@swarm/runtime";
import { catchesMessage, type EvalCaseResult, evalTaskPacket } from "../helpers.js";

export function checkNoForbiddenProductName(root: string): EvalCaseResult {
  const files = ["packages/config/src/settings.ts", "packages/tui/src/SwarmChatApp.tsx", "packages/runtime/src/runtime.ts"];
  const offenders = files.filter((path) => {
    const fullPath = resolve(root, path);
    return existsSync(fullPath) && /\.claude/i.test(readFileSync(fullPath, "utf8"));
  });
  return offenders.length === 0
    ? { name: "no foreign product config namespace", status: "pass", message: "No .claude references in core Swarm files." }
    : { name: "no foreign product config namespace", status: "fail", message: offenders.join(", ") };
}

export function checkNoHtmlProductSurface(root: string, path: string, name: string): EvalCaseResult {
  const fullPath = resolve(root, path);
  if (!existsSync(fullPath)) {
    return { name, status: "fail", message: `${path} missing` };
  }
  const content = readFileSync(fullPath, "utf8").toLowerCase();
  const forbidden = [
    `mission ${"control"}`,
    `on${"cli"}${"ck"}`,
    `<${"button"}`,
    `gateway ${"html"}`
  ];
  const offender = forbidden.find((fragment) => content.includes(fragment));
  return offender
    ? { name, status: "fail", message: `${path} contains forbidden interface marker` }
    : { name, status: "pass", message: `${path} avoids non-TUI product interface markers` };
}

export function checkChatInputControllerBehavior(): EvalCaseResult {
  let state = createChatInputControllerState();
  state = applyChatInputKey(state, "a", {}).state;
  state = applyChatInputKey(state, "b", {}).state;
  state = applyChatInputKey(state, "c", {}).state;
  state = applyChatInputKey(state, "", { backspace: true }).state;
  state = applyChatInputKey(state, "j", { ctrl: true }).state;
  state = applyChatInputKey(state, "d", {}).state;
  const beforeSubmit = state.input.value;
  const submitted = applyChatInputKey(state, "\r", { return: true });
  state = submitted.state;
  const submittedHistory = state.history;
  state = applyChatInputKey(state, "x", {}).state;
  state = applyChatInputKey(state, "", { upArrow: true }).state;
  const recalled = state.input.value;
  state = applyChatInputKey(state, "", { downArrow: true }).state;
  const restoredDraft = state.input.value;
  state = createChatInputControllerState();
  state = applyChatInputKey(state, "/", {}).state;
  state = applyChatInputKey(state, "k", {}).state;
  state = applyChatInputKey(state, "e", {}).state;
  const candidates = chatInputCompletionCandidates(state).map((candidate) => candidate.name);
  state = applyChatInputKey(state, "\t", { tab: true }).state;
  const completed = state.input.value;
  const completedState = state;
  const afterInkDeleteAsBackspaceState = applyChatInputKey(completedState, "", { delete: true }).state;
  const afterInkDeleteAsBackspace = afterInkDeleteAsBackspaceState.input.value;
  const afterInkDeleteAsBackspaceCursor = afterInkDeleteAsBackspaceState.input.cursor;
  const beforeForwardDelete = applyChatInputKey(completedState, "", { leftArrow: true }).state;
  const afterForwardDeleteState = applyChatInputKey(beforeForwardDelete, "[3~", { delete: true }).state;
  const afterDelete = afterForwardDeleteState.input.value;
  const ok = beforeSubmit === "ab\nd"
    && submitted.submit === "ab\nd"
    && submittedHistory[0] === "ab\nd"
    && recalled === "ab\nd"
    && restoredDraft === "x"
    && candidates.includes("kernel")
    && completed === "/kernel "
    && afterInkDeleteAsBackspace === "/kernel"
    && afterInkDeleteAsBackspaceCursor === 7
    && afterDelete === "/kernel";
  return ok
    ? { name: "TUI chat input controller covers real component editing flow", status: "pass", message: "typing, delete, newline, submit, history draft, slash completion, and forward delete share the controller path" }
    : {
        name: "TUI chat input controller covers real component editing flow",
        status: "fail",
        message: `before=${JSON.stringify(beforeSubmit)} submit=${JSON.stringify(submitted.submit)} history=${JSON.stringify(state.history)} recalled=${JSON.stringify(recalled)} draft=${JSON.stringify(restoredDraft)} candidates=${candidates.join(",")} completed=${JSON.stringify(completed)} inkBackspace=${JSON.stringify(afterInkDeleteAsBackspace)}/${afterInkDeleteAsBackspaceCursor} afterDelete=${JSON.stringify(afterDelete)}`
      };
}

export function checkApprovalPreviewBehavior(): EvalCaseResult {
  const settings = defaultSwarmSettings();
  settings.permissions.defaultMode = "ask";
  const writeAction = {
    type: "file.write",
    path: "src/example.ts",
    content: "export const value = 1;\n"
  } as const;
  const writeDecision = decideToolPermission(writeAction, settings, { workspace: resolve("eval-workspace") });
  const write = createToolApprovalRequest(writeAction, writeDecision);
  const edit = createToolApprovalRequest({
    type: "file.edit",
    path: "src/example.ts",
    operation: "str_replace",
    oldText: "value = 1",
    newText: "value = 2"
  });
  const json = createToolApprovalRequest({
    type: "json.edit",
    path: "package.json",
    operation: "set",
    pointer: "/scripts/test",
    value: "node --test"
  });
  const secret = createToolApprovalRequest({
    type: "file.write",
    path: ".env",
    content: "API_KEY=secret-value"
  });
  const ok = write.summary_diff?.includes("@@ file.write @@")
    && write.summary_diff.includes("+export const value = 1;")
    && write.permission_decision === "ask"
    && write.permission_mode === "ask"
    && write.permission_name === "Write"
    && typeof write.permission_reason === "string"
    && write.permission_reason.includes("Approval required")
    && edit.summary_diff?.includes("-value = 1")
    && edit.summary_diff.includes("+value = 2")
    && json.summary_diff?.includes("@@ json.edit set /scripts/test @@")
    && json.summary_diff.includes("+ \"node --test\"")
    && secret.summary_diff?.includes("preview redacted")
    && !secret.summary_diff.includes("secret-value");
  return ok
    ? { name: "approval requests include change previews and permission context", status: "pass", message: "approval challenges carry previews, redact sensitive content, and attach permission decisions when available" }
    : {
        name: "approval requests include change previews and permission context",
        status: "fail",
        message: `write=${JSON.stringify(write)} edit=${edit.summary_diff ?? "-"} json=${json.summary_diff ?? "-"} secret=${secret.summary_diff ?? "-"}`
      };
}

export function checkWorkerDisplayNameBehavior(): EvalCaseResult {
  const now = new Date().toISOString();
  const worker = {
    worker_id: "worker_eval_123",
    display_name: "Ada",
    role_title: "Diff Investigator",
    parent_session_id: "session_eval",
    agent_spec_id: "reviewer",
    invocation_mode: "call_subagent" as const,
    capability: "code.review",
    objective: "Review the diff.",
    status: "running" as const,
    file_scope: ["packages/runtime/src/runtime.ts"],
    tool_budget: { max_turns: 1, max_tool_calls: 1 },
    last_result: "Found one blocking issue.\nDetails omitted.",
    created_at: now,
    updated_at: now
  };
  const brief = formatWorkerBrief(worker);
  const started = formatRuntimeEventBrief({
    type: "agent_run_started",
    worker,
    task_packet: evalTaskPacket({
      objective: worker.objective,
      agent_spec_id: "reviewer",
      invocation_mode: "call_subagent",
      persona_snapshot: "reviewer",
      role_title: "Diff Investigator",
      file_scope: worker.file_scope,
      allowed_tools: [],
      write_policy: "read_only",
      budget: worker.tool_budget,
      expected_output: "brief",
      return_conditions: []
    })
  });
  const ok = workerDisplayLabel(worker) === "Ada / Diff Investigator"
    && brief.includes("Ada / Diff Investigator")
    && brief.includes("worker_eval_123")
    && brief.includes("Found one blocking issue.")
    && started.includes("Ada / Diff Investigator");
  return ok
    ? { name: "worker agent display names surface in TUI/headless formatters", status: "pass", message: "worker brief and agent-run events include the human-readable name plus worker id" }
    : { name: "worker agent display names surface in TUI/headless formatters", status: "fail", message: `brief=${brief} started=${started}` };
}

export function checkBaselineAskCatalogKeepsBypassModesUsable(): EvalCaseResult {
  const workspace = resolve("eval-workspace");
  const yoloSettings = defaultSwarmSettings();
  yoloSettings.permissions.defaultMode = "yolo";

  const fullAutoSettings = defaultSwarmSettings();
  fullAutoSettings.permissions.defaultMode = "full-auto";

  const yoloShell = { type: "shell.exec" as const, command: "npm test" };
  const yoloWrite = { type: "file.write" as const, path: "src/generated/output.ts", content: "export const ok = true;\n" };
  const fullAutoFetch = { type: "web.fetch" as const, url: "https://example.com/docs" };

  const shellDecision = decideToolPermission(yoloShell, yoloSettings, { workspace });
  const writeDecision = decideToolPermission(yoloWrite, yoloSettings, { workspace });
  const fetchDecision = decideToolPermission(fullAutoFetch, fullAutoSettings, { workspace });

  const ok = shellDecision.decision === "allow"
    && !shellDecision.matched_rule
    && !toolRequiresApproval(yoloShell, yoloSettings, { workspace })
    && writeDecision.decision === "allow"
    && !writeDecision.matched_rule
    && !toolRequiresApproval(yoloWrite, yoloSettings, { workspace })
    && fetchDecision.decision === "allow"
    && !fetchDecision.matched_rule
    && !toolRequiresApproval(fullAutoFetch, fullAutoSettings, { workspace });
  return ok
    ? { name: "baseline ask catalog keeps bypass modes usable", status: "pass", message: "default ask entries do not reintroduce prompts for normal yolo/full-auto actions" }
    : {
        name: "baseline ask catalog keeps bypass modes usable",
        status: "fail",
        message: `shell=${JSON.stringify(shellDecision)} write=${JSON.stringify(writeDecision)} fetch=${JSON.stringify(fetchDecision)}`
      };
}

export function checkExplicitAskRuleOverridesBypassModes(): EvalCaseResult {
  const workspace = resolve("eval-workspace");
  const yoloSettings = defaultSwarmSettings();
  yoloSettings.permissions.defaultMode = "yolo";
  yoloSettings.permissions.allow = [];
  yoloSettings.permissions.ask = ["Bash(npm publish*)", "Write(src/generated/**)"];
  yoloSettings.permissions.deny = [];

  const fullAutoSettings = defaultSwarmSettings();
  fullAutoSettings.permissions.defaultMode = "full-auto";
  fullAutoSettings.permissions.allow = [];
  fullAutoSettings.permissions.ask = ["WebFetch(https://internal.example.com/*)"];
  fullAutoSettings.permissions.deny = [];

  const yoloShell = { type: "shell.exec" as const, command: "npm publish --dry-run" };
  const yoloWrite = { type: "file.write" as const, path: "src/generated/output.ts", content: "export const ok = true;\n" };
  const yoloRead = { type: "file.read" as const, path: "src/index.ts" };
  const fullAutoFetch = { type: "web.fetch" as const, url: "https://internal.example.com/docs" };

  const shellDecision = decideToolPermission(yoloShell, yoloSettings, { workspace });
  const writeDecision = decideToolPermission(yoloWrite, yoloSettings, { workspace });
  const readDecision = decideToolPermission(yoloRead, yoloSettings, { workspace });
  const fetchDecision = decideToolPermission(fullAutoFetch, fullAutoSettings, { workspace });

  const ok = shellDecision.decision === "ask"
    && shellDecision.matched_rule === "Bash(npm publish*)"
    && toolRequiresApproval(yoloShell, yoloSettings, { workspace })
    && writeDecision.decision === "ask"
    && writeDecision.matched_rule === "Write(src/generated/**)"
    && toolRequiresApproval(yoloWrite, yoloSettings, { workspace })
    && readDecision.decision === "allow"
    && !toolRequiresApproval(yoloRead, yoloSettings, { workspace })
    && fetchDecision.decision === "ask"
    && fetchDecision.matched_rule === "WebFetch(https://internal.example.com/*)"
    && toolRequiresApproval(fullAutoFetch, fullAutoSettings, { workspace });
  return ok
    ? { name: "explicit ask rules override bypass modes", status: "pass", message: "custom ask rules still prompt in yolo/full-auto while unmatched low-risk actions keep their mode defaults" }
    : {
        name: "explicit ask rules override bypass modes",
        status: "fail",
        message: `shell=${JSON.stringify(shellDecision)} write=${JSON.stringify(writeDecision)} read=${JSON.stringify(readDecision)} fetch=${JSON.stringify(fetchDecision)}`
      };
}

export function checkDestructiveApprovalFormattingBehavior(): EvalCaseResult {
  const settings = defaultSwarmSettings();
  settings.permissions.defaultMode = "yolo";
  settings.permissions.allow = [];
  settings.permissions.ask = [];
  settings.permissions.deny = [];
  const workspace = resolve("eval-workspace");
  const action = { type: "shell.exec" as const, command: "cmd /c del /s /q dist" };
  const decision = decideToolPermission(action, settings, { workspace });
  const request = createToolApprovalRequest(action, decision);
  const event = {
    type: "approval" as const,
    status: "pending" as const,
    request
  };
  const brief = formatRuntimeEventBrief(event);
  const headless = formatHeadlessProgress(event);
  const ok = request.summary.startsWith("Run destructive shell command:")
    && request.attention_note?.includes("Destructive shell command detected")
    && request.predicted_impact.includes("delete files")
    && request.detail.includes("Warning: Destructive shell command detected.")
    && brief.includes("destructive-shell")
    && headless?.includes("destructive-shell")
    && brief.includes("reason=High-risk destructive command requires approval")
    && headless?.includes("reason=High-risk destructive command requires approval");
  return ok
    ? { name: "destructive approvals surface explicit warning context", status: "pass", message: "approval summaries, notes, and compact/headless formatters call out destructive shell commands explicitly" }
    : {
        name: "destructive approvals surface explicit warning context",
        status: "fail",
        message: `request=${JSON.stringify(request)} brief=${brief} headless=${headless ?? "-"}`
      };
}

export function checkHeadlessStdoutGuardBehavior(root: string): EvalCaseResult {
  const script = `
import { installHeadlessStdoutGuard } from "./dist/runtime/headless-stdio.js";

const originalStdoutWrite = process.stdout.write.bind(process.stdout);
const originalStderrWrite = process.stderr.write.bind(process.stderr);
const stdoutChunks = [];
const stderrChunks = [];

process.stdout.write = (chunk, encoding, callback) => {
  stdoutChunks.push(String(chunk));
  if (typeof encoding === "function") encoding();
  if (typeof callback === "function") callback();
  return true;
};
process.stderr.write = (chunk, encoding, callback) => {
  stderrChunks.push(String(chunk));
  if (typeof encoding === "function") encoding();
  if (typeof callback === "function") callback();
  return true;
};

const guard = installHeadlessStdoutGuard({ enabled: true });
try {
  console.log("polluting stdout", { value: 1 });
  guard.writeRecord({
    type: "run_signal",
    at: "2026-01-01T00:00:00.000Z",
    signal: "SIGINT",
    message: "stop"
  });
} finally {
  guard.restore();
  process.stdout.write = originalStdoutWrite;
  process.stderr.write = originalStderrWrite;
}

let brokenCalled = false;
let brokenWriteResult = true;
let brokenFlag = false;
let brokenExitCode = undefined;
process.stdout.write = () => {
  const error = new Error("pipe closed");
  error.code = "EPIPE";
  throw error;
};
const epipeGuard = installHeadlessStdoutGuard({
  enabled: true,
  onBrokenPipe: () => {
    brokenCalled = true;
  }
});
try {
  process.exitCode = undefined;
  brokenWriteResult = epipeGuard.writeLine("line");
  brokenFlag = epipeGuard.brokenPipe();
  brokenExitCode = process.exitCode;
} finally {
  epipeGuard.restore();
  process.stdout.write = originalStdoutWrite;
  process.stderr.write = originalStderrWrite;
  process.exitCode = undefined;
}

originalStdoutWrite(JSON.stringify({
  stdout: stdoutChunks.join(""),
  stderr: stderrChunks.join(""),
  brokenWriteResult,
  brokenFlag,
  brokenCalled,
  brokenExitCode
}) + "\\n");
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000
  });
  let parsed: {
    stdout?: string;
    stderr?: string;
    brokenWriteResult?: boolean;
    brokenFlag?: boolean;
    brokenCalled?: boolean;
    brokenExitCode?: number;
  } = {};
  try {
    parsed = JSON.parse(result.stdout.trim()) as typeof parsed;
  } catch {
    // Keep raw output in the failure message.
  }
  const stdoutLines = parsed.stdout?.trim().split(/\r?\n/).filter(Boolean) ?? [];
  let streamRecord: { schema_version?: string; type?: string } = {};
  try {
    streamRecord = JSON.parse(stdoutLines[0] ?? "{}") as typeof streamRecord;
  } catch {
    // Keep raw stream output in the failure message.
  }
  const ok = result.status === 0
    && stdoutLines.length === 1
    && streamRecord.schema_version === "swarm.headless.stream.v1"
    && streamRecord.type === "run_signal"
    && !parsed.stdout?.includes("polluting stdout")
    && parsed.stderr?.includes("polluting stdout")
    && parsed.brokenWriteResult === false
    && parsed.brokenFlag === true
    && parsed.brokenCalled === true
    && parsed.brokenExitCode === 0;
  return ok
    ? { name: "headless stdout guard preserves machine-readable output", status: "pass", message: "console noise is redirected to stderr and broken stdout pipes are handled without throwing" }
    : {
        name: "headless stdout guard preserves machine-readable output",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)} record=${JSON.stringify(streamRecord)}`
      };
}

export function checkBackgroundProcessLifecycleSurfaceBehavior(root: string): EvalCaseResult {
  const localTools = readFileSync(resolve(root, "src/tools/local-tools.ts"), "utf8");
  const backgroundModule = readFileSync(resolve(root, "src/tools/background-processes.ts"), "utf8");
  const codingLoop = readFileSync(resolve(root, "packages/runtime/src/coding-agent-loop.ts"), "utf8");
  const builtinTools = readFileSync(resolve(root, "src/extensions/builtin-tools.ts"), "utf8");
  const normalizedStart = normalizeToolAction({ action: "ProcessStart", command: "npm run dev", cwd: ".", description: "dev server" });
  const normalizedTail = normalizeToolAction({ action: "ProcessTail", processId: "proc_1", lines: 20 });
  const normalizedBashBackground = normalizeToolAction({ action: "Bash", command: "npm run dev", run_in_background: true });
  const hasProcessActions = [
    "process.start",
    "process.status",
    "process.list",
    "process.tail",
    "process.grep",
    "process.stop"
  ].every((name) => localTools.includes(`type: "${name}"`) || localTools.includes(`"${name}"`));
  const hasPersistentLogs = backgroundModule.includes("processes")
    && backgroundModule.includes(".log")
    && backgroundModule.includes(".json")
    && backgroundModule.includes("readBackgroundProcessTail")
    && backgroundModule.includes("grepBackgroundProcessLog")
    && backgroundModule.includes("stopBackgroundProcess");
  const hasModelSurface = ["ProcessStart", "ProcessTail", "ProcessGrep", "ProcessStop"].every((name) => codingLoop.includes(`"${name}"`) && builtinTools.includes(`name: "${name}"`));
  const ok = normalizedStart.type === "process.start"
    && normalizedTail.type === "process.tail"
    && normalizedBashBackground.type === "shell.exec"
    && normalizedBashBackground.runInBackground === true
    && hasProcessActions
    && hasPersistentLogs
    && hasModelSurface;
  return ok
    ? { name: "background process lifecycle tools are exposed", status: "pass", message: "process.start/status/list/tail/grep/stop normalize, persist logs, and appear in model-visible tool schemas" }
    : { name: "background process lifecycle tools are exposed", status: "fail", message: `start=${JSON.stringify(normalizedStart)} tail=${JSON.stringify(normalizedTail)} bash=${JSON.stringify(normalizedBashBackground)} processActions=${hasProcessActions} logs=${hasPersistentLogs} modelSurface=${hasModelSurface}` };
}

export function checkAgentDelegateInputValidationBehavior(): EvalCaseResult {
  const missingCapability = catchesMessage(
    () => normalizeToolAction({ action: "agent.delegate", task: "Inspect routing behavior" }),
    "agent.delegate requires capability"
  );
  const missingTask = catchesMessage(
    () => normalizeToolAction({ action: "agent.delegate", capability: "code.research" }),
    "agent.delegate requires task"
  );
  const valid = normalizeToolAction({
    action: "agent.delegate",
    capability: "code.research",
    task: "Inspect routing behavior"
  });
  const visibleAgent = normalizeToolAction({
    action: "Agent",
    prompt: "Inspect routing behavior"
  });
  const visibleTask = normalizeToolAction({
    action: "Task",
    prompt: "Inspect routing behavior",
    subagent_type: "reviewer"
  });
  const ok = missingCapability
    && missingTask
    && valid.type === "agent.delegate"
    && valid.capability === "code.research"
    && valid.task === "Inspect routing behavior"
    && visibleAgent.type === "agent.delegate"
    && visibleAgent.capability === "code.research"
    && visibleAgent.task === "Inspect routing behavior"
    && visibleTask.type === "agent.delegate"
    && visibleTask.capability === "reviewer"
    && visibleTask.preferred_agent_spec_id === "reviewer";
  return ok
    ? { name: "agent.delegate validates required inputs before execution", status: "pass", message: "compat agent.delegate stays strict while visible Agent/Task inputs normalize to delegation" }
    : { name: "agent.delegate validates required inputs before execution", status: "fail", message: `missingCapability=${missingCapability} missingTask=${missingTask} valid=${JSON.stringify(valid)} visibleAgent=${JSON.stringify(visibleAgent)} visibleTask=${JSON.stringify(visibleTask)}` };
}

export function checkCapabilityBrokerAgentSpecInvokeBehavior(root: string): EvalCaseResult {
  const script = `
import { CapabilityBroker } from "./dist/extensions/broker.js";

const capabilities = new Map([
  ["agent_spec.reviewer", {
    id: "agent_spec.reviewer",
    kind: "agent_spec",
    source: "builtin",
    trust: "builtin",
    providerId: "agent-specs",
    name: "reviewer",
    title: "Review Agent",
    description: "review",
    riskClass: "r0",
    permissionName: "AgentSpec(reviewer)",
    modelVisible: false,
    userVisible: true,
    status: "available"
  }]
]);
const delegated = [];
const broker = new CapabilityBroker({
  capabilityPlane: { getCapability: async (id) => capabilities.get(id) },
  settings: { permissions: { defaultMode: "yolo", allow: [], ask: [], deny: [] } },
  workspaceForSession: () => process.cwd(),
  emitApproval: () => undefined,
  emitToolResult: () => undefined,
  activateSkill: () => { throw new Error("not used"); },
  delegate: async (action, sessionId, taskId) => {
    delegated.push({ action, sessionId, taskId });
    return {
      action: "agent.delegate",
      status: "success",
      summary: action.task,
      data: { sessionId, taskId, preferred: action.preferred_agent_spec_id }
    };
  }
});
const orphan = await broker.invoke("agent_spec.reviewer", { task: "Review the diff." });
const invoked = await broker.invoke(
  "agent_spec.reviewer",
  { task: "Review the diff.", mode: "parallel", file_scope: ["src"] },
  "sess_parent",
  { taskId: "task_agent" }
);
console.log(JSON.stringify({
  orphan: orphan.errorCode,
  orphanStatus: orphan.status,
  invoked: invoked.status,
  preferred: delegated[0]?.action.preferred_agent_spec_id,
  mode: delegated[0]?.action.preferred_mode,
  scope: delegated[0]?.action.file_scope,
  sessionId: delegated[0]?.sessionId,
  taskId: delegated[0]?.taskId
}));
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    orphan?: string;
    orphanStatus?: string;
    invoked?: string;
    preferred?: string;
    mode?: string;
    scope?: string[];
    sessionId?: string;
    taskId?: string;
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.orphan === "AGENT_SPEC_SESSION_REQUIRED"
    && parsed.orphanStatus === "failed"
    && parsed.invoked === "success"
    && parsed.preferred === "reviewer"
    && parsed.mode === "parallel"
    && parsed.scope?.join(",") === "src"
    && parsed.sessionId === "sess_parent"
    && parsed.taskId === "task_agent";
  return ok
    ? { name: "capability broker invokes agent specs through delegate runtime", status: "pass", message: "agent_spec capabilities require a parent session and route successful invocations through delegate with spec/mode/scope" }
    : {
        name: "capability broker invokes agent specs through delegate runtime",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkCapabilityBrokerNamedSkillInvokeBehavior(root: string): EvalCaseResult {
  const script = `
import { CapabilityBroker } from "./dist/extensions/broker.js";

const capabilities = new Map([
  ["skill.release-notes", {
    id: "skill.release-notes",
    kind: "skill",
    source: "user",
    trust: "trusted",
    providerId: "skills",
    name: "release-notes",
    title: "Release Notes",
    description: "Generate release notes.",
    riskClass: "r0",
    permissionName: "Skill(release-notes)",
    modelVisible: true,
    userVisible: true,
    status: "available"
  }]
]);
const activated = [];
const broker = new CapabilityBroker({
  capabilityPlane: { getCapability: async (id) => capabilities.get(id) },
  settings: { permissions: { defaultMode: "yolo", allow: [], ask: [], deny: [] } },
  workspaceForSession: () => process.cwd(),
  emitApproval: () => undefined,
  emitToolResult: () => undefined,
  activateSkill: (name, sessionId, reason) => {
    activated.push({ name, sessionId, reason });
    return {
      name,
      displayName: "Release Notes",
      description: "Generate release notes.",
      path: "skills/release-notes/SKILL.md",
      directory: "skills/release-notes",
      allowedTools: ["Read"],
      resourcePaths: [],
      activatedAt: "2026-05-09T00:00:00.000Z",
      content: "Use changelog evidence.",
      scope: "user",
      trust: "trusted"
    };
  }
});
const result = await broker.invoke("skill.release-notes", { reason: "need changelog" }, "sess_skill", { taskId: "task_skill" });
console.log(JSON.stringify({
  status: result.status,
  summary: result.summary,
  skill: result.metadata?.skill,
  durable: result.metadata?.durable_context,
  activated
}));
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    status?: string;
    summary?: string;
    skill?: string;
    durable?: boolean;
    activated?: Array<{ name?: string; sessionId?: string; reason?: string }>;
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const activation = parsed.activated?.[0];
  const ok = result.status === 0
    && parsed.status === "success"
    && parsed.skill === "release-notes"
    && parsed.durable === true
    && activation?.name === "release-notes"
    && activation?.sessionId === "sess_skill"
    && activation?.reason === "need changelog";
  return ok
    ? { name: "capability broker invokes named skills directly", status: "pass", message: "skill.<name> capabilities activate durable skill context without requiring callers to use skill.activate arguments" }
    : {
        name: "capability broker invokes named skills directly",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkResultCardWarnsOnReviewFindingsBehavior(): EvalCaseResult {
  const card = buildResultCard({
    result: {
      session_id: "eval",
      status: "completed",
      content: "done",
      outcome: { changed_files: ["index.html"], tests_run: ["tests passed"], intermediate_artifacts: [], final_summary: "done" }
    },
    route: "work",
    snapshot: {
      session: {
        session_id: "eval",
        swarm_id: "swarm_eval",
        objective: "Generate app",
        status: "completed",
        created_at: "2026-05-10T00:00:00.000Z",
        updated_at: "2026-05-10T00:00:00.000Z"
      },
      attempts: [],
      workers: [],
      graph: { tasks: [], edges: [] },
      blackboard_counts: {},
      changed_files: ["index.html"],
      checks: ["tests passed"],
      review: {
        target_task_id: "coding_loop",
        reviewer: { agent_id: "reviewer", role: "reviewer" },
        verdict: "approve",
        score: 85,
        issues: [{ severity: "medium", message: "Drag ordering can regress." }],
        summary: "Minor issue: drag ordering can regress."
      },
      usage_summary: {},
      task_contracts: { summary: { total: 0, pending: 0, running: 0, blocked: 0, completed: 0, failed: 0, read_only: 0, scoped_write: 0, workspace_write: 0, scoped_targets: [] }, tasks: [] },
      work_contracts: { summary: { active_workers: 0, running_workers: 0, pending_workers: 0, resumable_workers: 0, active_handoffs: 0, read_only: 0, scoped_write: 0, workspace_write: 0, scoped_targets: [] }, active_workers: [], resumable_workers: [], active_handoffs: [] }
    }
  });
  const ok = card.review.status === "warning" && card.risks.some((risk) => risk.message.includes("Reviewer reported findings"));
  return ok
    ? { name: "result card warns when approved review still has findings", status: "pass", message: "approve with reduced confidence or issues is surfaced as warning, not a clean pass" }
    : { name: "result card warns when approved review still has findings", status: "fail", message: `review=${JSON.stringify(card.review)} risks=${JSON.stringify(card.risks)}` };
}

export function checkResultCardInfersVerifierCompletedCheckBehavior(): EvalCaseResult {
  const card = buildResultCard({
    result: {
      session_id: "eval",
      status: "completed",
      content: "done",
      outcome: {
        changed_files: ["index.html"],
        tests_run: ["Verifier Agent completed: Workspace file index.html is multi-line and contains required features."],
        intermediate_artifacts: [],
        final_summary: "done"
      }
    },
    route: "work"
  });
  const ok = card.checks[0]?.status === "passed";
  return ok
    ? { name: "result card treats completed verifier summaries as passed checks", status: "pass", message: "successful verifier-agent summaries no longer show as unknown checks" }
    : { name: "result card treats completed verifier summaries as passed checks", status: "fail", message: `checks=${JSON.stringify(card.checks)}` };
}
