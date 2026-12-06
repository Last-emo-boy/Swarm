import { spawnSync } from "node:child_process";
import type { EvalCaseResult } from "../helpers.js";

export function checkDoctorCliBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const home = resolve(tmpdir(), "swarm-doctor-cli-eval");
rmSync(home, { recursive: true, force: true });
mkdirSync(join(home, "state"), { recursive: true });
mkdirSync(join(home, "logs"), { recursive: true });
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
writeFileSync(join(home, "logs", "doctor-eval.log"), "{\\"ts\\":\\"2026-05-10T00:00:00.000Z\\"}\\n", "utf8");

const result = spawnSync(process.execPath, ["./dist/index.js", "doctor"], {
  cwd: process.cwd(),
  env: { ...process.env, SWARM_HOME: home },
  encoding: "utf8",
  timeout: 15000
});
console.log(JSON.stringify({
  status: result.status,
  stdout: result.stdout,
  stderr: result.stderr
}));
rmSync(home, { recursive: true, force: true });
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 40_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: { status?: number | null; stdout?: string; stderr?: string } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // fall through
  }
  const stdout = parsed.stdout ?? "";
  const ok = result.status === 0
    && parsed.status === 0
    && stdout.includes("Swarm Doctor")
    && stdout.includes("Models")
    && stdout.includes("Extensions")
    && stdout.includes("latest_log=")
    && stdout.includes("Symphony")
    && stdout.includes("WARN missing_workflow_file");
  return ok
    ? { name: "CLI doctor reports local readiness, latest logs, and Symphony status", status: "pass", message: "swarm doctor prints shared diagnostics and exits cleanly for warning-only states" }
    : {
        name: "CLI doctor reports local readiness, latest logs, and Symphony status",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkLogsCliBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawn, spawnSync } from "node:child_process";

const home = resolve(tmpdir(), "swarm-logs-cli-eval");
rmSync(home, { recursive: true, force: true });
mkdirSync(join(home, "logs"), { recursive: true });
writeFileSync(join(home, "logs", "chat-2026-05-10T00-00-00-000Z-one.log"), "line-a\\nline-b\\nline-c\\n", "utf8");
writeFileSync(join(home, "logs", "chat-2026-05-10T00-00-01-000Z-two.log"), "line-1\\nline-2\\nline-3\\n", "utf8");
utimesSync(join(home, "logs", "chat-2026-05-10T00-00-00-000Z-one.log"), new Date("2026-05-10T00:00:00.000Z"), new Date("2026-05-10T00:00:00.000Z"));
utimesSync(join(home, "logs", "chat-2026-05-10T00-00-01-000Z-two.log"), new Date("2026-05-10T00:00:01.000Z"), new Date("2026-05-10T00:00:01.000Z"));
utimesSync(join(home, "logs", "chat-2026-05-10T00-00-00-000Z-one.log"), new Date("2026-05-10T00:00:00.000Z"), new Date("2026-05-10T00:00:00.000Z"));
utimesSync(join(home, "logs", "chat-2026-05-10T00-00-01-000Z-two.log"), new Date("2026-05-10T00:00:01.000Z"), new Date("2026-05-10T00:00:01.000Z"));

