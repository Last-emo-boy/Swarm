import { spawnSync } from "node:child_process";
import type { EvalCaseResult } from "../helpers.js";

export function checkGatewayToolWorkEventStreamBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { SwarmGatewayServer } from "@swarm/gateway";

const dir = mkdtempSync(join(tmpdir(), "swarm-gateway-work-stream-eval-"));
const workspace = resolve(dir, "workspace");
mkdirSync(workspace, { recursive: true });
const gateway = new SwarmGatewayServer({ workspace, databasePath: resolve(dir, "swarm.db"), port: 0 });

async function readTaskRecord(url, taskId) {
  const response = await fetch(url);
  const reader = response.body?.getReader();
  if (!reader) {
    return { eventName: undefined, record: undefined, error: "missing-reader" };
  }
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split("\\n\\n");
    buffer = blocks.pop() ?? "";
    for (const block of blocks) {
      const lines = block.split(/\\r?\\n/).filter(Boolean);
      const eventName = lines.find((line) => line.startsWith("event: "))?.slice(7);
      const dataLine = lines.find((line) => line.startsWith("data: "))?.slice(6);
      if (!eventName || !dataLine) {
        continue;
      }
      const parsed = JSON.parse(dataLine);
      if (eventName === "task" && parsed.task_id === taskId) {
        await reader.cancel();
        return { eventName, record: parsed };
      }
    }
  }
  await reader.cancel();
  return { eventName: undefined, record: undefined, error: "timeout" };
}

