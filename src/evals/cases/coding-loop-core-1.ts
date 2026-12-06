import { spawnSync } from "node:child_process";
import { formatHeadlessProgress, formatRuntimeEventBrief } from "@swarm/runtime";
import type { EvalCaseResult } from "../helpers.js";

export function checkCodingLoopActivityFormattingBehavior(): EvalCaseResult {
  const event = {
    type: "loop_activity" as const,
    session_id: "loop_eval",
    phase: "running_tool" as const,
    message: "Running shell.exec npm test",
    turn: 2,
    tool: "shell.exec",
    task_id: "tool_eval"
  };
  const failed = {
    type: "loop_activity" as const,
    session_id: "loop_eval",
    phase: "failed" as const,
    message: "Failed: Budget exhausted before completion.",
    task_id: "final"
  };
  const brief = formatRuntimeEventBrief(event);
  const headless = formatHeadlessProgress(event);
  const failedBrief = formatRuntimeEventBrief(failed);
  const failedHeadless = formatHeadlessProgress(failed);
  const finalFailed = {
    type: "final" as const,
    session_id: "loop_eval",
    content: "Tool failed.",
    status: "failed" as const,
    outcome: {
      changed_files: ["src/index.ts"],
      intermediate_artifacts: [],
      tests_run: [],
      final_summary: "Failed tool: npm test exited 1"
    }
  };
  const finalBrief = formatRuntimeEventBrief(finalFailed);
  const finalHeadless = formatHeadlessProgress(finalFailed);
  const ok = brief === "activity: Running shell.exec npm test"
    && headless === "activity: Running shell.exec npm test"
    && failedBrief === "activity: Failed: Budget exhausted before completion."
    && failedHeadless === "activity: Failed: Budget exhausted before completion."
    && finalBrief === "final: failed, 1 changed, 0 checks"
    && finalHeadless === "final: failed, 1 changed, 0 checks";
  return ok
    ? { name: "coding loop activity events format for TUI and headless output", status: "pass", message: "loop_activity and final events produce stable current-action and failed-final lines" }
    : { name: "coding loop activity events format for TUI and headless output", status: "fail", message: `brief=${brief} headless=${headless ?? "-"} failed=${failedBrief}/${failedHeadless ?? "-"} final=${finalBrief}/${finalHeadless ?? "-"}` };
}

export function checkCodingLoopInvalidToolActionFailClosedBehavior(root: string): EvalCaseResult {
  const script = `
import { CodingAgentLoop } from "@swarm/runtime";
import { RuntimeEvents } from "@swarm/runtime";
import { defaultSwarmSettings } from "@swarm/config";

const settings = defaultSwarmSettings();
settings.permissions.defaultMode = "yolo";
const events = new RuntimeEvents();
const toolResults = [];
events.onEvent((event) => {
  if (event.type === "tool_result") toolResults.push(event);
});
let modelCalls = 0;
const provider = {
  workerModel: "eval-model",
  async generateText() {
    modelCalls += 1;
    return JSON.stringify({
      status: "continue",
      summary: "malformed tool call",
      message: "I need a tool, but the action is malformed.",
      files_touched: [],
      next_actions: [],
      tool_calls: [
        { id: "bad_tool", action: "", inputs: { path: "README.md" } }
      ]
    });
  }
};
const loop = new CodingAgentLoop({
  workspace: process.cwd(),
  settings,
  provider,
  events,
  maxTurns: 1,
  maxToolCalls: 1,
  emitFinal: false,
  emitProgress: false
});
const result = await loop.run("Trigger a malformed tool call.");
console.log(JSON.stringify({
  status: result.status,
  content: result.content,
  modelCalls,
  toolResults: toolResults.length
}));
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: { status?: string; content?: string; modelCalls?: number; toolResults?: number } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in the failure message below.
  }
  const ok = result.status === 0
    && parsed.status === "failed"
    && parsed.modelCalls === 2
    && parsed.toolResults === 0
    && typeof parsed.content === "string"
    && parsed.content.includes("Swarm could not repair the model tool call JSON")
    && parsed.content.includes("empty or missing action");
  return ok
    ? { name: "coding loop fails closed on empty repaired tool action", status: "pass", message: "empty tool actions are repaired once, then converted into a failed model result without executing local tools" }
    : {
        name: "coding loop fails closed on empty repaired tool action",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkCodingLoopRepairsContinueWithoutToolsBehavior(root: string): EvalCaseResult {
  const script = `
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodingAgentLoop } from "@swarm/runtime";
import { RuntimeEvents } from "@swarm/runtime";
import { defaultSwarmSettings } from "@swarm/config";

