import { CapabilityBroker } from "@swarm/tooling/extensions";
import type { RuntimeHost } from "./types.js";
import { randomUUID } from "node:crypto";
import { writeTaskOutput } from "@swarm/storage";
import type { CodingLoopSwarm } from "../coding-agent-loop.js";
import type { LocalToolContext, ToolResult } from "@swarm/protocol";
import type { ActivatedSkill } from "@swarm/tooling/extensions";
import type { CapabilityDescriptor } from "@swarm/protocol";
import { getSessionSwarmToolsFactory } from "../hooks.js";
import { sanitizeKey, isRecord, firstLine, positiveLimit } from "../common-utilities.js";
import { slashCommandRunMode, slashCommandSandboxMode, positiveRunIntegerArg, toolStatusFromExecutionStatus } from "../run-options.js";
import { mcpMaterialPolicy } from "../policy-configuration.js";
import { addUniqueResolvedPaths } from "../agent-task-construction.js";
import { compactWorkerRecord, renderWorkerList, renderWorkerDetailForTool } from "../worker-display.js";
import type { McpPromptGetResult, McpResourceReadResult } from "./types.js";

  export function applyRuntimeAdditionalReadDirectoriesImpl(host: RuntimeHost, paths: string[] | undefined): () => void {
    if (!paths?.length) {
      return () => undefined;
    }
    const previous = [...host.settings.permissions.additionalDirectories];
    host.settings.permissions.additionalDirectories = addUniqueResolvedPaths(
      host.settings.permissions.additionalDirectories,
      paths
    );
    return () => {
      host.settings.permissions.additionalDirectories = previous;
    };
  }

  export function activateSkillImpl(host: RuntimeHost, name: string, sessionId?: string, reason?: string): ActivatedSkill {
    const skill = host.capabilityPlane.activateSkill(name);
    if (sessionId) {
      host.writeBlackboardEvidence(sessionId, {
        key: `skill.${skill.name}`,
        type: "evidence",
        value: {
          name: skill.name,
          title: skill.displayName,
          description: skill.description,
          path: skill.path,
          directory: skill.directory,
          allowed_tools: skill.allowedTools,
          resource_paths: skill.resourcePaths,
          content: skill.content,
          activated_at: skill.activatedAt,
          reason
        },
      tags: ["skill", "skill-activation", skill.name],
      created_by: { agent_id: "main_swarm", role: "controller" }
      });
      host.writeBlackboardEvidence(sessionId, {
        key: `durable_context.skill.${skill.name}`,
        type: "evidence",
        value: {
          kind: "skill",
          name: skill.name,
          title: skill.displayName,
          description: skill.description,
          content: skill.content,
          path: skill.path,
          directory: skill.directory,
          allowed_tools: skill.allowedTools,
          resource_paths: skill.resourcePaths,
          activated_at: skill.activatedAt,
          reason,
          durable: true,
          compaction_policy: "preserve_full_content"
        },
        tags: ["skill", "durable-context", "preserve-compaction", skill.name],
        created_by: { agent_id: "main_swarm", role: "controller" }
      });
    }
    return skill;
  }

  export function activateRunSkillsImpl(host: RuntimeHost, sessionId: string, skills: string[] | undefined, reason: string): ActivatedSkill[] {
    if (!skills?.length) {
      return [];
    }
    const activated: ActivatedSkill[] = [];
    for (const name of skills) {
      const skill = host.activateSkill(name, sessionId, reason);
      activated.push(skill);
      host.events.emitEvent({
        type: "controller",
        id: `skill_${skill.name}_${randomUUID()}`,
        action: "skill_activated",
        reason,
        instruction: skill.name,
        details: {
          session_id: sessionId,
          skill: skill.name,
          path: skill.path,
          allowed_tools: skill.allowedTools,
          resource_paths: skill.resourcePaths
        }
      });
    }
    return activated;
  }

  export async function runSlashCommandObjectiveImpl(host: RuntimeHost, objective: string, input: {
      capability: CapabilityDescriptor;
      args: Record<string, unknown>;
      sessionId?: string;
      taskId: string;
    }): Promise<ToolResult> {
    const result = await host.run(objective, {
      mode: slashCommandRunMode(input.args),
      sandboxMode: slashCommandSandboxMode(input.args),
      maxTurns: positiveRunIntegerArg(input.args.maxTurns ?? input.args.max_turns),
      maxToolCalls: positiveRunIntegerArg(input.args.maxToolCalls ?? input.args.max_tool_calls)
    });
    return {
      action: input.capability.name,
      status: toolStatusFromExecutionStatus(result.status),
      summary: result.outcome?.final_summary ?? (firstLine(result.content) || `Slash command completed: ${input.capability.name}`),
      content: result.content,
      data: {
        session_id: result.session_id,
        outcome: result.outcome,
        result_card: result.result_card
      },
      metadata: {
        child_session_id: result.session_id,
        status: result.status ?? "completed",
        invoked_from_session_id: input.sessionId,
        task_id: input.taskId
      }
    };
  }

  export function createRuntimeBlackboardToolsImpl(host: RuntimeHost): NonNullable<LocalToolContext["blackboard"]> {
    return {
      write: (action, context) => host.writeBlackboardViaEnvelope(action, context),
      read: (action, context) => host.readBlackboardViaEnvelope(action, context),
      search: (action, context) => host.searchBlackboardViaEnvelope(action, context),
      list: (action, context) => host.listBlackboardViaEnvelope(action, context)
    };
  }

  /**
   * The capability directory as this runtime's main session reads it, loaded on first use: its own MCP servers in the tool
   * section, and borrowed servers loaded again when the paired nodes that lend change. A runtime that borrows none (a
   * strict MCP config, or `borrowMesh: false`) has no lender to follow.
   */
  export function createSwarmToolsImpl(host: RuntimeHost): CodingLoopSwarm {
    let tools: CodingLoopSwarm | undefined;
    const load = (): CodingLoopSwarm | undefined => {
      if (tools) return tools;
      const factory = getSessionSwarmToolsFactory();
      if (!factory) {
        return undefined;
      }
      tools = factory({
        mcp: () => host.capabilityPlane.listMcpServers(),
        ...(host.capabilityPlane.mcp.borrowsMesh ? { refreshMcp: () => host.capabilityPlane.refreshBorrowedMcp() } : {})
      });
      return tools;
    };
    const unavailable = (action: string): ToolResult => ({
      action,
      status: "failed",
      summary: "Session swarm tools are not registered in this process.",
      content: "Session swarm tools are not registered in this process.",
      errorCode: "SWARM_TOOLS_UNAVAILABLE",
      retryable: false,
      recoverable: false
    });
    return {
      summary: async () => load()?.summary() ?? "",
      directory: async (action) => load()?.directory(action) ?? unavailable(action.type),
      read: async (action) => load()?.read(action) ?? unavailable(action.type),
      dispatch: async (action) => load()?.dispatch(action) ?? unavailable(action.type)
    };
  }

  export function createRuntimeAgentControlToolsImpl(host: RuntimeHost): NonNullable<LocalToolContext["agentControl"]> {
    return {
      list: (action, context) => {
        const limit = positiveLimit(action.limit, 30);
        const parentSessionId = action.parent_session_id ?? context.sessionId;
        const workers = (parentSessionId
          ? host.workerStateStore.listByParent(parentSessionId)
          : host.listRecentWorkersForWorkspace(limit))
          .filter((worker) => !action.status || worker.status === action.status)
          .slice(0, limit);
        return {
          action: action.type,
          status: "success",
          summary: `agent.list returned ${workers.length} worker${workers.length === 1 ? "" : "s"}`,
          content: renderWorkerList(workers),
          data: {
            workers: workers.map(compactWorkerRecord),
            parent_session_id: parentSessionId,
            status: action.status
          }
        };
      },
      status: (action) => {
        const worker = host.workerStateStore.get(action.worker_id);
        if (!worker) {
          return {
            action: action.type,
            status: "failed",
            summary: `Unknown worker: ${action.worker_id}`,
            errorCode: "WORKER_NOT_FOUND",
            recoverable: true,
            recoverySuggestion: "Call agent.list to find current worker ids, then retry with a valid worker_id."
          };
        }
        return {
          action: action.type,
          status: "success",
          summary: `${worker.worker_id} is ${worker.status}`,
          content: renderWorkerDetailForTool(worker),
          data: {
            worker: compactWorkerRecord(worker),
            worker_contract: host.getWorkerContract(worker.worker_id)
          }
        };
      },
      stop: (action) => {
        const worker = host.workerStateStore.get(action.worker_id);
        if (!worker) {
          return {
            action: action.type,
            status: "failed",
            summary: `Unknown worker: ${action.worker_id}`,
            errorCode: "WORKER_NOT_FOUND",
            recoverable: true,
            recoverySuggestion: "Call agent.list to find current worker ids, then retry with a valid worker_id."
          };
        }
        host.stopWorker(action.worker_id);
        const stopped = host.workerStateStore.get(action.worker_id) ?? worker;
        return {
          action: action.type,
          status: "success",
          summary: `Stop requested for ${action.worker_id}`,
          content: renderWorkerDetailForTool(stopped),
          data: { worker: compactWorkerRecord(stopped) }
        };
      },
      continue: (action) => host.continueAgent(action.worker_id, action.message, { runInBackground: action.run_in_background })
    };
  }

  export async function readMcpResourceImpl(host: RuntimeHost, serverId: string, uri: string, sessionId?: string): Promise<McpResourceReadResult> {
    const capability = await host.findMcpMaterialCapability("mcp_resource", serverId, uri);
    if (!capability) {
      throw new Error(`Unknown MCP resource capability: ${serverId}:${uri}`);
    }
    const result = await host.invokeCapability(capability.id, { uri }, sessionId, {
      taskId: `mcp.resource.${sanitizeKey(serverId)}.${sanitizeKey(uri).slice(0, 80)}`,
      title: `Read MCP resource ${serverId}:${uri}`,
      source: "runtime"
    });
    if (result.status === "failed") {
      throw new Error(result.summary);
    }
    return (result.data ?? result.metadata ?? {}) as McpResourceReadResult;
  }

  export async function getMcpPromptImpl(host: RuntimeHost, serverId: string, name: string, args?: Record<string, string>, sessionId?: string): Promise<McpPromptGetResult> {
    const capability = await host.findMcpMaterialCapability("mcp_prompt", serverId, name);
    if (!capability) {
      throw new Error(`Unknown MCP prompt capability: ${serverId}:${name}`);
    }
    const result = await host.invokeCapability(capability.id, { name, arguments: args }, sessionId, {
      taskId: `mcp.prompt.${sanitizeKey(serverId)}.${sanitizeKey(name).slice(0, 80)}`,
      title: `Get MCP prompt ${serverId}:${name}`,
      source: "runtime"
    });
    if (result.status === "failed") {
      throw new Error(result.summary);
    }
    return (result.data ?? result.metadata ?? {}) as McpPromptGetResult;
  }

  export async function findMcpMaterialCapabilityImpl(host: RuntimeHost, kind: "mcp_resource" | "mcp_prompt", serverId: string, nameOrUri: string): Promise<CapabilityDescriptor | undefined> {
    const metadataKey = kind === "mcp_resource" ? "uri" : "prompt_name";
    const capabilities = await host.listCapabilities({
      kind,
      providerId: `mcp:${serverId}`,
      includeDisabled: true
    });
    return capabilities.find((capability) =>
      capability.kind === kind &&
      capability.metadata?.server_id === serverId &&
      capability.metadata?.[metadataKey] === nameOrUri
    );
  }

  export async function recordMcpMaterialImpl<T>(host: RuntimeHost, input: {
    kind: "resource" | "prompt";
    serverId: string;
    nameOrUri: string;
    result: T;
    sessionId?: string;
    args?: Record<string, string>;
  }): Promise<T & { _swarm_artifact?: { path: string; bytes: number; lines: number } }> {
    const sessionId = input.sessionId ?? `mcp_${sanitizeKey(input.serverId)}`;
    host.ensureMcpSession(sessionId, input);
    const taskId = `mcp.${input.kind}.${sanitizeKey(input.serverId)}.${sanitizeKey(input.nameOrUri).slice(0, 80)}`;
    const content = JSON.stringify(input.result, null, 2);
    const { writeTaskOutput } = await import("@swarm/storage");
    const artifact = await writeTaskOutput({
      sessionId,
      taskId,
      attempt: 0,
      content
    });
    const policy = mcpMaterialPolicy(input.kind, artifact);
    host.artifactStore.create({
      session_id: sessionId,
      path: artifact.path,
      type: `mcp.${input.kind}`,
      summary: `${input.serverId}:${input.nameOrUri} ${policy.cache_policy.cachePolicy} ttl=${policy.cache_policy.ttlSeconds}s`
    });
    host.writeBlackboardEvidence(sessionId, {
      key: `mcp.${input.kind}.${sanitizeKey(input.serverId)}.${sanitizeKey(input.nameOrUri)}`,
      type: "evidence",
      value: {
        source: "mcp",
        server_id: input.serverId,
        kind: input.kind,
        name_or_uri: input.nameOrUri,
        args: input.args,
        artifact,
        bytes: artifact.bytes,
        read_only: policy.read_only,
        risk_class: policy.risk_class,
        cache_policy: policy.cache_policy,
        context_impact: policy.context_impact,
        activation_reason: policy.activation_reason
      },
      tags: ["mcp", input.kind, "artifact", "work-kernel"],
      created_by: { agent_id: "main_swarm", role: "controller" },
      task_id: taskId
    });
    host.auditStore.append({
      session_id: sessionId,
      task_id: taskId,
      actor_type: "tool",
      actor_id: `mcp.${input.serverId}`,
      action: `mcp.${input.kind}`,
      resource: {
        source: "mcp",
        server_id: input.serverId,
        kind: input.kind,
        name_or_uri: input.nameOrUri,
        args: input.args,
        artifact,
        read_only: policy.read_only,
        cache_policy: policy.cache_policy,
        context_impact: policy.context_impact
      },
      risk_class: policy.risk_class,
      decision: "executed",
      reason: policy.activation_reason
    });
    if (!input.sessionId) {
      host.sessionStore.setFinalOutput(sessionId, `MCP ${input.kind} materialized: ${input.serverId}:${input.nameOrUri}`, "completed");
      host.events.emitEvent({
        type: "session",
        session_id: sessionId,
        status: "completed",
        objective: `MCP ${input.kind}: ${input.serverId}:${input.nameOrUri}`
      });
    }
    return {
      ...(isRecord(input.result) ? input.result : { value: input.result }),
      _swarm_artifact: {
        ...artifact,
        source: "mcp",
        server_id: input.serverId,
        kind: input.kind,
        name_or_uri: input.nameOrUri,
        read_only: policy.read_only,
        risk_class: policy.risk_class,
        cache_policy: policy.cache_policy,
        context_impact: policy.context_impact,
        activation_reason: policy.activation_reason
      }
    } as T & { _swarm_artifact?: { path: string; bytes: number; lines: number } };
  }

  export function ensureMcpSessionImpl(host: RuntimeHost, sessionId: string, input: { kind: string; serverId: string; nameOrUri: string }): void {
    if (host.sessionStore.get(sessionId)) {
      return;
    }
    host.ensureLoopSession(sessionId, `MCP ${input.kind}: ${input.serverId}:${input.nameOrUri}`, undefined, {
      labels: ["mcp", input.kind],
      mode: "mcp_material",
      source: "mcp"
    });
  }