const listed = spawnSync(process.execPath, ["./dist/index.js", "logs"], {
  cwd: process.cwd(),
  env: { ...process.env, SWARM_HOME: home },
  encoding: "utf8",
  timeout: 10000
});
const tailed = spawnSync(process.execPath, ["./dist/index.js", "logs", "latest", "--tail", "2"], {
  cwd: process.cwd(),
  env: { ...process.env, SWARM_HOME: home },
  encoding: "utf8",
  timeout: 10000
});
console.log(JSON.stringify({
  listed: { status: listed.status, stdout: listed.stdout, stderr: listed.stderr },
  tailed: { status: tailed.status, stdout: tailed.stdout, stderr: tailed.stderr }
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
    tailed?: { status?: number | null; stdout?: string; stderr?: string };
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // fall through
  }
  const listOut = parsed.listed?.stdout ?? "";
  const tailOut = parsed.tailed?.stdout ?? "";
  const ok = result.status === 0
    && parsed.listed?.status === 0
    && parsed.tailed?.status === 0
    && listOut.includes("Swarm Logs")
    && listOut.includes("chat-2026-05-10T00-00-01-000Z-two.log")
    && tailOut.includes("Log:")
    && tailOut.includes("line-2")
    && tailOut.includes("line-3")
    && !tailOut.includes("line-1");
  return ok
    ? { name: "CLI logs lists recent files and tails the latest match", status: "pass", message: "swarm logs promotes ~/.swarm/logs into a usable CLI surface" }
    : {
        name: "CLI logs lists recent files and tails the latest match",
        status: "fail",
      message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkHeadlessResumeCliBehavior(root: string): EvalCaseResult {
  const script = `
import { createServer } from "node:http";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";

const home = resolve(tmpdir(), "swarm-headless-resume-cli-eval");
rmSync(home, { recursive: true, force: true });
mkdirSync(join(home, "state"), { recursive: true });
mkdirSync(join(home, "logs"), { recursive: true });
const workspace = join(home, "workspace");
mkdirSync(workspace, { recursive: true });

let chatRequests = 0;
const server = createServer(async (request, response) => {
  if (request.method !== "POST") {
    response.statusCode = 404;
    response.end("not found");
    return;
  }
  chatRequests += 1;
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify({
    id: "chatcmpl_eval_resume",
    object: "chat.completion",
    created: 0,
    model: "mock-model",
    choices: [
      {
        index: 0,
        finish_reason: "stop",
        message: {
          role: "assistant",
          content: JSON.stringify({
            status: "completed",
            summary: "Resume completed.",
            message: "Resume completed.",
            files_touched: [],
            next_actions: [],
            tool_calls: []
          })
        }
      }
    ],
    usage: {
      prompt_tokens: 10,
      completion_tokens: 10,
      total_tokens: 20
    }
  }));
});
await new Promise((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
const address = server.address();
const port = typeof address === "object" && address ? address.port : 0;
process.env.SWARM_HOME = home;

async function runCommand(args) {
  const child = spawn(process.execPath, args, {
    cwd: process.cwd(),
    env: { ...process.env, SWARM_HOME: home },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr?.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  const timeout = setTimeout(() => child.kill("SIGTERM"), 20_000);
  const status = await new Promise((resolvePromise) => {
    child.once("close", (code) => resolvePromise(code));
    child.once("error", () => resolvePromise(null));
  });
  clearTimeout(timeout);
  return { status, stdout, stderr };
}

writeFileSync(join(home, "settings.json"), JSON.stringify({
  version: 1,
  models: {
    defaultProvider: "mock",
    planner: "mock/mock-model",
    worker: "mock/mock-model",
    aggregator: "mock/mock-model",
    apiKeyEnv: "",
    maxOutputTokens: null
  },
  providers: {
    mock: {
      id: "mock",
      name: "Mock",
      protocol: "openai-chat-completions",
      baseURL: "http://127.0.0.1:" + port + "/v1",
      modelListProtocol: "none",
      apiKeyEnv: "MOCK_API_KEY",
      apiKeyRequired: false,
      auth: "none",
      custom: true,
      models: {
        "mock-model": { name: "Mock Model", default: true }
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
  primaryProvider: "mock",
  primaryApiKey: "",
  providerApiKeys: {},
  modelProviderApiKeys: { openai: "" },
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

const planLease = runtime.workspaceLeaseStore.createForLocalSession({ session_id: "sess_cli_plan", workspace });
runtime.sessionStore.create({
  swarm_id: "swarm_sess_cli_plan",
  session_id: "sess_cli_plan",
  user_request_id: "user_req_plan",
  source: sessionSource("sess_cli_plan", "Stored plan"),
  workspace_lease_id: planLease.lease_id,
  objective: "Apply the stored patch",
  status: "created",
  coordinator: { agent_id: "main_swarm", role: "controller" },
  participants: [],
  created_at: "2026-05-10T00:00:00.000Z",
  updated_at: "2026-05-10T00:00:00.000Z",
  policy
});
runtime.sessionStore.setPlan("sess_cli_plan", {
  objective: "Apply the stored patch",
  summary: "Write one target file.",
  intent: "modify_workspace",
  tasks: [
    {
      task_id: "task_write",
      title: "Write target file",
      description: "Persist the stored patch.",
      objective: "Write src/out.ts",
      type: "tool_call",
      status: "pending",
      required_capabilities: ["Write"],
      inputs: {
        action: "Write",
        path: "src/out.ts",
        content: "export const value = 1;\\n"
      },
      expected_output: { format: "text" }
    }
  ]
});

const continueLease = runtime.workspaceLeaseStore.createForLocalSession({ session_id: "sess_cli_continue", workspace });
runtime.sessionStore.create({
  swarm_id: "swarm_sess_cli_continue",
  session_id: "sess_cli_continue",
  user_request_id: "user_req_continue",
  source: sessionSource("sess_cli_continue", "Continue target"),
  workspace_lease_id: continueLease.lease_id,
  objective: "Finish the queued verification",
  status: "completed",
  coordinator: { agent_id: "main_swarm", role: "controller" },
  participants: [],
  created_at: "2026-05-10T00:01:00.000Z",
  updated_at: "2026-05-10T00:01:00.000Z",
  policy
});
runtime.sessionStore.setFinalOutput("sess_cli_continue", "Verification was partially complete.", "completed");
runtime.sessionStore.setFinalOutcome("sess_cli_continue", {
  changed_files: [],
  intermediate_artifacts: [],
  tests_run: ["npm run check"],
  final_summary: "Verification was partially complete."
});
runtime.dispose();

const continued = await runCommand(["./dist/index.js", "sessions", "continue", "tighten verification", "--workspace", workspace, "--json", "--max-turns", "1"]);
const rejected = await runCommand(["./dist/index.js", "sessions", "resume", "sess_cli_plan", "focus on the flaky tests", "--workspace", workspace, "--json"]);
const stored = await runCommand(["./dist/index.js", "sessions", "resume", "sess_cli_plan", "--workspace", workspace, "--json"]);
await new Promise((resolvePromise) => server.close(resolvePromise));
console.log(JSON.stringify({
  chatRequests,
  continued: { status: continued.status, stdout: continued.stdout, stderr: continued.stderr },
  rejected: { status: rejected.status, stdout: rejected.stdout, stderr: rejected.stderr },
  stored: { status: stored.status, stdout: stored.stdout, stderr: stored.stderr }
}));
rmSync(home, { recursive: true, force: true });
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 25_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    chatRequests?: number;
    continued?: { status?: number | null; stdout?: string; stderr?: string };
    rejected?: { status?: number | null; stdout?: string; stderr?: string };
    stored?: { status?: number | null; stdout?: string; stderr?: string };
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // fall through
  }
  let continuedReport: Record<string, unknown> = {};
  let storedReport: Record<string, unknown> = {};
  try {
    continuedReport = JSON.parse(parsed.continued?.stdout ?? "{}") as Record<string, unknown>;
  } catch {
    // fall through
  }
  try {
    storedReport = JSON.parse(parsed.stored?.stdout ?? "{}") as Record<string, unknown>;
  } catch {
    // fall through
  }
  const continuedPreflight = continuedReport.resume_preflight as
    | { command?: string; route?: string; instruction?: string }
    | undefined;
  const storedPreflight = storedReport.resume_preflight as
    | { command?: string; route?: string; instruction?: string }
    | undefined;
  const storedTelemetry = storedReport.telemetry as
    | { llm?: { calls?: number } }
    | undefined;
  const storedError = storedReport.error as { message?: string } | undefined;
  const ok = result.status === 0
    && (parsed.chatRequests ?? 0) >= 1
    && parsed.continued?.status === 0
    && continuedReport.operation === "continue"
    && continuedReport.resume_session_id === "sess_cli_continue"
    && continuedReport.status === "completed"
    && continuedPreflight?.command === "continue"
    && continuedPreflight?.route === "coding_loop"
    && continuedPreflight?.instruction === "tighten verification"
    && parsed.rejected?.status === 1
    && (parsed.rejected?.stderr ?? "").includes("Cannot apply a new instruction while resuming stored plan sess_cli_plan")
    && (parsed.rejected?.stderr ?? "").includes("/fork sess_cli_plan <message>")
    && parsed.stored?.status === 1
    && storedReport.operation === "resume"
    && storedReport.resume_session_id === "sess_cli_plan"
    && storedReport.status === "failed"
    && storedPreflight?.command === "resume"
    && storedPreflight?.route === "stored_plan"
    && storedPreflight?.instruction === ""
    && (storedTelemetry?.llm?.calls ?? 0) === 0
    && Boolean(storedError?.message?.includes("Headless run requires approval for"));
  return ok
    ? { name: "CLI resume and continue share preflight and stored-plan guardrails", status: "pass", message: "headless resume records the shared preflight, continue stays on the coding loop, and stored plans reject silent instruction overrides" }
    : {
        name: "CLI resume and continue share preflight and stored-plan guardrails",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)} continuedReport=${JSON.stringify(continuedReport)} storedReport=${JSON.stringify(storedReport)}`
      };
}
