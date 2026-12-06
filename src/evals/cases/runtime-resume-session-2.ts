import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { defaultSwarmSettings } from "@swarm/config";
import type { GeneratedPlan } from "@swarm/protocol";
import { SwarmDatabase } from "@swarm/storage";
import { SessionStore } from "@swarm/storage";
import { WorkspaceLeaseStore } from "@swarm/storage";
import { SessionContextStore } from "@swarm/storage";
import { SwarmRuntime } from "@swarm/runtime";
import { type EvalCaseResult, evalTaskPacket } from "../helpers.js";

export function checkTaskContractSnapshotBehavior(): EvalCaseResult {
  const dir = mkdtempSync(resolve(tmpdir(), "swarm-task-contract-snapshot-eval-"));
  const workspace = resolve(dir, "workspace");
  mkdirSync(workspace, { recursive: true });
  const runtime = new SwarmRuntime({ swarmTools: false, databasePath: resolve(dir, "swarm.db"), workspace });
  try {
    runtime.ensureTuiChatSession("task_contract_snapshot_eval");
    const row = runtime.sessionStore.get("task_contract_snapshot_eval");
    if (!row) {
      return { name: "work snapshot exposes stable task contracts", status: "fail", message: "session was not created" };
    }
    const tasks: GeneratedPlan["tasks"] = [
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
    runtime.taskGraphStore.storePlan("task_contract_snapshot_eval", {
      objective: "Task contract eval",
      summary: "Task contract eval",
      tasks
    });
    runtime.taskStateStore.upsert({
      session_id: row.session_id,
      swarm_id: row.swarm_id,
      task: tasks[0],
      status: "completed",
      attempt: 1,
      capability: "file.read",
      write_policy: "read_only"
    });
    runtime.taskStateStore.upsert({
      session_id: row.session_id,
      swarm_id: row.swarm_id,
      task: tasks[1],
      status: "running",
      attempt: 2,
      capability: "file.edit",
      write_policy: "scoped_write",
      file_scope: ["src/app.ts"]
    });
    runtime.taskStateStore.upsert({
      session_id: row.session_id,
      swarm_id: row.swarm_id,
      task: tasks[2],
      status: "pending",
      attempt: 0,
      capability: "review.general"
    });
    const snapshot = runtime.getWorkSnapshot("task_contract_snapshot_eval");
    const graph = runtime.getTaskGraph("task_contract_snapshot_eval");
    const detail = runtime.getTaskDetail("task_contract_snapshot_eval", "task_patch");
    const ok = snapshot.task_contracts.summary.total === 3
      && snapshot.task_contracts.summary.pending === 1
      && snapshot.task_contracts.summary.running === 1
      && snapshot.task_contracts.summary.completed === 1
      && snapshot.task_contracts.summary.failed === 0
      && snapshot.task_contracts.summary.read_only === 1
      && snapshot.task_contracts.summary.scoped_write === 1
      && snapshot.task_contracts.summary.workspace_write === 0
      && snapshot.task_contracts.summary.scoped_targets.join(",") === "src/app.ts"
      && snapshot.task_contracts.tasks.some((task) => task.task_id === "task_patch" && task.write_policy === "scoped_write")
      && graph.tasks.some((task) => task.task_id === "task_patch" && task.write_policy === "scoped_write" && task.file_scope?.join(",") === "src/app.ts")
      && detail.task_contract?.task_id === "task_patch"
      && detail.task_contract?.write_policy === "scoped_write";
    return ok
      ? { name: "work snapshot exposes stable task contracts", status: "pass", message: "task snapshots preserve capability, write policy, file scope, and summary counts across graph/detail surfaces" }
      : { name: "work snapshot exposes stable task contracts", status: "fail", message: JSON.stringify({ snapshot: snapshot.task_contracts, graph: graph.tasks, detail: detail.task_contract }, null, 2) };
  } finally {
    runtime.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
}

export function checkSessionContextCompactionBehavior(): EvalCaseResult {
  const dir = mkdtempSync(resolve(tmpdir(), "swarm-context-eval-"));
  const database = new SwarmDatabase(resolve(dir, "swarm.db"));
  try {
    const store = new SessionContextStore(database);
    for (let index = 0; index < 18; index += 1) {
      store.append({
        session_id: "session_context_eval",
        kind: index === 0 ? "objective" : "tool_result",
        role: index === 0 ? "user" : "tool",
        content: `event ${index} ${"x".repeat(280)}`,
        metadata: { index }
      });
    }
    const rendered = store.renderForSession("session_context_eval", {
      maxTokens: 500,
      keepRecentEntries: 4,
      summaryMaxTokens: 300
    });
    const compaction = store.latestCompaction("session_context_eval");
    const entries = store.list("session_context_eval");
    const ok = entries.length === 18
      && compaction !== undefined
      && compaction.kept_entries.length === 4
      && compaction.strategy === "extractive_summary_keep_recent_tail"
      && rendered.includes("Compacted session memory")
      && rendered.includes("Recent session tail")
      && rendered.includes("event 17");
    return ok
      ? { name: "session context compacts older turns while preserving recent tail", status: "pass", message: "SessionContextStore records events, creates extractive compaction, and renders summary plus recent entries" }
      : { name: "session context compacts older turns while preserving recent tail", status: "fail", message: `entries=${entries.length} compaction=${JSON.stringify(compaction)} rendered=${rendered.slice(0, 500)}` };
  } finally {
    database.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

export function checkWorkspaceScopedSessionBehavior(): EvalCaseResult {
  const dir = mkdtempSync(resolve(tmpdir(), "swarm-session-scope-eval-"));
  const workspaceA = resolve(dir, "workspace-a");
  const workspaceB = resolve(dir, "workspace-b");
  const runtime = new SwarmRuntime({ swarmTools: false, databasePath: resolve(dir, "swarm.db"), workspace: workspaceA });
  try {
    const sessions = new SessionStore(runtime.database);
    const leases = new WorkspaceLeaseStore(runtime.database);
    const policy = defaultSwarmSettings().runtime ? {
      max_agents: 1,
      max_parallel_tasks: 1,
      timeout_ms: 1000,
      retry: { max_attempts: 1, backoff_ms: 1 },
      require_review: false,
      consensus: "coordinator_decision" as const,
      safety: { require_human_approval_for: [], forbidden_capabilities: [], sandbox_required: false },
      memory: { allow_read: true, allow_write: true, retention: "session" as const }
    } : undefined;
    if (!policy) {
      throw new Error("default settings unavailable");
    }
    const makeSession = (sessionId: string, workspace: string, updatedAt: string) => {
      const lease = leases.createForLocalSession({ session_id: sessionId, workspace });
      sessions.create({
        swarm_id: `swarm_${sessionId}`,
        session_id: sessionId,
        user_request_id: `user_${sessionId}`,
        workspace_lease_id: lease.lease_id,
        objective: `objective ${sessionId}`,
        status: "completed",
        coordinator: { agent_id: "main_swarm", role: "controller" },
        participants: [],
        created_at: updatedAt,
        updated_at: updatedAt,
        policy
      });
    };
    makeSession("session_a_old", workspaceA, "2026-01-01T00:00:00.000Z");
    makeSession("session_b_new", workspaceB, "2026-01-03T00:00:00.000Z");
    makeSession("session_a_new", workspaceA, "2026-01-02T00:00:00.000Z");

    const scoped = runtime.listRecentSessionsForWorkspace(5).map((session) => session.session_id);
    const ok = scoped.length === 2
      && scoped[0] === "session_a_new"
      && scoped[1] === "session_a_old"
      && !scoped.includes("session_b_new");
    return ok
      ? { name: "runtime scopes recent sessions to the current workspace directory", status: "pass", message: "Directory session filtering uses workspace leases instead of global recency" }
      : { name: "runtime scopes recent sessions to the current workspace directory", status: "fail", message: `scoped=${JSON.stringify(scoped)}` };
  } finally {
    runtime.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
}

export function checkWorkspaceScopedRecentKernelBehavior(): EvalCaseResult {
  const dir = mkdtempSync(resolve(tmpdir(), "swarm-kernel-scope-eval-"));
  const workspaceA = resolve(dir, "workspace-a");
  const workspaceB = resolve(dir, "workspace-b");
  const runtime = new SwarmRuntime({ swarmTools: false, databasePath: resolve(dir, "swarm.db"), workspace: workspaceA });
  try {
    const sessions = new SessionStore(runtime.database);
    const leases = new WorkspaceLeaseStore(runtime.database);
    const policy = defaultSwarmSettings().runtime ? {
      max_agents: 1,
      max_parallel_tasks: 1,
      timeout_ms: 1000,
      retry: { max_attempts: 1, backoff_ms: 1 },
      require_review: false,
      consensus: "coordinator_decision" as const,
      safety: { require_human_approval_for: [], forbidden_capabilities: [], sandbox_required: false },
      memory: { allow_read: true, allow_write: true, retention: "session" as const }
    } : undefined;
    if (!policy) {
      throw new Error("default settings unavailable");
    }
    const makeSession = (sessionId: string, workspace: string, updatedAt: string) => {
      const lease = leases.createForLocalSession({ session_id: sessionId, workspace });
      sessions.create({
        swarm_id: `swarm_${sessionId}`,
        session_id: sessionId,
        user_request_id: `user_${sessionId}`,
        workspace_lease_id: lease.lease_id,
        objective: `objective ${sessionId}`,
        status: "completed",
        coordinator: { agent_id: "main_swarm", role: "controller" },
        participants: [],
        created_at: updatedAt,
        updated_at: updatedAt,
        policy
      });
    };
    makeSession("session_a", workspaceA, "2026-01-02T00:00:00.000Z");
    makeSession("session_b", workspaceB, "2026-01-03T00:00:00.000Z");

    runtime.runAttemptStore.upsert({
      attempt_id: "attempt_a",
      session_id: "session_a",
      kind: "tool_call",
      status: "completed",
      attempt: 1,
      title: "workspace A",
      workspace_path: workspaceA
    });
    runtime.runAttemptStore.upsert({
      attempt_id: "attempt_b",
      session_id: "session_b",
      kind: "tool_call",
      status: "failed",
      attempt: 1,
      title: "workspace B",
      workspace_path: workspaceB
    });
    runtime.blackboardStore.write({
      swarm_id: "swarm_session_a",
      session_id: "session_a",
      key: "a.entry",
      value: "A",
      type: "evidence",
      created_by: { agent_id: "eval" }
    });
    runtime.blackboardStore.write({
      swarm_id: "swarm_session_b",
      session_id: "session_b",
      key: "b.entry",
      value: "B",
      type: "evidence",
      created_by: { agent_id: "eval" }
    });
    runtime.approvalStore.upsert({
      id: "approval_a",
      session_id: "session_a",
      action: "file.read",
      summary: "A",
      detail: "A",
      risk: "write",
      risk_class: "r1",
      target: "a",
      why_now: "eval",
      predicted_impact: "none",
      rollback_plan: "none"
    }, "pending");
    runtime.approvalStore.upsert({
      id: "approval_b",
      session_id: "session_b",
      action: "file.read",
      summary: "B",
      detail: "B",
      risk: "write",
      risk_class: "r1",
      target: "b",
      why_now: "eval",
      predicted_impact: "none",
      rollback_plan: "none"
    }, "pending");
    runtime.workerStateStore.create({
      worker_id: "worker_a",
      parent_session_id: "session_a",
      capability: "code",
      objective: "A",
      tool_budget: { max_turns: 1, max_tool_calls: 1 }
    });
    runtime.workerStateStore.create({
      worker_id: "worker_b",
      parent_session_id: "session_b",
      capability: "code",
      objective: "B",
      tool_budget: { max_turns: 1, max_tool_calls: 1 }
    });
    runtime.handoffStore.create({
      handoff_id: "handoff_a",
      worker_id: "worker_a",
      parent_session_id: "session_a",
      source_agent: "main",
      target_agent_spec_id: "researcher",
      reason: "eval",
      task_packet: evalTaskPacket({
        objective: "A",
        agent_spec_id: "researcher",
        invocation_mode: "handoff",
        persona_snapshot: "researcher",
        relevant_context: "",
        file_scope: [],
        allowed_tools: [],
        write_policy: "read_only",
        budget: { max_turns: 1, max_tool_calls: 1 },
        expected_output: "brief",
        return_conditions: []
      })
    });
    runtime.handoffStore.create({
      handoff_id: "handoff_b",
      worker_id: "worker_b",
      parent_session_id: "session_b",
      source_agent: "main",
      target_agent_spec_id: "researcher",
      reason: "eval",
      task_packet: evalTaskPacket({
        objective: "B",
        agent_spec_id: "researcher",
        invocation_mode: "handoff",
        persona_snapshot: "researcher",
        relevant_context: "",
        file_scope: [],
        allowed_tools: [],
        write_policy: "read_only",
        budget: { max_turns: 1, max_tool_calls: 1 },
        expected_output: "brief",
        return_conditions: []
      })
    });

    const attempts = runtime.listRecentAttemptsForWorkspace(10).map((attempt) => attempt.attempt_id);
    const leasesScoped = runtime.listRecentLeasesForWorkspace(10).map((lease) => lease.session_id);
    const blackboard = runtime.listRecentBlackboardForWorkspace(10).map((entry) => entry.session_id);
    const approvals = runtime.listRecentApprovalsForWorkspace(10).map((approval) => approval.approval_id);
    const workers = runtime.listRecentWorkersForWorkspace(10).map((worker) => worker.worker_id);
    const handoffs = runtime.listHandoffsForWorkspace(10).map((handoff) => handoff.handoff_id);
    const ok = attempts.join(",") === "attempt_a"
      && leasesScoped.join(",") === "session_a"
      && blackboard.join(",") === "session_a"
      && approvals.join(",") === "approval_a"
      && workers.join(",") === "worker_a"
      && handoffs.join(",") === "handoff_a";
    return ok
      ? { name: "runtime scopes recent Kernel records to the current workspace directory", status: "pass", message: "attempts, leases, blackboard, approvals, workers, and handoffs filter through workspace leases" }
      : { name: "runtime scopes recent Kernel records to the current workspace directory", status: "fail", message: `attempts=${attempts} leases=${leasesScoped} blackboard=${blackboard} approvals=${approvals} workers=${workers} handoffs=${handoffs}` };
  } finally {
    runtime.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
}
