import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { STRUCTURE_CONTRACT } from "./structure-contract.js";
import { approvalInputDecision } from "@swarm/tui";
import type { ParityReleaseGateDimension, ParityReleaseGateRedLine } from "@swarm/runtime";
import { SwarmBudgetGovernor } from "@swarm/runtime";
import type { AgentPermissionContext, AgentTaskPacket } from "@swarm/tooling/extensions";
import type { AgentCard } from "@swarm/protocol";

export function checkFile(root: string, path: string, name: string): EvalCaseResult {
  const fullPath = resolve(root, path);
  return existsSync(fullPath)
    ? { name, status: "pass", message: path }
    : { name, status: "fail", message: `${path} missing` };
}

export function checkContains(root: string, path: string, needle: string, name: string): EvalCaseResult {
  const fullPath = resolve(root, path);
  if (!existsSync(fullPath)) {
    return { name, status: "fail", message: `${path} missing` };
  }
  const content = readFileSync(fullPath, "utf8");
  return content.includes(needle)
    ? { name, status: "pass", message: `${path} contains ${needle}` }
    : { name, status: "fail", message: `${path} does not contain ${needle}` };
}

export function checkNotContains(root: string, path: string, needle: string, name: string): EvalCaseResult {
  const fullPath = resolve(root, path);
  if (!existsSync(fullPath)) {
    return { name, status: "fail", message: `${path} missing` };
  }
  const content = readFileSync(fullPath, "utf8").toLowerCase();
  return content.includes(needle.toLowerCase())
    ? { name, status: "fail", message: `${path} contains forbidden text ${needle}` }
    : { name, status: "pass", message: `${path} does not contain ${needle}` };
}

export type EvalCaseResult = {
  name: string;
  status: "pass" | "fail";
  message: string;
};

function evalAgentPermissionContext(
  mode: AgentPermissionContext["default_mode"] = "ask"
): AgentPermissionContext {
  return {
    default_mode: mode,
    allow: [],
    ask: [],
    deny: [],
    additional_directories: []
  };
}

export function evalTaskPacket(
  taskPacket: Omit<AgentTaskPacket, "permission_context">,
  mode: AgentPermissionContext["default_mode"] = "ask"
): AgentTaskPacket {
  return {
    ...taskPacket,
    permission_context: evalAgentPermissionContext(mode)
  };
}

// Runs the declarative structural contract (file-exists / source-substring
// assertions) lifted out of the inline runLocalEvals() array. Keeping the
// file<->substring couplings in one table means renames/splits edit one place.
export function runStructureContract(root: string): EvalCaseResult[] {
  return STRUCTURE_CONTRACT.map((entry) => {
    if (entry.kind === "file") {
      return checkFile(root, entry.path, entry.name);
    }
    if (entry.kind === "contains") {
      return checkContains(root, entry.path, entry.needle, entry.name);
    }
    return checkNotContains(root, entry.path, entry.needle, entry.name);
  });
}

export function realUsageResultStatus(results: EvalCaseResult[], name: string): ParityReleaseGateDimension["status"] {
  return results.find((result) => result.name === name)?.status === "pass" ? "pass" : "fail";
}

export function firstFailingNextTask(
  dimensions: ParityReleaseGateDimension[],
  redLines: ParityReleaseGateRedLine[]
): string | undefined {
  return redLines.find((redLine) => redLine.status === "fail")?.next_task
    ?? dimensions.find((dimension) => dimension.status === "fail")?.next_task
    ?? dimensions.find((dimension) => dimension.status === "warning")?.next_task;
}

export function fileContains(root: string, path: string, needle: string): boolean {
  const fullPath = resolve(root, path);
  return existsSync(fullPath) && readFileSync(fullPath, "utf8").includes(needle);
}

export function fmtApprovalDecision(decision: ReturnType<typeof approvalInputDecision>): string {
  return decision.handled ? `${decision.approved}/${decision.rememberForSession}` : "ignored";
}

export function offlineBudgetBackpressureReport() {
  const governor = new SwarmBudgetGovernor({
    now: "2026-05-26T00:00:00.000Z",
    accepted_task_ids: ["task-accepted-budget"],
    session: {
      used_tokens: 10_000,
      max_tokens: 10_000,
      used_cost: 9.5,
      max_cost: 10,
      queue_depth: 12,
      max_queue_depth: 10,
      running: 4,
      max_concurrency: 4
    },
    provider: {
      openai: {
        provider_retry_count: 2,
        max_provider_retries: 3
      }
    }
  });
  const decisions = [
    governor.decide({
      actor_id: "worker:budget-low",
      session_id: "eval-budget-backpressure",
      task_id: "task-low-budget",
      provider_id: "openai",
      priority: "low",
      envelope_id: "env-budget-low"
    }),
    governor.decide({
      actor_id: "worker:budget-accepted",
      session_id: "eval-budget-backpressure",
      task_id: "task-accepted-budget",
      provider_id: "openai",
      priority: "high",
      envelope_id: "env-budget-accepted"
    })
  ];
  return governor.report(decisions, { generatedAt: "2026-05-26T00:00:01.000Z" });
}

export function evalAgentCard(agent_id: string, role: AgentCard["role"], capabilities: string[]): AgentCard {
  return {
    agent_id,
    name: agent_id,
    role,
    capabilities,
    status: "idle",
    load: { running_tasks: 0, max_tasks: 2 },
    reliability: { success_rate: 0.9, avg_latency_ms: 1000 }
  };
}

export function evalTask(
  task_id: string,
  type: "tool_call" | "analysis",
  required_capabilities: string[],
  inputs: Record<string, unknown>
): import("@swarm/protocol").SwarmTask {
  return {
    task_id,
    title: task_id,
    description: task_id,
    objective: task_id,
    type,
    status: "pending",
    required_capabilities,
    inputs,
    expected_output: { format: "markdown" },
    dependencies: []
  };
}

export function throws(fn: () => unknown): boolean {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

export function catchesMessage(fn: () => unknown, message: string): boolean {
  try {
    fn();
    return false;
  } catch (error) {
    return error instanceof Error && error.message.includes(message);
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
