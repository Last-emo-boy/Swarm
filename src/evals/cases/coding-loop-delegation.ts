import { spawnSync } from "node:child_process";
import type { EvalCaseResult } from "../helpers.js";

export function checkWorkerLoopRepairsInvalidToolCallsBehavior(root: string): EvalCaseResult {
  const script = `
import {
  parseWorkerLoopModelResult,
  repairWorkerLoopModelResult,
  validateWorkerLoopToolCalls
} from "./dist/agents/worker-loop-contract.js";

const missingInputText = JSON.stringify({
  status: "completed",
  summary: "read file",
  details: "Need a file read.",
  files_touched: [],
  next_actions: [],
  tool_calls: [
    { id: "bad_read", action: "file.read", inputs: {} }
  ]
});
const missingParsed = parseWorkerLoopModelResult(missingInputText);
const missingValidation = validateWorkerLoopToolCalls(missingParsed.tool_calls);
let repairCalls = 0;
const repaired = await repairWorkerLoopModelResult({
  originalText: missingInputText,
  validationError: missingValidation,
  model: "eval-model",
  task: { objective: "Inspect package metadata." },
  context: [],
  toolResults: [],
  loop: { turn: 1, remaining_turns: 5, remaining_tool_calls: 12 },
  async generateText(request) {
    repairCalls += 1;
    return JSON.stringify({
      status: "completed",
      summary: "read file",
      details: "Repaired the worker tool call.",
      files_touched: [],
      next_actions: [],
      tool_calls: [
        { id: "good_read", action: "file.read", inputs: { path: "package.json" } }
      ],
      repair_prompt_had_validation: String(request.user).includes("missing required input")
    });
  }
});

const emptyActionText = JSON.stringify({
  status: "completed",
  summary: "bad action",
  details: "Still malformed.",
  files_touched: [],
  next_actions: [],
  tool_calls: [
    { id: "bad_empty", action: "", inputs: { path: "README.md" } }
  ]
});
const emptyParsed = parseWorkerLoopModelResult(emptyActionText);
const emptyValidation = validateWorkerLoopToolCalls(emptyParsed.tool_calls);
let failedRepairCalls = 0;
const failedClosed = await repairWorkerLoopModelResult({
  originalText: emptyActionText,
  validationError: emptyValidation,
  model: "eval-model",
  task: { objective: "Trigger malformed worker call." },
  context: [],
  toolResults: [],
  loop: { turn: 1, remaining_turns: 5, remaining_tool_calls: 12 },
  async generateText() {
    failedRepairCalls += 1;
    return emptyActionText;
  }
});

console.log(JSON.stringify({
  missingValidation,
  emptyValidation,
  repairCalls,
  failedRepairCalls,
  repaired: {
    status: repaired.status,
    action: repaired.tool_calls[0]?.action,
    path: repaired.tool_calls[0]?.inputs?.path
  },
  failedClosed: {
    status: failedClosed.status,
    summary: failedClosed.summary,
    details: failedClosed.details,
    toolCalls: failedClosed.tool_calls.length
  }
}));
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    missingValidation?: string;
    emptyValidation?: string;
    repairCalls?: number;
    failedRepairCalls?: number;
    repaired?: { status?: string; action?: string; path?: string };
    failedClosed?: { status?: string; summary?: string; details?: string; toolCalls?: number };
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.missingValidation?.includes("missing required input")
    && parsed.emptyValidation?.includes("empty or missing action")
    && parsed.repairCalls === 1
    && parsed.failedRepairCalls === 1
    && parsed.repaired?.status === "completed"
    && parsed.repaired.action === "file.read"
    && parsed.repaired.path === "package.json"
    && parsed.failedClosed?.status === "failed"
    && parsed.failedClosed.toolCalls === 0
    && parsed.failedClosed.details?.includes("Swarm worker could not repair the model tool call JSON");
  return ok
    ? { name: "worker loop repairs invalid tool calls before execution", status: "pass", message: "child worker tool calls are validated, repaired once, and fail closed without executable tool_calls when still malformed" }
    : {
        name: "worker loop repairs invalid tool calls before execution",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkWorkerLoopProgressPayloadBehavior(root: string): EvalCaseResult {
  const script = `
import { buildWorkerToolProgressPayload } from "./dist/agents/worker-loop-contract.js";

const direct = buildWorkerToolProgressPayload({
  call: { id: "read_1", action: "file.read", inputs: { path: "README.md" } },
  result: { id: "read_1", action: "file.read", status: "success", summary: "read 1 file" },
  toolCallsCompleted: 1,
  remainingToolCalls: 7
});

const fallback = buildWorkerToolProgressPayload({
  call: { id: "grep_1", inputs: { action: "file.grep", pattern: "worker", root: "src" } },
  result: { id: "grep_1", status: "failed", summary: "missing required input: root", errorCode: "INVALID_INPUT" },
  toolCallsCompleted: 2,
  remainingToolCalls: 6
});

console.log(JSON.stringify({ direct, fallback }));
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    direct?: { action?: string; status?: string; message?: string; tool_calls_completed?: number; remaining_tool_calls?: number };
    fallback?: { action?: string; status?: string; message?: string; errorCode?: string };
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.direct?.action === "file.read"
    && parsed.direct?.status === "success"
    && parsed.direct?.tool_calls_completed === 1
    && parsed.direct?.remaining_tool_calls === 7
    && parsed.direct?.message?.includes("Worker tool file.read success: read 1 file")
    && parsed.fallback?.action === "file.grep"
    && parsed.fallback?.status === "failed"
    && parsed.fallback?.errorCode === "INVALID_INPUT"
    && parsed.fallback?.message?.includes("Worker tool file.grep failed: missing required input: root");
  return ok
    ? { name: "worker loop progress payload preserves tool identity", status: "pass", message: "child worker progress events keep action, status, counts, and message fallback even when the executed result omitted action" }
    : {
        name: "worker loop progress payload preserves tool identity",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkCodingLoopParallelReadOnlyDelegationBehavior(root: string): EvalCaseResult {
  const script = `
import { CodingAgentLoop } from "@swarm/runtime";
import { RuntimeEvents } from "@swarm/runtime";
import { defaultSwarmSettings } from "@swarm/config";

const settings = defaultSwarmSettings();
settings.permissions.defaultMode = "yolo";
settings.runtime.maxParallelTasks = 2;
const events = new RuntimeEvents();
let modelCalls = 0;
let runningDelegates = 0;
let maxRunningDelegates = 0;
const invocations = [];
const provider = {
  workerModel: "eval-model",
  async generateText() {
    modelCalls += 1;
    if (modelCalls === 1) {
      return JSON.stringify({
        status: "continue",
        summary: "spawn parallel read-only agents",
        message: "spawning",
        files_touched: [],
        next_actions: [],
        tool_calls: [
          { id: "agent_a", action: "Agent", inputs: { subagent_type: "researcher", preferred_mode: "parallel", prompt: "Research routing." } },
          { id: "agent_b", action: "Agent", inputs: { subagent_type: "reviewer", preferred_mode: "parallel", prompt: "Review routing." } }
        ]
      });
    }
    return JSON.stringify({
      status: "completed",
      summary: "done",
      message: "done",
      files_touched: [],
      next_actions: [],
      tool_calls: []
    });
  }
};
const loop = new CodingAgentLoop({
  workspace: process.cwd(),
  settings,
  provider,
  events,
  maxTurns: 2,
  maxToolCalls: 4,
  emitFinal: false,
  emitProgress: false,
  invokeAgent: async (request) => {
    runningDelegates += 1;
    maxRunningDelegates = Math.max(maxRunningDelegates, runningDelegates);
    invocations.push(request.preferred_agent_spec_id);
    await new Promise((resolve) => setTimeout(resolve, 50));
    runningDelegates -= 1;
    return {
      action: "agent.delegate",
      status: "success",
      summary: request.task,
      content: request.task,
      data: { agent_spec_id: request.preferred_agent_spec_id }
    };
  }
});
const result = await loop.run("Use parallel read-only agents.");
console.log(JSON.stringify({ status: result.status, maxRunningDelegates, invocations }));
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: { status?: string; maxRunningDelegates?: number; invocations?: string[] } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep the raw process output in the failure message below.
  }
  const ok = result.status === 0
    && parsed.status === "completed"
    && parsed.maxRunningDelegates === 2
    && parsed.invocations?.join(",") === "researcher,reviewer";
  return ok
    ? { name: "coding loop runs explicit read-only parallel delegates concurrently", status: "pass", message: "parallel researcher/reviewer Agent calls overlap under the runtime maxParallelTasks cap" }
    : {
        name: "coding loop runs explicit read-only parallel delegates concurrently",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
    };
}

export function checkCodingLoopParallelScopedWriteDelegationBehavior(root: string): EvalCaseResult {
  const script = `
import { CodingAgentLoop } from "@swarm/runtime";
import { RuntimeEvents } from "@swarm/runtime";
import { defaultSwarmSettings } from "@swarm/config";

const settings = defaultSwarmSettings();
settings.permissions.defaultMode = "yolo";
settings.runtime.maxParallelTasks = 2;
const events = new RuntimeEvents();
let modelCalls = 0;
let runningDelegates = 0;
let maxRunningDelegates = 0;
const scopes = [];
const provider = {
  workerModel: "eval-model",
  async generateText() {
    modelCalls += 1;
    if (modelCalls === 1) {
      return JSON.stringify({
        status: "continue",
        summary: "spawn parallel scoped-write agents",
        message: "spawning",
        files_touched: [],
        next_actions: [],
        tool_calls: [
          { id: "agent_a", action: "Agent", inputs: { subagent_type: "coder", preferred_mode: "parallel", file_scope: ["src/a.ts"], prompt: "Patch src/a.ts." } },
          { id: "agent_b", action: "Agent", inputs: { subagent_type: "coder", preferred_mode: "parallel", file_scope: ["src/b.ts"], prompt: "Patch src/b.ts." } }
        ]
      });
    }
    return JSON.stringify({
      status: "completed",
      summary: "done",
      message: "done",
      files_touched: [],
      next_actions: [],
      tool_calls: []
    });
  }
};
const loop = new CodingAgentLoop({
  workspace: process.cwd(),
  settings,
  provider,
  events,
  maxTurns: 2,
  maxToolCalls: 4,
  emitFinal: false,
  emitProgress: false,
  invokeAgent: async (request) => {
    runningDelegates += 1;
    maxRunningDelegates = Math.max(maxRunningDelegates, runningDelegates);
    scopes.push((request.file_scope ?? []).join(","));
    await new Promise((resolve) => setTimeout(resolve, 50));
    runningDelegates -= 1;
    return {
      action: "agent.delegate",
      status: "success",
      summary: request.task,
      content: request.task,
      data: { agent_spec_id: request.preferred_agent_spec_id, file_scope: request.file_scope }
    };
  }
});
const result = await loop.run("Use parallel scoped-write agents with disjoint file scopes.");
console.log(JSON.stringify({ status: result.status, maxRunningDelegates, scopes }));
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: { status?: string; maxRunningDelegates?: number; scopes?: string[] } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep the raw process output in the failure message below.
  }
  const ok = result.status === 0
    && parsed.status === "completed"
    && parsed.maxRunningDelegates === 2
    && parsed.scopes?.join("|") === "src/a.ts|src/b.ts";
  return ok
    ? { name: "coding loop runs disjoint scoped-write delegates concurrently", status: "pass", message: "parallel coder delegates overlap when their concrete file_scope values do not intersect" }
    : {
        name: "coding loop runs disjoint scoped-write delegates concurrently",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}
