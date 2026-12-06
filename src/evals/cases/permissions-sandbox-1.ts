import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { formatHeadlessProgress, formatRuntimeEventBrief } from "@swarm/runtime";
import { buildPermissionReport } from "@swarm/runtime";
import { normalizeGeneratedPlanForRuntime } from "@swarm/runtime";
import { runtimeEventToActionRow } from "@swarm/tui";
import { buildHeadlessRunArtifacts } from "@swarm/runtime";
import { decideCapabilitySandbox, decideToolActionSandbox } from "@swarm/tooling/tools";
import { sandboxedToolTaskInputs } from "@swarm/tooling/tools";
import { buildWorkRecordFromRuntimeEvent } from "@swarm/runtime";
import type { EvalCaseResult } from "../helpers.js";

export function checkPlanSandboxContractVisibilityBehavior(): EvalCaseResult {
  const objective = "Update one file and verify the result.";
  const plan = normalizeGeneratedPlanForRuntime(
    {
      objective,
      summary: "Read, write, and verify a local file.",
      intent: "modify_workspace",
      tasks: [
        {
          task_id: "task_read",
          title: "Read target file",
          description: "Read the current source file before editing.",
          objective: "Load the current file contents.",
          type: "tool_call",
          status: "pending",
          required_capabilities: ["Read"],
          inputs: { action: "Read", path: "src/app.ts" },
          expected_output: { format: "text" }
        },
        {
          task_id: "task_write",
          title: "Write target file",
          description: "Persist the updated file content.",
          objective: "Write the edited source file.",
          type: "tool_call",
          status: "pending",
          required_capabilities: ["Write"],
          inputs: { action: "Write", path: "src/out.ts", content: "export const value = 1;\n" },
          expected_output: { format: "text" }
        },
        {
          task_id: "task_verify",
          title: "Run verification",
          description: "Run a shell verification command.",
          objective: "Verify the workspace after the edit.",
          type: "tool_call",
          status: "pending",
          required_capabilities: ["Bash"],
          inputs: { action: "Bash", command: "npm test" },
          expected_output: { format: "text" }
        }
      ]
    },
    objective
  );
  const event = { type: "plan" as const, session_id: "plan_visibility_eval", plan };
  const row = runtimeEventToActionRow(event, 0);
  const artifacts = buildHeadlessRunArtifacts({
    objective,
    workspace: process.cwd(),
    mode: "full_swarm",
    startedAt: new Date(0).toISOString(),
    endedAt: new Date(1_000).toISOString(),
    durationMs: 1_000,
    capturedEvents: [{ at: new Date(0).toISOString(), event }],
    result: { session_id: "plan_visibility_eval", content: "Planned.", status: "completed" }
  });
  const planStep = artifacts.trajectory.steps.find((step) => step.message.startsWith("plan plan_visibility_eval:"));
  const planExtra = planStep?.extra as {
    tasks?: Array<{ task_id?: string; write_policy?: string; file_scope?: string[] }>;
  } | undefined;
  const readLine = row.details.find((line) => line.includes("task_read"));
  const writeLine = row.details.find((line) => line.includes("task_write"));
  const readTask = planExtra?.tasks?.find((task) => task.task_id === "task_read");
  const writeTask = planExtra?.tasks?.find((task) => task.task_id === "task_write");
  const ok = Boolean(readLine?.includes("action=Read"))
    && Boolean(readLine?.includes("policy=read_only"))
    && Boolean(writeLine?.includes("action=Write"))
    && Boolean(writeLine?.includes("policy=scoped_write"))
    && Boolean(writeLine?.includes("scope=src/out.ts"))
    && readTask?.write_policy === "read_only"
    && !readTask?.file_scope?.length
    && writeTask?.write_policy === "scoped_write"
    && writeTask?.file_scope?.join(",") === "src/out.ts";
  return ok
    ? { name: "plan events surface tool-task sandbox contracts", status: "pass", message: "TUI plan rows and headless trajectory steps expose normalized write policy and file scope for tool tasks" }
    : {
        name: "plan events surface tool-task sandbox contracts",
        status: "fail",
        message: `row=${JSON.stringify(row)} planStep=${JSON.stringify(planStep)}`
      };
}

