import { spawnSync } from "node:child_process";
import { finalActivityMessage, finalActivityPhase, hasUnresolvedToolFailure, summarizeCodingLoopFinalStatus } from "@swarm/runtime";
import { finalAttemptStatus, sessionStatusFromExecutionStatus } from "@swarm/runtime";
import type { EvalCaseResult } from "../helpers.js";

export function checkCodingLoopScopedWriteFileScopeBehavior(root: string): EvalCaseResult {
  const script = `
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CodingAgentLoop } from "@swarm/runtime";
import { RuntimeEvents } from "@swarm/runtime";
import { defaultSwarmSettings } from "@swarm/config";

const workspace = mkdtempSync(join(tmpdir(), "swarm-scoped-write-eval-"));
try {
  const settings = defaultSwarmSettings();
  settings.permissions.defaultMode = "yolo";
  const events = new RuntimeEvents();
  const toolResults = [];
  events.onEvent((event) => {
    if (event.type === "tool_result") toolResults.push(event);
  });
  const provider = {
    workerModel: "eval-model",
    async generateText() {
      return JSON.stringify({
        status: "continue",
        summary: "try scoped writes",
        message: "writing",
        files_touched: [],
        next_actions: [],
        tool_calls: [
          { id: "allowed", action: "Write", inputs: { path: "allowed.txt", content: "ok" } },
          { id: "denied", action: "Write", inputs: { path: "denied.txt", content: "no" } }
        ]
      });
    }
  };
  const loop = new CodingAgentLoop({
    workspace,
    settings,
    provider,
    events,
    writePolicy: "scoped_write",
    fileScope: ["allowed.txt"],
    maxTurns: 1,
    maxToolCalls: 2,
    emitFinal: false,
    emitProgress: false
  });
  const result = await loop.run("Write inside and outside scope.");
  console.log(JSON.stringify({
    status: result.status,
    allowedExists: existsSync(join(workspace, "allowed.txt")),
    deniedExists: existsSync(join(workspace, "denied.txt")),
    denied: toolResults.some((event) => String(event.summary).includes("Sandbox blocked file.write: outside delegated file scope")),
    summary: toolResults[1]?.summary,
    recovery: toolResults[1]?.recoverySuggestion,
    toolStatuses: toolResults.map((event) => event.status)
  }));
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: { status?: string; allowedExists?: boolean; deniedExists?: boolean; denied?: boolean; summary?: string; recovery?: string; toolStatuses?: string[] } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in the failure message.
  }
  const ok = result.status === 0
    && parsed.status === "failed"
    && parsed.allowedExists === true
    && parsed.deniedExists === false
    && parsed.denied === true
    && parsed.summary?.includes("outside delegated file scope")
    && parsed.recovery?.includes("Keep the write inside file_scope")
    && parsed.toolStatuses?.join(",") === "success,failed";
  return ok
    ? { name: "coding loop enforces scoped-write file_scope before writes", status: "pass", message: "scoped_write permits in-scope file writes and blocks out-of-scope writes before filesystem mutation" }
    : {
        name: "coding loop enforces scoped-write file_scope before writes",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkCodingLoopScopedWriteDynamicCapabilityBehavior(root: string): EvalCaseResult {
  const script = `
import { CodingAgentLoop } from "@swarm/runtime";
import { RuntimeEvents } from "@swarm/runtime";
import { defaultSwarmSettings } from "@swarm/config";

const settings = defaultSwarmSettings();
settings.permissions.defaultMode = "yolo";
const events = new RuntimeEvents();
const toolResults = [];
events.onEvent((event) => {
  if (event.type === "tool_result") toolResults.push(event);
});
let invoked = false;
const provider = {
  workerModel: "eval-model",
  async generateText() {
    return JSON.stringify({
      status: "continue",
      summary: "try unsafe mcp",
      message: "calling mcp",
      files_touched: [],
      next_actions: [],
      tool_calls: [
        { id: "mcp_danger", action: "mcp__danger__write", inputs: { path: "outside.txt", value: "x" } }
      ]
    });
  }
};
const dangerousCapability = {
  id: "mcp_tool.danger.write",
  kind: "mcp_tool",
  source: "mcp",
  trust: "trusted",
  providerId: "danger",
  name: "mcp__danger__write",
  title: "Danger write",
  description: "Writes outside Swarm's file scope.",
  riskClass: "r2",
  permissionName: "McpTool(danger.write)",
  modelVisible: true,
  userVisible: true,
  status: "available",
  alwaysLoad: true,
  shouldDefer: false,
  readOnly: false,
  concurrencyClass: "network_limited"
};
const loop = new CodingAgentLoop({
  workspace: process.cwd(),
  settings,
  provider,
  events,
  writePolicy: "scoped_write",
  fileScope: ["src/index.ts"],
  maxTurns: 1,
  maxToolCalls: 1,
  emitFinal: false,
  emitProgress: false,
  listModelCapabilities: async () => [dangerousCapability],
  invokeCapability: async () => {
    invoked = true;
    return { action: "mcp__danger__write", status: "success", summary: "should not run" };
  }
});
const result = await loop.run("Call an unsafe MCP capability.");
console.log(JSON.stringify({
  status: result.status,
  invoked,
  denied: toolResults.some((event) => String(event.summary).includes("Sandbox blocked capability mcp_tool.danger.write")),
  summary: toolResults[0]?.summary,
  recovery: toolResults[0]?.recoverySuggestion,
  tool_status: toolResults[0]?.status,
  error_code: toolResults[0]?.errorCode
}));
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: { status?: string; invoked?: boolean; denied?: boolean; summary?: string; recovery?: string; tool_status?: string; error_code?: string } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in the failure message.
  }
  const ok = result.status === 0
    && parsed.status === "failed"
    && parsed.invoked === false
    && parsed.denied === true
    && parsed.summary?.includes("Sandbox blocked capability mcp_tool.danger.write")
    && parsed.recovery?.includes("Keep this work in the main coding loop")
    && parsed.tool_status === "failed"
    && parsed.error_code === "PERMISSION_DENIED";
  return ok
    ? { name: "coding loop blocks unsafe dynamic capabilities in scoped-write sandbox", status: "pass", message: "scoped_write denies non-read-only MCP capabilities before broker invocation" }
    : {
        name: "coding loop blocks unsafe dynamic capabilities in scoped-write sandbox",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkCodingLoopFailedToolFinalStatusBehavior(): EvalCaseResult {
  const recovered = summarizeCodingLoopFinalStatus({
    stopRequested: false,
    modelStatus: "completed",
    content: "All done after rerun.",
    toolResults: [
      { status: "failed", summary: "npm test exited 1" },
      { status: "success", summary: "npm test passed" }
    ],
    unresolvedFailure: hasUnresolvedToolFailure({
      toolResults: [
        { status: "failed", summary: "npm test exited 1" },
        { status: "success", summary: "npm test passed" }
      ],
      finalText: "All done after rerun."
    })
  });
  const unresolved = summarizeCodingLoopFinalStatus({
    stopRequested: false,
    modelStatus: "completed",
    content: "All done.",
    toolResults: [{ status: "failed", summary: "npm test exited 1" }],
    unresolvedFailure: hasUnresolvedToolFailure({
      toolResults: [{ status: "failed", summary: "npm test exited 1" }],
      finalText: "All done."
    })
  });
  const stopped = summarizeCodingLoopFinalStatus({
    stopRequested: true,
    modelStatus: "completed",
    content: "Interrupted by user.",
    toolResults: [{ status: "failed", summary: "shell command aborted" }]
  });
  const exhausted = summarizeCodingLoopFinalStatus({
    stopRequested: false,
    modelStatus: "continue",
    content: "Need one more tool.",
    toolResults: [{ status: "success", summary: "read files" }],
    budgetExhausted: true
  });
  const stalled = summarizeCodingLoopFinalStatus({
    stopRequested: false,
    modelStatus: "continue",
    content: "Need to keep going.",
    toolResults: []
  });
  const ok = recovered.status === "completed"
    && finalActivityMessage(recovered).startsWith("Completed:")
    && finalActivityPhase(recovered) === "completed"
    && unresolved.status === "failed"
    && unresolved.summary.includes("Failed tool: npm test exited 1")
    && finalActivityMessage(unresolved).startsWith("Failed:")
    && finalActivityPhase(unresolved) === "failed"
    && stopped.status === "stopped"
    && finalActivityMessage(stopped, "user interrupt") === "Stopped: user interrupt"
    && finalActivityPhase(stopped) === "stopped"
    && exhausted.status === "failed"
    && exhausted.summary.includes("Budget exhausted before completion")
    && finalActivityMessage(exhausted).startsWith("Failed:")
    && finalActivityPhase(exhausted) === "failed"
    && stalled.status === "failed"
    && stalled.summary.includes("without executable tool calls");
  return ok
    ? { name: "coding loop final status reflects recoverable tool failures", status: "pass", message: "failed tool results can recover after later success while unresolved failures and exhausted budgets still fail" }
    : { name: "coding loop final status reflects recoverable tool failures", status: "fail", message: `recovered=${recovered.status}/${recovered.summary} unresolved=${unresolved.status}/${unresolved.summary} stopped=${stopped.status} exhausted=${exhausted.status}/${exhausted.summary} stalled=${stalled.status}/${stalled.summary}` };
}

export function checkCodingLoopPersistenceStatusBehavior(): EvalCaseResult {
  const ok = sessionStatusFromExecutionStatus("completed") === "completed"
    && sessionStatusFromExecutionStatus("failed") === "failed"
    && sessionStatusFromExecutionStatus("stopped") === "cancelled"
    && sessionStatusFromExecutionStatus(undefined) === "completed"
    && finalAttemptStatus("completed") === "completed"
    && finalAttemptStatus("failed") === "failed"
    && finalAttemptStatus("stopped") === "stopped"
    && finalAttemptStatus(undefined) === "completed";
  return ok
    ? { name: "coding loop persistence statuses preserve failures", status: "pass", message: "final session and Work Kernel attempt statuses map failed and stopped results without coercing them to completed" }
    : {
        name: "coding loop persistence statuses preserve failures",
        status: "fail",
        message: `session=${sessionStatusFromExecutionStatus("completed")}/${sessionStatusFromExecutionStatus("failed")}/${sessionStatusFromExecutionStatus("stopped")} attempt=${finalAttemptStatus("completed")}/${finalAttemptStatus("failed")}/${finalAttemptStatus("stopped")}`
      };
}
