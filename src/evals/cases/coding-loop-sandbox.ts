import { spawnSync } from "node:child_process";
import type { EvalCaseResult } from "../helpers.js";

export function checkCodingLoopRunToolPolicyBehavior(root: string): EvalCaseResult {
  const script = `
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CodingAgentLoop } from "@swarm/runtime";
import { RuntimeEvents } from "@swarm/runtime";
import { defaultSwarmSettings } from "@swarm/config";

const workspace = mkdtempSync(join(tmpdir(), "swarm-run-tool-policy-eval-"));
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
        summary: "try write",
        message: "writing",
        files_touched: [],
        next_actions: [],
        tool_calls: [
          { id: "write", action: "Write", inputs: { path: "denied.txt", content: "no" } }
        ]
      });
    }
  };
  const loop = new CodingAgentLoop({
    workspace,
    settings,
    provider,
    events,
    allowedTools: ["Read"],
    maxTurns: 1,
    maxToolCalls: 1,
    emitFinal: false,
    emitProgress: false
  });
  const result = await loop.run("Try to write.");
  console.log(JSON.stringify({
    status: result.status,
    deniedExists: existsSync(join(workspace, "denied.txt")),
    denied: toolResults.some((event) => String(event.summary).includes("Tool action denied by run tool policy: Write")),
    tool_status: toolResults[0]?.status,
    error_code: toolResults[0]?.errorCode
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
  let parsed: { status?: string; deniedExists?: boolean; denied?: boolean; tool_status?: string; error_code?: string } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in the failure message.
  }
  const ok = result.status === 0
    && parsed.status === "failed"
    && parsed.deniedExists === false
    && parsed.denied === true
    && parsed.tool_status === "failed"
    && parsed.error_code === "PERMISSION_DENIED";
  return ok
    ? { name: "coding loop enforces per-run tool allow policy before execution", status: "pass", message: "allowedTools permits Read while blocking Write before filesystem mutation" }
    : {
        name: "coding loop enforces per-run tool allow policy before execution",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}