export function checkTaskLifecycleSandboxMetadataBehavior(): EvalCaseResult {
  const event = {
    type: "task" as const,
    session_id: "task_visibility_eval",
    task_id: "task_write",
    title: "Write target file",
    status: "running",
    capability: "Write",
    write_policy: "scoped_write" as const,
    file_scope: ["src/out.ts"]
  };
  const work = buildWorkRecordFromRuntimeEvent(event, new Date(0).toISOString());
  const row = runtimeEventToActionRow(event, 0);
  const ok = work.kind === "task"
    && work.session_id === "task_visibility_eval"
    && work.capability === "Write"
    && work.write_policy === "scoped_write"
    && work.file_scope?.join(",") === "src/out.ts"
    && row.details.includes("capability=Write")
    && row.details.includes("policy=scoped_write")
    && row.details.includes("scope=src/out.ts");
  return ok
    ? { name: "task lifecycle events preserve sandbox metadata", status: "pass", message: "running task records expose capability, write policy, and file scope through the unified work protocol and TUI action log" }
    : {
        name: "task lifecycle events preserve sandbox metadata",
        status: "fail",
        message: `work=${JSON.stringify(work)} row=${JSON.stringify(row)}`
      };
}

export function checkApprovalPermissionFormattingBehavior(): EvalCaseResult {
  const event = {
    type: "approval" as const,
    status: "pending" as const,
    request: {
      id: "approval_eval",
      action: "shell.exec",
      summary: "Run shell command: npm test",
      detail: "Command: npm test",
      risk: "shell" as const,
      risk_class: "r2" as const,
      target: "npm test",
      why_now: "Swarm needs to run shell.exec to continue the current task.",
      predicted_impact: "Runs a local command.",
      rollback_plan: "No persistent workspace change is expected.",
      permission_decision: "ask" as const,
      permission_reason: "Approval required by ~/.swarm/settings.json permissions: Bash(npm*)",
      permission_mode: "ask",
      permission_name: "Bash",
      permission_rule: "Bash(npm*)"
    }
  };
  const brief = formatRuntimeEventBrief(event);
  const headless = formatHeadlessProgress(event);
  const ok = brief.includes("permission=Bash")
    && brief.includes("rule=Bash(npm*)")
    && brief.includes("reason=Approval required")
    && headless?.includes("permission=Bash")
    && headless.includes("rule=Bash(npm*)");
  return ok
    ? { name: "approval permission decisions format for TUI and headless output", status: "pass", message: "approval events include permission name, matched rule, and reason in compact/headless formatters" }
    : { name: "approval permission decisions format for TUI and headless output", status: "fail", message: `brief=${brief} headless=${headless ?? "-"}` };
}

