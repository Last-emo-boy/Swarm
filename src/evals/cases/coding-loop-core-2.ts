import { spawnSync } from "node:child_process";
import type { EvalCaseResult } from "../helpers.js";

export function checkCodingLoopRetriesTransactionConflictBehavior(root: string): EvalCaseResult {
  const conflictingHtml = `<!doctype html>
<html>
<head>
  <style>
    body::before,
    body::after {
      content: "";
      position: fixed;
      width: 24rem;
      height: 24rem;
      background: radial-gradient(circle, rgba(64, 160, 255, 0.35), transparent 65%);
      animation: drift 12s ease-in-out infinite alternate;
    }

    body::after {
      right: 5%;
      bottom: 8%;
    }

    body::after {
      content: "";
      position: fixed;
      inset: 0;
      background: repeating-linear-gradient(0deg, rgba(255,255,255,.08), rgba(255,255,255,.08) 1px, transparent 1px, transparent 3px);
      opacity: .08;
      pointer-events: none;
    }
  </style>
</head>
<body><main>Weather</main></body>
</html>`;
  const fixedHtml = `<!doctype html>
<html>
<head>
  <style>
    body::before,
    body::after {
      content: "";
      position: fixed;
      width: 24rem;
      height: 24rem;
      background: radial-gradient(circle, rgba(64, 160, 255, 0.35), transparent 65%);
      animation: drift 12s ease-in-out infinite alternate;
    }

    body::after {
      right: 5%;
      bottom: 8%;
    }

    .noise {
      position: fixed;
      inset: 0;
      background: repeating-linear-gradient(0deg, rgba(255,255,255,.08), rgba(255,255,255,.08) 1px, transparent 1px, transparent 3px);
      opacity: .08;
      pointer-events: none;
    }
  </style>
</head>
<body><div class="noise" aria-hidden="true"></div><main>Weather</main></body>
</html>`;
  const script = `
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CodingAgentLoop } from "@swarm/runtime";
import { RuntimeEvents } from "@swarm/runtime";
import { defaultSwarmSettings } from "@swarm/config";

const workspace = mkdtempSync(join(tmpdir(), "swarm-transaction-conflict-eval-"));
const conflictingHtml = ${JSON.stringify(conflictingHtml)};
const fixedHtml = ${JSON.stringify(fixedHtml)};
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
          status: "continue",
          summary: "write weather card",
          message: "Writing the first version.",
          files_touched: [],
          next_actions: [],
          tool_calls: [
            { id: "write_conflict", action: "file.write", inputs: { path: "index.html", content: conflictingHtml } }
          ]
        });
      }
      if (modelCalls === 2) {
        return JSON.stringify({
          status: "completed",
          summary: "done",
          message: "index.html is ready.",
          files_touched: ["index.html"],
          next_actions: [],
          tool_calls: []
        });
      }
      if (modelCalls === 3) {
        return JSON.stringify({
          status: "continue",
          summary: "repair transaction conflict",
          message: "I will read and rewrite the file to avoid the duplicate pseudo-element override.",
          files_touched: [],
          next_actions: [],
          tool_calls: [
            { id: "read_index", action: "file.read", inputs: { path: "index.html" } },
            { id: "write_fixed", action: "file.write", inputs: { path: "index.html", content: fixedHtml } }
          ]
        });
      }
      return JSON.stringify({
        status: "completed",
        summary: "fixed",
        message: "index.html no longer reuses body::after for two visual layers.",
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
    expectedSideEffects: "modify_workspace",
    maxTurns: 4,
    maxToolCalls: 4,
    emitFinal: false,
    emitProgress: false
  });
  const result = await loop.run("Create a polished weather card.");
  const indexPath = join(workspace, "index.html");
  const content = existsSync(indexPath) ? readFileSync(indexPath, "utf8") : "";
  console.log(JSON.stringify({
    status: result.status,
    changedFiles: result.outcome?.changed_files ?? [],
    modelCalls,
    exists: existsSync(indexPath),
    transactionConflict: toolResults.some((event) => event.errorCode === "TRANSACTION_SEMANTIC_CONFLICT"),
    fixed: content.includes(".noise") && !content.includes("body::after {\\n      content: \\"\\";\\n      position: fixed;\\n      inset: 0;")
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
  let parsed: { status?: string; changedFiles?: string[]; modelCalls?: number; exists?: boolean; transactionConflict?: boolean; fixed?: boolean } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.status === "completed"
    && parsed.modelCalls === 4
    && parsed.exists === true
    && parsed.changedFiles?.includes("index.html")
    && parsed.transactionConflict === true
    && parsed.fixed === true;
  return ok
    ? { name: "coding loop retries semantic workspace transaction conflicts", status: "pass", message: "duplicate global pseudo-element CSS overrides are fed back into the loop before completion" }
    : {
        name: "coding loop retries semantic workspace transaction conflicts",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkCodingLoopRetriesFormattingRiskBehavior(root: string): EvalCaseResult {
  const minifiedHtml = `<!doctype html><html><head><style>${".card{display:block;color:#123;background:#fff;}".repeat(180)}</style></head><body><main>${"<button>Task</button>".repeat(120)}</main><script>${"localStorage.setItem('x','y');".repeat(160)}</script></body></html>`;
  const formattedHtml = [
    "<!doctype html>",
    "<html>",
    "<head>",
    "  <style>",
    "    .card {",
    "      display: block;",
    "      color: #123;",
    "      background: #fff;",
    "    }",
    "  </style>",
    "</head>",
    "<body>",
    "  <main>",
    "    <button>Task</button>",
    "  </main>",
    "  <script>",
    "    localStorage.setItem('x', 'y');",
    "  </script>",
    "</body>",
    "</html>"
  ].join("\n");
  const script = `
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CodingAgentLoop } from "@swarm/runtime";
import { RuntimeEvents } from "@swarm/runtime";
import { defaultSwarmSettings } from "@swarm/config";

