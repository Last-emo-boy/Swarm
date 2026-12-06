import { spawnSync } from "node:child_process";
import type { EvalCaseResult } from "../helpers.js";

export function checkTopLevelLiveControlCliBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { SwarmGatewayServer } from "@swarm/gateway";

const dir = mkdtempSync(resolve(tmpdir(), "swarm-top-live-control-cli-eval-"));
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
  tools: {
    enabled: true,
    webSearch: true,
    directWrite: true
  },
  permissions: {
    mode: "auto-edit",
    allow: [],
    ask: [],
    deny: [],
    additionalDirectories: []
  },
  environment: {
    inherit: "all",
    allow: [],
    deny: []
  }
}, null, 2));

function runCli(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: process.cwd(),
      env: {
        ...process.env,
        SWARM_HOME: home,
        HOME: home,
        USERPROFILE: home
      },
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

try {
  const started = await gateway.start();
  gateway.runtime.ensureTuiChatSession("gateway_live_control_eval");
  const messages = [];
  const interrupts = [];
  gateway.runtime.activeCodingLoopSessionId = "gateway_live_control_eval";
  gateway.runtime.activeCodingLoop = {
    async submitUserMessage(content) {
      messages.push(content);
    },
    requestInterrupt(content) {
      interrupts.push(content);
    }
  };

  const replied = await runCli([
    "./dist/index.js",
    "reply",
    "focus on tests",
    "--request-id",
    "req_cli_active_reply",
    "--gateway-url",
    started.url,
    "--json"
  ]);
  const interrupted = await runCli([
    "./dist/index.js",
    "interrupt",
    "stop after current safe boundary",
    "--request-id",
    "req_cli_active_interrupt",
    "--gateway-url",
    started.url,
    "--json"
  ]);

  gateway.runtime.activeCodingLoop = undefined;
  gateway.runtime.activeCodingLoopSessionId = undefined;

  const noActive = await runCli([
    "./dist/index.js",
    "reply",
    "status?",
    "--gateway-url",
    started.url,
    "--json"
  ]);

  console.log(JSON.stringify({
    replied: { status: replied.status, json: parseJson(replied.stdout), stderr: replied.stderr },
    interrupted: { status: interrupted.status, json: parseJson(interrupted.stdout), stderr: interrupted.stderr },
    noActive: { status: noActive.status, json: parseJson(noActive.stdout), stderr: noActive.stderr },
    messages,
    interrupts
  }));
} finally {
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
    replied?: { status?: number | null; json?: { action?: string; session_id?: string; route?: string; status?: string; request_id?: string; message?: string } | null; stderr?: string };
    interrupted?: { status?: number | null; json?: { action?: string; session_id?: string; route?: string; status?: string; request_id?: string; message?: string } | null; stderr?: string };
    noActive?: { status?: number | null; json?: { action?: string; error?: { status?: number; message?: string } } | null; stderr?: string };
    messages?: string[];
    interrupts?: string[];
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // fall through
  }
  const ok = result.status === 0
    && parsed.replied?.status === 0
    && parsed.replied?.json?.action === "reply"
    && parsed.replied?.json?.session_id === "gateway_live_control_eval"
    && parsed.replied?.json?.route === "coding_loop"
    && parsed.replied?.json?.status === "applied"
    && parsed.replied?.json?.request_id === "req_cli_active_reply"
    && parsed.replied?.json?.message === "focus on tests"
    && parsed.interrupted?.status === 0
    && parsed.interrupted?.json?.action === "interrupt"
    && parsed.interrupted?.json?.session_id === "gateway_live_control_eval"
    && parsed.interrupted?.json?.route === "coding_loop"
    && parsed.interrupted?.json?.status === "applied"
    && parsed.interrupted?.json?.request_id === "req_cli_active_interrupt"
    && parsed.interrupted?.json?.message === "stop after current safe boundary"
    && parsed.noActive?.status === 1
    && parsed.noActive?.json?.action === "reply"
    && parsed.noActive?.json?.error?.status === 409
    && parsed.noActive?.json?.error?.message === "No active work is available to receive a live reply. Start or resume a run first."
    && parsed.messages?.join(",") === "focus on tests"
    && parsed.interrupts?.join(",") === "stop after current safe boundary";
  return ok
    ? { name: "CLI top-level live control bridges through the local Gateway", status: "pass", message: "swarm reply and interrupt target the active Gateway-controlled run without a session selector" }
    : {
        name: "CLI top-level live control bridges through the local Gateway",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkSessionsWatchCliBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { SwarmGatewayServer } from "@swarm/gateway";

const dir = mkdtempSync(resolve(tmpdir(), "swarm-sessions-watch-cli-eval-"));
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

const gateway = new SwarmGatewayServer({ workspace, databasePath: resolve(home, "state", "swarm.db"), port: 0 });

try {
  const started = await gateway.start();

  const workSessionId = "session_watch_work_eval";
  gateway.runtime.ensureTuiChatSession(workSessionId);
  const watchWork = runCli([
    "./dist/index.js",
    "sessions",
    "watch",
    workSessionId,
    "--workspace",
    workspace,
    "--gateway-url",
    started.url
  ]);
  setTimeout(() => {
    gateway.runtime.events.emitEvent({
      type: "queue",
      queue: "worker_slots",
      operation: "enqueue",
      id: "worker_session_watch_eval",
      size: 1,
      session_id: workSessionId,
      message: "Waiting for a worker slot: running 1/1"
    });
    gateway.runtime.events.emitEvent({
      type: "tool_result",
      session_id: workSessionId,
      task_id: "session_watch_task",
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
    gateway.runtime.events.emitEvent({
      type: "session",
      session_id: workSessionId,
      status: "completed",
      objective: "Session watch work eval"
    });
  }, 100);
  const workResult = await watchWork;

  const runtimeSessionId = "session_watch_runtime_eval";
  gateway.runtime.ensureTuiChatSession(runtimeSessionId);
  const watchRuntime = runCli([
    "./dist/index.js",
    "sessions",
    "watch",
    runtimeSessionId,
    "--workspace",
    workspace,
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
      message: "Planning session runtime watch eval"
    });
    gateway.runtime.events.emitEvent({
      type: "final",
      session_id: runtimeSessionId,
      content: "session runtime watch eval completed",
      status: "completed",
      outcome: {
        changed_files: [],
        tests_run: [],
        intermediate_artifacts: [],
        final_summary: "session runtime watch eval completed"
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
    && parsed.work.stdout.includes("Watching Swarm session")
    && parsed.work.stdout.includes("protocol=work")
    && parsed.work.stdout.includes("queue:worker_slots")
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
    ? { name: "CLI sessions watch streams Gateway session events", status: "pass", message: "swarm sessions watch follows one session's work stream by default and can switch to runtime JSONL output for automation" }
    : {
        name: "CLI sessions watch streams Gateway session events",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkSessionsExecuteForkCliBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { SwarmGatewayServer } from "@swarm/gateway";

const dir = mkdtempSync(resolve(tmpdir(), "swarm-sessions-execute-fork-cli-eval-"));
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

try {
  const started = await gateway.start();
  const runtimeAny = gateway.runtime;

  runtimeAny["ensureLoopSession"]("session_execute_eval", "Stored plan session for CLI execute");
  gateway.runtime.sessionStore.setPlan("session_execute_eval", {
    objective: "Stored plan session for CLI execute",
    summary: "Eval stored plan",
    tasks: []
  });
  runtimeAny["ensureLoopSession"]("session_execute_no_plan", "No stored plan session");

  const executeCalls = [];
  gateway.runtime.execute = async (planned) => {
    executeCalls.push({
      session_id: planned?.session?.session_id,
      objective: planned?.plan?.objective,
      task_count: Array.isArray(planned?.plan?.tasks) ? planned.plan.tasks.length : null
    });
    return {
      session_id: planned?.session?.session_id ?? "unknown",
      status: "completed",
      content: "executed by eval"
    };
  };

  const forkCalls = [];
  gateway.runtime.forkSession = async (sessionId, message) => {
    forkCalls.push({ session_id: sessionId, message });
    runtimeAny["ensureLoopSession"]("session_execute_forked", "Forked plan session");
    gateway.runtime.sessionStore.setPlan("session_execute_forked", {
      objective: "Forked plan session",
      summary: "Forked eval plan",
      tasks: []
    });
    const row = gateway.runtime.sessionStore.get("session_execute_forked");
    return {
      session: {
        swarm_id: row.swarm_id,
        session_id: row.session_id,
        user_request_id: "fork_eval",
        objective: row.objective,
        status: row.status,
        coordinator: { agent_id: "main_swarm", role: "controller" },
        participants: JSON.parse(row.participants_json),
        created_at: row.created_at,
        updated_at: row.updated_at,
        policy: JSON.parse(row.policy_json)
      },
      plan: {
        objective: "Forked plan session",
        summary: "Forked eval plan",
        tasks: []
      }
    };
  };

  const execute = await runCli([
    "./dist/index.js",
    "sessions",
    "execute",
    "session_execute_eval",
    "--workspace",
    workspace,
    "--gateway-url",
    started.url,
    "--json"
  ]);
  const noPlan = await runCli([
    "./dist/index.js",
    "sessions",
    "execute",
    "session_execute_no_plan",
    "--workspace",
    workspace,
    "--gateway-url",
    started.url,
    "--json"
  ]);
  const forked = await runCli([
    "./dist/index.js",
    "sessions",
    "fork",
    "session_execute_eval",
    "try",
    "another",
    "route",
    "--workspace",
    workspace,
    "--gateway-url",
    started.url,
    "--json"
  ]);

  console.log(JSON.stringify({
    execute: { status: execute.status, json: parseJson(execute.stdout), stderr: execute.stderr },
    noPlan: { status: noPlan.status, json: parseJson(noPlan.stdout), stderr: noPlan.stderr },
    forked: { status: forked.status, json: parseJson(forked.stdout), stderr: forked.stderr },
    executeCalls,
    forkCalls
  }));
} finally {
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
    execute?: { status?: number | null; json?: { action?: string; session_id?: string; run_id?: string; status?: string } | null; stderr?: string };
    noPlan?: { status?: number | null; json?: { action?: string; error?: { status?: number; message?: string } } | null; stderr?: string };
    forked?: { status?: number | null; json?: { action?: string; source_session_id?: string; session_id?: string; objective?: string; has_stored_plan?: boolean; message?: string } | null; stderr?: string };
    executeCalls?: Array<{ session_id?: string; objective?: string; task_count?: number | null }>;
    forkCalls?: Array<{ session_id?: string; message?: string }>;
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // fall through
  }
  const ok = result.status === 0
    && parsed.execute?.status === 0
    && parsed.execute?.json?.action === "execute"
    && parsed.execute?.json?.session_id === "session_execute_eval"
    && typeof parsed.execute?.json?.run_id === "string"
    && parsed.execute.json.run_id.startsWith("run_")
    && parsed.execute?.json?.status === "running"
    && parsed.noPlan?.status === 1
    && parsed.noPlan?.json?.action === "execute"
    && parsed.noPlan?.json?.error?.status === 409
    && parsed.noPlan?.json?.error?.message === "Session has no stored plan: session_execute_no_plan"
    && parsed.forked?.status === 0
    && parsed.forked?.json?.action === "fork"
    && parsed.forked?.json?.source_session_id === "session_execute_eval"
    && parsed.forked?.json?.session_id === "session_execute_forked"
    && parsed.forked?.json?.objective === "Forked plan session"
    && parsed.forked?.json?.has_stored_plan === true
    && parsed.forked?.json?.message === "try another route"
    && parsed.executeCalls?.length === 1
    && parsed.executeCalls[0]?.session_id === "session_execute_eval"
    && parsed.executeCalls[0]?.objective === "Stored plan session for CLI execute"
    && parsed.executeCalls[0]?.task_count === 0
    && parsed.forkCalls?.length === 1
    && parsed.forkCalls[0]?.session_id === "session_execute_eval"
    && parsed.forkCalls[0]?.message === "try another route";
  return ok
    ? { name: "CLI sessions execute and fork bridge stored-plan Gateway control", status: "pass", message: "swarm sessions execute starts stored plans through the Gateway and fork branches a fresh stored plan with the new instruction payload intact" }
    : {
        name: "CLI sessions execute and fork bridge stored-plan Gateway control",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}
