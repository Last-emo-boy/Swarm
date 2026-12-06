import type { SwarmSettings } from "@swarm/config";
import type { WorkSessionOutcome } from "./types.js";

export type SessionOutcome = WorkSessionOutcome;

export type AgentSpec = {
  id: string;
  name: string;
  role: "researcher" | "coder" | "reviewer" | "critic" | "verifier" | "architect" | "self_improver" | "handoff_specialist";
  description: string;
  when_to_use: string;
  capabilities: string[];
  tools: string[];
  write_policy: "read_only" | "scoped_write" | "workspace_write";
  default_budget: {
    max_turns: number;
    max_tool_calls: number;
  };
  output_contract: string;
  prompt: string;
  /** The agent harness profile that runs this agent instead of Swarm's coding loop. */
  harness?: string;
};

export type AgentInvocationMode = "call_subagent" | "handoff" | "parallel";

export type AgentPermissionContext = {
  default_mode: SwarmSettings["permissions"]["defaultMode"];
  allow: string[];
  ask: string[];
  deny: string[];
  additional_directories: string[];
};

export type AgentTaskPacket = {
  objective: string;
  agent_spec_id: string;
  invocation_mode: AgentInvocationMode;
  persona_snapshot: string;
  role_title?: string;
  persona_brief?: string;
  relevant_context?: string;
  file_scope: string[];
  allowed_tools: string[];
  write_policy: AgentSpec["write_policy"];
  permission_context: AgentPermissionContext;
  budget: AgentSpec["default_budget"];
  expected_output: string;
  return_conditions: string[];
};

export type AgentInvocationRequest = {
  parent_session_id: string;
  requested_by: string;
  capability: string;
  task: string;
  context?: string;
  preferred_agent_spec_id?: string;
  preferred_mode?: AgentInvocationMode;
  file_scope?: string[];
  prior_worker_session_id?: string;
  permission_snapshot?: AgentPermissionContext;
  spawn_reason?: string;
  /** An agent harness profile to run the worker on, over the agent spec's own. */
  harness?: string;
};

export type AgentSpawnDecision = {
  agent_spec_id: string;
  invocation_mode: AgentInvocationMode;
  reason: string;
  confidence: number;
  display_name?: string;
  role_title?: string;
  persona_brief?: string;
};

/** Commands a paired node can ask this node to run read-only over the mesh. */
export const PEER_READS = ["status", "tickets", "usage", "devices", "mesh", "me"] as const;