const workspace = mkdtempSync(join(tmpdir(), "swarm-continue-no-tools-eval-"));
const settings = defaultSwarmSettings();
settings.permissions.defaultMode = "yolo";
const events = new RuntimeEvents();
const toolResults = [];
events.onEvent((event) => {
  if (event.type === "tool_result") toolResults.push(event);
});
let normalCalls = 0;
let repairCalls = 0;
const provider = {
  workerModel: "eval-model",
  async generateText(request) {
    if (request.usage?.purpose === "coding_loop_json_repair") {
      repairCalls += 1;
      return JSON.stringify({
        status: "continue",
        summary: "repair writes file",
        message: "Use a concrete tool call instead of a bare continuation.",
        files_touched: [],
        next_actions: [],
        tool_calls: [
          { id: "write_readme", action: "file.write", inputs: { path: "README.md", content: "ok\\n" } }
        ]
      });
    }
    normalCalls += 1;
    if (normalCalls === 1) {
      return JSON.stringify({
        status: "continue",
        summary: "need to write",
        message: "I still need to create README.md.",
        files_touched: [],
        next_actions: ["create README.md"],
        tool_calls: []
      });
    }
    return JSON.stringify({
      status: "completed",
      summary: "README created",
      message: "README.md was created and verified by file.write.",
      files_touched: [],
      next_actions: [],
      tool_calls: []
    });
  }
};
const loop = new CodingAgentLoop({
  workspace,
  settings,
  provider,
  events,
  maxTurns: 3,
  maxToolCalls: 3,
  expectedSideEffects: "modify_workspace",
  emitFinal: false,
  emitProgress: false
});
try {
  const result = await loop.run("Create README.md");
  console.log(JSON.stringify({
    status: result.status,
    normalCalls,
    repairCalls,
    toolResults: toolResults.length,
    fileExists: existsSync(join(workspace, "README.md"))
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
  let parsed: { status?: string; normalCalls?: number; repairCalls?: number; toolResults?: number; fileExists?: boolean } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in the failure message below.
  }
  const ok = result.status === 0
    && parsed.status === "completed"
    && parsed.normalCalls === 2
    && parsed.repairCalls === 1
    && parsed.toolResults === 1
    && parsed.fileExists === true;
  return ok
    ? { name: "coding loop repairs bare continue responses before stopping", status: "pass", message: "status=continue without tool_calls is repaired into executable work instead of becoming a false completed run" }
    : {
        name: "coding loop repairs bare continue responses before stopping",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkCodingLoopRepairsInvalidToolInputsBehavior(root: string): EvalCaseResult {
  const script = `
import { CodingAgentLoop } from "@swarm/runtime";
import { RuntimeEvents } from "@swarm/runtime";
import { defaultSwarmSettings } from "@swarm/config";

const settings = defaultSwarmSettings();
settings.permissions.defaultMode = "yolo";
const events = new RuntimeEvents();
const toolResults = [];
events.onEvent((event) => {
  if (event.type === "tool_result") toolResults.push(event);
});
let modelCalls = 0;
const prompts = [];
const provider = {
  workerModel: "eval-model",
  async generateText(request) {
    modelCalls += 1;
    prompts.push(typeof request.user === "string" ? request.user : JSON.stringify(request.user ?? ""));
    if (modelCalls === 1) {
      return JSON.stringify({
        status: "continue",
        summary: "run missing command",
        message: "I will run a command.",
        files_touched: [],
        next_actions: [],
        tool_calls: [
          { id: "bad_bash", action: "Bash", inputs: { description: "missing command" } }
        ]
      });
    }
    if (modelCalls === 2) {
      return JSON.stringify({
        status: "continue",
        summary: "run repaired command",
        message: "I will run the repaired command.",
        files_touched: [],
        next_actions: [],
        tool_calls: [
          { id: "good_bash", action: "Bash", inputs: { command: "node -e \\"console.log('ok')\\"", description: "print ok" } }
        ]
      });
    }
    return JSON.stringify({
      status: "completed",
      summary: "done",
      message: "done",
      files_touched: [],
      next_actions: [],
      tool_calls: []
    });
  }
};
const loop = new CodingAgentLoop({
  workspace: process.cwd(),
  settings,
  provider,
  events,
  maxTurns: 2,
  maxToolCalls: 1,
  emitFinal: false,
  emitProgress: false
});
const result = await loop.run("Run a command after repairing invalid tool input.");
console.log(JSON.stringify({
  status: result.status,
  modelCalls,
  toolResults: toolResults.map((event) => ({ id: event.task_id, action: event.action, status: event.status, summary: event.summary })),
  repairPrompt: prompts[1] ?? ""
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
    modelCalls?: number;
    toolResults?: Array<{ id?: string; action?: string; status?: string; summary?: string }>;
    repairPrompt?: string;
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.status === "completed"
    && parsed.modelCalls === 3
    && parsed.toolResults?.length === 1
    && parsed.toolResults[0]?.id === "good_bash"
    && parsed.toolResults[0]?.action === "shell.exec"
    && parsed.toolResults[0]?.status === "success"
    && parsed.repairPrompt?.includes("missing required input: command");
  return ok
    ? { name: "coding loop repairs invalid local tool inputs before execution", status: "pass", message: "missing required local tool inputs trigger JSON repair and only repaired calls execute" }
    : {
        name: "coding loop repairs invalid local tool inputs before execution",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkCodingLoopAcceptsFlatToolCallInputsBehavior(root: string): EvalCaseResult {
  const script = `
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CodingAgentLoop } from "@swarm/runtime";
import { RuntimeEvents } from "@swarm/runtime";
import { defaultSwarmSettings } from "@swarm/config";

const workspace = mkdtempSync(join(tmpdir(), "swarm-flat-tool-call-eval-"));
try {
  writeFileSync(join(workspace, "README.md"), "hello flat inputs", "utf8");
  const settings = defaultSwarmSettings();
  settings.permissions.defaultMode = "yolo";
  const events = new RuntimeEvents();
  const toolResults = [];
  events.onEvent((event) => {
    if (event.type === "tool_result") toolResults.push(event);
  });
  let modelCalls = 0;
  const provider = {
    workerModel: "eval-model",
    async generateText() {
      modelCalls += 1;
      if (modelCalls === 1) {
        return JSON.stringify({
          status: "continue",
          summary: "read readme",
          message: "I will read README.",
          files_touched: [],
          next_actions: [],
          tool_calls: [
            { id: "read_flat", action: "file.read", path: "README.md", reason: "flat input shape" },
            { id: "read_parameters", action: "read_file", parameters: { path: "README.md" }, reason: "OpenAI-style parameters shape" }
          ]
        });
      }
      return JSON.stringify({
        status: "completed",
        summary: "done",
        message: "done",
        files_touched: [],
        next_actions: [],
        tool_calls: []
      });
    }
  };
  const loop = new CodingAgentLoop({
    workspace,
    settings,
    provider,
    events,
    maxTurns: 2,
    maxToolCalls: 2,
    emitFinal: false,
    emitProgress: false
  });
  const result = await loop.run("Read README with flat tool call inputs.");
  console.log(JSON.stringify({
    status: result.status,
    modelCalls,
    ids: toolResults.map((event) => event.task_id).sort(),
    actions: toolResults.map((event) => event.action).sort(),
    summaries: toolResults.map((event) => event.summary),
    failed: toolResults.some((event) => event.status === "failed")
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
  let parsed: { status?: string; modelCalls?: number; ids?: string[]; actions?: string[]; summaries?: string[]; failed?: boolean } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.status === "completed"
    && parsed.modelCalls === 2
    && parsed.ids?.join(",") === "read_flat,read_parameters"
    && parsed.actions?.join(",") === "file.read,file.read"
    && parsed.summaries?.every((summary) => summary.includes("README.md")) === true
    && parsed.failed === false;
  return ok
    ? { name: "coding loop accepts flat and parameters tool call inputs", status: "pass", message: "model tool calls shaped as {action,path} or {action,parameters} are normalized into tool inputs instead of losing path" }
    : {
        name: "coding loop accepts flat and parameters tool call inputs",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkCodingLoopIgnoresClaimedFilesTouchedBehavior(root: string): EvalCaseResult {
  const script = `
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CodingAgentLoop } from "@swarm/runtime";
import { RuntimeEvents } from "@swarm/runtime";
import { defaultSwarmSettings } from "@swarm/config";

const workspace = mkdtempSync(join(tmpdir(), "swarm-files-touched-eval-"));
try {
  const settings = defaultSwarmSettings();
  settings.permissions.defaultMode = "yolo";
  const events = new RuntimeEvents();
  const provider = {
    workerModel: "eval-model",
    async generateText() {
      return JSON.stringify({
        status: "completed",
        summary: "claimed write",
        message: "I claim README.md was created.",
        files_touched: ["README.md"],
        next_actions: [],
        tool_calls: []
      });
    }
  };
  const loop = new CodingAgentLoop({
    workspace,
    settings,
    provider,
    events,
    maxTurns: 1,
    maxToolCalls: 0,
    emitFinal: false,
    emitProgress: false
  });
  const result = await loop.run("Claim a README without writing it.");
  console.log(JSON.stringify({
    status: result.status,
    changedFiles: result.outcome?.changed_files ?? [],
    readmeExists: existsSync(join(workspace, "README.md"))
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
  let parsed: { status?: string; changedFiles?: string[]; readmeExists?: boolean } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.status === "failed"
    && Array.isArray(parsed.changedFiles)
    && parsed.changedFiles.length === 0
    && parsed.readmeExists === false;
  return ok
    ? { name: "coding loop fails model-claimed changed files without tool evidence", status: "pass", message: "false completion claims fail closed when changed_files has no write/edit evidence" }
    : {
        name: "coding loop fails model-claimed changed files without tool evidence",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkCodingLoopAllowsReadOnlyClaimedFilesTouchedBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CodingAgentLoop } from "@swarm/runtime";
import { RuntimeEvents } from "@swarm/runtime";
import { defaultSwarmSettings } from "@swarm/config";

const workspace = mkdtempSync(join(tmpdir(), "swarm-readonly-files-touched-eval-"));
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
        status: "completed",
        summary: "verified file",
        message: "I inspected index.html.",
        files_touched: ["index.html"],
        next_actions: [],
        tool_calls: []
      });
    }
  };
  const loop = new CodingAgentLoop({
    workspace,
    settings,
    provider,
    events,
    writePolicy: "read_only",
    maxTurns: 1,
    maxToolCalls: 0,
    emitFinal: false,
    emitProgress: false
  });
  const result = await loop.run("Verify index.html without modifying it.");
  console.log(JSON.stringify({
    status: result.status,
    changedFiles: result.outcome?.changed_files ?? [],
    gap: toolResults.some((event) => event.errorCode === "UNVERIFIED_WORKSPACE_CHANGE")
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
  let parsed: { status?: string; changedFiles?: string[]; gap?: boolean } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.status === "completed"
    && Array.isArray(parsed.changedFiles)
    && parsed.changedFiles.length === 0
    && parsed.gap === false;
  return ok
    ? { name: "coding loop permits read-only files_touched without write evidence", status: "pass", message: "read-only verifier/reviewer loops may report inspected files without being forced to write them" }
    : {
        name: "coding loop permits read-only files_touched without write evidence",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkCodingLoopRetriesUnverifiedWorkspaceCompletionBehavior(root: string): EvalCaseResult {
  const script = `
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CodingAgentLoop } from "@swarm/runtime";
import { RuntimeEvents } from "@swarm/runtime";
import { defaultSwarmSettings } from "@swarm/config";

const workspace = mkdtempSync(join(tmpdir(), "swarm-unverified-completion-eval-"));
try {
  const settings = defaultSwarmSettings();
  settings.permissions.defaultMode = "yolo";
  const events = new RuntimeEvents();
  const toolResults = [];
  events.onEvent((event) => {
    if (event.type === "tool_result") toolResults.push(event);
  });
  let modelCalls = 0;
  const provider = {
    workerModel: "eval-model",
    async generateText() {
      modelCalls += 1;
      if (modelCalls === 1) {
        return JSON.stringify({
          status: "completed",
          summary: "README written",
          message: "README.md has been created.",
          files_touched: ["README.md"],
          next_actions: [],
          tool_calls: []
        });
      }
      if (modelCalls === 2) {
        return JSON.stringify({
          status: "continue",
          summary: "write readme for real",
          message: "I need to actually write the README.",
          files_touched: [],
          next_actions: [],
          tool_calls: [
            { id: "write_readme", action: "file.write", inputs: { path: "README.md", content: "# MiniDB\\n\\nGenerated README." } }
          ]
        });
      }
      return JSON.stringify({
        status: "completed",
        summary: "done",
        message: "README.md is now written.",
        files_touched: [],
        next_actions: [],
        tool_calls: []
      });
    }
  };
  const loop = new CodingAgentLoop({
    workspace,
    settings,
    provider,
    events,
    expectedSideEffects: "modify_workspace",
    maxTurns: 3,
    maxToolCalls: 2,
    emitFinal: false,
    emitProgress: false
  });
  const result = await loop.run("Create README.md.");
  const readmePath = join(workspace, "README.md");
  console.log(JSON.stringify({
    status: result.status,
    changedFiles: result.outcome?.changed_files ?? [],
    modelCalls,
    exists: existsSync(readmePath),
    content: existsSync(readmePath) ? readFileSync(readmePath, "utf8") : "",
    gap: toolResults.some((event) => event.errorCode === "UNVERIFIED_WORKSPACE_CHANGE"),
    write: toolResults.some((event) => event.action === "file.write" && event.status === "success")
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
  let parsed: { status?: string; changedFiles?: string[]; modelCalls?: number; exists?: boolean; content?: string; gap?: boolean; write?: boolean } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.status === "completed"
    && parsed.modelCalls === 3
    && parsed.exists === true
    && parsed.content?.includes("# MiniDB")
    && parsed.changedFiles?.includes("README.md")
    && parsed.gap === true
    && parsed.write === true;
  return ok
    ? { name: "coding loop retries unverified workspace completion claims", status: "pass", message: "modify-workspace runs feed false completion claims back into the loop until a real write result exists" }
    : {
        name: "coding loop retries unverified workspace completion claims",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}
