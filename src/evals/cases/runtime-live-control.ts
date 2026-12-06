import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import type { GeneratedPlan } from "@swarm/protocol";
import { TaskScheduler } from "@swarm/runtime";
import { normalizeGeneratedPlanForRuntime } from "@swarm/runtime";
import { normalizeToolAction } from "@swarm/tooling/tools";
import { SwarmRuntime } from "@swarm/runtime";
import { applyStructuredRoutingPolicy } from "@swarm/runtime";
import { builtinAgents } from "@swarm/runtime";
import { catchesMessage, type EvalCaseResult, evalTask } from "../helpers.js";

export function checkRuntimeLiveReplyTargetBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { SwarmRuntime } from "@swarm/runtime";

const dir = mkdtempSync(resolve(tmpdir(), "swarm-live-reply-eval-"));
const workspace = resolve(dir, "workspace");
mkdirSync(workspace, { recursive: true });
const runtime = new SwarmRuntime({ swarmTools: false, databasePath: resolve(dir, "swarm.db"), workspace });
let message = "";
try {
  await runtime.sendUserMessage("status?");
} catch (error) {
  message = error instanceof Error ? error.message : String(error);
}
const target = runtime.getActiveLiveTarget() ?? null;
runtime.dispose();
rmSync(dir, { recursive: true, force: true });
console.log(JSON.stringify({ message, target }));
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: { message?: string; target?: unknown } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.message === "No active work is available to receive a live reply. Start or resume a run first."
    && parsed.target === null;
  return ok
    ? { name: "runtime live replies reject missing active work", status: "pass", message: "sendUserMessage now fails fast instead of pretending a live reply was queued for the next turn" }
    : {
        name: "runtime live replies reject missing active work",
        status: "fail",
        message: `exit=${result.status} stdout=${result.stdout.slice(0, 700)} stderr=${result.stderr.slice(0, 700)}`
      };
}

export function checkRuntimeInterruptTargetBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { SwarmRuntime } from "@swarm/runtime";

const dir = mkdtempSync(resolve(tmpdir(), "swarm-interrupt-eval-"));
const workspace = resolve(dir, "workspace");
mkdirSync(workspace, { recursive: true });
const runtime = new SwarmRuntime({ swarmTools: false, databasePath: resolve(dir, "swarm.db"), workspace });
let noActive = "";
const stopRequests = [];
try {
  runtime.requestInterrupt("stop");
} catch (error) {
  noActive = error instanceof Error ? error.message : String(error);
}
runtime.orchestrator.requestStop = (sessionId, reason) => {
  stopRequests.push({ sessionId, reason });
  return true;
};
const now = new Date().toISOString();
runtime.activeSwarmSession = {
  swarm_id: "swarm_interrupt_eval",
  session_id: "sess_swarm_interrupt_eval",
  user_request_id: "user_interrupt_eval",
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
const fullSwarm = runtime.requestInterrupt("stop", { sessionId: "sess_swarm_interrupt_eval" });
runtime.dispose();
rmSync(dir, { recursive: true, force: true });
console.log(JSON.stringify({ noActive, fullSwarm, stopRequests }));
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    noActive?: string;
    fullSwarm?: { route?: string; session_id?: string };
    stopRequests?: Array<{ sessionId?: string; reason?: string }>;
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.noActive === "No active work is available to interrupt. Start or resume a run first."
    && parsed.fullSwarm?.route === "full_swarm"
    && parsed.fullSwarm?.session_id === "sess_swarm_interrupt_eval"
    && parsed.stopRequests?.length === 1
    && parsed.stopRequests[0]?.sessionId === "sess_swarm_interrupt_eval"
    && parsed.stopRequests[0]?.reason === "stop";
  return ok
    ? { name: "runtime interrupts fail closed when idle and stop active full_swarm work", status: "pass", message: "requestInterrupt still rejects missing active work and now turns active full_swarm interrupts into safe-boundary stop requests" }
    : {
        name: "runtime interrupts fail closed when idle and stop active full_swarm work",
        status: "fail",
        message: `exit=${result.status} stdout=${result.stdout.slice(0, 700)} stderr=${result.stderr.slice(0, 700)}`
      };
}

export function checkFullSwarmSafeBoundaryStopBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { SwarmRuntime } from "@swarm/runtime";

const dir = mkdtempSync(resolve(tmpdir(), "swarm-full-stop-eval-"));
const workspace = resolve(dir, "workspace");
mkdirSync(workspace, { recursive: true });
const runtime = new SwarmRuntime({ swarmTools: false, databasePath: resolve(dir, "swarm.db"), workspace });