export function checkPermissionReportBehavior(): EvalCaseResult {
  const workspace = resolve("eval-workspace");
  const additionalDirectory = resolve("shared-read-root");
  const report = buildPermissionReport({
    permissions: {
      defaultMode: "ask",
      allow: ["Read(**)"],
      ask: ["Bash(*)"],
      deny: ["Read(.env)"],
      additionalDirectories: [additionalDirectory]
    },
    sandboxMode: "read-only",
    workspace,
    recentApprovals: [
      {
        approval_id: "approval_pending",
        session_id: "sess_pending",
        action: "shell.exec",
        summary: "Run shell command: npm test",
        detail: "Command: npm test",
        risk: "shell",
        risk_class: "r2",
        target: "npm test",
        status: "pending",
        challenge: {
          id: "approval_pending",
          action: "shell.exec",
          summary: "Run shell command: npm test",
          detail: "Command: npm test",
          risk: "shell",
          risk_class: "r2",
          target: "npm test",
          why_now: "Swarm needs to run shell.exec to continue the current task.",
          predicted_impact: "Runs a local command.",
          rollback_plan: "No persistent workspace change is expected.",
          permission_decision: "ask",
          permission_reason: "Approval required by ~/.swarm/settings.json permissions: Bash(*)",
          permission_mode: "ask",
          permission_name: "Bash",
          permission_rule: "Bash(*)"
        },
        created_at: "2026-05-10T10:00:00.000Z",
        updated_at: "2026-05-10T10:01:00.000Z"
      },
      {
        approval_id: "approval_approved",
        session_id: "sess_approved",
        action: "file.write",
        summary: "Write file: src/app.ts",
        detail: "Path: src/app.ts",
        risk: "write",
        risk_class: "r1",
        target: "src/app.ts",
        status: "approved",
        challenge: {
          id: "approval_approved",
          action: "file.write",
          summary: "Write file: src/app.ts",
          detail: "Path: src/app.ts",
          risk: "write",
          risk_class: "r1",
          target: "src/app.ts",
          why_now: "Swarm needs to write a file to continue the current task.",
          predicted_impact: "Writes a workspace file.",
          rollback_plan: "Revert the file contents from git or a backup.",
          permission_decision: "ask",
          permission_reason: "Approval required in ask mode.",
          permission_mode: "ask",
          permission_name: "Write"
        },
        created_at: "2026-05-10T10:02:00.000Z",
        updated_at: "2026-05-10T10:03:00.000Z"
      }
    ]
  });
  const ok = report.brief.includes("Permissions: ask.")
    && report.brief.includes("Sandbox: read-only.")
    && report.brief.includes("Approvals pending=1 approved=1 denied=0.")
    && report.detail.includes("Mode defaults")
    && report.detail.includes("Rule precedence")
    && report.detail.includes("custom ask rules override mode defaults")
    && report.detail.includes("baseline ask catalog entries do not cancel full-auto or yolo")
    && report.detail.includes("Sandbox behavior")
    && report.detail.includes("read-only: workspace writes")
    && report.detail.includes("Allow rules")
    && report.detail.includes("Ask rules")
    && report.detail.includes("Deny rules")
    && report.detail.includes(`- additional: ${additionalDirectory}`)
    && report.detail.includes("summary: pending=1 approved=1 denied=0")
    && report.detail.includes("rule=Bash(*)")
    && report.detail.includes("shell.exec target=npm test");
  return ok
    ? { name: "permission report summarizes mode, sandbox, rules, and approvals", status: "pass", message: "structured permission report exposes the effective policy, read roots, and recent approval history" }
    : { name: "permission report summarizes mode, sandbox, rules, and approvals", status: "fail", message: `brief=${report.brief} detail=${report.detail}` };
}

export function checkShellTimeoutReturnsToolFailureBehavior(root: string): EvalCaseResult {
  const content = readFileSync(resolve(root, "src/tools/local-tools.ts"), "utf8");
  const execNoThrowLikeCc = content.includes("const result = await runShellCommand(action.command, { cwd, timeoutMs, maxOutputBytes });")
    && content.includes('status: succeeded ? "success" : "failed"')
    && content.includes("command timed out after ${timeoutMs}ms")
    && content.includes("timeoutMs,");
  const hasTimeoutAliases = content.includes("inputs.timeoutMs ?? inputs.timeout_ms ?? inputs.timeout")
    && content.includes('if (action === "exec")')
    && content.includes('if (action === "code.test")')
    && content.includes('if (action === "code.build")')
    && content.includes('if (action === "package.install")');
  const ok = execNoThrowLikeCc && hasTimeoutAliases;
  return ok
    ? { name: "shell exec timeout returns a recoverable tool failure", status: "pass", message: "shell/exec/test/build/install timeout aliases normalize and shell command failures resolve as ToolResult failures" }
    : { name: "shell exec timeout returns a recoverable tool failure", status: "fail", message: `execNoThrowLikeCc=${execNoThrowLikeCc} hasTimeoutAliases=${hasTimeoutAliases}` };
}

