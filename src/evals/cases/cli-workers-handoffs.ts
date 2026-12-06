import { spawnSync } from "node:child_process";
import type { EvalCaseResult } from "../helpers.js";

export function checkWorkersAndHandoffsCliBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { SwarmGatewayServer } from "@swarm/gateway";

const dir = mkdtempSync(resolve(tmpdir(), "swarm-workers-handoffs-cli-eval-"));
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

function parseJsonLines(value) {
  return value.split(/\\r?\\n/).filter(Boolean).map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  }).filter(Boolean);
}

function taskPacket(objective, writePolicy, fileScope) {
  return {
    objective,
    agent_spec_id: "coder",
    invocation_mode: "call_subagent",
    persona_snapshot: "coder",
    file_scope: fileScope,
    allowed_tools: ["Read", "Edit"],
    write_policy: writePolicy,
    permission_context: { default_mode: "ask", allow: [], ask: [], deny: [], additional_directories: [] },
    budget: { max_turns: 4, max_tool_calls: 12 },
    expected_output: "Return changed files.",
    return_conditions: ["done"]
  };
}

const gateway = new SwarmGatewayServer({ workspace, databasePath: resolve(home, "state", "swarm.db"), port: 0 });

try {
  const started = await gateway.start();
  const runtimeAny = gateway.runtime;
  const parentSessionId = "collab_cli_parent";
  gateway.runtime.ensureTuiChatSession(parentSessionId);
  runtimeAny["ensureLoopSession"]("collab_cli_child", "Child worker session", parentSessionId, {
    labels: ["worker"],
    mode: "worker_loop",
    source: "worker"
  });
  runtimeAny["ensureLoopSession"]("worker_cli_session", "Live worker session", parentSessionId, {
    labels: ["worker"],
    mode: "worker_loop",
    source: "worker"
  });
  gateway.runtime.ensureTuiChatSession("collab_cli_other");

  gateway.runtime.workerStateStore.create({
    worker_id: "worker_cli_live",
    parent_session_id: parentSessionId,
    capability: "code.edit",
    objective: "Patch the live file.",
    status: "running",
    agent_spec_id: "coder",
    invocation_mode: "call_subagent",
    handoff_id: "handoff_cli_live",
    file_scope: ["src/app.ts"],
    tool_budget: { max_turns: 4, max_tool_calls: 12 },
    task_packet: taskPacket("Patch the live file.", "scoped_write", ["src/app.ts"])
  });
  gateway.runtime.workerStateStore.setResult({
    worker_id: "worker_cli_live",
    status: "running",
    worker_session_id: "worker_cli_session",
    last_result: "Still working."
  });
  gateway.runtime.workerStateStore.create({
    worker_id: "worker_cli_continue",
    parent_session_id: "collab_cli_child",
    capability: "code.review",
    objective: "Rerun verification.",
    status: "completed",
    agent_spec_id: "reviewer",
    invocation_mode: "call_subagent",
    file_scope: ["src/verify.ts"],
    tool_budget: { max_turns: 4, max_tool_calls: 12 },
    task_packet: taskPacket("Rerun verification.", "scoped_write", ["src/verify.ts"])
  });
  gateway.runtime.workerStateStore.create({
    worker_id: "worker_cli_stop",
    parent_session_id: parentSessionId,
    capability: "code.research",
    objective: "Wait for slot.",
    status: "pending",
    agent_spec_id: "researcher",
    invocation_mode: "call_subagent",
    file_scope: [],
    tool_budget: { max_turns: 4, max_tool_calls: 12 },
    task_packet: taskPacket("Wait for slot.", "read_only", [])
  });
  gateway.runtime.workerStateStore.create({
    worker_id: "worker_cli_other",
    parent_session_id: "collab_cli_other",
    capability: "code.edit",
    objective: "Unrelated worker.",
    status: "completed",
    agent_spec_id: "coder",
    invocation_mode: "call_subagent",
    file_scope: ["src/other.ts"],
    tool_budget: { max_turns: 4, max_tool_calls: 12 },
    task_packet: taskPacket("Unrelated worker.", "scoped_write", ["src/other.ts"])
  });

  gateway.runtime.handoffStore.create({
    handoff_id: "handoff_cli_live",
    worker_id: "worker_cli_live",
    parent_session_id: parentSessionId,
    source_agent: "main_swarm",
    target_agent_spec_id: "handoff_specialist",
    reason: "Own the patch segment.",
    task_packet: taskPacket("Own the patch segment.", "scoped_write", ["src/lib.ts"])
  });
  gateway.runtime.handoffStore.create({
    handoff_id: "handoff_cli_child",
    worker_id: "worker_cli_continue",
    parent_session_id: "collab_cli_child",
    source_agent: "main_swarm",
    target_agent_spec_id: "handoff_specialist",
    reason: "Review child flow.",
    task_packet: taskPacket("Review child flow.", "read_only", [])
  });
  gateway.runtime.handoffStore.finish({
    handoff_id: "handoff_cli_child",
    status: "returned",
    result: "Reviewed."
  });
  gateway.runtime.handoffStore.create({
    handoff_id: "handoff_cli_other",
    worker_id: "worker_cli_other",
    parent_session_id: "collab_cli_other",
    source_agent: "main_swarm",
    target_agent_spec_id: "handoff_specialist",
    reason: "Unrelated handoff.",
    task_packet: taskPacket("Unrelated handoff.", "scoped_write", ["src/other.ts"])
  });
  gateway.runtime.workerStateStore.create({
    worker_id: "worker_cli_watch",
    parent_session_id: parentSessionId,
    capability: "code.edit",
    objective: "Patch the watch file.",
    status: "running",
    agent_spec_id: "coder",
    invocation_mode: "call_subagent",
    handoff_id: "handoff_cli_watch",
    file_scope: ["src/watch.ts"],
    tool_budget: { max_turns: 4, max_tool_calls: 12 },
    task_packet: taskPacket("Patch the watch file.", "scoped_write", ["src/watch.ts"])
  });
  gateway.runtime.handoffStore.create({
    handoff_id: "handoff_cli_watch",
    worker_id: "worker_cli_watch",
    parent_session_id: parentSessionId,
    source_agent: "main_swarm",
    target_agent_spec_id: "handoff_specialist",
    reason: "Own the watch patch segment.",
    task_packet: taskPacket("Own the watch patch segment.", "scoped_write", ["src/watch.ts"])
  });

  const continueCalls = [];
  gateway.runtime.continueAgent = async (workerId, message) => {
    continueCalls.push({ worker_id: workerId, message });
    return {
      action: "agent.delegate",
      status: "success",
      summary: "continued " + workerId
    };
  };

  const workerWatch = runCli([
    "./dist/index.js",
    "workers",
    "watch",
    "worker_cli_watch",
    "--gateway-url",
    started.url,
    "--workspace",
    workspace
  ]);
  const handoffWatch = runCli([
    "./dist/index.js",
    "handoffs",
    "watch",
    "handoff_cli_watch",
    "--gateway-url",
    started.url,
    "--workspace",
    workspace,
    "--protocol",
    "runtime",
    "--jsonl"
  ]);
  setTimeout(() => {
    runtimeAny["ensureLoopSession"]("worker_watch_session", "Worker watch session", parentSessionId, {
      labels: ["worker"],
      mode: "worker_loop",
      source: "worker"
    });
    const runningWatchWorker = gateway.runtime.workerStateStore.setResult({
      worker_id: "worker_cli_watch",
      status: "running",
      worker_session_id: "worker_watch_session",
      last_result: "Attached worker session."
    });
    gateway.runtime.events.emitEvent({
      type: "worker",
      worker: runningWatchWorker,
      status: runningWatchWorker.status,
      message: "Worker session attached."
    });
    gateway.runtime.events.emitEvent({
      type: "handoff_message",
      session_id: parentSessionId,
      handoff_id: "handoff_cli_watch",
      worker_id: "worker_cli_watch",
      message: "Continue through the focused patch plan."
    });
    gateway.runtime.events.emitEvent({
      type: "loop_activity",
      session_id: "worker_watch_session",
      phase: "running_tool",
      message: "Editing watch file",
      tool: "file.edit",
      task_id: "watch_worker_task",
      status: "running",
      summary: "patching src/watch.ts"
    });
    gateway.runtime.events.emitEvent({
      type: "tool_result",
      session_id: "worker_watch_session",
      task_id: "watch_worker_task",
      title: "Patch watch file",
      action: "file.edit",
      summary: "patched src/watch.ts",
      status: "success",
      write_policy: "scoped_write",
      file_scope: ["src/watch.ts"]
    });
  }, 700);
  setTimeout(() => {
    const completedWatchWorker = gateway.runtime.workerStateStore.setResult({
      worker_id: "worker_cli_watch",
      status: "completed",
      worker_session_id: "worker_watch_session",
      last_result: "Patch applied.",
      outcome: {
        changed_files: ["src/watch.ts"],
        tests_run: ["npm run check"],
        intermediate_artifacts: [],
        final_summary: "Patch applied."
      }
    });
    gateway.runtime.events.emitEvent({
      type: "worker",
      worker: completedWatchWorker,
      status: completedWatchWorker.status,
      message: "Patch applied."
    });
    const returnedWatchHandoff = gateway.runtime.handoffStore.finish({
      handoff_id: "handoff_cli_watch",
      status: "returned",
      result: "Patch applied."
    });
    gateway.runtime.events.emitEvent({
      type: "handoff_returned",
      handoff: returnedWatchHandoff,
      result: "Patch applied."
    });
    gateway.runtime.events.emitEvent({
      type: "final",
      session_id: "worker_watch_session",
      content: "worker watch completed",
      status: "completed",
      outcome: {
        changed_files: ["src/watch.ts"],
        tests_run: ["npm run check"],
        intermediate_artifacts: [],
        final_summary: "worker watch completed"
      }
    });
  }, 850);
  const workerWatchResult = await workerWatch;
  const handoffWatchResult = await handoffWatch;
  const handoffWatchLines = parseJsonLines(handoffWatchResult.stdout);

  const workersList = await runCli(["./dist/index.js", "workers", "--session", parentSessionId, "--workspace", workspace, "--json"]);
  const workerShow = await runCli(["./dist/index.js", "workers", "show", "worker_cli_live", "--workspace", workspace, "--json"]);
  const workerStop = await runCli(["./dist/index.js", "workers", "stop", "worker_cli_stop", "--gateway-url", started.url, "--workspace", workspace, "--json"]);
  const workerContinue = await runCli(["./dist/index.js", "workers", "continue", "worker_cli_continue", "rerun", "verification", "--gateway-url", started.url, "--workspace", workspace, "--json"]);
  const handoffList = await runCli(["./dist/index.js", "handoffs", "--session", parentSessionId, "--workspace", workspace, "--json"]);
  const handoffShow = await runCli(["./dist/index.js", "handoffs", "show", "handoff_cli_live", "--workspace", workspace, "--json"]);
  const takeBack = await runCli(["./dist/index.js", "handoffs", "take-back", "handoff_cli_live", "--gateway-url", started.url, "--workspace", workspace, "--json"]);

  console.log(JSON.stringify({
    workerWatch: { status: workerWatchResult.status, signal: workerWatchResult.signal, stdout: workerWatchResult.stdout, stderr: workerWatchResult.stderr },
    handoffWatch: { status: handoffWatchResult.status, signal: handoffWatchResult.signal, stderr: handoffWatchResult.stderr, lines: handoffWatchLines },
    workersList: { status: workersList.status, json: parseJson(workersList.stdout), stderr: workersList.stderr },
    workerShow: { status: workerShow.status, json: parseJson(workerShow.stdout), stderr: workerShow.stderr },
    workerStop: { status: workerStop.status, json: parseJson(workerStop.stdout), stderr: workerStop.stderr },
    workerContinue: { status: workerContinue.status, json: parseJson(workerContinue.stdout), stderr: workerContinue.stderr },
    handoffList: { status: handoffList.status, json: parseJson(handoffList.stdout), stderr: handoffList.stderr },
    handoffShow: { status: handoffShow.status, json: parseJson(handoffShow.stdout), stderr: handoffShow.stderr },
    takeBack: { status: takeBack.status, json: parseJson(takeBack.stdout), stderr: takeBack.stderr },
    continueCalls,
    finalStatuses: {
      workerStop: gateway.runtime.workerStateStore.get("worker_cli_stop")?.status,
      workerLive: gateway.runtime.workerStateStore.get("worker_cli_live")?.status,
      handoffLive: gateway.runtime.handoffStore.get("handoff_cli_live")?.status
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
    timeout: 25_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    workerWatch?: { status?: number | null; signal?: string | null; stdout?: string; stderr?: string };
    handoffWatch?: { status?: number | null; signal?: string | null; stderr?: string; lines?: Array<{ type?: string; protocol?: string; stream_role?: string; worker_session_id?: string; status?: string; data?: { event?: { type?: string } } }> };
    workersList?: { status?: number | null; json?: { summary?: { total?: number }; workers?: Array<{ worker_id?: string; parent_session_id?: string }> } | null; stderr?: string };
    workerShow?: { status?: number | null; json?: { worker?: { worker_id?: string }; worker_contract?: { write_policy?: string }; worker_session?: { session_id?: string; parent_session_id?: string } } | null; stderr?: string };
    workerStop?: { status?: number | null; json?: { action?: string; worker_id?: string; status?: string } | null; stderr?: string };
    workerContinue?: { status?: number | null; json?: { action?: string; worker_id?: string; message?: string; result?: { summary?: string } } | null; stderr?: string };
    handoffList?: { status?: number | null; json?: { summary?: { total?: number }; handoffs?: Array<{ handoff_id?: string; parent_session_id?: string }> } | null; stderr?: string };
    handoffShow?: { status?: number | null; json?: { handoff?: { handoff_id?: string }; handoff_contract?: { write_policy?: string; file_scope?: string[] } } | null; stderr?: string };
    takeBack?: { status?: number | null; json?: { action?: string; handoff_id?: string; worker_id?: string; status?: string } | null; stderr?: string };
    continueCalls?: Array<{ worker_id?: string; message?: string }>;
    finalStatuses?: { workerStop?: string; workerLive?: string; handoffLive?: string };
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // fall through
  }
  const handoffWatchLines = parsed.handoffWatch?.lines ?? [];
  const handoffWatchStart = handoffWatchLines.find((line) => line.type === "watch_start");
  const handoffWatchAttach = handoffWatchLines.find((line) => line.type === "watch_attach");
  const handoffWatchMessage = handoffWatchLines.find((line) => line.type === "watch_event" && line.data?.event?.type === "handoff_message");
  const handoffWatchFinal = handoffWatchLines.find((line) => line.type === "watch_event" && line.data?.event?.type === "final");
  const handoffWatchEnd = handoffWatchLines.find((line) => line.type === "watch_end");
  const ok = result.status === 0
    && parsed.workerWatch?.status === 0
    && typeof parsed.workerWatch?.stdout === "string"
    && parsed.workerWatch.stdout.includes("Watching Swarm worker")
    && parsed.workerWatch.stdout.includes("worker=worker_cli_watch status=")
    && parsed.workerWatch.stdout.includes("worker_session=worker_watch_session")
    && parsed.workerWatch.stdout.includes("event: handoff_message Continue through the focused patch plan.")
    && parsed.workerWatch.stdout.includes("activity:running_tool Editing watch file")
    && parsed.workerWatch.stdout.includes("task:completed file.edit [success] patched src/watch.ts")
    && parsed.workerWatch.stdout.includes("event: final worker watch completed")
    && parsed.workerWatch.stdout.includes("watch ended: status=completed")
    && parsed.handoffWatch?.status === 0
    && handoffWatchStart?.type === "watch_start"
    && handoffWatchStart?.protocol === "runtime"
    && (
      (handoffWatchAttach?.type === "watch_attach" && handoffWatchAttach?.worker_session_id === "worker_watch_session")
      || handoffWatchStart?.worker_session_id === "worker_watch_session"
    )
    && handoffWatchMessage?.type === "watch_event"
    && handoffWatchMessage?.data?.event?.type === "handoff_message"
    && handoffWatchFinal?.type === "watch_event"
    && handoffWatchFinal?.stream_role === "worker_session"
    && handoffWatchFinal?.data?.event?.type === "final"
    && handoffWatchEnd?.type === "watch_end"
    && handoffWatchEnd?.status === "returned"
    && parsed.workersList?.status === 0
    && parsed.workersList?.json?.summary?.total === 4
    && parsed.workersList?.json?.workers?.some((worker) => worker.worker_id === "worker_cli_live")
    && parsed.workersList?.json?.workers?.some((worker) => worker.worker_id === "worker_cli_continue" && worker.parent_session_id === "collab_cli_child")
    && parsed.workersList?.json?.workers?.some((worker) => worker.worker_id === "worker_cli_stop")
    && parsed.workersList?.json?.workers?.some((worker) => worker.worker_id === "worker_cli_watch")
    && !parsed.workersList?.json?.workers?.some((worker) => worker.worker_id === "worker_cli_other")
    && parsed.workerShow?.status === 0
    && parsed.workerShow?.json?.worker?.worker_id === "worker_cli_live"
    && parsed.workerShow?.json?.worker_contract?.write_policy === "scoped_write"
    && parsed.workerShow?.json?.worker_session?.session_id === "worker_cli_session"
    && parsed.workerShow?.json?.worker_session?.parent_session_id === "collab_cli_parent"
    && parsed.workerStop?.status === 0
    && parsed.workerStop?.json?.action === "stop"
    && parsed.workerStop?.json?.worker_id === "worker_cli_stop"
    && parsed.workerStop?.json?.status === "stop_requested"
    && parsed.workerContinue?.status === 0
    && parsed.workerContinue?.json?.action === "continue"
    && parsed.workerContinue?.json?.worker_id === "worker_cli_continue"
    && parsed.workerContinue?.json?.message === "rerun verification"
    && parsed.workerContinue?.json?.result?.summary === "continued worker_cli_continue"
    && parsed.handoffList?.status === 0
    && parsed.handoffList?.json?.summary?.total === 3
    && parsed.handoffList?.json?.handoffs?.some((handoff) => handoff.handoff_id === "handoff_cli_live")
    && parsed.handoffList?.json?.handoffs?.some((handoff) => handoff.handoff_id === "handoff_cli_child" && handoff.parent_session_id === "collab_cli_child")
    && parsed.handoffList?.json?.handoffs?.some((handoff) => handoff.handoff_id === "handoff_cli_watch")
    && !parsed.handoffList?.json?.handoffs?.some((handoff) => handoff.handoff_id === "handoff_cli_other")
    && parsed.handoffShow?.status === 0
    && parsed.handoffShow?.json?.handoff?.handoff_id === "handoff_cli_live"
    && parsed.handoffShow?.json?.handoff_contract?.write_policy === "scoped_write"
    && parsed.handoffShow?.json?.handoff_contract?.file_scope?.join(",") === "src/lib.ts"
    && parsed.takeBack?.status === 0
    && parsed.takeBack?.json?.action === "take-back"
    && parsed.takeBack?.json?.handoff_id === "handoff_cli_live"
    && parsed.takeBack?.json?.worker_id === "worker_cli_live"
    && parsed.takeBack?.json?.status === "taken_back"
    && parsed.continueCalls?.length === 1
    && parsed.continueCalls[0]?.worker_id === "worker_cli_continue"
    && parsed.continueCalls[0]?.message === "rerun verification"
    && parsed.finalStatuses?.workerStop === "stopped"
    && parsed.finalStatuses?.workerLive === "stopped"
    && parsed.finalStatuses?.handoffLive === "taken_back";
  return ok
    ? { name: "CLI workers and handoffs surface collaboration contracts, watch streams, and live control", status: "pass", message: "swarm workers and swarm handoffs expose session-family scoped contracts locally, follow live work over the Gateway, and bridge stop/continue/take-back control" }
    : {
        name: "CLI workers and handoffs surface collaboration contracts, watch streams, and live control",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}
