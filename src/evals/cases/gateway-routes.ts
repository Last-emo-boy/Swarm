import { spawnSync } from "node:child_process";
import type { EvalCaseResult } from "../helpers.js";

export function checkGatewayLiveControlRouteBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { SwarmGatewayServer } from "@swarm/gateway";

const dir = mkdtempSync(resolve(tmpdir(), "swarm-gateway-live-control-eval-"));
const workspace = resolve(dir, "workspace");
mkdirSync(workspace, { recursive: true });
const gateway = new SwarmGatewayServer({ workspace, databasePath: resolve(dir, "swarm.db"), port: 0 });
const stopRequests = [];
gateway.runtime.orchestrator.requestStop = (sessionId, reason) => {
  stopRequests.push({ sessionId, reason });
  return true;
};

async function post(url, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-swarm-local-control": "1" },
    body: JSON.stringify(body ?? {})
  });
  return { status: response.status, body: await response.json() };
}

async function get(url) {
  const response = await fetch(url);
  return { status: response.status, body: await response.json() };
}

try {
  const started = await gateway.start();
  const noActiveTarget = await get(\`\${started.url}/v1/live\`);
  const noActiveMessageRoute = await post(\`\${started.url}/v1/live/messages\`, { content: "status?" });
  const noActiveInterruptRoute = await post(\`\${started.url}/v1/live/interrupt\`, { content: "stop" });
  const noActiveMessage = await post(\`\${started.url}/v1/sessions/gateway_live_control_eval/messages\`, { content: "status?" });
  const noActiveInterrupt = await post(\`\${started.url}/v1/sessions/gateway_live_control_eval/interrupt\`, { content: "stop" });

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

  const activeTarget = await get(\`\${started.url}/v1/live\`);
  const activeMessageRoute = await post(\`\${started.url}/v1/live/messages\`, { content: "focus on tests via active route" });
  const activeInterruptRoute = await post(\`\${started.url}/v1/live/interrupt\`, { content: "stop via active route" });
  const activeMessage = await post(\`\${started.url}/v1/sessions/gateway_live_control_eval/messages\`, { content: "focus on tests" });
  const idempotentMessage = await post(\`\${started.url}/v1/sessions/gateway_live_control_eval/messages\`, { content: "dedupe once", request_id: "req_gateway_live_1" });
  const duplicateMessage = await post(\`\${started.url}/v1/sessions/gateway_live_control_eval/messages\`, { content: "dedupe twice", request_id: "req_gateway_live_1" });
  const activeInterrupt = await post(\`\${started.url}/v1/sessions/gateway_live_control_eval/interrupt\`, { content: "stop after current safe boundary" });

  gateway.runtime.activeCodingLoop = undefined;
  gateway.runtime.activeCodingLoopSessionId = undefined;
  const now = new Date().toISOString();
  gateway.runtime.activeSwarmSession = {
    swarm_id: "gateway_full_swarm_eval",
    session_id: "gateway_full_swarm_eval",
    user_request_id: "gateway_full_swarm_eval",
    objective: "test interrupt semantics",
    status: "running",
    coordinator: { agent_id: "main_swarm", role: "controller" },
    participants: [],
    created_at: now,
    updated_at: now,
    policy: {
      max_agents: 4,
      max_parallel_tasks: 2,
      timeout_ms: 60000,
      retry: { max_attempts: 1, backoff_ms: 0 },
      require_review: false,
      consensus: "coordinator_decision",
      approval_mode: "on-request",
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
    }
  };
  const unsupportedInterrupt = await post(\`\${started.url}/v1/sessions/gateway_full_swarm_eval/interrupt\`, { content: "stop" });

  console.log(JSON.stringify({
    noActiveTarget,
    noActiveMessageRoute,
    noActiveInterruptRoute,
    noActiveMessage,
    noActiveInterrupt,
    activeTarget,
    activeMessageRoute,
    activeInterruptRoute,
    activeMessage,
    idempotentMessage,
    duplicateMessage,
    activeInterrupt,
    unsupportedInterrupt,
    stopRequests,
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
    noActiveTarget?: { status?: number; body?: { status?: string; active_target?: unknown; controls?: { reply?: boolean; interrupt?: boolean } } };
    noActiveMessageRoute?: { status?: number; body?: { error?: { message?: string } } };
    noActiveInterruptRoute?: { status?: number; body?: { error?: { message?: string } } };
    noActiveMessage?: { status?: number; body?: { error?: { message?: string } } };
    noActiveInterrupt?: { status?: number; body?: { error?: { message?: string } } };
    activeTarget?: {
      status?: number;
      body?: {
        status?: string;
        active_target?: { session_id?: string; route?: string } | null;
        controls?: { reply?: boolean; interrupt?: boolean };
        session?: { session_id?: string; status?: string; work_snapshot?: unknown; work_contracts?: unknown };
      };
    };
    activeMessageRoute?: { status?: number; body?: { status?: string; session_id?: string; route?: string } };
    activeInterruptRoute?: { status?: number; body?: { status?: string; session_id?: string; route?: string } };
    activeMessage?: { status?: number; body?: { status?: string; session_id?: string; route?: string } };
    idempotentMessage?: { status?: number; body?: { status?: string; session_id?: string; route?: string; request_id?: string; duplicate?: boolean } };
    duplicateMessage?: { status?: number; body?: { status?: string; session_id?: string; route?: string; request_id?: string; duplicate?: boolean } };
    activeInterrupt?: { status?: number; body?: { status?: string; session_id?: string; route?: string } };
    unsupportedInterrupt?: { status?: number; body?: { status?: string; session_id?: string; route?: string } };
    stopRequests?: Array<{ sessionId?: string; reason?: string }>;
    messages?: string[];
    interrupts?: string[];
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.noActiveTarget?.status === 200
    && parsed.noActiveTarget.body?.status === "idle"
    && parsed.noActiveTarget.body?.active_target === null
    && parsed.noActiveTarget.body?.controls?.reply === false
    && parsed.noActiveTarget.body?.controls?.interrupt === false
    && parsed.noActiveMessageRoute?.status === 409
    && parsed.noActiveMessageRoute.body?.error?.message === "No active work is available to receive a live reply. Start or resume a run first."
    && parsed.noActiveInterruptRoute?.status === 409
    && parsed.noActiveInterruptRoute.body?.error?.message === "No active work is available to interrupt. Start or resume a run first."
    && parsed.noActiveMessage?.status === 409
    && parsed.noActiveMessage.body?.error?.message === "No active work is available to receive a live reply. Start or resume a run first."
    && parsed.noActiveInterrupt?.status === 409
    && parsed.noActiveInterrupt.body?.error?.message === "No active work is available to interrupt. Start or resume a run first."
    && parsed.activeTarget?.status === 200
    && parsed.activeTarget.body?.status === "active"
    && parsed.activeTarget.body?.active_target?.session_id === "gateway_live_control_eval"
    && parsed.activeTarget.body?.active_target?.route === "coding_loop"
    && parsed.activeTarget.body?.controls?.reply === true
    && parsed.activeTarget.body?.controls?.interrupt === true
    && parsed.activeTarget.body?.session?.session_id === "gateway_live_control_eval"
    && typeof parsed.activeTarget.body?.session?.status === "string"
    && typeof parsed.activeTarget.body?.session?.work_snapshot === "object"
    && typeof parsed.activeTarget.body?.session?.work_contracts === "object"
    && parsed.activeMessageRoute?.status === 200
    && parsed.activeMessageRoute.body?.status === "applied"
    && parsed.activeMessageRoute.body?.session_id === "gateway_live_control_eval"
    && parsed.activeMessageRoute.body?.route === "coding_loop"
    && parsed.activeInterruptRoute?.status === 200
    && parsed.activeInterruptRoute.body?.status === "applied"
    && parsed.activeInterruptRoute.body?.session_id === "gateway_live_control_eval"
    && parsed.activeInterruptRoute.body?.route === "coding_loop"
    && parsed.activeMessage?.status === 200
    && parsed.activeMessage.body?.status === "applied"
    && parsed.activeMessage.body?.session_id === "gateway_live_control_eval"
    && parsed.activeMessage.body?.route === "coding_loop"
    && parsed.idempotentMessage?.status === 200
    && parsed.idempotentMessage.body?.status === "applied"
    && parsed.idempotentMessage.body?.request_id === "req_gateway_live_1"
    && parsed.idempotentMessage.body?.duplicate === false
    && parsed.duplicateMessage?.status === 200
    && parsed.duplicateMessage.body?.request_id === "req_gateway_live_1"
    && parsed.duplicateMessage.body?.duplicate === true
    && parsed.activeInterrupt?.status === 200
    && parsed.activeInterrupt.body?.status === "applied"
    && parsed.activeInterrupt.body?.session_id === "gateway_live_control_eval"
    && parsed.activeInterrupt.body?.route === "coding_loop"
    && parsed.unsupportedInterrupt?.status === 200
    && parsed.unsupportedInterrupt.body?.status === "applied"
    && parsed.unsupportedInterrupt.body?.session_id === "gateway_full_swarm_eval"
    && parsed.unsupportedInterrupt.body?.route === "full_swarm"
    && parsed.stopRequests?.length === 1
    && parsed.stopRequests[0]?.sessionId === "gateway_full_swarm_eval"
    && parsed.stopRequests[0]?.reason === "stop"
    && parsed.messages?.join(",") === "focus on tests via active route,focus on tests,dedupe once"
    && parsed.interrupts?.join(",") === "stop via active route,stop after current safe boundary";
  return ok
    ? { name: "Gateway live control routes fail closed and apply coding-loop control", status: "pass", message: "workspace and session live-control routes share active-target semantics, fail closed when unavailable, and convert full_swarm interrupts into safe-boundary stop requests" }
    : {
        name: "Gateway live control routes fail closed and apply coding-loop control",
        status: "fail",
        message: `exit=${result.status} stdout=${result.stdout.slice(0, 900)} stderr=${result.stderr.slice(0, 700)}`
      };
}

export function checkGatewayApprovalQueueRouteBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { SwarmGatewayServer } from "@swarm/gateway";

const dir = mkdtempSync(resolve(tmpdir(), "swarm-gateway-approval-eval-"));
const workspace = resolve(dir, "workspace");
mkdirSync(workspace, { recursive: true });
const gateway = new SwarmGatewayServer({ workspace, databasePath: resolve(dir, "swarm.db"), port: 0 });
gateway.runtime.settings.extensions.mcp.exposeGatewayServer = true;

async function getJson(url) {
  const response = await fetch(url);
  return { status: response.status, body: await response.json() };
}

async function postJson(url, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-swarm-local-control": "1" },
    body: JSON.stringify(body ?? {})
  });
  return { status: response.status, body: await response.json() };
}

async function callMcp(url, name, args) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-swarm-local-control": "1" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })
  });
  return response.json();
}

function approvalRequest(id, sessionId, summary) {
  return {
    id,
    session_id: sessionId,
    action: "shell.exec",
    summary,
    detail: summary,
    risk: "shell",
    risk_class: "r3",
    target: "npm test",
    why_now: "Need approval.",
    predicted_impact: "Runs tests.",
    rollback_plan: "No rollback needed."
  };
}

try {
  const started = await gateway.start();
  const sessionId = "gateway_approval_eval";
  gateway.runtime.ensureTuiChatSession(sessionId);
  gateway.runtime["ensureLoopSession"]("gateway_approval_worker_session", "Worker approval session", sessionId, {
    labels: ["worker"],
    mode: "worker_loop",
    source: "worker"
  });

  const pending = approvalRequest("approval_gateway_pending", sessionId, "Pending approval");
  const approved = approvalRequest("approval_gateway_done", sessionId, "Approved approval");
  const mcpPending = approvalRequest("approval_gateway_mcp", sessionId, "MCP approval");
  const workerPending = approvalRequest("approval_gateway_worker", "gateway_approval_worker_session", "Worker approval");

  gateway.runtime.approvalStore.upsert(pending, "pending");
  gateway.runtime.approvalStore.upsert(approved, "approved");
  gateway.runtime.approvalStore.upsert(mcpPending, "pending");
  gateway.runtime.approvalStore.upsert(workerPending, "pending");

  gateway.pendingApprovals.set(pending.id, {
    request: pending,
    created_at: new Date().toISOString(),
    resolve: (allowed) => gateway.runtime.approvalStore.upsert(pending, allowed ? "approved" : "denied")
  });
  gateway.pendingApprovals.set(mcpPending.id, {
    request: mcpPending,
    created_at: new Date().toISOString(),
    resolve: (allowed) => gateway.runtime.approvalStore.upsert(mcpPending, allowed ? "approved" : "denied")
  });
  gateway.pendingApprovals.set(workerPending.id, {
    request: workerPending,
    created_at: new Date().toISOString(),
    resolve: (allowed) => gateway.runtime.approvalStore.upsert(workerPending, allowed ? "approved" : "denied")
  });

  const sessionApprovals = await getJson(\`\${started.url}/v1/sessions/\${sessionId}/approvals?limit=10\`);
  const globalApprovals = await getJson(\`\${started.url}/v1/approvals?session_id=\${sessionId}&limit=10\`);
  const detailBefore = await getJson(\`\${started.url}/v1/approvals/\${pending.id}\`);
  const decision = await postJson(\`\${started.url}/v1/approvals/\${pending.id}/decision\`, { approved: true });
  const detailAfter = await getJson(\`\${started.url}/v1/approvals/\${pending.id}\`);
  const staleDecision = await postJson(\`\${started.url}/v1/approvals/\${pending.id}/decision\`, { approved: true });

  const mcpList = await callMcp(\`\${started.url}/mcp\`, "swarm.approvals", { session_id: sessionId, limit: 10 });
  const mcpDecision = await callMcp(\`\${started.url}/mcp\`, "swarm.approval_decision", { approval_id: mcpPending.id, approved: false });
  const mcpDecisionAgain = await callMcp(\`\${started.url}/mcp\`, "swarm.approval_decision", { approval_id: mcpPending.id, approved: false });

  console.log(JSON.stringify({
    sessionApprovals,
    globalApprovals,
    detailBefore,
    decision,
    detailAfter,
    staleDecision,
    mcpList,
    mcpDecision,
    mcpDecisionAgain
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
  const sessionBody = parsed.sessionApprovals?.body;
  const globalBody = parsed.globalApprovals?.body;
  const detailBefore = parsed.detailBefore?.body;
  const detailAfter = parsed.detailAfter?.body;
  const mcpList = parsed.mcpList?.result?.structuredContent;
  const mcpDecision = parsed.mcpDecision?.result?.structuredContent;
  const mcpDecisionAgain = parsed.mcpDecisionAgain?.error;
  const ok = result.status === 0
    && parsed.sessionApprovals?.status === 200
    && sessionBody?.session_id === "gateway_approval_eval"
    && sessionBody?.actionable_approval_ids?.includes("approval_gateway_pending")
    && sessionBody?.actionable_approval_ids?.includes("approval_gateway_worker")
    && sessionBody?.summary?.actionable_pending === 3
    && sessionBody?.summary?.approved === 1
    && sessionBody?.approvals?.some((approval: Record<string, unknown>) => approval.approval_id === "approval_gateway_worker" && approval.session_id === "gateway_approval_worker_session")
    && sessionBody?.approvals?.every((approval: Record<string, unknown>) => !("challenge_json" in approval))
    && parsed.globalApprovals?.status === 200
    && globalBody?.actionable_approval_ids?.includes("approval_gateway_pending")
    && globalBody?.actionable_approval_ids?.includes("approval_gateway_worker")
    && parsed.detailBefore?.status === 200
    && detailBefore?.actionable === true
    && detailBefore?.pending_request?.id === "approval_gateway_pending"
    && !("challenge_json" in (detailBefore?.approval ?? {}))
    && parsed.decision?.status === 200
    && parsed.decision?.body?.status === "approved"
    && parsed.detailAfter?.status === 200
    && detailAfter?.actionable === false
    && detailAfter?.approval?.status === "approved"
    && !("challenge_json" in (detailAfter?.approval ?? {}))
    && parsed.staleDecision?.status === 409
    && parsed.staleDecision?.body?.error?.message?.includes("current_status=approved")
    && Array.isArray(mcpList?.actionable_approval_ids)
    && mcpList.actionable_approval_ids.includes("approval_gateway_mcp")
    && mcpList.actionable_approval_ids.includes("approval_gateway_worker")
    && mcpDecision?.approval_id === "approval_gateway_mcp"
    && mcpDecision?.status === "denied"
    && mcpDecisionAgain?.message?.includes("current_status=denied");
  return ok
    ? { name: "Gateway and MCP approval routes expose actionable state and fail closed", status: "pass", message: "approval list/detail routes show actionable pending requests, HTTP decisions update state, and MCP approval tools inspect and reject stale decisions explicitly" }
    : {
        name: "Gateway and MCP approval routes expose actionable state and fail closed",
        status: "fail",
        message: `exit=${result.status} stdout=${result.stdout.slice(0, 1100)} stderr=${result.stderr.slice(0, 700)}`
      };
}

export function checkGatewayWorkContractRouteBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { SwarmGatewayServer } from "@swarm/gateway";

const dir = mkdtempSync(join(tmpdir(), "swarm-gateway-contract-eval-"));
const workspace = resolve(dir, "workspace");
mkdirSync(workspace, { recursive: true });
const gateway = new SwarmGatewayServer({ workspace, databasePath: resolve(dir, "swarm.db"), port: 0 });
try {
  gateway.runtime.ensureTuiChatSession("gateway_contract_eval");
  gateway.runtime["ensureLoopSession"]("worker_gateway_session", "Gateway worker session", "gateway_contract_eval", {
    labels: ["worker"],
    mode: "worker_loop",
    source: "worker"
  });
  gateway.runtime.workerStateStore.create({
    worker_id: "worker_gateway_live",
    parent_session_id: "gateway_contract_eval",
    capability: "code.edit",
    objective: "Patch the file.",
    agent_spec_id: "coder",
    invocation_mode: "call_subagent",
    handoff_id: "handoff_gateway_live",
    file_scope: ["src/app.ts"],
    tool_budget: { max_turns: 4, max_tool_calls: 12 },
    task_packet: {
      objective: "Patch the file.",
      agent_spec_id: "coder",
      invocation_mode: "call_subagent",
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
  gateway.runtime.workerStateStore.setResult({
    worker_id: "worker_gateway_live",
    status: "running",
    worker_session_id: "worker_gateway_session"
  });
  gateway.runtime.workerStateStore.create({
    worker_id: "worker_gateway_ro",
    parent_session_id: "gateway_contract_eval",
    capability: "code.review",
    objective: "Review the patch.",
    agent_spec_id: "reviewer",
    invocation_mode: "parallel",
    file_scope: [],
    tool_budget: { max_turns: 3, max_tool_calls: 8 },
    task_packet: {
      objective: "Review the patch.",
      agent_spec_id: "reviewer",
      invocation_mode: "parallel",
      persona_snapshot: "reviewer",
      file_scope: [],
      allowed_tools: ["Read", "Grep"],
      write_policy: "read_only",
      permission_context: { default_mode: "ask", allow: [], ask: [], deny: [], additional_directories: [] },
      budget: { max_turns: 3, max_tool_calls: 8 },
      expected_output: "Return findings.",
      return_conditions: ["done"]
    }
  });
  gateway.runtime.workerStateStore.setResult({
    worker_id: "worker_gateway_ro",
    status: "failed",
    last_result: "Found a blocking regression."
  });
  gateway.runtime.handoffStore.create({
    handoff_id: "handoff_gateway_live",
    worker_id: "worker_gateway_live",
    parent_session_id: "gateway_contract_eval",
    source_agent: "main_swarm",
    target_agent_spec_id: "handoff_specialist",
    reason: "Deep focused patching",
    task_packet: {
      objective: "Patch the file.",
      agent_spec_id: "handoff_specialist",
      invocation_mode: "handoff",
      persona_snapshot: "handoff specialist",
      file_scope: ["src/lib.ts"],
      allowed_tools: ["Read", "Edit"],
      write_policy: "scoped_write",
      permission_context: { default_mode: "ask", allow: [], ask: [], deny: [], additional_directories: [] },
      budget: { max_turns: 6, max_tool_calls: 18 },
      expected_output: "Return handoff summary.",
      return_conditions: ["returned"]
    }
  });
  const started = await gateway.start();
  const workerList = await fetch(\`\${started.url}/v1/workers?parent_session_id=gateway_contract_eval\`).then((response) => response.json());
  const workerDetail = await fetch(\`\${started.url}/v1/workers/worker_gateway_live\`).then((response) => response.json());
  const handoffList = await fetch(\`\${started.url}/v1/handoffs?parent_session_id=gateway_contract_eval\`).then((response) => response.json());
  const handoffDetail = await fetch(\`\${started.url}/v1/handoffs/handoff_gateway_live\`).then((response) => response.json());
  const ok = workerList.worker_contracts?.length === 2
    && workerList.work_contract_summary?.active_workers === 1
    && workerList.work_contract_summary?.running_workers === 1
    && workerList.work_contract_summary?.pending_workers === 0
    && workerList.work_contract_summary?.resumable_workers === 1
    && workerList.work_contract_summary?.active_handoffs === 1
    && workerList.work_contract_summary?.scoped_targets?.join(",") === "src/app.ts,src/lib.ts"
    && workerList.worker_contracts.some((worker) => worker.worker_id === "worker_gateway_live" && worker.write_policy === "scoped_write")
    && workerDetail.worker_contract?.worker_id === "worker_gateway_live"
    && workerDetail.worker_contract?.write_policy === "scoped_write"
    && workerDetail.worker_session?.session_id === "worker_gateway_session"
    && workerDetail.worker_session?.parent_session_id === "gateway_contract_eval"
    && handoffList.handoff_contracts?.length === 1
    && handoffList.work_contract_summary?.active_handoffs === 1
    && handoffList.handoff_contracts[0]?.handoff_id === "handoff_gateway_live"
    && handoffList.handoff_contracts[0]?.write_policy === "scoped_write"
    && handoffDetail.handoff_contract?.handoff_id === "handoff_gateway_live"
    && handoffDetail.handoff_contract?.file_scope?.join(",") === "src/lib.ts";
  console.log(JSON.stringify({
    ok,
    workerList,
    workerDetail,
    handoffList,
    handoffDetail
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
  const output = result.stdout.trim().split(/\\r?\\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    ok?: boolean;
    workerList?: { worker_contracts?: Array<{ worker_id?: string; write_policy?: string }>; work_contract_summary?: { active_workers?: number; running_workers?: number; pending_workers?: number; resumable_workers?: number; active_handoffs?: number; scoped_targets?: string[] } };
    workerDetail?: { worker_contract?: { worker_id?: string; write_policy?: string }; worker_session?: { session_id?: string; parent_session_id?: string } };
    handoffList?: { handoff_contracts?: Array<{ handoff_id?: string; write_policy?: string }>; work_contract_summary?: { active_handoffs?: number } };
    handoffDetail?: { handoff_contract?: { handoff_id?: string; file_scope?: string[] } };
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output for failure reporting.
  }
  return result.status === 0 && parsed.ok
    ? { name: "Gateway collaboration routes expose stable work contracts", status: "pass", message: "worker and handoff routes expose contract summaries, per-record contract payloads, and session filtering" }
    : {
        name: "Gateway collaboration routes expose stable work contracts",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkGatewayTaskContractRouteBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { SwarmGatewayServer } from "@swarm/gateway";

const dir = mkdtempSync(join(tmpdir(), "swarm-gateway-task-contract-eval-"));
const workspace = resolve(dir, "workspace");
mkdirSync(workspace, { recursive: true });
const gateway = new SwarmGatewayServer({ workspace, databasePath: resolve(dir, "swarm.db"), port: 0 });
try {
  gateway.runtime.ensureTuiChatSession("gateway_task_contract_eval");
  const row = gateway.runtime.sessionStore.get("gateway_task_contract_eval");
  if (!row) {
    throw new Error("session missing");
  }
  const tasks = [
    {
      task_id: "task_read",
      title: "Read the README",
      description: "Inspect README",
      objective: "Inspect README",
      type: "tool_call",
      status: "completed",
      required_capabilities: ["file.read"],
      inputs: { action: "Read", path: "README.md" },
      expected_output: { format: "text" },
      dependencies: []
    },
    {
      task_id: "task_patch",
      title: "Patch the app",
      description: "Edit src/app.ts",
      objective: "Edit src/app.ts",
      type: "tool_call",
      status: "running",
      required_capabilities: ["file.edit"],
      inputs: {
        action: "Edit",
        path: "src/app.ts",
        oldText: "before",
        newText: "after",
        write_policy: "scoped_write",
        file_scope: ["src/app.ts"]
      },
      expected_output: { format: "text" },
      dependencies: ["task_read"]
    },
    {
      task_id: "task_review",
      title: "Review the patch",
      description: "Review changes",
      objective: "Review changes",
      type: "review",
      status: "pending",
      required_capabilities: ["review.general"],
      inputs: {},
      expected_output: { format: "markdown" },
      dependencies: ["task_patch"]
    }
  ];
  gateway.runtime.taskGraphStore.storePlan("gateway_task_contract_eval", {
    objective: "Gateway task contract eval",
    summary: "Gateway task contract eval",
    tasks
  });
  gateway.runtime.taskStateStore.upsert({
    session_id: row.session_id,
    swarm_id: row.swarm_id,
    task: tasks[0],
    status: "completed",
    attempt: 1,
    capability: "file.read",
    write_policy: "read_only"
  });
  gateway.runtime.taskStateStore.upsert({
    session_id: row.session_id,
    swarm_id: row.swarm_id,
    task: tasks[1],
    status: "running",
    attempt: 2,
    capability: "file.edit",
    write_policy: "scoped_write",
    file_scope: ["src/app.ts"]
  });
  gateway.runtime.taskStateStore.upsert({
    session_id: row.session_id,
    swarm_id: row.swarm_id,
    task: tasks[2],
    status: "pending",
    attempt: 0,
    capability: "review.general"
  });
  const started = await gateway.start();
  const session = await fetch(\`\${started.url}/v1/sessions/gateway_task_contract_eval\`).then((response) => response.json());
  const graph = await fetch(\`\${started.url}/v1/sessions/gateway_task_contract_eval/graph\`).then((response) => response.json());
  const detail = await fetch(\`\${started.url}/v1/sessions/gateway_task_contract_eval/tasks/task_patch\`).then((response) => response.json());
  const ok = session.task_contracts?.summary?.total === 3
    && session.task_contracts?.summary?.running === 1
    && session.task_contracts?.summary?.pending === 1
    && session.task_contracts?.summary?.completed === 1
    && session.task_contracts?.summary?.read_only === 1
    && session.task_contracts?.summary?.scoped_write === 1
    && session.work_snapshot?.task_contracts?.tasks?.some((task) => task.task_id === "task_patch" && task.write_policy === "scoped_write")
    && graph.tasks?.some((task) => task.task_id === "task_patch" && task.write_policy === "scoped_write" && task.file_scope?.join(",") === "src/app.ts")
    && detail.task_contract?.task_id === "task_patch"
    && detail.task_contract?.write_policy === "scoped_write"
    && detail.task_contract?.file_scope?.join(",") === "src/app.ts";
  console.log(JSON.stringify({ ok, session, graph, detail }));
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
  const output = result.stdout.trim().split(/\\r?\\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    ok?: boolean;
    session?: { task_contracts?: { summary?: { total?: number; running?: number; pending?: number; completed?: number; read_only?: number; scoped_write?: number }; tasks?: Array<{ task_id?: string; write_policy?: string }> }; work_snapshot?: { task_contracts?: { tasks?: Array<{ task_id?: string; write_policy?: string }> } } };
    graph?: { tasks?: Array<{ task_id?: string; write_policy?: string; file_scope?: string[] }> };
    detail?: { task_contract?: { task_id?: string; write_policy?: string; file_scope?: string[] } };
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output for failure reporting.
  }
  return result.status === 0 && parsed.ok
    ? { name: "Gateway session task routes expose stable task contracts", status: "pass", message: "session, graph, and task-detail routes expose task policy/scope contracts without replaying events" }
    : {
        name: "Gateway session task routes expose stable task contracts",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}