export function checkCapabilityBrokerSandboxBehavior(root: string): EvalCaseResult {
  const script = `
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CapabilityBroker } from "./dist/extensions/broker.js";
import { defaultSwarmSettings } from "@swarm/config";

const workspace = mkdtempSync(join(tmpdir(), "swarm-broker-sandbox-eval-"));
try {
  const settings = defaultSwarmSettings();
  settings.permissions.defaultMode = "yolo";
  const emitted = [];
  const broker = new CapabilityBroker({
    capabilityPlane: {
      getCapability: async (id) => id === "local_tool.file.write"
        ? {
            id: "local_tool.file.write",
            kind: "local_tool",
            source: "builtin",
            trust: "builtin",
            providerId: "builtin-tools",
            name: "Write",
            title: "Write File",
            description: "Write a file.",
            riskClass: "r1",
            permissionName: "Write(file.write)",
            modelVisible: true,
            userVisible: true,
            status: "available",
            readOnly: false,
            metadata: { action: "file.write" }
          }
        : undefined
    },
    settings,
    workspaceForSession: () => workspace,
    emitApproval: () => undefined,
    emitToolResult: (event) => emitted.push(event),
    activateSkill: () => { throw new Error("not used"); }
  });
  const result = await broker.invoke("local_tool.file.write", { path: "denied.txt", content: "blocked" }, undefined, {
    taskId: "task_sandbox",
    writePolicy: "read_only"
  });
  console.log(JSON.stringify({
    status: result.status,
    errorCode: result.errorCode,
    summary: result.summary,
    recoverySuggestion: result.recoverySuggestion,
    content: result.content,
    metadataSandbox: result.metadata?.sandbox,
    eventSandbox: emitted[0]?.sandbox,
    exists: existsSync(join(workspace, "denied.txt"))
  }));
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    status?: string;
    errorCode?: string;
    summary?: string;
    recoverySuggestion?: string;
    content?: string;
    metadataSandbox?: { policy?: string; decision?: string; action?: string; reason?: string };
    eventSandbox?: { policy?: string; decision?: string; action?: string; reason?: string };
    exists?: boolean;
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.status === "failed"
    && parsed.errorCode === "PERMISSION_DENIED"
    && parsed.summary?.includes("Sandbox blocked file.write")
    && parsed.recoverySuggestion?.includes("workspace-write sandbox")
    && parsed.content?.includes("Sandbox: read_only/deny tool_action")
    && parsed.metadataSandbox?.policy === "read_only"
    && parsed.metadataSandbox?.decision === "deny"
    && parsed.eventSandbox?.reason?.includes("Read-only sandbox denied tool action: file.write")
    && parsed.exists === false;
  return ok
    ? { name: "capability broker enforces sandbox policy for direct local tool invokes", status: "pass", message: "direct capability invokes deny read-only file writes before execution and preserve sandbox metadata for callers" }
    : {
        name: "capability broker enforces sandbox policy for direct local tool invokes",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkChildToolTaskSandboxBehavior(root: string): EvalCaseResult {
  const script = `
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { fork } from "node:child_process";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createEnvelope } from "./dist/protocol/envelope.js";

const workspace = mkdtempSync(join(tmpdir(), "swarm-child-tool-sandbox-eval-"));
const child = fork(resolve("dist/agents/child-entry.js"), [], {
  cwd: process.cwd(),
  execArgv: [],
  stdio: ["ignore", "ignore", "ignore", "ipc"],
  env: {
    ...process.env,
    SWARM_AGENT_SPEC: JSON.stringify({
      agent_id: "tool_eval",
      name: "Tool Eval",
      role: "tool",
      capabilities: ["tool.file.write"],
      status: "idle",
      load: { running_tasks: 0, max_tasks: 1 }
    }),
    SWARM_WORKSPACE: workspace,
    SWARM_DEBUG: "",
    SWARM_DEBUG_LEVEL: ""
  }
});

