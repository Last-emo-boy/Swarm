import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { formatHeadlessProgress, formatRuntimeEventBrief } from "@swarm/runtime";
import { runtimeEventToActionRow } from "@swarm/tui";
import { applyWorkRecordToTuiState, type TuiWorkState } from "@swarm/tui";
import { normalizeToolAction } from "@swarm/tooling/tools";
import { createEnvelope } from "@swarm/protocol";
import { SwarmDatabase } from "@swarm/storage";
import { TraceStore } from "@swarm/storage";
import { BlackboardStore } from "@swarm/storage";
import { ArtifactStore } from "@swarm/storage";
import { TaskStateStore } from "@swarm/storage";
import { RuntimeEvents } from "@swarm/runtime";
import { buildHeadlessRunArtifacts } from "@swarm/runtime";
import { buildProtocolReplay, diffProtocolReplaySnapshots } from "@swarm/runtime";
import { AgentRegistry } from "@swarm/runtime";
import { EnvelopeRouter } from "@swarm/runtime";
import { buildWorkRecordFromRuntimeEvent } from "@swarm/runtime";
import { evalAgentCard, type EvalCaseResult, evalTaskPacket, fileContains, isRecord } from "../helpers.js";

export function checkWorkerTopologyWorkProtocolBehavior(): EvalCaseResult {
  const now = new Date(0).toISOString();
  const taskPacket = evalTaskPacket({
    objective: "Review the patch.",
    agent_spec_id: "reviewer",
    invocation_mode: "parallel" as const,
    persona_snapshot: "reviewer",
    role_title: "Reviewer",
    file_scope: ["src/runtime/**"],
    allowed_tools: ["Read", "Grep"],
    write_policy: "read_only" as const,
    budget: { max_turns: 3, max_tool_calls: 7 },
    expected_output: "Return findings.",
    return_conditions: ["done"]
  });
  const spawnEvent = {
    type: "agent_spawn_decision" as const,
    worker_id: "worker_topology_1",
    parent_session_id: "parent_session_1",
    decision: {
      agent_spec_id: "reviewer",
      invocation_mode: "parallel" as const,
      reason: "parallel review",
      confidence: 0.9,
      display_name: "Ada",
      role_title: "Reviewer"
    },
    task_packet: taskPacket
  };
  const worker = {
    worker_id: "worker_topology_1",
    display_name: "Ada",
    role_title: "Reviewer",
    parent_session_id: "parent_session_1",
    worker_session_id: "worker_session_1",
    agent_spec_id: "reviewer",
    invocation_mode: "parallel" as const,
    handoff_id: "handoff_topology_1",
    capability: "code.review",
    objective: "Review the patch.",
    status: "completed" as const,
    file_scope: ["src/runtime/**"],
    tool_budget: { max_turns: 3, max_tool_calls: 7 },
    task_packet: taskPacket,
    output_contract: "Return findings.",
    spawn_reason: "parallel review",
    requested_by: "main_swarm",
    blocked_reason: "none",
    outcome: {
      changed_files: ["src/runtime/work-protocol.ts"],
      tests_run: ["npm run check"],
      intermediate_artifacts: ["artifact://worker-summary"],
      final_summary: "reviewed"
    },
    created_at: now,
    updated_at: now
  };
  const spawnWork = buildWorkRecordFromRuntimeEvent(spawnEvent, now);
  const spawnBrief = formatRuntimeEventBrief(spawnEvent);
  const spawnHeadless = formatHeadlessProgress(spawnEvent);
  const spawnRow = runtimeEventToActionRow(spawnEvent, 0);
  const workerEvent = { type: "worker" as const, worker, status: worker.status, message: "done" };
  const workerWork = buildWorkRecordFromRuntimeEvent(workerEvent, now);
  const workerRow = runtimeEventToActionRow(workerEvent, 1);
  const startedWork = buildWorkRecordFromRuntimeEvent({
    type: "agent_run_started",
    worker,
    task_packet: evalTaskPacket({
      objective: worker.objective,
      agent_spec_id: "reviewer",
      invocation_mode: "parallel",
      persona_snapshot: "reviewer",
      role_title: "Reviewer",
      file_scope: worker.file_scope,
      allowed_tools: ["Read", "Grep"],
      write_policy: "read_only",
      budget: worker.tool_budget,
      expected_output: worker.output_contract,
      return_conditions: ["done"]
    })
  }, now);
  const handoffWork = buildWorkRecordFromRuntimeEvent({
    type: "handoff_started",
    handoff: {
      handoff_id: "handoff_topology_1",
      worker_id: worker.worker_id,
      parent_session_id: worker.parent_session_id,
      source_agent: "main_swarm",
      target_agent_spec_id: "reviewer",
      reason: "focused review",
      status: "active",
      task_packet: evalTaskPacket({
        objective: worker.objective,
        agent_spec_id: "reviewer",
        invocation_mode: "handoff",
        persona_snapshot: "reviewer",
        role_title: "Reviewer",
        file_scope: worker.file_scope,
        allowed_tools: ["Read"],
        write_policy: "read_only",
        budget: worker.tool_budget,
        expected_output: "handoff report",
        return_conditions: ["returned"]
      }),
      created_at: now,
      updated_at: now
    }
  }, now);
  const spawnOk = spawnWork.kind === "task"
    && spawnWork.worker_id === worker.worker_id
    && spawnWork.session_id === worker.parent_session_id
    && spawnWork.parent_session_id === worker.parent_session_id
    && spawnWork.agent_spec_id === "reviewer"
    && spawnWork.invocation_mode === "parallel"
    && spawnWork.write_policy === "read_only"
    && spawnWork.file_scope?.includes("src/runtime/**")
    && spawnWork.tool_budget?.max_tool_calls === 7
    && spawnWork.output_contract === "Return findings."
    && spawnWork.spawn_reason === "parallel review"
    && spawnRow.details.includes("policy=read_only")
    && spawnBrief.includes("policy=read_only")
    && spawnBrief.includes("parent=parent_session_1")
    && Boolean(spawnHeadless?.includes("policy=read_only"))
    && Boolean(spawnHeadless?.includes("parent=parent_session_1"));
  const workerOk = workerWork.kind === "task"
    && workerWork.worker_id === worker.worker_id
    && workerWork.parent_session_id === worker.parent_session_id
    && workerWork.worker_session_id === worker.worker_session_id
    && workerWork.agent_spec_id === "reviewer"
    && workerWork.invocation_mode === "parallel"
    && workerWork.handoff_id === worker.handoff_id
    && workerWork.capability === "code.review"
    && workerWork.write_policy === "read_only"
    && workerWork.file_scope?.includes("src/runtime/**")
    && workerWork.tool_budget?.max_tool_calls === 7
    && workerWork.output_contract === worker.output_contract
    && workerWork.spawn_reason === worker.spawn_reason
    && workerWork.requested_by === worker.requested_by
    && workerWork.blocked_reason === worker.blocked_reason
    && workerWork.changed_files?.includes("src/runtime/work-protocol.ts")
    && workerWork.tests_run?.includes("npm run check")
    && workerWork.intermediate_artifacts?.includes("artifact://worker-summary")
    && workerRow.details.includes("policy=read_only");
  const startedOk = startedWork.kind === "task"
    && startedWork.agent_spec_id === "reviewer"
    && startedWork.invocation_mode === "parallel"
    && startedWork.parent_session_id === worker.parent_session_id
    && startedWork.write_policy === "read_only";
  const handoffOk = handoffWork.kind === "task"
    && handoffWork.handoff_id === "handoff_topology_1"
    && handoffWork.worker_id === worker.worker_id
    && handoffWork.parent_session_id === worker.parent_session_id
    && handoffWork.invocation_mode === "handoff"
    && handoffWork.source_agent === "main_swarm"
    && handoffWork.target_agent_spec_id === "reviewer"
    && handoffWork.write_policy === "read_only"
    && handoffWork.file_scope?.includes("src/runtime/**")
    && handoffWork.tool_budget?.max_turns === 3
    && handoffWork.output_contract === "handoff report";
  return spawnOk && workerOk && startedOk && handoffOk
    ? { name: "work protocol preserves worker topology", status: "pass", message: "spawn, worker, and handoff task records include parent, worker session, agent spec, mode, write policy, scope, budget, outcome, and handoff links" }
    : {
        name: "work protocol preserves worker topology",
        status: "fail",
        message: `spawn=${JSON.stringify(spawnWork)} spawnBrief=${spawnBrief} spawnHeadless=${spawnHeadless ?? "-"} spawnRow=${JSON.stringify(spawnRow)} worker=${JSON.stringify(workerWork)} workerRow=${JSON.stringify(workerRow)} started=${JSON.stringify(startedWork)} handoff=${JSON.stringify(handoffWork)}`
      };
}

