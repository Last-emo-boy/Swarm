import { spawnSync } from "node:child_process";
import type { EvalCaseResult } from "../helpers.js";

export function checkApprovalsCliBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { SwarmGatewayServer } from "@swarm/gateway";

const dir = mkdtempSync(resolve(tmpdir(), "swarm-approvals-cli-eval-"));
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

function approvalRequest(id, sessionId, summary, target) {
  return {
    id,
    session_id: sessionId,
    action: "shell.exec",
    summary,
    detail: summary,
    risk: "shell",
    risk_class: "r3",
    target,
    why_now: "Need approval.",
    predicted_impact: "Runs tests.",
    rollback_plan: "No rollback needed.",
    permission_name: "Bash",
    permission_rule: "Bash(npm test*)"
  };
}

const gateway = new SwarmGatewayServer({ workspace, databasePath: resolve(home, "state", "swarm.db"), port: 0 });

try {
  const started = await gateway.start();
  const sessionId = "approval_cli_parent";
  gateway.runtime.ensureTuiChatSession(sessionId);
  gateway.runtime["ensureLoopSession"]("approval_cli_child", "Worker approval session", sessionId, {
    labels: ["worker"],
    mode: "worker_loop",
    source: "worker"
  });
  gateway.runtime.ensureTuiChatSession("approval_cli_other");

  const pending = approvalRequest("approval_cli_pending", sessionId, "Pending approval", "npm test");
  const approved = approvalRequest("approval_cli_done", sessionId, "Approved approval", "npm run lint");
  const workerPending = approvalRequest("approval_cli_worker", "approval_cli_child", "Worker approval", "npm run worker");
  const otherPending = approvalRequest("approval_cli_other_pending", "approval_cli_other", "Other approval", "npm run other");

  gateway.runtime.approvalStore.upsert(pending, "pending");
  gateway.runtime.approvalStore.upsert(approved, "approved");
  gateway.runtime.approvalStore.upsert(workerPending, "pending");
  gateway.runtime.approvalStore.upsert(otherPending, "pending");

  gateway.pendingApprovals.set(pending.id, {
    request: pending,
    created_at: new Date().toISOString(),
    resolve: (allowed) => gateway.runtime.approvalStore.upsert(pending, allowed ? "approved" : "denied")
  });
  gateway.pendingApprovals.set(workerPending.id, {
    request: workerPending,
    created_at: new Date().toISOString(),
    resolve: (allowed) => gateway.runtime.approvalStore.upsert(workerPending, allowed ? "approved" : "denied")
  });
  gateway.pendingApprovals.set(otherPending.id, {
    request: otherPending,
    created_at: new Date().toISOString(),
    resolve: (allowed) => gateway.runtime.approvalStore.upsert(otherPending, allowed ? "approved" : "denied")
  });

  const localList = await runCli(["./dist/index.js", "approvals", "--workspace", workspace, "--json"]);
  const localSession = await runCli(["./dist/index.js", "approvals", "--session", sessionId, "--workspace", workspace, "--json"]);
  const localShow = await runCli(["./dist/index.js", "approvals", "show", "approval_cli_worker", "--workspace", workspace, "--json"]);
  const gatewayPending = await runCli(["./dist/index.js", "approvals", "pending", "--session", sessionId, "--gateway-url", started.url, "--workspace", workspace, "--json"]);
  const gatewayShow = await runCli(["./dist/index.js", "approvals", "show", "approval_cli_pending", "--gateway-url", started.url, "--workspace", workspace, "--json"]);
  const approve = await runCli(["./dist/index.js", "approvals", "approve", "approval_cli_pending", "--gateway-url", started.url, "--workspace", workspace, "--json"]);
  const deny = await runCli(["./dist/index.js", "approvals", "deny", "approval_cli_worker", "--gateway-url", started.url, "--workspace", workspace, "--json"]);
  const stale = await runCli(["./dist/index.js", "approvals", "approve", "approval_cli_pending", "--gateway-url", started.url, "--workspace", workspace, "--json"]);

  console.log(JSON.stringify({
    localList: { status: localList.status, json: parseJson(localList.stdout), stderr: localList.stderr },
    localSession: { status: localSession.status, json: parseJson(localSession.stdout), stderr: localSession.stderr },
    localShow: { status: localShow.status, json: parseJson(localShow.stdout), stderr: localShow.stderr },
    gatewayPending: { status: gatewayPending.status, json: parseJson(gatewayPending.stdout), stderr: gatewayPending.stderr },
    gatewayShow: { status: gatewayShow.status, json: parseJson(gatewayShow.stdout), stderr: gatewayShow.stderr },
    approve: { status: approve.status, json: parseJson(approve.stdout), stderr: approve.stderr },
    deny: { status: deny.status, json: parseJson(deny.stdout), stderr: deny.stderr },
    stale: { status: stale.status, json: parseJson(stale.stdout), stderr: stale.stderr },
    finalStatuses: {
      pending: gateway.runtime.approvalStore.get("approval_cli_pending")?.status,
      worker: gateway.runtime.approvalStore.get("approval_cli_worker")?.status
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
    localList?: { status?: number | null; json?: { summary?: { total?: number; pending?: number }; approvals?: Array<{ approval_id?: string }> } | null; stderr?: string };
    localSession?: { status?: number | null; json?: { session_id?: string; summary?: { total?: number; pending?: number }; approvals?: Array<{ approval_id?: string; session_id?: string }> } | null; stderr?: string };
    localShow?: { status?: number | null; json?: { approval?: { approval_id?: string; challenge?: { permission_name?: string; permission_rule?: string } } } | null; stderr?: string };
    gatewayPending?: { status?: number | null; json?: { session_id?: string; actionable_approval_ids?: string[]; approvals?: Array<{ approval_id?: string }>; summary?: { actionable_pending?: number } } | null; stderr?: string };
    gatewayShow?: { status?: number | null; json?: { actionable?: boolean; approval?: { approval_id?: string }; pending_request?: { id?: string } } | null; stderr?: string };
    approve?: { status?: number | null; json?: { action?: string; approval_id?: string; status?: string } | null; stderr?: string };
    deny?: { status?: number | null; json?: { action?: string; approval_id?: string; status?: string } | null; stderr?: string };
    stale?: { status?: number | null; json?: { error?: { status?: number; message?: string } } | null; stderr?: string };
    finalStatuses?: { pending?: string; worker?: string };
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // fall through
  }
  const ok = result.status === 0
    && parsed.localList?.status === 0
    && parsed.localList?.json?.summary?.total === 4
    && parsed.localList?.json?.summary?.pending === 3
    && parsed.localList?.json?.approvals?.some((approval) => approval.approval_id === "approval_cli_other_pending")
    && parsed.localSession?.status === 0
    && parsed.localSession?.json?.session_id === "approval_cli_parent"
    && parsed.localSession?.json?.summary?.total === 3
    && parsed.localSession?.json?.summary?.pending === 2
    && parsed.localSession?.json?.approvals?.some((approval) => approval.approval_id === "approval_cli_worker" && approval.session_id === "approval_cli_child")
    && !parsed.localSession?.json?.approvals?.some((approval) => approval.approval_id === "approval_cli_other_pending")
    && parsed.localShow?.status === 0
    && parsed.localShow?.json?.approval?.approval_id === "approval_cli_worker"
    && parsed.localShow?.json?.approval?.challenge?.permission_name === "Bash"
    && parsed.localShow?.json?.approval?.challenge?.permission_rule === "Bash(npm test*)"
    && parsed.gatewayPending?.status === 0
    && parsed.gatewayPending?.json?.session_id === "approval_cli_parent"
    && parsed.gatewayPending?.json?.summary?.actionable_pending === 2
    && parsed.gatewayPending?.json?.actionable_approval_ids?.includes("approval_cli_pending")
    && parsed.gatewayPending?.json?.actionable_approval_ids?.includes("approval_cli_worker")
    && !parsed.gatewayPending?.json?.actionable_approval_ids?.includes("approval_cli_other_pending")
    && parsed.gatewayPending?.json?.approvals?.every((approval) => approval.approval_id !== "approval_cli_other_pending")
    && parsed.gatewayShow?.status === 0
    && parsed.gatewayShow?.json?.actionable === true
    && parsed.gatewayShow?.json?.approval?.approval_id === "approval_cli_pending"
    && parsed.gatewayShow?.json?.pending_request?.id === "approval_cli_pending"
    && parsed.approve?.status === 0
    && parsed.approve?.json?.action === "approve"
    && parsed.approve?.json?.approval_id === "approval_cli_pending"
    && parsed.approve?.json?.status === "approved"
    && parsed.deny?.status === 0
    && parsed.deny?.json?.action === "deny"
    && parsed.deny?.json?.approval_id === "approval_cli_worker"
    && parsed.deny?.json?.status === "denied"
    && parsed.stale?.status === 1
    && parsed.stale?.json?.error?.status === 409
    && parsed.stale?.json?.error?.message?.includes("not pending")
    && parsed.finalStatuses?.pending === "approved"
    && parsed.finalStatuses?.worker === "denied";
  return ok
    ? { name: "CLI approvals inspect persisted records and answer live Gateway approvals", status: "pass", message: "swarm approvals bridges local approval history with actionable Gateway decisions and preserves session-family scoping" }
    : {
        name: "CLI approvals inspect persisted records and answer live Gateway approvals",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}
