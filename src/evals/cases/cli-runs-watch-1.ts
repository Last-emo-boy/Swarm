import { spawnSync } from "node:child_process";
import type { EvalCaseResult } from "../helpers.js";

export function checkRunsCliBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { SwarmGatewayServer } from "@swarm/gateway";

const dir = mkdtempSync(resolve(tmpdir(), "swarm-runs-cli-eval-"));
const home = resolve(dir, "home");
mkdirSync(join(home, "state"), { recursive: true });
mkdirSync(join(home, "logs"), { recursive: true });
const workspace = resolve(dir, "workspace");
mkdirSync(workspace, { recursive: true });

writeFileSync(join(home, "settings.json"), JSON.stringify({
  version: 1,
  models: {
    defaultProvider: "openai",
    planner: "openai/gpt-5.5",
    worker: "openai/gpt-5.5",
    aggregator: "openai/gpt-5.5",
    apiKeyEnv: "",
    maxOutputTokens: null
  },
  providers: {
    openai: {
      id: "openai",
      name: "OpenAI",
      protocol: "openai-responses",
      baseURL: "https://api.openai.com/v1",
      modelListProtocol: "openai",
      modelListURL: "https://api.openai.com/v1/models",
      apiKeyEnv: "OPENAI_API_KEY",
      apiKeyRequired: true,
      auth: "bearer",
      models: {
        "gpt-5.5": { name: "GPT-5.5", default: true }
      }
    }
  },
  enabledProviders: [],
  disabledProviders: [],
  runtime: {
    maxAgents: 2,
    maxParallelTasks: 1,
    taskTimeoutMs: 1000,
    databasePath: join(home, "state", "swarm.db"),
    projectArtifactDir: ".swarm/artifacts"
  },
  tools: { webSearch: true, directWrite: true },
  permissions: { defaultMode: "ask", allow: [], ask: [], deny: [], additionalDirectories: [] },
  ui: { theme: "default" },
  telemetry: { enabled: false },
  extensions: {
    capabilities: { disabled: [], hiddenFromModel: [] },
    skills: { enabled: true, loadProjectSkills: "trustedWorkspaces", roots: [], maxSkills: 100 },
    commands: { enabled: true, loadProjectCommands: "trustedWorkspaces", roots: [], maxCommands: 100 },
    mcp: { enabled: false, exposeGatewayServer: false, servers: {} },
    plugins: { enabled: true, loadProjectPlugins: "trustedWorkspaces", roots: [], disabled: [], maxPlugins: 100 }
  }
}, null, 2), "utf8");

writeFileSync(join(home, "config.json"), JSON.stringify({
  version: 1,
  created_at: "2026-05-10T00:00:00.000Z",
  primaryProvider: "openai",
  primaryApiKey: "token",
  providerApiKeys: { openai: "token" },
  modelProviderApiKeys: { openai: "token" },
  note: "eval"
}, null, 2), "utf8");

async function runCli(args) {
  return await new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: process.cwd(),
      env: { ...process.env, SWARM_HOME: home },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      child.kill("SIGTERM");
      resolve({ status: null, signal: "SIGTERM", stdout, stderr });
    }, 10000);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (code, signal) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      resolve({ status: code, signal, stdout, stderr });
    });
    child.on("error", (error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      stderr += error instanceof Error ? error.message : String(error);
      resolve({ status: 1, signal: null, stdout, stderr });
    });
  });
}

function parseJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

const gateway = new SwarmGatewayServer({ workspace, databasePath: resolve(home, "state", "swarm.db"), port: 0 });

let releaseRun;
const runGate = new Promise((resolve) => {
  releaseRun = resolve;
});

