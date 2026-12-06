import { spawnSync } from "node:child_process";
import type { EvalCaseResult } from "../helpers.js";

export function checkWatchCliBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { SwarmGatewayServer } from "@swarm/gateway";

const dir = mkdtempSync(resolve(tmpdir(), "swarm-watch-cli-eval-"));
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

async function runCli(args, killAfterMs) {
  return await new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: process.cwd(),
      env: { ...process.env, SWARM_HOME: home },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let killTimer;
    const timeout = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(killTimer);
      child.kill("SIGTERM");
      resolve({ status: null, signal: "SIGTERM", stdout, stderr });
    }, 12000);
    if (typeof killAfterMs === "number" && killAfterMs > 0) {
      killTimer = setTimeout(() => {
        if (!settled) {
          child.kill("SIGTERM");
        }
      }, killAfterMs);
    }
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
      clearTimeout(killTimer);
      resolve({ status: code, signal, stdout, stderr });
    });
    child.on("error", (error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      clearTimeout(killTimer);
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

const firstSessionId = "watch_cli_first";
const secondSessionId = "watch_cli_second";

function seedGateway(gateway) {
  gateway.runtime.ensureTuiChatSession(firstSessionId);
  gateway.runtime.ensureTuiChatSession(secondSessionId);
}

function emitWorkspaceEvents(gateway) {
  gateway.runtime.events.emitEvent({
    type: "queue",
    queue: "worker_slots",
    operation: "enqueue",
    id: "watch_cli_worker",
    size: 1,
    session_id: firstSessionId,
    message: "Waiting for worker slot"
  });
  gateway.runtime.events.emitEvent({
    type: "loop_activity",
    session_id: firstSessionId,
    phase: "running_tool",
    message: "Scanning repo",
    tool: "file.grep",
    task_id: "watch_cli_task",
    status: "running",
    summary: "searching README"
  });
  gateway.runtime.events.emitEvent({
    type: "tool_result",
    session_id: firstSessionId,
    task_id: "watch_cli_task",
    title: "Scan repo",
    action: "file.grep",
    summary: "matched README",
    status: "success",
    write_policy: "read_only",
    file_scope: ["README.md"]
  });
  gateway.runtime.events.emitEvent({
    type: "loop_activity",
    session_id: secondSessionId,
    phase: "thinking",
    message: "Planning second session"
  });
}

try {
  const workGateway = new SwarmGatewayServer({ workspace, databasePath: resolve(home, "state", "swarm.db"), port: 0 });
  let workResult;
  try {
    const started = await workGateway.start();
    seedGateway(workGateway);
    const workWatch = runCli([
      "./dist/index.js",
      "watch",
      "--gateway-url",
      started.url
    ]);
    setTimeout(() => emitWorkspaceEvents(workGateway), 700);
    setTimeout(() => { void workGateway.stop(); }, 1400);
    workResult = await workWatch;
  } finally {
    await workGateway.stop().catch(() => undefined);
  }

  const runtimeGateway = new SwarmGatewayServer({ workspace, databasePath: resolve(home, "state", "swarm.db"), port: 0 });
  let runtimeWatch;
  try {
    const started = await runtimeGateway.start();
    seedGateway(runtimeGateway);
    const watchRun = runCli([
      "./dist/index.js",
      "watch",
      "--gateway-url",
      started.url,
      "--protocol",
      "runtime",
      "--jsonl"
    ]);
    setTimeout(() => emitWorkspaceEvents(runtimeGateway), 700);
    setTimeout(() => { void runtimeGateway.stop(); }, 1400);
    runtimeWatch = await watchRun;
  } finally {
    await runtimeGateway.stop().catch(() => undefined);
  }
  const runtimeLines = parseJsonLines(runtimeWatch.stdout);

  console.log(JSON.stringify({
    work: workResult,
    runtime: {
      status: runtimeWatch.status,
      signal: runtimeWatch.signal,
      stderr: runtimeWatch.stderr,
      lines: runtimeLines
    }
  }));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 25_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    work?: { status?: number | null; signal?: string | null; stdout?: string; stderr?: string };
    runtime?: { status?: number | null; signal?: string | null; stderr?: string; lines?: Array<{ type?: string; protocol?: string; scope?: string; session_id?: string; sse_event?: string; interrupted?: boolean; data?: { event?: { type?: string } } }> };
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output for failure diagnostics.
  }
  const runtimeLines = parsed.runtime?.lines ?? [];
  const runtimeStart = runtimeLines.find((line) => line.type === "watch_start");
  const runtimeQueue = runtimeLines.find((line) => line.type === "watch_event" && line.data?.event?.type === "queue");
  const runtimeTool = runtimeLines.find((line) => line.type === "watch_event" && line.data?.event?.type === "tool_result");
  const runtimeEnd = runtimeLines.find((line) => line.type === "watch_end");
  const ok = result.status === 0
    && parsed.work?.status === 0
    && typeof parsed.work?.stdout === "string"
    && parsed.work.stdout.includes("Watching Swarm workspace")
    && parsed.work.stdout.includes("scope=workspace")
    && parsed.work.stdout.includes("protocol=work")
    && parsed.work.stdout.includes("[watch_cli_first]")
    && parsed.work.stdout.includes("queue:worker_slots")
    && parsed.work.stdout.includes("activity:running_tool Scanning repo")
    && parsed.work.stdout.includes("task:completed file.grep [success] matched README")
    && parsed.work.stdout.includes("[watch_cli_second]")
    && parsed.work.stdout.includes("activity:thinking Planning second session")
    && parsed.work.stdout.includes("watch ended: scope=workspace")
    && !parsed.work.stdout.includes("interrupted=true")
    && parsed.runtime?.status === 0
    && runtimeStart?.type === "watch_start"
    && runtimeStart?.protocol === "runtime"
    && runtimeStart?.scope === "workspace"
    && runtimeQueue?.type === "watch_event"
    && runtimeQueue?.session_id === "watch_cli_first"
    && runtimeQueue?.data?.event?.type === "queue"
    && runtimeTool?.type === "watch_event"
    && runtimeTool?.session_id === "watch_cli_first"
    && runtimeTool?.data?.event?.type === "tool_result"
    && runtimeEnd?.type === "watch_end"
    && runtimeEnd?.scope === "workspace"
    && runtimeEnd?.interrupted === false;
  return ok
    ? { name: "CLI watch follows workspace Gateway event streams", status: "pass", message: "swarm watch gives one workspace-wide operator stream and supports runtime JSONL automation" }
    : {
        name: "CLI watch follows workspace Gateway event streams",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}