export function createRuntimeCapabilityBroker(host: RuntimeHost): CapabilityBroker {
  return new CapabilityBroker({
    capabilityPlane: host.capabilityPlane,
    settings: host.settings,
    workspaceForSession: (sessionId) => sessionId ? host.workspaceForSession(sessionId) : host.workspace,
    approvalHandler: host.approvalHandler,
    emitApproval: (request, status) => host.events.emitEvent({ type: "approval", request, status }),
    emitGovernance: (governance) => host.events.emitEvent({ type: "governance", governance }),
    emitToolResult: (event) => host.events.emitEvent({ type: "tool_result", ...event }),
    delegate: (action, sessionId, taskId) => host.invokeAgent({
      parent_session_id: sessionId,
      requested_by: "main_swarm",
      capability: action.capability,
      task: action.task,
      context: action.context,
      preferred_agent_spec_id: action.preferred_agent_spec_id,
      preferred_mode: action.run_in_background ? "parallel" : action.preferred_mode,
      file_scope: action.file_scope,
      spawn_reason: `capability broker delegate from ${taskId}`,
      harness: action.harness
    }),
    agentControl: host.createRuntimeAgentControlTools(),
    swarm: host.swarmTools,
    onWorkspaceChange: (sessionId, change) => host.recordWorkspaceChange(change.sessionId ?? sessionId ?? "unknown", change),
    onFileLock: (event) => host.recordFileLock(event),
    blackboard: host.createRuntimeBlackboardTools(),
    activateSkill: (name, sessionId, reason) => host.activateSkill(name, sessionId, reason),
    materializeMcp: (input) => host.recordMcpMaterial(input),
    runSlashCommandObjective: (objective, input) => host.runSlashCommandObjective(objective, input),
    serverWebSearch: (searchAction) => host.provider.webSearch(searchAction)
  });
}