try {
  const started = await gateway.start();
  gateway.runtime["ensureLoopSession"]("run_cli_session", "Stored plan run for CLI");
  gateway.runtime.sessionStore.setPlan("run_cli_session", {
    objective: "Stored plan run for CLI",
    summary: "Run eval plan",
    tasks: []
  });

  gateway.runtime.execute = async (planned) => {
    await runGate;
    return {
      session_id: planned?.session?.session_id ?? "unknown",
      status: "completed",
      content: "run completed by eval"
    };
  };

  const startedRun = await runCli([
    "./dist/index.js",
    "sessions",
    "execute",
    "run_cli_session",
    "--workspace",
    workspace,
    "--gateway-url",
    started.url,
    "--json"
  ]);
  const startedBody = parseJson(startedRun.stdout);
  const runId = startedBody?.run_id;
  const listRunning = await runCli([
    "./dist/index.js",
    "runs",
    "--gateway-url",
    started.url,
    "--json"
  ]);
  const showLatestRunning = await runCli([
    "./dist/index.js",
    "runs",
    "show",
    "latest",
    "--gateway-url",
    started.url,
    "--json"
  ]);

  releaseRun();
  await new Promise((resolve) => setTimeout(resolve, 25));

  const showCompleted = await runCli([
    "./dist/index.js",
    "runs",
    "show",
    runId,
    "--gateway-url",
    started.url,
    "--json"
  ]);

  console.log(JSON.stringify({
    startedRun: { status: startedRun.status, json: startedBody, stderr: startedRun.stderr },
    listRunning: { status: listRunning.status, json: parseJson(listRunning.stdout), stderr: listRunning.stderr },
    showLatestRunning: { status: showLatestRunning.status, json: parseJson(showLatestRunning.stdout), stderr: showLatestRunning.stderr },
    showCompleted: { status: showCompleted.status, json: parseJson(showCompleted.stdout), stderr: showCompleted.stderr }
  }));
} finally {
  releaseRun?.();
  await gateway.stop();
  rmSync(dir, { recursive: true, force: true });
}
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 20_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    startedRun?: { status?: number | null; json?: { run_id?: string; session_id?: string; status?: string } | null; stderr?: string };
    listRunning?: { status?: number | null; json?: { runs?: Array<{ run_id?: string; session_id?: string; mode?: string; status?: string }> } | null; stderr?: string };
    showLatestRunning?: { status?: number | null; json?: { run?: { run_id?: string; session_id?: string; mode?: string; status?: string } } | null; stderr?: string };
    showCompleted?: { status?: number | null; json?: { run?: { run_id?: string; status?: string; result?: { status?: string; session_id?: string } } } | null; stderr?: string };
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // fall through
  }
  const runId = parsed.startedRun?.json?.run_id;
  const ok = result.status === 0
    && parsed.startedRun?.status === 0
    && typeof runId === "string"
    && runId.startsWith("run_")
    && parsed.startedRun?.json?.session_id === "run_cli_session"
    && parsed.startedRun?.json?.status === "running"
    && parsed.listRunning?.status === 0
    && parsed.listRunning?.json?.runs?.some((run) => run.run_id === runId && run.session_id === "run_cli_session" && run.mode === "full_swarm" && run.status === "running")
    && parsed.showLatestRunning?.status === 0
    && parsed.showLatestRunning?.json?.run?.run_id === runId
    && parsed.showLatestRunning?.json?.run?.session_id === "run_cli_session"
    && parsed.showLatestRunning?.json?.run?.mode === "full_swarm"
    && parsed.showLatestRunning?.json?.run?.status === "running"
    && parsed.showCompleted?.status === 0
    && parsed.showCompleted?.json?.run?.run_id === runId
    && parsed.showCompleted?.json?.run?.status === "completed"
    && parsed.showCompleted?.json?.run?.result?.status === "completed"
    && parsed.showCompleted?.json?.run?.result?.session_id === "run_cli_session";
  return ok
    ? { name: "CLI runs inspect Gateway run lifecycle", status: "pass", message: "swarm runs lists active Gateway runs, resolves latest, and shows the final result once a run completes" }
    : {
        name: "CLI runs inspect Gateway run lifecycle",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkRunsWatchCliBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { SwarmGatewayServer } from "@swarm/gateway";

const dir = mkdtempSync(resolve(tmpdir(), "swarm-runs-watch-cli-eval-"));
const home = resolve(dir, "home");
mkdirSync(join(home, "state"), { recursive: true });
mkdirSync(join(home, "logs"), { recursive: true });
const workspace = resolve(dir, "workspace");
mkdirSync(workspace, { recursive: true });

writeFileSync(join(home, "settings.json"), JSON.stringify({
  version: 1,
  models: {
    defaultProvider: "openai",
    planner: "openai/gpt-5.5",
    worker: "openai/gpt-5.5",
    aggregator: "openai/gpt-5.5",
    apiKeyEnv: "",
    maxOutputTokens: null
  },
  providers: {
    openai: {
      id: "openai",
      name: "OpenAI",
      protocol: "openai-responses",
      baseURL: "https://api.openai.com/v1",
      modelListProtocol: "openai",
      modelListURL: "https://api.openai.com/v1/models",
      apiKeyEnv: "OPENAI_API_KEY",
      apiKeyRequired: true,
      auth: "bearer",
      models: {
        "gpt-5.5": { name: "GPT-5.5", default: true }
      }
    }
  },
  enabledProviders: [],
  disabledProviders: [],
  runtime: {
    maxAgents: 2,
    maxParallelTasks: 1,
    taskTimeoutMs: 1000,
    databasePath: join(home, "state", "swarm.db"),
    projectArtifactDir: ".swarm/artifacts"
  },
  tools: { webSearch: true, directWrite: true },
  permissions: { defaultMode: "ask", allow: [], ask: [], deny: [], additionalDirectories: [] },
  ui: { theme: "default" },
  telemetry: { enabled: false },
  extensions: {
    capabilities: { disabled: [], hiddenFromModel: [] },
    skills: { enabled: true, loadProjectSkills: "trustedWorkspaces", roots: [], maxSkills: 100 },
    commands: { enabled: true, loadProjectCommands: "trustedWorkspaces", roots: [], maxCommands: 100 },
    mcp: { enabled: false, exposeGatewayServer: false, servers: {} },
    plugins: { enabled: true, loadProjectPlugins: "trustedWorkspaces", roots: [], disabled: [], maxPlugins: 100 }
  }
}, null, 2), "utf8");

writeFileSync(join(home, "config.json"), JSON.stringify({
  version: 1,
  created_at: "2026-05-10T00:00:00.000Z",
  primaryProvider: "openai",
  primaryApiKey: "token",
  providerApiKeys: { openai: "token" },
  modelProviderApiKeys: { openai: "token" },
  note: "eval"
}, null, 2), "utf8");

async function runCli(args) {
  return await new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: process.cwd(),
      env: { ...process.env, SWARM_HOME: home },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      child.kill("SIGTERM");
      resolve({ status: null, signal: "SIGTERM", stdout, stderr });
    }, 12000);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (code, signal) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      resolve({ status: code, signal, stdout, stderr });
    });
    child.on("error", (error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      stderr += error instanceof Error ? error.message : String(error);
      resolve({ status: 1, signal: null, stdout, stderr });
    });
  });
}