try {
  const sessionId = "gateway_work_stream_eval";
  gateway.runtime.ensureTuiChatSession(sessionId);
  const started = await gateway.start();
  gateway.runtime.events.emitEvent({
    type: "tool_result",
    session_id: sessionId,
    task_id: "tool_stream_patch",
    title: "Patch file",
    action: "file.edit",
    summary: "patched src/app.ts",
    status: "failed",
    write_policy: "scoped_write",
    file_scope: ["src/app.ts"],
    sandbox: {
      decision: "deny",
      policy: "scoped_write",
      subject: "tool_action",
      reason: "Scoped-write sandbox denied tool action: file.edit outside file_scope (private/out.ts)",
      action: "file.edit",
      targets: ["private/out.ts"],
      file_scope: ["src/app.ts"]
    }
  });
  const streamed = await readTaskRecord(\`\${started.url}/v1/sessions/\${sessionId}/work-events\`, "tool_stream_patch");
  const record = streamed.record;
  const ok = streamed.eventName === "task"
    && record?.kind === "task"
    && record?.task_id === "tool_stream_patch"
    && record?.phase === "failed"
    && record?.status === "failed"
    && record?.capability === "file.edit"
    && record?.write_policy === "scoped_write"
    && record?.file_scope?.join(",") === "src/app.ts"
    && record?.sandbox?.status === "denied"
    && record?.sandbox?.policy === "scoped_write"
    && record?.sandbox?.targets?.includes("private/out.ts");
  console.log(JSON.stringify({ ok, streamed }));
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
    ok?: boolean;
    streamed?: {
      eventName?: string;
      error?: string;
      record?: {
        kind?: string;
        task_id?: string;
        phase?: string;
        status?: string;
        capability?: string;
        write_policy?: string;
        file_scope?: string[];
        sandbox?: {
          status?: string;
          policy?: string;
          targets?: string[];
        };
      };
    };
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Preserve raw output in failure mode.
  }
  return result.status === 0 && parsed.ok
    ? { name: "Gateway work-event stream emits tool results as task protocol records", status: "pass", message: "session work-events SSE emits tool_result updates as task records with write policy, file scope, and sandbox metadata" }
    : {
        name: "Gateway work-event stream emits tool results as task protocol records",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkGatewayQueueAndActivityWorkEventStreamBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { SwarmGatewayServer } from "@swarm/gateway";

const dir = mkdtempSync(join(tmpdir(), "swarm-gateway-queue-activity-eval-"));
const workspace = resolve(dir, "workspace");
mkdirSync(workspace, { recursive: true });
const gateway = new SwarmGatewayServer({ workspace, databasePath: resolve(dir, "swarm.db"), port: 0 });

async function readWorkEvents(url, wanted) {
  const response = await fetch(url);
  const reader = response.body?.getReader();
  if (!reader) {
    return { found: {}, error: "missing-reader" };
  }
  const decoder = new TextDecoder();
  const found = {};
  let buffer = "";
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline && Object.keys(found).length < wanted.length) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split("\\n\\n");
    buffer = blocks.pop() ?? "";
    for (const block of blocks) {
      const lines = block.split(/\\r?\\n/).filter(Boolean);
      const eventName = lines.find((line) => line.startsWith("event: "))?.slice(7);
      const dataLine = lines.find((line) => line.startsWith("data: "))?.slice(6);
      if (!eventName || !dataLine || !wanted.includes(eventName) || found[eventName]) {
        continue;
      }
      found[eventName] = { eventName, record: JSON.parse(dataLine) };
    }
  }
  await reader.cancel();
  return Object.keys(found).length === wanted.length ? { found } : { found, error: "timeout" };
}

try {
  const sessionId = "gateway_queue_activity_eval";
  gateway.runtime.ensureTuiChatSession(sessionId);
  const started = await gateway.start();
  gateway.runtime.events.emitEvent({
    type: "queue",
    queue: "worker_slots",
    operation: "enqueue",
    id: "worker_eval_1",
    size: 1,
    session_id: sessionId,
    message: "Waiting for a worker slot: running 1/1"
  });
  gateway.runtime.events.emitEvent({
    type: "loop_activity",
    session_id: sessionId,
    phase: "running_tool",
    message: "Worker tool file.grep failed: missing required input: root",
    tool: "file.grep",
    task_id: "worker_eval_task",
    status: "failed",
    summary: "missing required input: root",
    errorCode: "INVALID_INPUT",
    recoverySuggestion: "Correct the tool arguments and retry; use file.read or tool context to build a more precise request."
  });
  const streamed = await readWorkEvents(\`\${started.url}/v1/sessions/\${sessionId}/work-events\`, ["queue", "activity"]);
  const queue = streamed.found?.queue?.record;
  const activity = streamed.found?.activity?.record;
  const ok = streamed.found?.queue?.eventName === "queue"
    && queue?.kind === "queue"
    && queue?.session_id === sessionId
    && queue?.queue === "worker_slots"
    && queue?.operation === "enqueue"
    && queue?.worker_id === "worker_eval_1"
    && queue?.message?.includes("Waiting for a worker slot")
    && streamed.found?.activity?.eventName === "activity"
    && activity?.kind === "activity"
    && activity?.session_id === sessionId
    && activity?.phase === "running_tool"
    && activity?.task_id === "worker_eval_task"
    && activity?.tool === "file.grep"
    && activity?.status === "failed"
    && activity?.summary === "missing required input: root"
    && activity?.error_code === "INVALID_INPUT"
    && activity?.recovery_suggestion?.includes("Correct the tool arguments and retry");
  console.log(JSON.stringify({ ok, streamed }));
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
    ok?: boolean;
    streamed?: {
      error?: string;
      found?: {
        queue?: {
          eventName?: string;
          record?: {
            kind?: string;
            session_id?: string;
            queue?: string;
            operation?: string;
            worker_id?: string;
            message?: string;
          };
        };
        activity?: {
          eventName?: string;
          record?: {
            kind?: string;
            session_id?: string;
            phase?: string;
            task_id?: string;
            tool?: string;
            status?: string;
            summary?: string;
            error_code?: string;
            recovery_suggestion?: string;
          };
        };
      };
    };
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Preserve raw output in failure mode.
  }
  return result.status === 0 && parsed.ok
    ? { name: "Gateway work-event stream emits queue and activity protocol records", status: "pass", message: "session work-events SSE replays worker-slot queue records and structured worker activity records for automation consumers" }
    : {
        name: "Gateway work-event stream emits queue and activity protocol records",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}