export function checkToolResultWorkProtocolBehavior(): EvalCaseResult {
  const event = {
    type: "tool_result" as const,
    session_id: "tool_work_eval",
    task_id: "tool_patch",
    title: "Patch source file",
    action: "file.edit",
    summary: "patched src/app.ts",
    status: "partial" as const,
    attempt: 2,
    write_policy: "scoped_write" as const,
    file_scope: ["src/app.ts"]
  };
  const work = buildWorkRecordFromRuntimeEvent(event, new Date(0).toISOString());
  let state: TuiWorkState = {
    taskStates: new Map(),
    taskCompleted: 0,
    taskTotal: 0
  };
  if (work.kind === "task") {
    state = applyWorkRecordToTuiState(state, work);
  }
  const task = state.taskStates.get("tool_patch");
  const row = runtimeEventToActionRow(event, 0);
  const ok = work.kind === "task"
    && work.phase === "completed"
    && work.status === "partial"
    && work.result_status === "partial"
    && work.capability === "file.edit"
    && work.action === "file.edit"
    && work.attempt === 2
    && work.write_policy === "scoped_write"
    && work.file_scope?.join(",") === "src/app.ts"
    && task?.phase === "completed"
    && task?.attempt === 2
    && task?.writePolicy === "scoped_write"
    && task?.fileScope?.join(",") === "src/app.ts"
    && row.kind === "tool"
    && row.details.includes("policy=scoped_write")
    && row.details.includes("scope=src/app.ts");
  return ok
    ? { name: "tool results map into task work records", status: "pass", message: "tool_result runtime events become unified task records and update TUI task state without losing tool-row UX" }
    : {
        name: "tool results map into task work records",
        status: "fail",
        message: `work=${JSON.stringify(work)} row=${JSON.stringify(row)} state=${JSON.stringify([...state.taskStates.entries()])}`
      };
}