function parseJsonLines(value) {
  return value.split(/\\r?\\n/).filter(Boolean).map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  }).filter(Boolean);
}

function createRun(gateway, runId, sessionId, objective) {
  const now = new Date().toISOString();
  const run = {
    run_id: runId,
    session_id: sessionId,
    objective,
    mode: "coding_loop",
    status: "running",
    created_at: now,
    updated_at: now
  };
  gateway["runs"].set(runId, run);
  return run;
}

function finishRun(run, sessionId) {
  run.status = "completed";
  run.updated_at = new Date().toISOString();
  run.result = {
    session_id: sessionId,
    status: "completed",
    content: "watch eval completed"
  };
}

const gateway = new SwarmGatewayServer({ workspace, databasePath: resolve(home, "state", "swarm.db"), port: 0 });

try {
  const started = await gateway.start();

  const workSessionId = "run_watch_work_session";
  gateway.runtime.ensureTuiChatSession(workSessionId);
  const workRun = createRun(gateway, "run_watch_work_eval", workSessionId, "Watch work stream");
  const watchWork = runCli([
    "./dist/index.js",
    "runs",
    "watch",
    "run_watch_work_eval",
    "--gateway-url",
    started.url
  ]);
  setTimeout(() => {
    gateway.runtime.events.emitEvent({
      type: "queue",
      queue: "worker_slots",
      operation: "enqueue",
      id: "worker_watch_eval",
      size: 1,
      session_id: workSessionId,
      message: "Waiting for a worker slot: running 1/1"
    });
    gateway.runtime.events.emitEvent({
      type: "loop_activity",
      session_id: workSessionId,
      phase: "running_tool",
      message: "Inspecting changed files",
      tool: "file.grep",
      task_id: "watch_activity_eval",
      status: "running",
      summary: "searching workspace"
    });
    gateway.runtime.events.emitEvent({
      type: "tool_result",
      session_id: workSessionId,
      task_id: "watch_task_eval",
      title: "Patch file",
      action: "file.edit",
      summary: "patched src/app.ts",
      status: "failed",
      write_policy: "scoped_write",
      file_scope: ["src/app.ts"],
      sandbox: {
        decision: "deny",
        policy: "scoped_write",
        subject: "tool_action",
        reason: "Scoped-write sandbox denied tool action: file.edit outside file_scope (private/out.ts)",
        action: "file.edit",
        targets: ["private/out.ts"],
        file_scope: ["src/app.ts"]
      }
    });
    finishRun(workRun, workSessionId);
  }, 100);
  const workResult = await watchWork;

  const runtimeSessionId = "run_watch_runtime_session";
  gateway.runtime.ensureTuiChatSession(runtimeSessionId);
  const runtimeRun = createRun(gateway, "run_watch_runtime_eval", runtimeSessionId, "Watch runtime stream");
  const watchRuntime = runCli([
    "./dist/index.js",
    "runs",
    "watch",
    "run_watch_runtime_eval",
    "--gateway-url",
    started.url,
    "--protocol",
    "runtime",
    "--jsonl"
  ]);
  setTimeout(() => {
    gateway.runtime.events.emitEvent({
      type: "loop_activity",
      session_id: runtimeSessionId,
      phase: "thinking",
      message: "Planning runtime watch eval"
    });
    finishRun(runtimeRun, runtimeSessionId);
    gateway.runtime.events.emitEvent({
      type: "final",
      session_id: runtimeSessionId,
      content: "runtime watch eval completed",
      status: "completed",
      outcome: {
        changed_files: [],
        tests_run: [],
        intermediate_artifacts: [],
        final_summary: "runtime watch eval completed"
      }
    });
  }, 100);
  const runtimeResult = await watchRuntime;
  const runtimeLines = parseJsonLines(runtimeResult.stdout);

  console.log(JSON.stringify({
    work: workResult,
    runtime: {
      status: runtimeResult.status,
      signal: runtimeResult.signal,
      stderr: runtimeResult.stderr,
      lines: runtimeLines
    }
  }));
} finally {
  await gateway.stop();
  rmSync(dir, { recursive: true, force: true });
}
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 30_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    work?: { status?: number | null; signal?: string | null; stdout?: string; stderr?: string };
    runtime?: { status?: number | null; signal?: string | null; stderr?: string; lines?: Array<{ type?: string; protocol?: string; sse_event?: string; status?: string; data?: { event?: { type?: string } } }> };
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in the failure message below.
  }
  const runtimeLines = parsed.runtime?.lines ?? [];
  const runtimeStart = runtimeLines.find((line) => line.type === "watch_start");
  const runtimeFinal = runtimeLines.find((line) => line.type === "watch_event" && line.sse_event === "final");
  const runtimeEnd = runtimeLines.find((line) => line.type === "watch_end");
  const ok = result.status === 0
    && parsed.work?.status === 0
    && typeof parsed.work?.stdout === "string"
    && parsed.work.stdout.includes("Watching Swarm run")
    && parsed.work.stdout.includes("protocol=work")
    && parsed.work.stdout.includes("queue:worker_slots")
    && parsed.work.stdout.includes("activity:running_tool")
    && parsed.work.stdout.includes("task:failed file.edit")
    && parsed.work.stdout.includes("policy=scoped_write")
    && parsed.work.stdout.includes("sandbox=scoped_write/denied")
    && parsed.work.stdout.includes("watch ended: status=completed")
    && parsed.runtime?.status === 0
    && runtimeStart?.type === "watch_start"
    && runtimeStart?.protocol === "runtime"
    && runtimeFinal?.type === "watch_event"
    && runtimeFinal?.protocol === "runtime"
    && runtimeFinal?.sse_event === "final"
    && runtimeFinal?.data?.event?.type === "final"
    && runtimeEnd?.type === "watch_end"
    && runtimeEnd?.status === "completed";
  return ok
    ? { name: "CLI runs watch streams Gateway session events", status: "pass", message: "swarm runs watch tails work-protocol output by default and can switch to runtime JSONL streaming for automation" }
    : {
        name: "CLI runs watch streams Gateway session events",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}
