import { spawnSync } from "node:child_process";
import type { EvalCaseResult } from "../helpers.js";

export function checkSessionsCliBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";

const home = resolve(tmpdir(), "swarm-sessions-cli-eval");
rmSync(home, { recursive: true, force: true });
mkdirSync(join(home, "state"), { recursive: true });
mkdirSync(join(home, "logs"), { recursive: true });
const workspace = join(home, "workspace");
mkdirSync(workspace, { recursive: true });
process.env.SWARM_HOME = home;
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

const { SwarmRuntime } = await import("@swarm/runtime");
const runtime = new SwarmRuntime({ swarmTools: false, workspace });
const policy = {
  max_agents: 2,
  max_parallel_tasks: 1,
  timeout_ms: 1000,
  retry: { max_attempts: 1, backoff_ms: 0 },
  require_review: false,
  consensus: "reviewer_approval",
  safety: {
    require_human_approval_for: [],
    forbidden_capabilities: [],
    sandbox_required: false
  },
  memory: {
    allow_read: true,
    allow_write: true,
    retention: "session"
  }
};
const sessionSource = (id, title) => ({
  source: "user",
  source_id: undefined,
  human_id: id,
  title,
  description: title,
  labels: ["interactive"],
  metadata: {}
});

const lease2 = runtime.workspaceLeaseStore.createForLocalSession({ session_id: "sess_eval_cli_2", workspace });
runtime.sessionStore.create({
  swarm_id: "swarm_sess_eval_cli_2",
  session_id: "sess_eval_cli_2",
  user_request_id: "user_req_2",
  source: sessionSource("sess_eval_cli_2", "Previous attempt"),
  workspace_lease_id: lease2.lease_id,
  objective: "Previous failing attempt",
  status: "failed",
  coordinator: { agent_id: "main_swarm", role: "controller" },
  participants: [],
  created_at: "2026-05-10T00:00:00.000Z",
  updated_at: "2026-05-10T00:00:00.000Z",
  policy
});
runtime.sessionStore.setFinalOutput("sess_eval_cli_2", "Previous attempt failed.", "failed");

const lease1 = runtime.workspaceLeaseStore.createForLocalSession({ session_id: "sess_eval_cli_1", workspace });
runtime.sessionStore.create({
  swarm_id: "swarm_sess_eval_cli_1",
  session_id: "sess_eval_cli_1",
  user_request_id: "user_req_1",
  source: sessionSource("sess_eval_cli_1", "Lint cleanup"),
  workspace_lease_id: lease1.lease_id,
  objective: "Finish the lint cleanup",
  status: "completed",
  coordinator: { agent_id: "main_swarm", role: "controller" },
  participants: [],
  created_at: "2026-05-10T00:01:00.000Z",
  updated_at: "2026-05-10T00:01:00.000Z",
  policy
});
runtime.sessionStore.setPlan("sess_eval_cli_1", {
  objective: "Finish the lint cleanup",
  summary: "Resume the queued cleanup",
  tasks: []
});
runtime.sessionStore.setFinalOutput("sess_eval_cli_1", "Implemented the targeted fix.", "completed");
runtime.sessionStore.setFinalOutcome("sess_eval_cli_1", {
  changed_files: ["src/index.ts"],
  intermediate_artifacts: [],
  tests_run: ["npm run check"],
  final_summary: "Implemented the targeted fix."
});
runtime.dispose();