export function checkProtocolReplayForcedVerdictBehavior(): EvalCaseResult {
  const replay = buildProtocolReplay({
    sessionId: "eval-protocol-replay-verdict",
    generatedAt: "2026-05-22T00:00:00.000Z",
    envelopes: [
      createEnvelope({
        swarm_id: "swarm_eval_protocol_replay",
        session_id: "eval-protocol-replay-verdict",
        task_id: "worker-replay-verdict",
        from: { agent_id: "main_swarm" },
        to: { agent_id: "worker:worker-replay-verdict", capability: "code.test" },
        type: "task.assign",
        intent: "task.assign",
        payload: {
          worker_id: "worker-replay-verdict",
          objective: "Exercise forced replay verdict"
        },
        idempotency_key: "eval-protocol-replay-verdict:assign"
      }),
      createEnvelope({
        swarm_id: "swarm_eval_protocol_replay",
        session_id: "eval-protocol-replay-verdict",
        task_id: "worker-replay-verdict",
        from: { agent_id: "worker:worker-replay-verdict" },
        to: { agent_id: "main_swarm" },
        type: "task.result",
        intent: "task.result",
        payload: {
          worker_id: "worker-replay-verdict",
          summary: "replay verdict completed"
        },
        idempotency_key: "eval-protocol-replay-verdict:result"
      })
    ]
  });
  const diff = diffProtocolReplaySnapshots({
    live: replay,
    replay,
    generatedAt: "2026-05-22T00:00:01.000Z"
  });
  const artifacts = buildHeadlessRunArtifacts({
    objective: "Force protocol replay verdict",
    workspace: "E:/Playground/Swarm",
    mode: "coding_loop",
    startedAt: "2026-05-22T00:00:00.000Z",
    endedAt: "2026-05-22T00:00:01.000Z",
    durationMs: 1000,
    capturedEvents: [],
    protocolReplayDiff: diff,
    result: {
      session_id: "eval-protocol-replay-verdict",
      status: "completed",
      content: "Protocol replay verdict passed."
    }
  });
  const ok = diff.replay_verdict.forced === true
    && diff.replay_verdict.status === "pass"
    && artifacts.report.protocol_replay_diff?.replay_verdict.forced === true
    && artifacts.telemetry.protocol_replay_diff?.status === "pass";
  return ok
    ? { name: "protocol replay eval forces replay verdict", status: "pass", message: "offline eval uses protocol replay diff verdict as the pass/fail source" }
    : { name: "protocol replay eval forces replay verdict", status: "fail", message: JSON.stringify({ diff, report: artifacts.report.protocol_replay_diff }) };
}