try {
  const payload = await new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => rejectPromise(new Error("timed out waiting for child tool result")), 10_000);
    child.on("error", rejectPromise);
    child.on("message", (message) => {
      const envelope = message;
      if (envelope && typeof envelope === "object" && envelope.type === "task.result" && envelope.task_id === "task_child_tool") {
        clearTimeout(timer);
        resolvePromise(envelope.payload);
      }
    });
    child.send(createEnvelope({
      swarm_id: "swarm_eval",
      session_id: "sess_eval",
      task_id: "task_child_tool",
      from: { agent_id: "orchestrator", role: "coordinator" },
      to: { agent_id: "tool_eval", role: "tool" },
      type: "task.assign",
      intent: "tool.file.write",
      payload: {
        task: {
          title: "Denied scoped write",
          required_capabilities: ["tool.file.write"]
        },
        inputs: {
          action: "Write",
          path: "denied.txt",
          content: "blocked",
          write_policy: "scoped_write",
          file_scope: ["allowed.txt"]
        },
        context: []
      }
    }));
  });
  console.log(JSON.stringify({
    status: payload.status,
    summary: payload.summary,
    toolStatus: payload.toolStatus,
    errorCode: payload.errorCode,
    toolRecoverySuggestion: payload.toolRecoverySuggestion,
    sandbox: payload.sandbox,
    content: payload.content,
    exists: existsSync(join(workspace, "denied.txt"))
  }));
} finally {
  child.kill();
  rmSync(workspace, { recursive: true, force: true });
}
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 15_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    status?: string;
    summary?: string;
    toolStatus?: string;
    errorCode?: string;
    toolRecoverySuggestion?: string;
    sandbox?: { policy?: string; decision?: string; reason?: string; targets?: string[]; file_scope?: string[] };
    content?: string;
    exists?: boolean;
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.status === "failed"
    && parsed.toolStatus === "failed"
    && parsed.errorCode === "PERMISSION_DENIED"
    && parsed.summary?.includes("outside delegated file scope")
    && parsed.toolRecoverySuggestion?.includes("Keep the write inside file_scope")
    && parsed.sandbox?.policy === "scoped_write"
    && parsed.sandbox?.decision === "deny"
    && parsed.sandbox?.reason?.includes("Scoped-write sandbox denied tool action: file.write")
    && parsed.content?.includes("Sandbox: scoped_write/deny tool_action")
    && parsed.exists === false;
  return ok
    ? { name: "child tool tasks enforce scoped sandbox policy before execution", status: "pass", message: "tool agents deny out-of-scope writes before filesystem mutation and preserve recovery plus sandbox metadata" }
    : {
        name: "child tool tasks enforce scoped sandbox policy before execution",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkOrchestratorToolTaskSandboxDefaultsBehavior(): EvalCaseResult {
  const write = sandboxedToolTaskInputs({ action: "Write", path: "src/out.ts", content: "x" }, "tool.file.write");
  const read = sandboxedToolTaskInputs({ action: "Read", path: "src/out.ts" }, "tool.file.read");
  const manual = sandboxedToolTaskInputs(
    { action: "Edit", path: "src/app.ts", old_string: "a", new_string: "b", file_scope: ["src/custom.ts"] },
    "tool.file.edit"
  );
  const artifact = sandboxedToolTaskInputs({ action: "write_file", path: "reports/final.md", content: "done" }, "tool.file.write");
  const shell = sandboxedToolTaskInputs({ action: "Bash", command: "npm test" }, "tool.shell.exec");
  const ok = write.write_policy === "scoped_write"
    && Array.isArray(write.file_scope)
    && write.file_scope.join(",") === "src/out.ts"
    && read.write_policy === "read_only"
    && read.file_scope === undefined
    && manual.write_policy === "scoped_write"
    && Array.isArray(manual.file_scope)
    && manual.file_scope.join(",") === "src/custom.ts"
    && artifact.write_policy === "scoped_write"
    && Array.isArray(artifact.file_scope)
    && artifact.file_scope.join(",") === "reports/final.md"
    && shell.write_policy === undefined
    && shell.file_scope === undefined;
  return ok
    ? { name: "shared tool-task sandbox helper derives defaults", status: "pass", message: "write/edit/final-artifact tool tasks auto-scope to touched files while read-only tasks default to read_only" }
    : {
        name: "shared tool-task sandbox helper derives defaults",
        status: "fail",
        message: `write=${JSON.stringify(write)} read=${JSON.stringify(read)} manual=${JSON.stringify(manual)} artifact=${JSON.stringify(artifact)} shell=${JSON.stringify(shell)}`
      };
}

export function checkPlannerToolTaskSandboxDefaultsBehavior(): EvalCaseResult {
  const plan = normalizeGeneratedPlanForRuntime(
    {
      objective: "Update one file and verify the result.",
      summary: "Read, edit, and verify a local file.",
      intent: "modify_workspace",
      tasks: [
        {
          task_id: "task_read",
          title: "Read target file",
          description: "Read the current source file before editing.",
          objective: "Load the current file contents.",
          type: "tool_call",
          status: "pending",
          required_capabilities: ["Read"],
          inputs: { action: "Read", path: "src/app.ts" },
          expected_output: { format: "text" }
        },
        {
          task_id: "task_write",
          title: "Write target file",
          description: "Persist the updated file content.",
          objective: "Write the edited source file.",
          type: "tool_call",
          status: "pending",
          required_capabilities: ["Write"],
          inputs: { action: "Write", path: "src/out.ts", content: "export const value = 1;\n" },
          expected_output: { format: "text" }
        },
        {
          task_id: "task_edit",
          title: "Edit with explicit scope",
          description: "Apply a focused edit with an existing scoped sandbox.",
          objective: "Preserve planner-specified file scope.",
          type: "tool_call",
          status: "pending",
          required_capabilities: ["Edit"],
          inputs: { action: "Edit", path: "src/app.ts", old_string: "a", new_string: "b", file_scope: ["src/custom.ts"] },
          expected_output: { format: "text" }
        },
        {
          task_id: "task_shell",
          title: "Run verification",
          description: "Run a shell verification command.",
          objective: "Verify the workspace after the edit.",
          type: "tool_call",
          status: "pending",
          required_capabilities: ["Bash"],
          inputs: { action: "Bash", command: "npm test" },
          expected_output: { format: "text" }
        }
      ]
    },
    "Update one file and verify the result."
  );
  const read = plan.tasks.find((task) => task.task_id === "task_read")?.inputs ?? {};
  const write = plan.tasks.find((task) => task.task_id === "task_write")?.inputs ?? {};
  const edit = plan.tasks.find((task) => task.task_id === "task_edit")?.inputs ?? {};
  const shell = plan.tasks.find((task) => task.task_id === "task_shell")?.inputs ?? {};
  const ok = write.write_policy === "scoped_write"
    && Array.isArray(write.file_scope)
    && write.file_scope.join(",") === "src/out.ts"
    && read.write_policy === "read_only"
    && read.file_scope === undefined
    && edit.write_policy === "scoped_write"
    && Array.isArray(edit.file_scope)
    && edit.file_scope.join(",") === "src/custom.ts"
    && shell.write_policy === undefined
    && shell.file_scope === undefined;
  return ok
    ? { name: "planner normalization emits shared tool-task sandbox defaults", status: "pass", message: "normalized tool plans include read_only and scoped_write defaults before orchestration" }
    : {
        name: "planner normalization emits shared tool-task sandbox defaults",
        status: "fail",
        message: `read=${JSON.stringify(read)} write=${JSON.stringify(write)} edit=${JSON.stringify(edit)} shell=${JSON.stringify(shell)}`
      };
}

export function checkSandboxDecisionObjectBehavior(): EvalCaseResult {
  const workspace = resolve("eval-workspace");
  const read = decideToolActionSandbox(
    { type: "file.read", path: "src/index.ts" },
    { writePolicy: "read_only", workspace }
  );
  const deniedReadOnly = decideToolActionSandbox(
    { type: "file.write", path: "src/out.txt", content: "x" },
    { writePolicy: "read_only", workspace }
  );
  const scopedAllowed = decideToolActionSandbox(
    { type: "file.write", path: "src/out.txt", content: "x" },
    { writePolicy: "scoped_write", workspace, fileScope: ["src/**"] }
  );
  const scopedDenied = decideToolActionSandbox(
    { type: "file.write", path: "private/out.txt", content: "x" },
    { writePolicy: "scoped_write", workspace, fileScope: ["src/**"] }
  );
  const capabilityAllowed = decideCapabilitySandbox({
    id: "mcp_tool.read",
    kind: "mcp_tool",
    source: "mcp",
    trust: "trusted",
    providerId: "eval",
    name: "mcp_tool.read",
    description: "read-only eval tool",
    riskClass: "r0",
    permissionName: "Read",
    modelVisible: true,
    userVisible: true,
    readOnly: true
  }, "read_only");
  const capabilityDenied = decideCapabilitySandbox({
    id: "mcp_tool.write",
    kind: "mcp_tool",
    source: "mcp",
    trust: "trusted",
    providerId: "eval",
    name: "mcp_tool.write",
    description: "write eval tool",
    riskClass: "r2",
    permissionName: "Write",
    modelVisible: true,
    userVisible: true,
    readOnly: false
  }, "scoped_write");
  const ok = read.decision === "allow"
    && deniedReadOnly.decision === "deny"
    && deniedReadOnly.policy === "read_only"
    && deniedReadOnly.reason.includes("Read-only sandbox denied tool action: file.write")
    && scopedAllowed.decision === "allow"
    && scopedAllowed.targets?.includes("src/out.txt")
    && scopedAllowed.file_scope?.includes("src/**")
    && scopedDenied.decision === "deny"
    && scopedDenied.targets?.includes("private/out.txt")
    && scopedDenied.reason.includes("outside file_scope")
    && capabilityAllowed.decision === "allow"
    && capabilityDenied.decision === "deny"
    && capabilityDenied.reason.includes("Scoped-write sandbox denied capability");
  return ok
    ? { name: "sandbox policy uses structured decision objects", status: "pass", message: "read-only, scoped-write, file-scope, and capability sandbox checks return auditable allow/deny decisions" }
    : { name: "sandbox policy uses structured decision objects", status: "fail", message: `read=${JSON.stringify(read)} deniedReadOnly=${JSON.stringify(deniedReadOnly)} scopedAllowed=${JSON.stringify(scopedAllowed)} scopedDenied=${JSON.stringify(scopedDenied)} capabilityAllowed=${JSON.stringify(capabilityAllowed)} capabilityDenied=${JSON.stringify(capabilityDenied)}` };
}

export function checkReadOnlySandboxVerificationCommandBehavior(): EvalCaseResult {
  const workspace = resolve("eval-workspace");
  const test = decideToolActionSandbox(
    { type: "code.test", command: "npm test" },
    { writePolicy: "read_only", workspace }
  );
  const lint = decideToolActionSandbox(
    { type: "code.lint", root: "." },
    { writePolicy: "read_only", workspace }
  );
  const write = decideToolActionSandbox(
    { type: "file.write", path: "src/out.txt", content: "x" },
    { writePolicy: "read_only", workspace }
  );
  const ok = test.decision === "allow"
    && test.reason.includes("Read-only sandbox permits tool action: code.test")
    && lint.decision === "allow"
    && lint.reason.includes("Read-only sandbox permits tool action: code.lint")
    && write.decision === "deny";
  return ok
    ? { name: "read-only sandbox permits verification commands", status: "pass", message: "verifier/reviewer read-only workers can run code.test and code.lint while file writes stay blocked" }
    : { name: "read-only sandbox permits verification commands", status: "fail", message: `test=${JSON.stringify(test)} lint=${JSON.stringify(lint)} write=${JSON.stringify(write)}` };
}

export function checkSandboxDenialMetadataSurfaceBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CodingAgentLoop } from "@swarm/runtime";
import { RuntimeEvents } from "@swarm/runtime";
import { formatHeadlessProgress, formatRuntimeEventBrief } from "./dist/runtime/event-formatters.js";
import { buildWorkRecordFromRuntimeEvent } from "./dist/runtime/work-protocol.js";
import { defaultSwarmSettings } from "@swarm/config";

