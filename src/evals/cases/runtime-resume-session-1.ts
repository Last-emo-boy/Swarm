import { existsSync, readFileSync } from "node:fs";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { SwarmRuntime } from "@swarm/runtime";
import { type EvalCaseResult, evalTaskPacket } from "../helpers.js";

export function checkEphemeralWorkerPersonaPersistenceBehavior(root: string): EvalCaseResult {
  const runtimePath = resolve(root, "packages/runtime/src/runtime.ts");
  if (!existsSync(runtimePath)) {
    return { name: "worker persona brief stays out of durable recall", status: "fail", message: "src/runtime/runtime.ts missing" };
  }
  const content = readFileSync(runtimePath, "utf8");
  const requiredDurableWrites = [
    "const durableTaskPacket = stripEphemeralAgentPersona(taskPacket);",
    "task_packet: durableTaskPacket",
    "decision: durableDecision",
    "sessionObjective: request.task",
    "task_packet: stripEphemeralAgentPersona(event.task_packet)",
    "resource: { worker_id: event.worker.worker_id, task_packet: stripEphemeralAgentPersona(event.task_packet) }"
  ];
  const missing = requiredDurableWrites.filter((needle) => !content.includes(needle));
  const workerContextStart = content.indexOf('if (event.type === "agent_run_started")');
  const workerContextEnd = content.indexOf('if (event.type === "agent_run_completed")', workerContextStart);
  const workerContextBlock = workerContextStart >= 0 && workerContextEnd > workerContextStart
    ? content.slice(workerContextStart, workerContextEnd)
    : "";
  const durableRecallHasPersona = workerContextBlock.includes("persona_brief");
  const ok = missing.length === 0 && !durableRecallHasPersona;
  return ok
    ? { name: "worker persona brief stays out of durable recall", status: "pass", message: "worker task packets are stripped before durable stores and session context omits persona_brief" }
    : { name: "worker persona brief stays out of durable recall", status: "fail", message: `missing=${missing.join(",") || "none"} durableRecallHasPersona=${durableRecallHasPersona}` };
}

export function checkAgentContinuationFreshnessBehavior(root: string): EvalCaseResult {
  const runtime = readFileSync(resolve(root, "packages/runtime/src/runtime.ts"), "utf8")
    + readFileSync(resolve(root, "src/runtime/agent-task-construction.ts"), "utf8");
  const tui = readFileSync(resolve(root, "packages/tui/src/SwarmChatApp.tsx"), "utf8");
  const runtimeChecks = [
    "renderWorkspaceFreshnessContract",
    "Treat previous task packets, compacted memory, and worker results as historical clues, not current facts.",
    "Before editing or giving a code-state conclusion, refresh the current workspace",
    "If refreshed facts differ from memory, follow the current workspace state",
    "const workspaceFreshness = this.renderWorkspaceFreshnessContract",
    "taskPacket.relevant_context = [",
    "reason: \"resuming a previous WorkSession\"",
    "fileScope: snapshot.changed_files",
    "Historical memory and prior worker results are hints only."
  ];
  const tuiChecks = [
    "return runtime.buildResumePrompt"
  ];
  const missing = [
    ...runtimeChecks.filter((needle) => !runtime.includes(needle)).map((needle) => `runtime:${needle}`),
    ...tuiChecks.filter((needle) => !tui.includes(needle)).map((needle) => `tui:${needle}`)
  ];
  return missing.length === 0
    ? { name: "agent continuation refreshes stale workspace memory", status: "pass", message: "resume, worker continuation, and spawned agents receive a freshness contract before relying on old memory" }
    : { name: "agent continuation refreshes stale workspace memory", status: "fail", message: `missing=${missing.join("; ")}` };
}

export function checkWorkerContinuationTranscriptBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { SwarmRuntime } from "@swarm/runtime";

const dir = mkdtempSync(resolve(tmpdir(), "swarm-worker-continuation-transcript-eval-"));
const workspace = resolve(dir, "workspace");
mkdirSync(workspace, { recursive: true });
const runtime = new SwarmRuntime({ swarmTools: false, databasePath: resolve(dir, "swarm.db"), workspace });