export function checkBlackboardToolSurfaceBehavior(root: string): EvalCaseResult {
  const write = normalizeToolAction({ action: "BlackboardWrite", key: "agent.finding", type: "evidence", value: { ok: true }, tags: ["agent"] });
  const search = normalizeToolAction({ action: "BlackboardSearch", query: "finding", tag: "agent", limit: 5 });
  const read = normalizeToolAction({ action: "BlackboardRead", key: "agent.finding" });
  const list = normalizeToolAction({ action: "BlackboardList", type: "evidence", key_prefix: "agent.", limit: 10 });
  const noRawEnvelopeTool = !fileContains(root, "src/extensions/builtin-tools.ts", "EnvelopeWrite")
    && !fileContains(root, "src/extensions/builtin-tools.ts", "sendEnvelope")
    && !fileContains(root, "packages/runtime/src/coding-agent-loop.ts", "EnvelopeWrite");
  const childAllowsRuntimeTraffic = fileContains(root, "src/runtime/child-transport.ts", "envelope.type === \"task.progress\"")
    && fileContains(root, "src/runtime/child-transport.ts", "envelope.type === \"blackboard.write\"")
    && fileContains(root, "src/runtime/child-transport.ts", "envelope.type === \"blackboard.read\"");
  const ok = write.type === "blackboard.write"
    && write.entryType === "evidence"
    && search.type === "blackboard.search"
    && search.query === "finding"
    && read.type === "blackboard.read"
    && read.key === "agent.finding"
    && list.type === "blackboard.list"
    && list.entryType === "evidence"
    && noRawEnvelopeTool
    && childAllowsRuntimeTraffic;
  return ok
    ? { name: "blackboard semantic tools expose shared state without raw envelopes", status: "pass", message: "BlackboardWrite/Search/Read/List normalize to semantic actions and child runtime traffic includes progress plus blackboard envelopes" }
    : { name: "blackboard semantic tools expose shared state without raw envelopes", status: "fail", message: `write=${JSON.stringify(write)} search=${JSON.stringify(search)} read=${JSON.stringify(read)} list=${JSON.stringify(list)} noRawEnvelopeTool=${noRawEnvelopeTool} childAllowsRuntimeTraffic=${childAllowsRuntimeTraffic}` };
}