const workspace = mkdtempSync(join(tmpdir(), "swarm-sandbox-metadata-eval-"));
try {
  const settings = defaultSwarmSettings();
  settings.permissions.defaultMode = "yolo";
  const events = new RuntimeEvents();
  const toolResults = [];
  events.onEvent((event) => {
    if (event.type === "tool_result") toolResults.push(event);
  });
  const provider = {
    workerModel: "eval-model",
    async generateText() {
      return JSON.stringify({
        status: "continue",
        summary: "try denied write",
        message: "writing",
        files_touched: [],
        next_actions: [],
        tool_calls: [
          { id: "denied", action: "Write", inputs: { path: "private/out.txt", content: "no" } }
        ]
      });
    }
  };
  const loop = new CodingAgentLoop({
    workspace,
    settings,
    provider,
    events,
    writePolicy: "scoped_write",
    fileScope: ["src/**"],
    maxTurns: 1,
    maxToolCalls: 1,
    emitFinal: false,
    emitProgress: false
  });
  const result = await loop.run("Write outside scope.");
  const denied = toolResults[0];
  const brief = denied ? formatRuntimeEventBrief(denied) : "";
  const headless = denied ? formatHeadlessProgress(denied) : "";
  const work = denied ? buildWorkRecordFromRuntimeEvent(denied, new Date(0).toISOString()) : undefined;
  console.log(JSON.stringify({
    status: result.status,
    summary: denied?.summary,
    recovery: denied?.recoverySuggestion,
    eventSandbox: denied?.sandbox,
    brief,
    headless,
    work
  }));
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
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
    recovery?: string;
    eventSandbox?: {
      decision?: string;
      policy?: string;
      subject?: string;
      reason?: string;
      action?: string;
      targets?: string[];
      file_scope?: string[];
    };
    brief?: string;
    headless?: string;
    work?: {
      kind?: string;
      phase?: string;
      status?: string;
      write_policy?: string;
      file_scope?: string[];
      sandbox?: {
        status?: string;
        policy?: string;
        subject?: string;
        reason?: string;
        targets?: string[];
        file_scope?: string[];
      };
    };
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in the failure message.
  }
  const ok = result.status === 0
    && parsed.status === "failed"
    && parsed.eventSandbox?.decision === "deny"
    && parsed.eventSandbox.policy === "scoped_write"
    && parsed.eventSandbox.subject === "tool_action"
    && parsed.eventSandbox.action === "file.write"
    && parsed.eventSandbox.targets?.includes("private/out.txt")
    && parsed.eventSandbox.file_scope?.includes("src/**")
    && parsed.summary?.includes("Sandbox blocked file.write: outside delegated file scope")
    && parsed.recovery?.includes("Keep the write inside file_scope")
    && parsed.brief?.includes("sandbox=scoped_write/deny(file-scope-block)")
    && parsed.brief.includes("reason=Scoped-write sandbox denied tool action")
    && parsed.headless?.includes("sandbox=scoped_write/deny(file-scope-block)")
    && parsed.headless.includes("reason=Scoped-write sandbox denied tool action")
    && parsed.work?.kind === "task"
    && parsed.work.phase === "failed"
    && parsed.work.write_policy === "scoped_write"
    && parsed.work.file_scope?.includes("src/**")
    && parsed.work.sandbox?.status === "denied"
    && parsed.work.sandbox.policy === "scoped_write"
    && parsed.work.sandbox.subject === "tool_action"
    && parsed.work.sandbox.targets?.includes("private/out.txt")
    && parsed.work.sandbox.file_scope?.includes("src/**");
  return ok
    ? { name: "sandbox denials surface structured metadata", status: "pass", message: "tool_result, formatters, and work protocol expose sandbox policy, reason, targets, and file scope for denied actions" }
    : {
        name: "sandbox denials surface structured metadata",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}