try {
  runtime.ensureTuiChatSession("worker_cont_parent");
  runtime["ensureLoopSession"]("worker_prior_session", "Previous worker investigation", "worker_cont_parent", {
    labels: ["worker"],
    mode: "worker_loop",
    source: "worker"
  });
  runtime.sessionContextStore.append({
    session_id: "worker_cont_parent",
    kind: "summary",
    role: "system",
    content: "Parent memory: keep edits scoped to src/runtime/runtime.ts."
  });
  runtime.sessionContextStore.append({
    session_id: "worker_prior_session",
    kind: "tool_result",
    role: "tool",
    content: "Read src/runtime/runtime.ts and found approval drift in worker spawn flow."
  });
  runtime.sessionContextStore.append({
    session_id: "worker_prior_session",
    kind: "summary",
    role: "system",
    content: "Previous worker conclusion: snapshot permissions before spawn decision."
  });
  runtime.workerStateStore.create({
    worker_id: "worker_cont_eval",
    parent_session_id: "worker_cont_parent",
    capability: "code.edit",
    objective: "Patch the runtime permission flow with a focused worker continuation that reuses prior transcript evidence.",
    status: "completed",
    agent_spec_id: "coder",
    invocation_mode: "call_subagent",
    file_scope: ["packages/runtime/src/runtime.ts", "src/runtime/agent-specs.ts"],
    tool_budget: { max_turns: 4, max_tool_calls: 12 },
    task_packet: {
      objective: "Patch the runtime permission flow with a focused worker continuation that reuses prior transcript evidence.",
      agent_spec_id: "coder",
      invocation_mode: "call_subagent",
      persona_snapshot: "coder",
      file_scope: ["packages/runtime/src/runtime.ts", "src/runtime/agent-specs.ts"],
      allowed_tools: ["Read", "Edit"],
      write_policy: "scoped_write",
      permission_context: { default_mode: "ask", allow: [], ask: [], deny: [], additional_directories: [] },
      budget: { max_turns: 4, max_tool_calls: 12 },
      expected_output: "Return changed files.",
      return_conditions: ["done"]
    }
  });
  runtime.workerStateStore.setResult({
    worker_id: "worker_cont_eval",
    status: "completed",
    worker_session_id: "worker_prior_session",
    last_result: "Prior worker finished the initial investigation."
  });

  const calls = [];
  runtime.provider.generateText = async (input) => {
    const flatten = (value) => Array.isArray(value)
      ? value.map((item) => typeof item === "string" ? item : item?.text ?? "").join("\\n\\n")
      : typeof value === "string"
        ? value
        : value?.text ?? "";
    calls.push({
      purpose: input.usage?.purpose,
      system: flatten(input.system),
      user: flatten(input.user)
    });
    if (input.usage?.purpose === "agent_spawn_decision") {
      return JSON.stringify({
        agent_spec_id: "coder",
        invocation_mode: "call_subagent",
        reason: "Continue the previous worker.",
        confidence: 0.98,
        display_name: "Ada",
        role_title: "Patch Analyst",
        persona_brief: "Be precise and grounded in prior evidence."
      });
    }
    return JSON.stringify({
      status: "completed",
      summary: "continuation complete",
      message: "continuation complete",
      files_touched: [],
      next_actions: [],
      tool_calls: []
    });
  };

  const result = await runtime.continueAgent("worker_cont_eval", "Continue the runtime permission-flow patch using the prior worker transcript, refresh the current files, and finish the bounded edit with evidence.");
  const workerPrompt = calls.find((call) => call.purpose === "worker_coding_loop");
  const spawnDecision = calls.find((call) => call.purpose === "agent_spawn_decision");
  console.log(JSON.stringify({
    resultStatus: result.status,
    workerPrompt: [workerPrompt?.system, workerPrompt?.user].filter(Boolean).join("\\n\\n"),
    spawnDecisionUser: spawnDecision?.user ?? ""
  }));
} finally {
  runtime.dispose();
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
    resultStatus?: string;
    workerPrompt?: string;
    spawnDecisionUser?: string;
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output for failure reporting.
  }
  const ok = result.status === 0
    && parsed.resultStatus === "success"
    && parsed.workerPrompt?.includes("Parent memory: keep edits scoped to src/runtime/runtime.ts.")
    && parsed.workerPrompt?.includes("Previous worker session transcript (worker_prior_session).")
    && parsed.workerPrompt?.includes("Previous worker conclusion: snapshot permissions before spawn decision.")
    && parsed.spawnDecisionUser?.includes("Previous worker session: worker_prior_session.");
  return ok
    ? { name: "worker continuation reuses prior worker transcript context", status: "pass", message: "continued workers inherit parent durable memory plus the prior worker session transcript instead of only a last-result stub" }
    : {
        name: "worker continuation reuses prior worker transcript context",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkResumeHealthPromptBehavior(root: string): EvalCaseResult {
  const dir = mkdtempSync(resolve(tmpdir(), "swarm-resume-health-eval-"));
  const workspace = resolve(dir, "workspace");
  mkdirSync(workspace, { recursive: true });
  const runtime = new SwarmRuntime({ swarmTools: false, databasePath: resolve(dir, "swarm.db"), workspace });
  try {
    runtime.ensureTuiChatSession("resume_health_eval");
    runtime.runAttemptStore.upsert({
      session_id: "resume_health_eval",
      task_id: "coding_turn_7",
      runner_id: "main_swarm",
      kind: "coding_turn",
      status: "started",
      attempt: 7,
      title: "Coding loop turn"
    });
    runtime.runAttemptStore.upsert({
      session_id: "resume_health_eval",
      task_id: "tool_test",
      runner_id: "code.test",
      kind: "tool_call",
      status: "failed",
      attempt: 0,
      title: "Run tests",
      terminal_reason: "npm test exited 1",
      error_code: "PROCESS_EXIT_NONZERO",
      recovery_suggestion: "Inspect test output and retry narrowly."
    });
    runtime.runAttemptStore.upsert({
      session_id: "resume_health_eval",
      task_id: "tool_read",
      runner_id: "file.read",
      kind: "tool_call",
      status: "completed",
      attempt: 0,
      title: "Read file",
      terminal_reason: "read ok"
    });
    runtime.workerStateStore.create({
      worker_id: "worker_resume_live",
      parent_session_id: "resume_health_eval",
      capability: "code.edit",
      objective: "Patch the file.",
      agent_spec_id: "coder",
      invocation_mode: "call_subagent",
      file_scope: ["src/app.ts"],
      tool_budget: { max_turns: 4, max_tool_calls: 12 },
      task_packet: evalTaskPacket({
        objective: "Patch the file.",
        agent_spec_id: "coder",
        invocation_mode: "call_subagent",
        persona_snapshot: "coder",
        file_scope: ["src/app.ts"],
        allowed_tools: ["Read", "Edit"],
        write_policy: "scoped_write",
        budget: { max_turns: 4, max_tool_calls: 12 },
        expected_output: "Return changed files.",
        return_conditions: ["done"]
      })
    });
    runtime.workerStateStore.create({
      worker_id: "worker_resume_failed",
      parent_session_id: "resume_health_eval",
      capability: "code.review",
      objective: "Review the patch.",
      agent_spec_id: "reviewer",
      invocation_mode: "parallel",
      file_scope: [],
      tool_budget: { max_turns: 3, max_tool_calls: 8 },
      task_packet: evalTaskPacket({
        objective: "Review the patch.",
        agent_spec_id: "reviewer",
        invocation_mode: "parallel",
        persona_snapshot: "reviewer",
        file_scope: [],
        allowed_tools: ["Read", "Grep"],
        write_policy: "read_only",
        budget: { max_turns: 3, max_tool_calls: 8 },
        expected_output: "Return findings.",
        return_conditions: ["done"]
      })
    });
    runtime.workerStateStore.setResult({
      worker_id: "worker_resume_failed",
      status: "failed",
      last_result: "Found a blocking regression."
    });
    runtime.handoffStore.create({
      handoff_id: "handoff_resume_live",
      worker_id: "worker_resume_live",
      parent_session_id: "resume_health_eval",
      source_agent: "main_swarm",
      target_agent_spec_id: "handoff_specialist",
      reason: "Deep focused patching",
      task_packet: evalTaskPacket({
        objective: "Patch the file.",
        agent_spec_id: "handoff_specialist",
        invocation_mode: "handoff",
        persona_snapshot: "handoff specialist",
        file_scope: ["src/app.ts"],
        allowed_tools: ["Read", "Edit"],
        write_policy: "scoped_write",
        budget: { max_turns: 6, max_tool_calls: 18 },
        expected_output: "Return handoff summary.",
        return_conditions: ["returned"]
      })
    });
    const prompt = runtime.buildResumePrompt("resume_health_eval", "continue carefully");
    const ok = prompt.includes("Resume Health")
      && prompt.includes("Open attempts: 1")
      && prompt.includes("coding_turn_7 [coding_turn/started]")
      && prompt.includes("Unresolved failures: 1")
      && prompt.includes("tool_test [tool_call/failed]")
      && prompt.includes("error=PROCESS_EXIT_NONZERO")
      && prompt.includes("Resume Work Contracts")
      && prompt.includes("Active workers: 1")
      && prompt.includes("worker_resume_live [running] coder/call_subagent policy=scoped_write scope=src/app.ts")
      && prompt.includes("Resumable workers: 1")
      && prompt.includes("worker_resume_failed [failed] reviewer/parallel policy=read_only")
      && prompt.includes("Active handoffs: 1")
      && prompt.includes("handoff_resume_live [active] -> handoff_specialist worker=worker_resume_live policy=scoped_write scope=src/app.ts")
      && prompt.includes("Resume instruction: inspect unresolved failures before repeating work");
    return ok
      ? { name: "resume prompt surfaces open attempts, unresolved failures, and worker contracts", status: "pass", message: "buildResumePrompt includes resume health plus active/resumable worker and handoff contracts with write policy and scope" }
      : { name: "resume prompt surfaces open attempts and unresolved failures", status: "fail", message: prompt.slice(0, 1200) };
  } finally {
    runtime.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
}

export function checkResumePreflightReportBehavior(root: string): EvalCaseResult {
  const dir = mkdtempSync(resolve(tmpdir(), "swarm-resume-preflight-eval-"));
  const workspace = resolve(dir, "workspace");
  mkdirSync(workspace, { recursive: true });
  const runtime = new SwarmRuntime({ swarmTools: false, databasePath: resolve(dir, "swarm.db"), workspace });
  try {
    runtime.ensureTuiChatSession("resume_preflight_eval");
    runtime.runAttemptStore.upsert({
      session_id: "resume_preflight_eval",
      task_id: "coding_turn_3",
      runner_id: "main_swarm",
      kind: "coding_turn",
      status: "started",
      attempt: 3,
      title: "Coding loop turn"
    });
    runtime.workerStateStore.create({
      worker_id: "worker_preflight_live",
      parent_session_id: "resume_preflight_eval",
      capability: "code.edit",
      objective: "Patch the file.",
      agent_spec_id: "coder",
      invocation_mode: "parallel",
      file_scope: ["src/app.ts"],
      tool_budget: { max_turns: 4, max_tool_calls: 12 },
      task_packet: evalTaskPacket({
        objective: "Patch the file.",
        agent_spec_id: "coder",
        invocation_mode: "parallel",
        persona_snapshot: "coder",
        file_scope: ["src/app.ts"],
        allowed_tools: ["Read", "Edit"],
        write_policy: "scoped_write",
        budget: { max_turns: 4, max_tool_calls: 12 },
        expected_output: "Return changed files.",
        return_conditions: ["done"]
      })
    });
    const report = runtime.renderResumePreflight({
      sessionId: "resume_preflight_eval",
      instruction: "continue carefully",
      sandboxMode: "read-only",
      command: "continue",
      route: "coding_loop"
    });
    const ok = report.includes("Resume Preflight")
      && report.includes("resume_preflight_eval [running] command=continue route=coding_loop sandbox=read-only")
      && report.includes("Instruction: continue carefully")
      && report.includes("Stored plan: no")
      && report.includes("Freshness")
      && report.includes("preflighting a session resume")
      && report.includes("Resume Health")
      && report.includes("Open attempts: 1")
      && report.includes("Resume Work Contracts")
      && report.includes("worker_preflight_live [running] coder/parallel policy=scoped_write scope=src/app.ts")
      && report.includes("Context Memory");
    return ok
      ? { name: "resume preflight report surfaces route, sandbox, freshness, and worker state", status: "pass", message: "renderResumePreflight summarizes what a continue/resume command is about to do before execution proceeds" }
      : { name: "resume preflight report surfaces route, sandbox, freshness, and worker state", status: "fail", message: report.slice(0, 1200) };
  } finally {
    runtime.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
}

export function checkWorkSnapshotContractBehavior(): EvalCaseResult {
  const dir = mkdtempSync(resolve(tmpdir(), "swarm-work-contract-snapshot-eval-"));
  const workspace = resolve(dir, "workspace");
  mkdirSync(workspace, { recursive: true });
  const runtime = new SwarmRuntime({ swarmTools: false, databasePath: resolve(dir, "swarm.db"), workspace });
  try {
    runtime.ensureTuiChatSession("work_contract_snapshot_eval");
    runtime.workerStateStore.create({
      worker_id: "worker_contract_live",
      parent_session_id: "work_contract_snapshot_eval",
      capability: "code.edit",
      objective: "Patch the file.",
      agent_spec_id: "coder",
      invocation_mode: "call_subagent",
      handoff_id: "handoff_contract_live",
      file_scope: ["src/app.ts"],
      tool_budget: { max_turns: 4, max_tool_calls: 12 },
      task_packet: evalTaskPacket({
        objective: "Patch the file.",
        agent_spec_id: "coder",
        invocation_mode: "call_subagent",
        persona_snapshot: "coder",
        file_scope: ["src/app.ts"],
        allowed_tools: ["Read", "Edit"],
        write_policy: "scoped_write",
        budget: { max_turns: 4, max_tool_calls: 12 },
        expected_output: "Return changed files.",
        return_conditions: ["done"]
      })
    });
    runtime.workerStateStore.create({
      worker_id: "worker_contract_ro",
      parent_session_id: "work_contract_snapshot_eval",
      capability: "code.review",
      objective: "Review the patch.",
      agent_spec_id: "reviewer",
      invocation_mode: "parallel",
      file_scope: [],
      tool_budget: { max_turns: 3, max_tool_calls: 8 },
      task_packet: evalTaskPacket({
        objective: "Review the patch.",
        agent_spec_id: "reviewer",
        invocation_mode: "parallel",
        persona_snapshot: "reviewer",
        file_scope: [],
        allowed_tools: ["Read", "Grep"],
        write_policy: "read_only",
        budget: { max_turns: 3, max_tool_calls: 8 },
        expected_output: "Return findings.",
        return_conditions: ["done"]
      })
    });
    runtime.workerStateStore.setResult({
      worker_id: "worker_contract_ro",
      status: "failed",
      last_result: "Found a blocking regression."
    });
    runtime.workerStateStore.create({
      worker_id: "worker_contract_ws",
      parent_session_id: "work_contract_snapshot_eval",
      capability: "code.rewrite",
      objective: "Refactor the module.",
      agent_spec_id: "maintainer",
      invocation_mode: "parallel",
      file_scope: [],
      tool_budget: { max_turns: 5, max_tool_calls: 15 },
      task_packet: evalTaskPacket({
        objective: "Refactor the module.",
        agent_spec_id: "maintainer",
        invocation_mode: "parallel",
        persona_snapshot: "maintainer",
        file_scope: [],
        allowed_tools: ["Read", "Edit", "Write"],
        write_policy: "workspace_write",
        budget: { max_turns: 5, max_tool_calls: 15 },
        expected_output: "Return changed files.",
        return_conditions: ["done"]
      })
    });
    runtime.handoffStore.create({
      handoff_id: "handoff_contract_live",
      worker_id: "worker_contract_live",
      parent_session_id: "work_contract_snapshot_eval",
      source_agent: "main_swarm",
      target_agent_spec_id: "handoff_specialist",
      reason: "Deep focused patching",
      task_packet: evalTaskPacket({
        objective: "Patch the file.",
        agent_spec_id: "handoff_specialist",
        invocation_mode: "handoff",
        persona_snapshot: "handoff specialist",
        file_scope: ["src/lib.ts"],
        allowed_tools: ["Read", "Edit"],
        write_policy: "scoped_write",
        budget: { max_turns: 6, max_tool_calls: 18 },
        expected_output: "Return handoff summary.",
        return_conditions: ["returned"]
      })
    });
    const snapshot = runtime.getWorkSnapshot("work_contract_snapshot_eval");
    const ok = snapshot.work_contracts.summary.active_workers === 2
      && snapshot.work_contracts.summary.running_workers === 2
      && snapshot.work_contracts.summary.pending_workers === 0
      && snapshot.work_contracts.summary.resumable_workers === 1
      && snapshot.work_contracts.summary.active_handoffs === 1
      && snapshot.work_contracts.summary.read_only === 1
      && snapshot.work_contracts.summary.scoped_write === 1
      && snapshot.work_contracts.summary.workspace_write === 1
      && snapshot.work_contracts.summary.scoped_targets.join(",") === "src/app.ts,src/lib.ts"
      && snapshot.work_contracts.active_workers.some((worker) => worker.worker_id === "worker_contract_live" && worker.write_policy === "scoped_write")
      && snapshot.work_contracts.active_workers.some((worker) => worker.worker_id === "worker_contract_ws" && worker.write_policy === "workspace_write")
      && snapshot.work_contracts.resumable_workers.some((worker) => worker.worker_id === "worker_contract_ro" && worker.write_policy === "read_only")
      && snapshot.work_contracts.active_handoffs.some((handoff) => handoff.handoff_id === "handoff_contract_live" && handoff.write_policy === "scoped_write");
    return ok
      ? { name: "work snapshot exposes stable worker and handoff contracts", status: "pass", message: "getWorkSnapshot groups active/resumable worker contracts and active handoffs with write policy and scope summaries" }
      : { name: "work snapshot exposes stable worker and handoff contracts", status: "fail", message: JSON.stringify(snapshot.work_contracts, null, 2) };
  } finally {
    runtime.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
}

export function checkSessionFamilyApprovalReplayBehavior(): EvalCaseResult {
  const dir = mkdtempSync(resolve(tmpdir(), "swarm-session-family-approval-eval-"));
  const workspace = resolve(dir, "workspace");
  mkdirSync(workspace, { recursive: true });
  const runtime = new SwarmRuntime({ swarmTools: false, databasePath: resolve(dir, "swarm.db"), workspace });
  try {
    runtime.ensureTuiChatSession("approval_family_parent");
    runtime["ensureLoopSession"]("approval_family_child", "Worker child session", "approval_family_parent", {
      labels: ["worker"],
      mode: "worker_loop",
      source: "worker"
    });
    runtime.approvalStore.upsert({
      id: "approval_parent",
      session_id: "approval_family_parent",
      action: "shell.exec",
      summary: "Parent approval",
      detail: "Parent approval",
      risk: "shell",
      risk_class: "r3",
      target: "npm test",
      why_now: "Need approval.",
      predicted_impact: "Runs tests.",
      rollback_plan: "No rollback needed."
    }, "approved");
    runtime.approvalStore.upsert({
      id: "approval_child",
      session_id: "approval_family_child",
      action: "file.write",
      summary: "Child approval",
      detail: "Child approval",
      risk: "write",
      risk_class: "r2",
      target: "packages/runtime/src/runtime.ts",
      why_now: "Need approval.",
      predicted_impact: "Updates runtime.",
      rollback_plan: "Revert the edit."
    }, "pending");
    const familyApprovals = runtime.listApprovalsForSessionFamily("approval_family_parent", 10);
    const replay = runtime.replaySession("approval_family_parent");
    const ok = runtime.sessionFamilyRootSessionId("approval_family_child") === "approval_family_parent"
      && runtime.listSessionFamilySessionIds("approval_family_child", 10).sort().join(",") === "approval_family_child,approval_family_parent"
      && familyApprovals.length === 2
      && familyApprovals.some((approval) => approval.approval_id === "approval_child" && approval.session_id === "approval_family_child")
      && replay.includes("Approvals: 2")
      && replay.includes("approval_child [pending/r2] Child approval");
    return ok
      ? { name: "session family approvals flow into runtime replay and inspection", status: "pass", message: "runtime approval inspection and replay include child worker session approvals when resuming or inspecting the parent session" }
      : {
          name: "session family approvals flow into runtime replay and inspection",
          status: "fail",
          message: JSON.stringify({
            root: runtime.sessionFamilyRootSessionId("approval_family_child"),
            family: runtime.listSessionFamilySessionIds("approval_family_child", 10),
            approvals: familyApprovals,
            replay: replay.slice(0, 1200)
          })
        };
  } finally {
    runtime.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
}

export function checkMcpSessionSnapshotParityBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { SwarmGatewayServer } from "@swarm/gateway";

const dir = mkdtempSync(resolve(tmpdir(), "swarm-mcp-session-parity-eval-"));
const workspace = resolve(dir, "workspace");
mkdirSync(workspace, { recursive: true });
const gateway = new SwarmGatewayServer({ workspace, databasePath: resolve(dir, "swarm.db"), port: 0 });
gateway.runtime.settings.extensions.mcp.exposeGatewayServer = true;

async function getJson(url) {
  const response = await fetch(url);
  return { status: response.status, body: await response.json() };
}

async function mcp(url, method, params) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-swarm-local-control": "1" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
  });
  return response.json();
}

try {
  const sessionId = "mcp_session_view_eval";
  gateway.runtime.ensureTuiChatSession(sessionId);
  gateway.runtime.workerStateStore.create({
    worker_id: "worker_mcp_session_live",
    parent_session_id: sessionId,
    capability: "code.edit",
    objective: "Patch the file.",
    agent_spec_id: "coder",
    invocation_mode: "parallel",
    file_scope: ["src/app.ts"],
    tool_budget: { max_turns: 4, max_tool_calls: 12 },
    task_packet: {
      objective: "Patch the file.",
      agent_spec_id: "coder",
      invocation_mode: "parallel",
      persona_snapshot: "coder",
      file_scope: ["src/app.ts"],
      allowed_tools: ["Read", "Edit"],
      write_policy: "scoped_write",
      permission_context: { default_mode: "ask", allow: [], ask: [], deny: [], additional_directories: [] },
      budget: { max_turns: 4, max_tool_calls: 12 },
      expected_output: "Return changed files.",
      return_conditions: ["done"]
    }
  });
  gateway.runtime.approvalStore.upsert({
    id: "approval_mcp_snapshot",
    session_id: sessionId,
    action: "shell.exec",
    summary: "Review the command",
    detail: "Review the command",
    risk: "shell",
    risk_class: "r3",
    target: "npm test",
    why_now: "Need approval.",
    predicted_impact: "Runs tests.",
    rollback_plan: "No rollback needed."
  }, "approved");

  const started = await gateway.start();
  const gatewaySession = await getJson(\`\${started.url}/v1/sessions/\${sessionId}\`);
  const mcpTool = await mcp(\`\${started.url}/mcp\`, "tools/call", { name: "swarm.session_status", arguments: { session_id: sessionId } });
  const mcpSessionResource = await mcp(\`\${started.url}/mcp\`, "resources/read", { uri: \`swarm://sessions/\${sessionId}\` });
  const mcpApprovalResource = await mcp(\`\${started.url}/mcp\`, "resources/read", { uri: \`swarm://sessions/\${sessionId}/approvals\` });

  console.log(JSON.stringify({
    gatewaySession: gatewaySession.body,
    mcpTool: mcpTool.result?.structuredContent,
    mcpSessionResource: JSON.parse(mcpSessionResource.result?.contents?.[0]?.text ?? "{}"),
    mcpApprovalResource: JSON.parse(mcpApprovalResource.result?.contents?.[0]?.text ?? "[]")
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
  let parsed: any = {};
  try {
    parsed = JSON.parse(output);
  } catch {
    // Keep raw output in failure below.
  }
  const gatewaySession = parsed.gatewaySession;
  const mcpTool = parsed.mcpTool;
  const mcpSessionResource = parsed.mcpSessionResource;
  const mcpApprovalResource = parsed.mcpApprovalResource;
  const ok = result.status === 0
    && gatewaySession?.work_snapshot?.work_contracts?.summary?.active_workers === 1
    && mcpTool?.work_snapshot?.work_contracts?.summary?.active_workers === 1
    && mcpSessionResource?.work_snapshot?.work_contracts?.summary?.active_workers === 1
    && gatewaySession?.approvals?.summary?.approved === 1
    && JSON.stringify(mcpTool?.approvals) === JSON.stringify(gatewaySession?.approvals)
    && JSON.stringify(mcpSessionResource?.approvals) === JSON.stringify(gatewaySession?.approvals)
    && JSON.stringify(mcpTool?.task_contracts) === JSON.stringify(gatewaySession?.task_contracts)
    && JSON.stringify(mcpTool?.work_contracts) === JSON.stringify(gatewaySession?.work_contracts)
    && JSON.stringify(mcpSessionResource?.task_contracts) === JSON.stringify(gatewaySession?.task_contracts)
    && JSON.stringify(mcpSessionResource?.work_contracts) === JSON.stringify(gatewaySession?.work_contracts)
    && Array.isArray(mcpApprovalResource)
    && mcpApprovalResource.length === 1
    && mcpApprovalResource[0]?.approval_id === "approval_mcp_snapshot"
    && !("challenge_json" in mcpApprovalResource[0]);
  return ok
    ? { name: "MCP session snapshot and resources mirror Gateway session state", status: "pass", message: "swarm.session_status and swarm://sessions resources reuse the Gateway session snapshot contract, including work/task contracts and session approval history" }
    : {
        name: "MCP session snapshot and resources mirror Gateway session state",
        status: "fail",
        message: `exit=${result.status} stdout=${result.stdout.slice(0, 1100)} stderr=${result.stderr.slice(0, 700)}`
      };
}

export function checkWorkspaceSessionStatusParityBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { SwarmGatewayServer } from "@swarm/gateway";

const dir = mkdtempSync(resolve(tmpdir(), "swarm-workspace-status-parity-eval-"));
const workspace = resolve(dir, "workspace");
mkdirSync(workspace, { recursive: true });
const gateway = new SwarmGatewayServer({ workspace, databasePath: resolve(dir, "swarm.db"), port: 0 });
gateway.runtime.settings.extensions.mcp.exposeGatewayServer = true;

async function getJson(url) {
  const response = await fetch(url);
  return { status: response.status, body: await response.json() };
}

async function mcp(url, method, params) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-swarm-local-control": "1" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
  });
  return response.json();
}

try {
  const sessionId = "workspace_status_parity_eval";
  gateway.runtime.ensureTuiChatSession(sessionId);
  gateway.runtime.workerStateStore.create({
    worker_id: "worker_workspace_status_eval",
    parent_session_id: sessionId,
    capability: "code.edit",
    objective: "Patch the file.",
    agent_spec_id: "coder",
    invocation_mode: "parallel",
    file_scope: ["src/app.ts"],
    tool_budget: { max_turns: 4, max_tool_calls: 12 },
    task_packet: {
      objective: "Patch the file.",
      agent_spec_id: "coder",
      invocation_mode: "parallel",
      persona_snapshot: "coder",
      file_scope: ["src/app.ts"],
      allowed_tools: ["Read", "Edit"],
      write_policy: "scoped_write",
      permission_context: { default_mode: "ask", allow: [], ask: [], deny: [], additional_directories: [] },
      budget: { max_turns: 4, max_tool_calls: 12 },
      expected_output: "Return changed files.",
      return_conditions: ["done"]
    }
  });
  gateway.runtime.approvalStore.upsert({
    id: "approval_workspace_status_eval",
    session_id: sessionId,
    action: "shell.exec",
    summary: "Review the command",
    detail: "Review the command",
    risk: "shell",
    risk_class: "r3",
    target: "npm test",
    why_now: "Need approval.",
    predicted_impact: "Runs tests.",
    rollback_plan: "No rollback needed."
  }, "pending");

  const started = await gateway.start();
  const gatewaySessions = await getJson(\`\${started.url}/v1/sessions?limit=5\`);
  const mcpTool = await mcp(\`\${started.url}/mcp\`, "tools/call", { name: "swarm.session_status", arguments: { limit: 5 } });

  console.log(JSON.stringify({
    gatewaySessions: gatewaySessions.body,
    mcpTool: mcpTool.result?.structuredContent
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
  let parsed: any = {};
  try {
    parsed = JSON.parse(output);
  } catch {
    // Keep raw output in failure below.
  }
  const gatewaySessions = parsed.gatewaySessions;
  const mcpTool = parsed.mcpTool;
  const ok = result.status === 0
    && gatewaySessions?.workspace_path === mcpTool?.workspace_path
    && gatewaySessions?.summary?.persisted_pending_approvals === 1
    && mcpTool?.summary?.persisted_pending_approvals === 1
    && gatewaySessions?.work_contracts?.summary?.active_workers === 1
    && mcpTool?.work_contracts?.summary?.active_workers === 1
    && JSON.stringify(gatewaySessions) === JSON.stringify(mcpTool);
  return ok
    ? { name: "Gateway sessions overview and MCP workspace status share one snapshot contract", status: "pass", message: "the no-session status surfaces now reuse one workspace snapshot, including approvals, work contracts, and active live target state" }
    : {
        name: "Gateway sessions overview and MCP workspace status share one snapshot contract",
        status: "fail",
        message: `exit=${result.status} stdout=${result.stdout.slice(0, 1100)} stderr=${result.stderr.slice(0, 700)}`
      };
}