const workspace = mkdtempSync(join(tmpdir(), "swarm-formatting-risk-eval-"));
const minifiedHtml = ${JSON.stringify(minifiedHtml)};
const formattedHtml = ${JSON.stringify(formattedHtml)};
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
          status: "continue",
          summary: "write minified html",
          message: "Writing generated html.",
          files_touched: [],
          next_actions: [],
          tool_calls: [
            { id: "write_minified", action: "file.write", inputs: { path: "index.html", content: minifiedHtml } }
          ]
        });
      }
      if (modelCalls === 2) {
        return JSON.stringify({
          status: "completed",
          summary: "done",
          message: "index.html is ready.",
          files_touched: ["index.html"],
          next_actions: [],
          tool_calls: []
        });
      }
      if (modelCalls === 3) {
        return JSON.stringify({
          status: "continue",
          summary: "format html",
          message: "Repairing the formatting risk.",
          files_touched: [],
          next_actions: [],
          tool_calls: [
            { id: "read_index", action: "file.read", inputs: { path: "index.html" } },
            { id: "write_formatted", action: "file.write", inputs: { path: "index.html", content: formattedHtml } }
          ]
        });
      }
      return JSON.stringify({
        status: "completed",
        summary: "formatted",
        message: "index.html is formatted.",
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
    expectedSideEffects: "modify_workspace",
    maxTurns: 4,
    maxToolCalls: 4,
    emitFinal: false,
    emitProgress: false
  });
  const result = await loop.run("Create formatted index.html.");
  const indexPath = join(workspace, "index.html");
  const content = existsSync(indexPath) ? readFileSync(indexPath, "utf8") : "";
  console.log(JSON.stringify({
    status: result.status,
    modelCalls,
    formattingRisk: toolResults.some((event) => event.errorCode === "TRANSACTION_FORMATTING_RISK"),
    lines: content.split(/\\r?\\n/).length,
    changedFiles: result.outcome?.changed_files ?? []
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
  let parsed: { status?: string; modelCalls?: number; formattingRisk?: boolean; lines?: number; changedFiles?: string[] } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.status === "completed"
    && parsed.modelCalls === 4
    && parsed.formattingRisk === true
    && (parsed.lines ?? 0) > 5
    && parsed.changedFiles?.includes("index.html");
  return ok
    ? { name: "coding loop retries generated formatting transaction risks", status: "pass", message: "large single-line generated files are fed back into the loop before completion" }
    : {
        name: "coding loop retries generated formatting transaction risks",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkReadOnlyCodingLoopPromptUsesVerificationToolsBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CodingAgentLoop } from "@swarm/runtime";
import { RuntimeEvents } from "@swarm/runtime";
import { defaultSwarmSettings } from "@swarm/config";

const workspace = mkdtempSync(join(tmpdir(), "swarm-readonly-prompt-eval-"));
try {
  const settings = defaultSwarmSettings();
  settings.permissions.defaultMode = "yolo";
  let promptText = "";
  const provider = {
    workerModel: "eval-model",
    async generateText(request) {
      promptText = JSON.stringify(request);
      return JSON.stringify({
        status: "completed",
        summary: "inspected",
        message: "No changes needed.",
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
    events: new RuntimeEvents(),
    writePolicy: "read_only",
    maxTurns: 1,
    maxToolCalls: 0,
    emitFinal: false,
    emitProgress: false
  });
  const result = await loop.run("Verify without writing.");
  const allowedTools = promptText.match(/Allowed tools: ([\\s\\S]*?)\\. Some MCP/)?.[1] ?? "";
  console.log(JSON.stringify({
    status: result.status,
    hasCodeTest: allowedTools.includes("code.test"),
    hasCodeLint: allowedTools.includes("code.lint"),
    hasBash: allowedTools.includes("Bash"),
    hasWrite: allowedTools.split(",").map((tool) => tool.trim()).includes("Write")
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
  let parsed: { status?: string; hasCodeTest?: boolean; hasCodeLint?: boolean; hasBash?: boolean; hasWrite?: boolean } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.status === "completed"
    && parsed.hasCodeTest === true
    && parsed.hasCodeLint === true
    && parsed.hasBash === false
    && parsed.hasWrite === false;
  return ok
    ? { name: "read-only coding loop prompt exposes verification tools only", status: "pass", message: "read-only runs show code.test/code.lint while hiding Bash/Write from model-visible tools" }
    : {
        name: "read-only coding loop prompt exposes verification tools only",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkCodingLoopRetriesUnverifiedVerificationClaimBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CodingAgentLoop } from "@swarm/runtime";
import { RuntimeEvents } from "@swarm/runtime";
import { defaultSwarmSettings } from "@swarm/config";

const workspace = mkdtempSync(join(tmpdir(), "swarm-unverified-verification-eval-"));
try {
  writeFileSync(join(workspace, "package.json"), JSON.stringify({ type: "module", scripts: { test: "node test.js" } }), "utf8");
  writeFileSync(join(workspace, "test.js"), "console.log('verification eval passed');\\n", "utf8");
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
          summary: "tests passed",
          message: "测试通过，项目验证成功。",
          files_touched: [],
          next_actions: [],
          tool_calls: []
        });
      }
      if (modelCalls === 2) {
        return JSON.stringify({
          status: "continue",
          summary: "run tests for real",
          message: "I need real verification evidence.",
          files_touched: [],
          next_actions: [],
          tool_calls: [
            { id: "test", action: "code.test", inputs: { command: "npm test" } }
          ]
        });
      }
      return JSON.stringify({
        status: "completed",
        summary: "verified",
        message: "npm test passed.",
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
    writePolicy: "read_only",
    maxTurns: 3,
    maxToolCalls: 2,
    emitFinal: false,
    emitProgress: false
  });
  const result = await loop.run("Run existing tests and verify the project passes.");
  console.log(JSON.stringify({
    status: result.status,
    modelCalls,
    testsRun: result.outcome?.tests_run ?? [],
    gap: toolResults.some((event) => event.errorCode === "UNVERIFIED_VERIFICATION_CLAIM"),
    codeTest: toolResults.some((event) => event.action === "code.test" && event.status === "success")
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
  let parsed: { status?: string; modelCalls?: number; testsRun?: string[]; gap?: boolean; codeTest?: boolean } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.status === "completed"
    && parsed.modelCalls === 3
    && parsed.gap === true
    && parsed.codeTest === true
    && parsed.testsRun?.includes("tests passed");
  return ok
    ? { name: "coding loop retries unverified verification completion claims", status: "pass", message: "verification tasks must produce code.test/code.lint evidence before claiming success" }
    : {
        name: "coding loop retries unverified verification completion claims",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkCodingLoopStopsSerialBatchAfterFailureBehavior(root: string): EvalCaseResult {
  const script = `
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CodingAgentLoop } from "@swarm/runtime";
import { RuntimeEvents } from "@swarm/runtime";
import { defaultSwarmSettings } from "@swarm/config";

const workspace = mkdtempSync(join(tmpdir(), "swarm-stop-batch-failure-eval-"));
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
        summary: "run serial tools",
        message: "The first command fails, so later serial writes should wait for feedback.",
        files_touched: [],
        next_actions: [],
        tool_calls: [
          { id: "bad_shell", action: "shell.exec", inputs: { command: "cd nowhere && node -v" } },
          { id: "must_not_run", action: "file.write", inputs: { path: "SHOULD_NOT_EXIST.md", content: "bad\\n" } }
        ]
      });
    }
  };
  const loop = new CodingAgentLoop({
    workspace,
    settings,
    provider,
    events,
    maxTurns: 1,
    maxToolCalls: 2,
    emitFinal: false,
    emitProgress: false
  });
  const result = await loop.run("Run a failing command followed by a write.");
  console.log(JSON.stringify({
    status: result.status,
    toolIds: toolResults.map((event) => event.task_id),
    firstStatus: toolResults[0]?.status,
    fileExists: existsSync(join(workspace, "SHOULD_NOT_EXIST.md"))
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
  let parsed: { status?: string; toolIds?: string[]; firstStatus?: string; fileExists?: boolean } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.status === "failed"
    && parsed.toolIds?.join(",") === "bad_shell"
    && parsed.firstStatus === "failed"
    && parsed.fileExists === false;
  return ok
    ? { name: "coding loop stops serial tool batch after failure", status: "pass", message: "later serial tool calls wait for model recovery instead of running after a failed command" }
    : {
        name: "coding loop stops serial tool batch after failure",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkCodingLoopRecordsFileDeleteChangesBehavior(root: string): EvalCaseResult {
  const script = `
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CodingAgentLoop } from "@swarm/runtime";
import { RuntimeEvents } from "@swarm/runtime";
import { defaultSwarmSettings } from "@swarm/config";

const workspace = mkdtempSync(join(tmpdir(), "swarm-delete-change-eval-"));
try {
  writeFileSync(join(workspace, "temp.txt"), "delete me\\n", "utf8");
  const settings = defaultSwarmSettings();
  settings.permissions.defaultMode = "yolo";
  const events = new RuntimeEvents();
  let modelCalls = 0;
  const provider = {
    workerModel: "eval-model",
    async generateText() {
      modelCalls += 1;
      if (modelCalls === 1) {
        return JSON.stringify({
          status: "continue",
          summary: "read before delete",
          message: "Read the file before deletion.",
          files_touched: [],
          next_actions: [],
          tool_calls: [{ id: "read_temp", action: "file.read", inputs: { path: "temp.txt" } }]
        });
      }
      if (modelCalls === 2) {
        return JSON.stringify({
          status: "continue",
          summary: "delete temp",
          message: "Delete temp.txt.",
          files_touched: [],
          next_actions: [],
          tool_calls: [{ id: "delete_temp", action: "file.delete", inputs: { path: "temp.txt" } }]
        });
      }
      return JSON.stringify({
        status: "completed",
        summary: "deleted",
        message: "temp.txt deleted.",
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
    emitFinal: false,
    emitProgress: false
  });
  const result = await loop.run("Delete temp.txt.");
  console.log(JSON.stringify({
    status: result.status,
    changed: result.outcome?.changed_files ?? [],
    exists: existsSync(join(workspace, "temp.txt"))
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
  let parsed: { status?: string; changed?: string[]; exists?: boolean } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.status === "completed"
    && parsed.changed?.includes("temp.txt") === true
    && parsed.exists === false;
  return ok
    ? { name: "coding loop records file.delete workspace changes", status: "pass", message: "successful file.delete operations appear in changed_files for auditing and post-checks" }
    : {
        name: "coding loop records file.delete workspace changes",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkCodingLoopSerializesOverlappingScopedWriteDelegationBehavior(root: string): EvalCaseResult {
  const script = `
import { CodingAgentLoop } from "@swarm/runtime";
import { RuntimeEvents } from "@swarm/runtime";
import { defaultSwarmSettings } from "@swarm/config";

const settings = defaultSwarmSettings();
settings.permissions.defaultMode = "yolo";
settings.runtime.maxParallelTasks = 2;
const events = new RuntimeEvents();
let modelCalls = 0;
let runningDelegates = 0;
let maxRunningDelegates = 0;
const scopes = [];
const provider = {
  workerModel: "eval-model",
  async generateText() {
    modelCalls += 1;
    if (modelCalls === 1) {
      return JSON.stringify({
        status: "continue",
        summary: "serialize overlapping scoped-write agents",
        message: "spawning",
        files_touched: [],
        next_actions: [],
        tool_calls: [
          { id: "agent_a", action: "Agent", inputs: { subagent_type: "coder", preferred_mode: "parallel", file_scope: ["src/shared"], prompt: "Patch src/shared/a.ts." } },
          { id: "agent_b", action: "Agent", inputs: { subagent_type: "coder", preferred_mode: "parallel", file_scope: ["src/shared/b.ts"], prompt: "Patch src/shared/b.ts." } }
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
  maxToolCalls: 4,
  emitFinal: false,
  emitProgress: false,
  invokeAgent: async (request) => {
    runningDelegates += 1;
    maxRunningDelegates = Math.max(maxRunningDelegates, runningDelegates);
    scopes.push((request.file_scope ?? []).join(","));
    await new Promise((resolve) => setTimeout(resolve, 50));
    runningDelegates -= 1;
    return {
      action: "agent.delegate",
      status: "success",
      summary: request.task,
      content: request.task,
      data: { agent_spec_id: request.preferred_agent_spec_id, file_scope: request.file_scope }
    };
  }
});
const result = await loop.run("Use parallel scoped-write agents with overlapping file scopes.");
console.log(JSON.stringify({ status: result.status, maxRunningDelegates, scopes }));
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: { status?: string; maxRunningDelegates?: number; scopes?: string[] } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep the raw process output in the failure message below.
  }
  const ok = result.status === 0
    && parsed.status === "completed"
    && parsed.maxRunningDelegates === 1
    && parsed.scopes?.join("|") === "src/shared|src/shared/b.ts";
  return ok
    ? { name: "coding loop serializes overlapping scoped-write delegates", status: "pass", message: "parallel coder delegates fall back to serial execution when file_scope overlaps" }
    : {
        name: "coding loop serializes overlapping scoped-write delegates",
        status: "fail",
      message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}