const env = { ...process.env, SWARM_HOME: home };
const listed = spawnSync(process.execPath, ["./dist/index.js", "sessions", "--workspace", workspace, "--limit", "1"], {
  cwd: process.cwd(),
  env,
  encoding: "utf8",
  timeout: 10000
});
const shown = spawnSync(process.execPath, ["./dist/index.js", "sessions", "show", "latest", "--workspace", workspace], {
  cwd: process.cwd(),
  env,
  encoding: "utf8",
  timeout: 10000
});
const shownJson = spawnSync(process.execPath, ["./dist/index.js", "sessions", "show", "latest", "--workspace", workspace, "--json"], {
  cwd: process.cwd(),
  env,
  encoding: "utf8",
  timeout: 10000
});
const alias = spawnSync(process.execPath, ["./dist/index.js", "ps", "--workspace", workspace, "--limit", "1"], {
  cwd: process.cwd(),
  env,
  encoding: "utf8",
  timeout: 10000
});
console.log(JSON.stringify({
  listed: { status: listed.status, stdout: listed.stdout, stderr: listed.stderr },
  shown: { status: shown.status, stdout: shown.stdout, stderr: shown.stderr },
  shownJson: { status: shownJson.status, stdout: shownJson.stdout, stderr: shownJson.stderr },
  alias: { status: alias.status, stdout: alias.stdout, stderr: alias.stderr }
}));
rmSync(home, { recursive: true, force: true });
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 20_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    listed?: { status?: number | null; stdout?: string; stderr?: string };
    shown?: { status?: number | null; stdout?: string; stderr?: string };
    shownJson?: { status?: number | null; stdout?: string; stderr?: string };
    alias?: { status?: number | null; stdout?: string; stderr?: string };
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // fall through
  }
  const listedOut = parsed.listed?.stdout ?? "";
  const shownOut = parsed.shown?.stdout ?? "";
  const shownJsonOut = parsed.shownJson?.stdout ?? "";
  const aliasOut = parsed.alias?.stdout ?? "";
  const ok = result.status === 0
    && parsed.listed?.status === 0
    && parsed.shown?.status === 0
    && parsed.shownJson?.status === 0
    && parsed.alias?.status === 0
    && listedOut.includes("Swarm Sessions")
    && listedOut.includes("sess_eval_cli_1")
    && !listedOut.includes("sess_eval_cli_2")
    && shownOut.includes("Swarm Session")
    && shownOut.includes("sess_eval_cli_1 [completed]")
    && shownOut.includes("Final: Implemented the targeted fix.")
    && shownOut.includes("stored_plan=yes")
    && shownJsonOut.includes('"session_id": "sess_eval_cli_1"')
    && shownJsonOut.includes('"approvals": []')
    && aliasOut.includes("Swarm Sessions");
  return ok
    ? { name: "CLI sessions lists, inspects, and aliases persisted work sessions", status: "pass", message: "swarm sessions and swarm ps expose recent session state and detailed snapshots" }
    : {
        name: "CLI sessions lists, inspects, and aliases persisted work sessions",
        status: "fail",
      message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkSessionsLiveControlCliBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { SwarmGatewayServer } from "@swarm/gateway";

const dir = mkdtempSync(resolve(tmpdir(), "swarm-sessions-live-control-cli-eval-"));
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
    "sessions",
    "reply",
    "latest",
    "focus on tests",
    "--request-id",
    "req_cli_session_reply",
    "--workspace",
    workspace,
    "--gateway-url",
    started.url,
    "--json"
  ]);
  const interrupted = await runCli([
    "./dist/index.js",
    "sessions",
    "interrupt",
    "latest",
    "stop after current safe boundary",
    "--request-id",
    "req_cli_session_interrupt",
    "--workspace",
    workspace,
    "--gateway-url",
    started.url,
    "--json"
  ]);

  gateway.runtime.activeCodingLoop = undefined;
  gateway.runtime.activeCodingLoopSessionId = undefined;

  const noActive = await runCli([
    "./dist/index.js",
    "sessions",
    "reply",
    "latest",
    "status?",
    "--workspace",
    workspace,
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
    && parsed.replied?.json?.request_id === "req_cli_session_reply"
    && parsed.replied?.json?.message === "focus on tests"
    && parsed.interrupted?.status === 0
    && parsed.interrupted?.json?.action === "interrupt"
    && parsed.interrupted?.json?.session_id === "gateway_live_control_eval"
    && parsed.interrupted?.json?.route === "coding_loop"
    && parsed.interrupted?.json?.status === "applied"
    && parsed.interrupted?.json?.request_id === "req_cli_session_interrupt"
    && parsed.interrupted?.json?.message === "stop after current safe boundary"
    && parsed.noActive?.status === 1
    && parsed.noActive?.json?.action === "reply"
    && parsed.noActive?.json?.error?.status === 409
    && parsed.noActive?.json?.error?.message === "No active work is available to receive a live reply. Start or resume a run first."
    && parsed.messages?.join(",") === "focus on tests"
    && parsed.interrupts?.join(",") === "stop after current safe boundary";
  return ok
    ? { name: "CLI session live control bridges through the local Gateway", status: "pass", message: "swarm sessions reply and interrupt target active Gateway-controlled runs and preserve fail-closed semantics" }
    : {
        name: "CLI session live control bridges through the local Gateway",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkLiveStatusCliBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { SwarmGatewayServer } from "@swarm/gateway";

const dir = mkdtempSync(resolve(tmpdir(), "swarm-live-status-cli-eval-"));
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
  gateway.runtime.ensureTuiChatSession("gateway_live_status_eval");
  gateway.runtime.activeCodingLoopSessionId = "gateway_live_status_eval";
  gateway.runtime.activeCodingLoop = {
    async submitUserMessage() {},
    requestInterrupt() {}
  };

  const active = await runCli([
    "./dist/index.js",
    "live",
    "--gateway-url",
    started.url,
    "--json"
  ]);

  gateway.runtime.activeCodingLoop = undefined;
  gateway.runtime.activeCodingLoopSessionId = undefined;

  const idle = await runCli([
    "./dist/index.js",
    "live",
    "--gateway-url",
    started.url,
    "--json"
  ]);

  console.log(JSON.stringify({
    active: { status: active.status, json: parseJson(active.stdout), stderr: active.stderr },
    idle: { status: idle.status, json: parseJson(idle.stdout), stderr: idle.stderr }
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
    active?: { status?: number | null; json?: { action?: string; gateway_url?: string; status?: string; active_target?: { session_id?: string; route?: string } | null; session?: { session_id?: string; status?: string } | null } | null; stderr?: string };
    idle?: { status?: number | null; json?: { action?: string; gateway_url?: string; status?: string; active_target?: unknown } | null; stderr?: string };
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // fall through
  }
  const ok = result.status === 0
    && parsed.active?.status === 0
    && parsed.active?.json?.action === "live"
    && parsed.active?.json?.status === "active"
    && parsed.active?.json?.active_target?.session_id === "gateway_live_status_eval"
    && parsed.active?.json?.active_target?.route === "coding_loop"
    && parsed.active?.json?.session?.session_id === "gateway_live_status_eval"
    && typeof parsed.active?.json?.session?.status === "string"
    && parsed.idle?.status === 0
    && parsed.idle?.json?.action === "live"
    && parsed.idle?.json?.status === "idle"
    && parsed.idle?.json?.active_target === null;
  return ok
    ? { name: "CLI live status shows the active Gateway target and idles cleanly", status: "pass", message: "swarm live surfaces the in-memory active live target through the Gateway and returns idle instead of failing when no run is active" }
    : {
        name: "CLI live status shows the active Gateway target and idles cleanly",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}