export function checkBlackboardRouterBehavior(): EvalCaseResult {
  const dir = mkdtempSync(resolve(tmpdir(), "swarm-eval-"));
  const database = new SwarmDatabase(resolve(dir, "swarm.db"));
  try {
    const events = new RuntimeEvents();
    const router = new EnvelopeRouter(
      new AgentRegistry(events),
      new TraceStore(database),
      events,
      new BlackboardStore(database)
    );
    const written: unknown[] = [];
    const incoming: Array<{ type: string; intent: string; payload: unknown }> = [];
    events.onEvent((event) => {
      if (event.type === "blackboard") {
        written.push(event.entry);
      }
    });
    router.on("incoming", (envelope) => {
      incoming.push({ type: envelope.type, intent: envelope.intent, payload: envelope.payload });
    });
    const writeEnvelope = createEnvelope({
      swarm_id: "swarm_eval",
      session_id: "session_eval",
      task_id: "task_eval",
      from: { agent_id: "agent_eval", role: "researcher" },
      to: { agent_id: "blackboard", role: "blackboard" },
      type: "blackboard.write",
      intent: "blackboard.write",
      payload: {
        key: "eval.blackboard",
        type: "evidence",
        value: { result: "ok" },
        tags: ["eval"]
      },
      correlation_id: "corr_write"
    });
    void router.dispatch(writeEnvelope);
    const readEnvelope = createEnvelope({
      swarm_id: "swarm_eval",
      session_id: "session_eval",
      task_id: "task_eval",
      from: { agent_id: "agent_eval", role: "researcher" },
      to: { agent_id: "blackboard", role: "blackboard" },
      type: "blackboard.read",
      intent: "blackboard.read",
      payload: { key: "eval.blackboard" },
      correlation_id: "corr_read"
    });
    void router.dispatch(readEnvelope);
    const readAck = incoming.find((envelope) => envelope.intent === "blackboard.read.ack");
    const readPayload = isRecord(readAck?.payload) ? readAck.payload : {};
    const entries = Array.isArray(readPayload.entries) ? readPayload.entries : [];
    const firstEntry = isRecord(entries[0]) ? entries[0] : {};
    const ok = written.length === 1 && firstEntry.key === "eval.blackboard";
    return ok
      ? { name: "router handles blackboard write/read envelopes", status: "pass", message: "router writes blackboard entries and returns read ack entries" }
      : { name: "router handles blackboard write/read envelopes", status: "fail", message: `written=${written.length} incoming=${JSON.stringify(incoming)}` };
  } finally {
    database.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

export function checkSwarmProtocolRouterBehavior(root: string): EvalCaseResult {
  const dir = mkdtempSync(resolve(tmpdir(), "swarm-protocol-eval-"));
  const database = new SwarmDatabase(resolve(dir, "swarm.db"));
  try {
    const events = new RuntimeEvents();
    const registry = new AgentRegistry(events);
    const sent: unknown[] = [];
    registry.register(evalAgentCard("agent_a", "researcher", ["code.audit"]), { send: (message: unknown) => { sent.push(message); return true; } } as never);
    registry.register(evalAgentCard("agent_b", "reviewer", ["code.audit"]), { send: (message: unknown) => { sent.push(message); return true; } } as never);
    const router = new EnvelopeRouter(
      registry,
      new TraceStore(database),
      events,
      new BlackboardStore(database),
      new ArtifactStore(database),
      new TaskStateStore(database)
    );
    const incoming: Array<{ type: string; intent: string; payload: unknown }> = [];
    router.on("incoming", (envelope) => {
      incoming.push({ type: envelope.type, intent: envelope.intent, payload: envelope.payload });
    });

    const writeEnvelope = createEnvelope({
      swarm_id: "swarm_protocol_eval",
      session_id: "session_protocol_eval",
      task_id: "task_protocol_eval",
      from: { agent_id: "planner", role: "coordinator" },
      to: { agent_id: "blackboard", role: "blackboard" },
      type: "blackboard.write",
      intent: "blackboard.write",
      payload: { key: "protocol.entry", type: "evidence", value: { status: "draft" } }
    });
    void router.dispatch(createEnvelope({
      swarm_id: "swarm_protocol_eval",
      session_id: "session_protocol_eval",
      from: { agent_id: "planner", role: "coordinator" },
      to: { agent_id: "router", role: "router" },
      type: "swarm.init",
      intent: "swarm.init",
      payload: { objective: "protocol eval" }
    }));
    void router.dispatch(createEnvelope({
      swarm_id: "swarm_protocol_eval",
      session_id: "session_protocol_eval",
      from: { agent_id: "dynamic_agent", role: "researcher" },
      to: { agent_id: "router", role: "router" },
      type: "agent.register",
      intent: "agent.register",
      payload: evalAgentCard("dynamic_agent", "researcher", ["docs.summarize"])
    }));
    void router.dispatch(createEnvelope({
      swarm_id: "swarm_protocol_eval",
      session_id: "session_protocol_eval",
      from: { agent_id: "dynamic_agent", role: "researcher" },
      to: { agent_id: "router", role: "router" },
      type: "agent.update_status",
      intent: "agent.update_status",
      payload: { agent_id: "dynamic_agent", status: "busy" }
    }));
    void router.dispatch(createEnvelope({
      swarm_id: "swarm_protocol_eval",
      session_id: "session_protocol_eval",
      task_id: "task_created_eval",
      from: { agent_id: "planner", role: "coordinator" },
      to: { agent_id: "router", role: "router" },
      type: "task.create",
      intent: "task.create",
      payload: {
        task_id: "task_created_eval",
        title: "Protocol task",
        description: "Persist a task created through an envelope.",
        objective: "Persist task",
        type: "analysis",
        status: "created",
        required_capabilities: ["code.audit"],
        inputs: {},
        expected_output: { format: "markdown" }
      }
    }));
    void router.dispatch(createEnvelope({
      swarm_id: "swarm_protocol_eval",
      session_id: "session_protocol_eval",
      task_id: "task_created_eval",
      from: { agent_id: "planner", role: "coordinator" },
      to: { agent_id: "router", role: "router" },
      type: "task.cancel",
      intent: "task.cancel",
      payload: {
        task_id: "task_created_eval",
        title: "Protocol task",
        description: "Persist a task created through an envelope.",
        objective: "Persist task",
        type: "analysis",
        required_capabilities: ["code.audit"],
        inputs: {},
        expected_output: { format: "markdown" }
      }
    }));
    void router.dispatch(createEnvelope({
      swarm_id: "swarm_protocol_eval",
      session_id: "session_protocol_eval",
      from: { agent_id: "planner", role: "coordinator" },
      to: { agent_id: "router", role: "router" },
      type: "artifact.create",
      intent: "artifact.create",
      payload: { artifact_id: "artifact_eval", path: "reports/eval.md", type: "markdown", summary: "draft" }
    }));
    void router.dispatch(createEnvelope({
      swarm_id: "swarm_protocol_eval",
      session_id: "session_protocol_eval",
      from: { agent_id: "planner", role: "coordinator" },
      to: { agent_id: "router", role: "router" },
      type: "artifact.update",
      intent: "artifact.update",
      payload: { artifact_id: "artifact_eval", path: "reports/final.md", type: "markdown", summary: "final" }
    }));
    void router.dispatch(writeEnvelope);
    const writeAck = incoming.find((envelope) => envelope.intent === "blackboard.write.ack");
    const writePayload = isRecord(writeAck?.payload) ? writeAck.payload : {};
    const entry = isRecord(writePayload.entry) ? writePayload.entry : {};

    void router.dispatch(createEnvelope({
      swarm_id: "swarm_protocol_eval",
      session_id: "session_protocol_eval",
      task_id: "task_protocol_eval",
      from: { agent_id: "planner", role: "coordinator" },
      to: { agent_id: "blackboard", role: "blackboard" },
      type: "blackboard.update",
      intent: "blackboard.update",
      payload: { entry_id: entry.entry_id, value: { status: "updated" }, expected_version: 1 }
    }));
    void router.dispatch(createEnvelope({
      swarm_id: "swarm_protocol_eval",
      session_id: "session_protocol_eval",
      task_id: "task_protocol_eval",
      from: { agent_id: "planner", role: "coordinator" },
      to: { agent_id: "blackboard", role: "blackboard" },
      type: "blackboard.lock",
      intent: "blackboard.lock",
      payload: { key: "protocol.entry", ttl_ms: 1000 }
    }));
    void router.dispatch(createEnvelope({
      swarm_id: "swarm_protocol_eval",
      session_id: "session_protocol_eval",
      task_id: "task_protocol_eval",
      from: { agent_id: "planner", role: "coordinator" },
      to: { agent_id: "blackboard", role: "blackboard" },
      type: "blackboard.unlock",
      intent: "blackboard.unlock",
      payload: { key: "protocol.entry" }
    }));
    void router.dispatch(createEnvelope({
      swarm_id: "swarm_protocol_eval",
      session_id: "session_protocol_eval",
      task_id: "task_protocol_eval",
      from: { agent_id: "planner", role: "coordinator" },
      to: { capability: "code.audit" },
      type: "bid.request",
      intent: "bid.request",
      payload: { task_id: "task_protocol_eval", required_capabilities: ["code.audit"] },
      routing: { mode: "broadcast", require_ack: true },
      correlation_id: "bid_eval"
    }));
    void router.dispatch(createEnvelope({
      swarm_id: "swarm_protocol_eval",
      session_id: "session_protocol_eval",
      task_id: "task_protocol_eval",
      from: { agent_id: "agent_a", role: "researcher" },
      to: { agent_id: "planner", role: "coordinator" },
      type: "bid.submit",
      intent: "bid.submit",
      payload: { confidence: 0.9, estimated_time_ms: 1000, reason: "available" },
      correlation_id: "bid_eval"
    }));
    void router.dispatch(createEnvelope({
      swarm_id: "swarm_protocol_eval",
      session_id: "session_protocol_eval",
      task_id: "task_protocol_eval",
      from: { agent_id: "agent_a", role: "researcher" },
      to: { agent_id: "planner", role: "coordinator" },
      type: "consensus.vote",
      intent: "consensus.vote",
      payload: { vote: "approve", mode: "majority_vote" },
      correlation_id: "consensus_eval"
    }));
    void router.dispatch(createEnvelope({
      swarm_id: "swarm_protocol_eval",
      session_id: "session_protocol_eval",
      task_id: "task_protocol_eval",
      from: { agent_id: "agent_b", role: "reviewer" },
      to: { agent_id: "planner", role: "coordinator" },
      type: "consensus.vote",
      intent: "consensus.vote",
      payload: { vote: "approve", mode: "majority_vote" },
      correlation_id: "consensus_eval"
    }));

    const childSendsProgress = fileContains(root, "packages/runtime/src/agents/child-entry.ts", "type: \"task.progress\"")
      && fileContains(root, "packages/runtime/src/agents/child-entry.ts", "sendProgress(envelope");
    const ok = sent.length === 2
      && incoming.some((envelope) => envelope.intent === "swarm.init.ack")
      && incoming.some((envelope) => envelope.intent === "agent.register.ack")
      && incoming.some((envelope) => envelope.intent === "agent.update_status.ack")
      && incoming.some((envelope) => envelope.intent === "task.create.ack")
      && incoming.some((envelope) => envelope.intent === "task.cancel.ack")
      && incoming.some((envelope) => envelope.intent === "artifact.create.ack")
      && incoming.some((envelope) => envelope.intent === "artifact.update.ack")
      && incoming.some((envelope) => envelope.intent === "router.dispatch.ack")
      && incoming.some((envelope) => envelope.intent === "blackboard.update.ack")
      && incoming.some((envelope) => envelope.intent === "blackboard.lock.ack")
      && incoming.some((envelope) => envelope.intent === "blackboard.unlock.ack")
      && incoming.some((envelope) => envelope.intent === "bid.submit.ack")
      && incoming.some((envelope) => envelope.type === "consensus.result")
      && childSendsProgress;
    return ok
      ? { name: "Swarm.md protocol router paths execute", status: "pass", message: "lifecycle, agent registration/status, task create/cancel, artifacts, broadcast routing, dispatch ack, blackboard update/lock/unlock, bid submit, consensus vote/result, and child task.progress are covered" }
      : { name: "Swarm.md protocol router paths execute", status: "fail", message: `sent=${sent.length} incoming=${JSON.stringify(incoming)} childSendsProgress=${childSendsProgress}` };
  } finally {
    database.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