const plan = {
  objective: "stop the swarm run",
  summary: "stop the swarm run",
  intent: "inspect_only",
  tasks: [
    {
      task_id: "task_1",
      title: "First task",
      description: "First task",
      objective: "First task",
      type: "analysis",
      status: "pending",
      required_capabilities: ["analysis.synthesize"],
      inputs: {},
      expected_output: { format: "text" }
    },
    {
      task_id: "task_2",
      title: "Second task",
      description: "Second task",
      objective: "Second task",
      type: "analysis",
      status: "pending",
      required_capabilities: ["analysis.synthesize"],
      inputs: {},
      expected_output: { format: "text" },
      dependencies: ["task_1"]
    }
  ]
};

runtime.orchestrator.planGenerator.generate = async () => plan;
runtime.orchestrator.review = async () => ({
  target_task_id: "all",
  reviewer: { agent_id: "reviewer_01", role: "reviewer" },
  verdict: "approve",
  score: 100,
  summary: "approved"
});
runtime.orchestrator.aggregate = async () => "Partial work summary.";

let secondStarted = false;
runtime.router.request = async (envelope) => {
  if (envelope.type === "task.assign" && envelope.task_id === "task_1") {
    await new Promise((resolve) => setTimeout(resolve, 120));
    return {
      type: "task.result",
      from: { agent_id: "worker_01", role: "worker" },
      payload: { status: "completed", summary: "first done", content: "first done" }
    };
  }
  if (envelope.type === "task.assign" && envelope.task_id === "task_2") {
    secondStarted = true;
    return {
      type: "task.result",
      from: { agent_id: "worker_02", role: "worker" },
      payload: { status: "completed", summary: "second done", content: "second done" }
    };
  }
  throw new Error(\`Unexpected envelope: \${envelope.type}:\${envelope.task_id ?? envelope.intent}\`);
};

try {
  const planned = await runtime.createPlan("stop the swarm run");
  const execution = runtime.execute(planned);
  setTimeout(() => {
    runtime.requestInterrupt("stop now", { sessionId: planned.session.session_id });
  }, 30);
  const result = await execution;
  const session = runtime.sessionStore.get(planned.session.session_id);
  const taskStates = runtime.taskStateStore.list(planned.session.session_id);
  console.log(JSON.stringify({
    result: {
      status: result.status,
      session_id: result.session_id,
      content: result.content
    },
    sessionStatus: session?.status,
    taskStates: taskStates.map((item) => ({ task_id: item.task_id, status: item.status })),
    secondStarted
  }));
} finally {
  runtime.dispose();
  rmSync(dir, { recursive: true, force: true });
}
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 15_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    result?: { status?: string; session_id?: string; content?: string };
    sessionStatus?: string;
    taskStates?: Array<{ task_id?: string; status?: string }>;
    secondStarted?: boolean;
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output for failure diagnostics.
  }
  const taskOne = parsed.taskStates?.find((item) => item.task_id === "task_1");
  const taskTwo = parsed.taskStates?.find((item) => item.task_id === "task_2");
  const ok = result.status === 0
    && parsed.result?.status === "stopped"
    && parsed.result?.session_id
    && typeof parsed.result?.content === "string"
    && parsed.result.content.startsWith("Stopped: stop now")
    && parsed.sessionStatus === "cancelled"
    && taskOne?.status === "completed"
    && taskTwo?.status === "cancelled"
    && parsed.secondStarted === false;
  return ok
    ? { name: "full swarm interrupt stops at the next safe boundary", status: "pass", message: "active full_swarm interrupts finish the current task, cancel queued tasks, and return a stopped result" }
    : {
        name: "full swarm interrupt stops at the next safe boundary",
        status: "fail",
        message: `exit=${result.status} stdout=${result.stdout.slice(0, 900)} stderr=${result.stderr.slice(0, 700)}`
      };
}

export function checkPlannedFullSwarmLiveControlBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { SwarmRuntime } from "@swarm/runtime";

const dir = mkdtempSync(resolve(tmpdir(), "swarm-planned-live-control-eval-"));
const workspace = resolve(dir, "workspace");
mkdirSync(workspace, { recursive: true });
const runtime = new SwarmRuntime({ swarmTools: false, databasePath: resolve(dir, "swarm.db"), workspace });

const plan = {
  objective: "apply a live directive to a planned swarm run",
  summary: "apply a live directive to a planned swarm run",
  intent: "inspect_only",
  tasks: [
    {
      task_id: "task_1",
      title: "First task",
      description: "First task",
      objective: "First task",
      type: "analysis",
      status: "pending",
      required_capabilities: ["analysis.synthesize"],
      inputs: {},
      expected_output: { format: "text" }
    },
    {
      task_id: "task_2",
      title: "Second task",
      description: "Second task",
      objective: "Second task",
      type: "analysis",
      status: "pending",
      required_capabilities: ["analysis.synthesize"],
      inputs: {},
      expected_output: { format: "text" },
      dependencies: ["task_1"]
    }
  ]
};

runtime.orchestrator.planGenerator.generate = async () => plan;
runtime.orchestrator.review = async () => ({
  target_task_id: "all",
  reviewer: { agent_id: "reviewer_01", role: "reviewer" },
  verdict: "approve",
  score: 100,
  summary: "approved"
});
runtime.orchestrator.aggregate = async () => "Live directive applied.";
let controlCalls = 0;
runtime.provider.generateText = async (request) => {
  if (request.usage?.purpose === "full_swarm_control") {
    controlCalls += 1;
    return JSON.stringify({
      action: "inject_next_turn",
      reason: "Apply this operator note to future tasks.",
      instruction: "focus on second task evidence"
    });
  }
  return "{}";
};

let secondPayload = undefined;
runtime.router.request = async (envelope) => {
  if (envelope.type === "task.assign" && envelope.task_id === "task_1") {
    await new Promise((resolve) => setTimeout(resolve, 120));
    return {
      type: "task.result",
      from: { agent_id: "worker_01", role: "worker" },
      payload: { status: "completed", summary: "first done", content: "first done" }
    };
  }
  if (envelope.type === "task.assign" && envelope.task_id === "task_2") {
    secondPayload = envelope.payload;
    return {
      type: "task.result",
      from: { agent_id: "worker_02", role: "worker" },
      payload: { status: "completed", summary: "second done", content: "second done" }
    };
  }
  throw new Error(\`Unexpected envelope: \${envelope.type}:\${envelope.task_id ?? envelope.intent}\`);
};

try {
  const planned = await runtime.createPlan("apply a live directive to a planned swarm run");
  const execution = runtime.execute(planned);
  await new Promise((resolve) => setTimeout(resolve, 30));
  const activeDuringFirst = runtime.getActiveLiveTarget();
  const reply = await runtime.sendUserMessage("please focus on second task evidence", {
    sessionId: planned.session.session_id,
    requestId: "req_live_directive_1"
  });
  const duplicateReply = await runtime.sendUserMessage("please focus on second task evidence but duplicate", {
    sessionId: planned.session.session_id,
    requestId: "req_live_directive_1"
  });
  const result = await execution;
  const activeAfter = runtime.getActiveLiveTarget();
  const liveDirective = secondPayload?.live_directives?.[0];
  const contextDirective = secondPayload?.context?.find((entry) => entry.key?.startsWith("user.live_message."));
  console.log(JSON.stringify({
    activeDuringFirst,
    reply,
    duplicateReply,
    activeAfter,
    result: { status: result.status ?? "completed", session_id: result.session_id },
    controlCalls,
    liveDirective: {
      key: liveDirective?.key,
      action: liveDirective?.value?.decision?.action,
      instruction: liveDirective?.value?.decision?.instruction
    },
    contextDirective: {
      key: contextDirective?.key
    }
  }));
} finally {
  runtime.dispose();
  rmSync(dir, { recursive: true, force: true });
}
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 15_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    activeDuringFirst?: { route?: string; session_id?: string };
    reply?: { route?: string; session_id?: string; request_id?: string; duplicate?: boolean; control?: { message_id?: string; action?: string; instruction?: string } };
    duplicateReply?: { route?: string; session_id?: string; request_id?: string; duplicate?: boolean; control?: { message_id?: string; action?: string; instruction?: string } };
    activeAfter?: unknown;
    result?: { status?: string; session_id?: string };
    controlCalls?: number;
    liveDirective?: { key?: string; action?: string; instruction?: string };
    contextDirective?: { key?: string };
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output for failure diagnostics.
  }
  const ok = result.status === 0
    && parsed.activeDuringFirst?.route === "full_swarm"
    && parsed.reply?.route === "full_swarm"
    && parsed.reply?.session_id === parsed.activeDuringFirst?.session_id
    && parsed.reply?.request_id === "req_live_directive_1"
    && parsed.reply?.duplicate !== true
    && parsed.reply?.control?.action === "inject_next_turn"
    && parsed.reply?.control?.message_id === "req_live_directive_1"
    && parsed.reply?.control?.instruction === "focus on second task evidence"
    && parsed.duplicateReply?.duplicate === true
    && parsed.duplicateReply?.control?.message_id === parsed.reply?.control?.message_id
    && parsed.controlCalls === 1
    && parsed.liveDirective?.key?.startsWith("user.live_message.")
    && parsed.liveDirective?.action === "inject_next_turn"
    && parsed.contextDirective?.key === parsed.liveDirective?.key
    && parsed.result?.status === "completed"
    && parsed.activeAfter === undefined;
  return ok
    ? { name: "planned full swarm live control injects future-task directives", status: "pass", message: "runtime.execute exposes full_swarm as active, returns control decisions, and carries live directives into dependent task payloads" }
    : {
        name: "planned full swarm live control injects future-task directives",
        status: "fail",
        message: `exit=${result.status} stdout=${result.stdout.slice(0, 1000)} stderr=${result.stderr.slice(0, 700)}`
      };
}

export function checkResumeLiveControlDirectiveBehavior(): EvalCaseResult {
  const dir = mkdtempSync(resolve(tmpdir(), "swarm-resume-live-directive-eval-"));
  const workspace = resolve(dir, "workspace");
  mkdirSync(workspace, { recursive: true });
  const runtime = new SwarmRuntime({ swarmTools: false, databasePath: resolve(dir, "swarm.db"), workspace });
  try {
    runtime.ensureTuiChatSession("resume_live_directive_eval");
    runtime.blackboardStore.write({
      swarm_id: "swarm_resume_live_directive_eval",
      session_id: "resume_live_directive_eval",
      key: "user.live_message.req_resume_live_1",
      type: "decision",
      value: {
        content: "Prioritize the sandbox report before MCP follow-up.",
        decision: {
          message_id: "req_resume_live_1",
          action: "inject_next_turn",
          reason: "user redirected the active work",
          instruction: "Finish the sandbox report first, then continue MCP work."
        },
        created_at: "2026-05-10T12:00:00.000Z"
      },
      created_by: { agent_id: "user", role: "user" },
      tags: ["user", "live-message"]
    });
    const prompt = runtime.buildResumePrompt("resume_live_directive_eval", "continue");
    const preflight = runtime.renderResumePreflight({
      sessionId: "resume_live_directive_eval",
      instruction: "continue",
      command: "resume",
      route: "coding_loop"
    });
    const replay = runtime.replaySession("resume_live_directive_eval");
    const expected = [
      "Live Control Directives",
      "message_id=req_resume_live_1",
      "action=inject_next_turn",
      "reason=user redirected the active work",
      "instruction=Finish the sandbox report first, then continue MCP work.",
      "content=Prioritize the sandbox report before MCP follow-up."
    ];
    const ok = [prompt, preflight, replay].every((surface) => expected.every((needle) => surface.includes(needle)));
    return ok
      ? { name: "resume surfaces include persisted live control directives", status: "pass", message: "buildResumePrompt, renderResumePreflight, and replaySession preserve live request ids and instructions" }
      : { name: "resume surfaces include persisted live control directives", status: "fail", message: `prompt=${prompt.slice(0, 900)} preflight=${preflight.slice(0, 900)} replay=${replay.slice(0, 900)}` };
  } finally {
    runtime.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
}

export function checkWorkspaceModifyingFullSwarmRoutePolicy(): EvalCaseResult {
  const route = applyStructuredRoutingPolicy({
    mode: "full_swarm",
    confidence: 0.95,
    reason: "User asked for Agent Swarm with frontend, backend, and architecture roles.",
    requires_workspace: true,
    expected_side_effects: "modify_workspace",
    needs_parallelism: true,
    parallelism_reason: "Independent frontend, backend, and architecture workstreams.",
    swarm_value: "Multiple roles can work in parallel.",
    risk: "medium",
    fallback_mode: "coding_loop"
  });
  const ok = route.mode === "coding_loop"
    && route.fallback_mode === "coding_loop"
    && route.confidence <= 0.8
    && route.reason.includes("can still spawn internal Agent workers");
  return ok
    ? { name: "workspace-modifying full swarm routes use coding loop", status: "pass", message: "mutating full_swarm routes are demoted to coding_loop while preserving Agent delegation" }
    : { name: "workspace-modifying full swarm routes use coding loop", status: "fail", message: JSON.stringify(route) };
}

export function checkPlannerRejectsBadToolcallsFromLogs(): EvalCaseResult {
  const placeholderWrite: GeneratedPlan = {
    objective: "Build a simple database app",
    summary: "Bad model output copied from the observed failed log pattern.",
    intent: "create_project",
    tasks: [
      {
        task_id: "task_placeholder_write",
        title: "Write backend",
        description: "Write backend file.",
        objective: "Write backend file.",
        type: "tool_call",
        status: "pending",
        required_capabilities: ["Write"],
        inputs: {
          action: "Write",
          path: "src/engine.ts",
          content: "待代理根据设计文档自主生成完整的 TypeScript 源码"
        },
        expected_output: { format: "text" }
      }
    ]
  };
  const posixShell: GeneratedPlan = {
    ...placeholderWrite,
    tasks: [
      {
        ...placeholderWrite.tasks[0],
        task_id: "task_bad_shell",
        required_capabilities: ["Bash"],
        inputs: {
          action: "Bash",
          command: "mkdir -p simple-db && cat > src/server.js << 'EOF'\nconsole.log('bad')\nEOF",
          timeout: 30000
        }
      }
    ]
  };
  const placeholderRejected = catchesMessage(
    () => normalizeGeneratedPlanForRuntime(placeholderWrite, "Build a simple database app"),
    "placeholder Write.content"
  );
  const shellRejected = process.platform === "win32"
    ? catchesMessage(
        () => normalizeGeneratedPlanForRuntime(posixShell, "Build a simple database app"),
        "POSIX-only Bash command"
      )
    : true;
  const ok = placeholderRejected && shellRejected;
  return ok
    ? { name: "planner rejects bad toolcalls seen in latest logs", status: "pass", message: "placeholder Write content and Windows POSIX-only Bash plans fail normalization before execution" }
    : { name: "planner rejects bad toolcalls seen in latest logs", status: "fail", message: `placeholderRejected=${placeholderRejected} shellRejected=${shellRejected}` };
}

export function checkFullSwarmPlannerNestedDelegateBehavior(): EvalCaseResult {
  const invalid: GeneratedPlan = {
    objective: "Inspect delegated plan",
    summary: "Bad model output using nested delegation.",
    tasks: [
      {
        task_id: "task_delegate",
        title: "Delegated plan task",
        description: "A planner should express this as a normal routed task, not nested delegation.",
        objective: "Inspect delegated plan",
        type: "tool_call",
        status: "pending",
        required_capabilities: ["agent.delegate"],
        inputs: {
          action: "agent.delegate",
          task: "Inspect delegated plan"
        },
        expected_output: { format: "markdown" }
      }
    ]
  };
  const valid: GeneratedPlan = {
    ...invalid,
    tasks: [{
      ...invalid.tasks[0],
      inputs: {
        ...invalid.tasks[0].inputs,
        capability: "design.reason"
      }
    }]
  };
  let invalidRejected = false;
  try {
    normalizeGeneratedPlanForRuntime(invalid, "Inspect delegated plan");
  } catch (error) {
    invalidRejected = error instanceof Error && error.message.includes("agent.delegate without inputs.capability");
  }
  const normalized = normalizeGeneratedPlanForRuntime(valid, "Inspect delegated plan");
  const task = normalized.tasks[0];
  const ok = invalidRejected
    && task?.required_capabilities[0] === "design.reason"
    && task.type === "analysis"
    && task.inputs.action === undefined
    && task.inputs.capability === undefined;
  return ok
    ? { name: "full swarm planner rejects invalid nested delegation tasks", status: "pass", message: "agent.delegate planner tasks require an explicit routed capability and are flattened to direct swarm tasks" }
    : {
        name: "full swarm planner rejects invalid nested delegation tasks",
        status: "fail",
        message: `invalidRejected=${invalidRejected} normalized=${JSON.stringify(task)}`
      };
}

export function checkFullSwarmBlackboardToolRouteability(): EvalCaseResult {
  const plan: GeneratedPlan = {
    objective: "Share agent findings through blackboard",
    summary: "Use semantic blackboard tools from a full swarm plan.",
    tasks: [
      {
        task_id: "task_write_blackboard",
        title: "Write shared finding",
        description: "Persist a finding for other agents.",
        objective: "Write a blackboard entry.",
        type: "tool_call",
        status: "pending",
        required_capabilities: ["blackboard.write"],
        inputs: {
          action: "blackboard.write",
          key: "eval.routeability",
          type: "evidence",
          value: { ok: true }
        },
        expected_output: { format: "json" }
      },
      {
        task_id: "task_read_blackboard",
        title: "Read shared finding",
        description: "Read a finding written by another agent.",
        objective: "Read a blackboard entry.",
        type: "tool_call",
        status: "pending",
        required_capabilities: ["BlackboardRead"],
        inputs: {
          action: "BlackboardRead",
          key: "eval.routeability"
        },
        expected_output: { format: "json" },
        dependencies: ["task_write_blackboard"]
      }
    ]
  };
  const normalized = normalizeGeneratedPlanForRuntime(plan, "Share agent findings through blackboard");
  const capabilities = normalized.tasks.map((task) => task.required_capabilities[0]);
  const actions = normalized.tasks.map((task) => task.inputs.action);
  const toolAgent = builtinAgents.find((agent) => agent.role === "tool");
  const toolCapabilities = new Set(toolAgent?.capabilities ?? []);
  const write = normalizeToolAction(normalized.tasks[0]?.inputs ?? {});
  const read = normalizeToolAction(normalized.tasks[1]?.inputs ?? {});
  const scheduler = new TaskScheduler(3);
  const writeSafe = scheduler.isTaskConcurrencySafe(normalized.tasks[0]);
  const readSafe = scheduler.isTaskConcurrencySafe(normalized.tasks[1]);
  const ok = capabilities.join(",") === "blackboard.write,BlackboardRead"
    && actions.join(",") === "blackboard.write,BlackboardRead"
    && write.type === "blackboard.write"
    && read.type === "blackboard.read"
    && toolCapabilities.has("blackboard.write")
    && toolCapabilities.has("BlackboardRead")
    && !writeSafe
    && readSafe;
  return ok
    ? { name: "full swarm blackboard tools are routeable", status: "pass", message: "planner normalization, scheduler safety, and tool-agent capabilities recognize semantic blackboard tools" }
    : {
        name: "full swarm blackboard tools are routeable",
        status: "fail",
        message: `capabilities=${capabilities.join(",")} actions=${actions.join(",")} write=${JSON.stringify(write)} read=${JSON.stringify(read)} toolHasWrite=${toolCapabilities.has("blackboard.write")} toolHasRead=${toolCapabilities.has("BlackboardRead")} safe=${writeSafe}/${readSafe}`
      };
}

export function checkFullSwarmSchedulerParallelBehavior(): EvalCaseResult {
  const scheduler = new TaskScheduler(3);
  const readA = evalTask("read_a", "tool_call", ["", "tool.file.read"], { action: "file.read", path: "a.ts" });
  const readB = evalTask("read_b", "tool_call", ["tool.file.grep"], { action: "file.grep", root: ".", pattern: "foo" });
  const analysis = evalTask("analysis", "analysis", ["analysis.synthesize"], {});
  const write = evalTask("write", "tool_call", ["tool.file.edit"], { action: "file.edit", path: "a.ts", oldText: "a", newText: "b" });
  const missingCapability = evalTask("missing_capability", "tool_call", ["", "  "], { action: "file.read", path: "missing.ts" });
  const readyReadOnly = scheduler.selectReadyTasks(new Map([
    [readA.task_id, readA],
    [readB.task_id, readB],
    [analysis.task_id, analysis]
  ]), new Set());
  const readyWithMutation = scheduler.selectReadyTasks(new Map([
    [readA.task_id, readA],
    [write.task_id, write],
    [readB.task_id, readB]
  ]), new Set());
  const readyWithMissingCapability = scheduler.selectReadyTasks(new Map([
    [readA.task_id, readA],
    [missingCapability.task_id, missingCapability],
    [readB.task_id, readB]
  ]), new Set());
  const ok = readyReadOnly.map((task) => task.task_id).join(",") === "read_a,read_b,analysis"
    && readyWithMutation.length === 1
    && readyWithMutation[0]?.task_id === "write"
    && readyWithMissingCapability.length === 1
    && readyWithMissingCapability[0]?.task_id === "missing_capability";
  return ok
    ? { name: "full swarm scheduler batches independent read-only tasks", status: "pass", message: "read-only/tool analysis tasks can dispatch together while mutating or unrouteable tasks serialize" }
    : { name: "full swarm scheduler batches independent read-only tasks", status: "fail", message: `readonly=${readyReadOnly.map((task) => task.task_id).join(",")} mutation=${readyWithMutation.map((task) => task.task_id).join(",")} missing=${readyWithMissingCapability.map((task) => task.task_id).join(",")}` };
}
