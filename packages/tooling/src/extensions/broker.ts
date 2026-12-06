import { randomUUID } from "node:crypto";
import type { SwarmSettings } from "@swarm/config";
import type { RiskClass } from "@swarm/protocol";
import { assertCapabilityAllowedBySandbox, assertToolActionAllowedBySandbox, sandboxDecisionFromError, sandboxDecisionFromUnknown, sandboxFailureSummary, sandboxRecoverySuggestion, type SandboxDecision, type SandboxWritePolicy } from "../tools/sandbox-policy.js";
import { attachApprovalGovernance, shouldRecordGovernanceEvidence } from "@swarm/protocol";
import type { ApprovalGovernanceEvidence } from "@swarm/protocol";
import { normalizeToolAction, renderToolResultDetail, runLocalTool } from "../tools/local-tools.js";
import { createToolApprovalRequest, decideToolPermission, riskClassForAction } from "../tools/permissions.js";
import type { AgentDelegateAction, LocalToolContext, ToolApprovalRequest, ToolResult, WorkspaceChangeMetadata, FileLockEvent } from "@swarm/protocol";
import { renderCustomCommandObjective } from "./custom-commands.js";
import { renderPluginSlashCommandObjective } from "./plugins.js";
import type { SkillScope } from "./skills.js";
import { SKILL_ACTIVATE_CAPABILITY_ID } from "./skills.js";
import type { CapabilityDescriptor } from "@swarm/protocol";
import type { CapabilityPlane } from "./capability-plane.js";
import { agentSpecIdForCapability, capabilityEnvelopeEvidence, capabilityEvent, capabilityLeaseEvidence, capabilityRequiresApproval, createCapabilityApprovalRequest, customCommandNameForCapability, formatCapabilityFailureContent, localActionNameForCapability, matchesCapabilityPermission, pluginSlashContributionIdForCapability, prepareBrokerOutput, promptArguments, slashCommandNotInvokable, slashCommandRawArgs, taskContractForCapability } from "./broker/helpers.js";

export { capabilityRequiresApproval, createCapabilityApprovalRequest, matchesCapabilityPermission } from "./broker/helpers.js";

export type CapabilityBrokerInput = {
  capabilityPlane: CapabilityPlane;
  settings: SwarmSettings;
  workspaceForSession: (sessionId?: string) => string;
  approvalHandler?: (request: ToolApprovalRequest) => Promise<boolean>;
  emitApproval: (request: ToolApprovalRequest, status: "pending" | "approved" | "denied") => void;
  emitGovernance?: (governance: ApprovalGovernanceEvidence) => void;
  emitToolResult: (event: {
    session_id?: string;
    task_id: string;
    title: string;
    action: string;
    summary: string;
    content?: string;
    status?: "success" | "partial" | "failed";
    outputRef?: string;
    errorCode?: string;
    recoverySuggestion?: string;
    write_policy?: SandboxWritePolicy;
    file_scope?: string[];
    capability?: { id: string; providerId: string; permissionName: string; riskClass: RiskClass };
    sandbox?: SandboxDecision;
  }) => void;
  delegate?: (action: AgentDelegateAction, sessionId: string, taskId: string) => Promise<ToolResult>;
  agentControl?: LocalToolContext["agentControl"];
  /** The main session's swarm tools; the coding loop refuses them to every other role. */
  swarm?: LocalToolContext["swarm"];
  onWorkspaceChange?: (sessionId: string | undefined, change: WorkspaceChangeMetadata) => void;
  onFileLock?: (event: FileLockEvent) => void;
  activateSkill: (name: string, sessionId?: string, reason?: string) => {
    name: string;
    displayName: string;
    description: string;
    path: string;
    directory: string;
    allowedTools: string[];
    resourcePaths: string[];
    activatedAt: string;
    content: string;
    scope: SkillScope;
    trust: CapabilityDescriptor["trust"];
  };
  serverWebSearch?: LocalToolContext["serverWebSearch"];
  blackboard?: LocalToolContext["blackboard"];
  materializeMcp?: (input: {
    kind: "resource" | "prompt";
    serverId: string;
    nameOrUri: string;
    result: unknown;
    sessionId?: string;
    args?: Record<string, string>;
  }) => Promise<unknown>;
  runSlashCommandObjective?: (
    objective: string,
    input: {
      capability: CapabilityDescriptor;
      args: Record<string, unknown>;
      sessionId?: string;
      taskId: string;
    }
  ) => Promise<ToolResult>;
};

export type CapabilityInvokeOptions = {
  taskId?: string;
  title?: string;
  allowDelegate?: boolean;
  source?: "coding_loop" | "gateway" | "runtime";
  writePolicy?: SandboxWritePolicy;
  fileScope?: string[];
};

export const LONG_OUTPUT_THRESHOLD_BYTES = 32_000;

export const LONG_OUTPUT_PREVIEW_BYTES = 18_000;

export class CapabilityBroker {
  constructor(private readonly input: CapabilityBrokerInput) {}

  async invoke(
    capabilityId: string,
    args: Record<string, unknown>,
    sessionId?: string,
    options: CapabilityInvokeOptions = {}
  ): Promise<ToolResult> {
    const capability = await this.input.capabilityPlane.getCapability(capabilityId);
    if (!capability) {
      throw new Error(`Unknown capability: ${capabilityId}`);
    }
    const taskId = options.taskId ?? `capability_${randomUUID()}`;

    let result: ToolResult;
    try {
      this.assertCapabilityUsable(capability);
      this.assertSandboxAllowed(capability, args, sessionId, options);
      await this.ensureApproval(capability, args, sessionId, taskId, options);
      result = await this.invokeProviderCapability(capability, args, sessionId, taskId, options);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const sandbox = sandboxDecisionFromError(error);
      const summary = sandbox ? sandboxFailureSummary(sandbox) : message;
      const errorCode = sandbox ? "PERMISSION_DENIED" : "CAPABILITY_INVOKE_FAILED";
      const recoverySuggestion = sandbox
        ? sandboxRecoverySuggestion(sandbox)
        : "Inspect the capability diagnostics, permissions, and provider status before retrying.";
      result = {
        action: capability.name,
        status: "failed",
        summary,
        content: formatCapabilityFailureContent(capability, summary, errorCode, recoverySuggestion, sandbox),
        errors: [message],
        errorCode,
        retryable: !sandbox,
        recoverable: true,
        recoverySuggestion,
        metadata: {
          capability_id: capability.id,
          provider_id: capability.providerId,
          permission: capability.permissionName,
          participant_id: capabilityStringMetadata(capability, "participant_id") ?? participantIdForCapability(capability),
          capability_lease: capabilityLeaseEvidence(capability, options),
          envelope_evidence: capabilityEnvelopeEvidence(capability, sessionId, taskId, options),
          ...(sandbox ? { sandbox } : {})
        }
      };
    }

    const prepared = sessionId
      ? await prepareBrokerOutput(sessionId, taskId, result, renderToolResultDetail(result))
      : { content: result.content, outputRef: result.outputRef, data: result.data ?? result.metadata };
    const normalized: ToolResult = {
      ...result,
      content: prepared.content,
      outputRef: prepared.outputRef,
      data: prepared.data,
      metadata: {
        ...(result.metadata ?? {}),
        capability_id: capability.id,
        provider_id: capability.providerId,
        permission: capability.permissionName,
        source: options.source ?? "runtime",
        participant_id: capabilityStringMetadata(capability, "participant_id") ?? participantIdForCapability(capability),
        capability_lease: capabilityLeaseEvidence(capability, options),
        envelope_evidence: capabilityEnvelopeEvidence(capability, sessionId, taskId, options),
        outputRef: prepared.outputRef
      }
    };
    const sandbox = sandboxDecisionFromUnknown(normalized.metadata?.sandbox ?? normalized.data);
    const taskContract = taskContractForCapability(capability, args, options);
    this.input.emitToolResult({
      session_id: sessionId,
      task_id: taskId,
      title: options.title ?? `Invoke ${capability.title ?? capability.name}`,
      action: capability.name,
      summary: normalized.summary,
      content: normalized.content,
      status: normalized.status ?? "success",
      outputRef: normalized.outputRef,
      errorCode: normalized.errorCode,
      recoverySuggestion: normalized.recoverySuggestion,
      write_policy: taskContract.write_policy,
      file_scope: taskContract.file_scope,
      capability: capabilityEvent(capability, riskClassForInvocation(capability, args)),
      sandbox
    });
    return normalized;
  }

  private assertSandboxAllowed(
    capability: CapabilityDescriptor,
    args: Record<string, unknown>,
    sessionId: string | undefined,
    options: CapabilityInvokeOptions
  ): void {
    if (!options.writePolicy) {
      return;
    }
    if (capability.kind === "local_tool" || capability.id.startsWith("local_tool.")) {
      const actionName = localActionNameForCapability(capability);
      const action = normalizeToolAction({ ...args, action: args.action ?? capability.name ?? actionName }, actionName);
      assertToolActionAllowedBySandbox(action, {
        writePolicy: options.writePolicy,
        workspace: this.input.workspaceForSession(sessionId),
        fileScope: options.fileScope
      });
      return;
    }
    assertCapabilityAllowedBySandbox(capability, options.writePolicy);
  }

  private async invokeProviderCapability(
    capability: CapabilityDescriptor,
    args: Record<string, unknown>,
    sessionId: string | undefined,
    taskId: string,
    options: CapabilityInvokeOptions
  ): Promise<ToolResult> {
    if (capability.kind === "local_tool" || capability.id.startsWith("local_tool.")) {
      const actionName = localActionNameForCapability(capability);
      const action = normalizeToolAction({ ...args, action: args.action ?? capability.name ?? actionName }, actionName);
      const context: LocalToolContext = {
        workspace: this.input.workspaceForSession(sessionId),
        settings: this.input.settings,
        sessionId,
        taskId,
        attempt: 0,
        serverWebSearch: this.input.serverWebSearch,
        blackboard: this.input.blackboard,
        agentControl: this.input.agentControl,
        swarm: this.input.swarm,
        onWorkspaceChange: (change) => this.input.onWorkspaceChange?.(sessionId, change),
        onFileLock: this.input.onFileLock,
        delegate: options.allowDelegate && sessionId && this.input.delegate
          ? (delegateAction) => this.input.delegate?.(delegateAction, sessionId, taskId) ?? Promise.reject(new Error("Delegate unavailable."))
          : undefined
      };
      return runLocalTool(action, context);
    }

    if (capability.kind === "mcp_tool" || capability.id.startsWith("mcp_tool.")) {
      return this.input.capabilityPlane.callMcpTool(capability.id, args);
    }

    if (capability.kind === "mcp_resource" || capability.id.startsWith("mcp_resource.")) {
      return this.invokeMcpResource(capability, args, sessionId);
    }

    if (capability.kind === "mcp_prompt" || capability.id.startsWith("mcp_prompt.")) {
      return this.invokeMcpPrompt(capability, args, sessionId);
    }

    if (capability.id === SKILL_ACTIVATE_CAPABILITY_ID) {
      return this.invokeSkillActivation(args, sessionId);
    }

    if (capability.kind === "skill" || capability.id.startsWith("skill.")) {
      return this.invokeNamedSkill(capability, args, sessionId);
    }

    if (capability.kind === "agent_spec" || capability.id.startsWith("agent_spec.")) {
      return this.invokeAgentSpec(capability, args, sessionId, taskId);
    }

    if (capability.kind === "slash_command") {
      return this.invokeSlashCommand(capability, args, sessionId, taskId);
    }

    throw new Error(`Capability invocation is not implemented for ${capability.id}`);
  }

  private async invokeSlashCommand(
    capability: CapabilityDescriptor,
    args: Record<string, unknown>,
    sessionId: string | undefined,
    taskId: string
  ): Promise<ToolResult> {
    if (!this.input.runSlashCommandObjective) {
      return slashCommandNotInvokable(capability);
    }
    const rawArgs = slashCommandRawArgs(args);
    const objective = this.renderSlashCommandObjective(capability, rawArgs);
    if (!objective) {
      return slashCommandNotInvokable(capability);
    }
    const result = await this.input.runSlashCommandObjective(objective, { capability, args, sessionId, taskId });
    return {
      ...result,
      action: capability.name,
      summary: result.summary || `Slash command completed: ${capability.name}`,
      metadata: {
        ...(result.metadata ?? {}),
        slash_command: capability.name,
        rendered_objective: objective
      }
    };
  }

  private renderSlashCommandObjective(capability: CapabilityDescriptor, rawArgs: string): string | undefined {
    if (capability.id.startsWith("custom-command.")) {
      const name = customCommandNameForCapability(capability);
      const command = this.input.capabilityPlane.getCustomCommand(name);
      return command ? renderCustomCommandObjective(command, rawArgs) : undefined;
    }
    if (capability.id.startsWith("plugin.") && capability.providerId.startsWith("plugin:")) {
      const pluginId = capabilityStringMetadata(capability, "plugin_id") ?? capability.providerId.slice("plugin:".length);
      const contributionId = pluginSlashContributionIdForCapability(capability);
      const plugin = this.input.capabilityPlane.listPlugins().find((item) => item.id === pluginId);
      const contribution = plugin?.contributions.find((item) => item.kind === "slash_command" && item.id === contributionId);
      return plugin && contribution ? renderPluginSlashCommandObjective(plugin, contribution, rawArgs) : undefined;
    }
    return undefined;
  }

  private invokeNamedSkill(capability: CapabilityDescriptor, args: Record<string, unknown>, sessionId?: string): ToolResult {
    return this.invokeSkillActivation({
      name: capability.name,
      reason: typeof args.reason === "string" ? args.reason : `capability invoke ${capability.id}`
    }, sessionId);
  }

  private async invokeAgentSpec(
    capability: CapabilityDescriptor,
    args: Record<string, unknown>,
    sessionId: string | undefined,
    taskId: string
  ): Promise<ToolResult> {
    if (!this.input.delegate || !sessionId) {
      return {
        action: capability.name,
        status: "failed",
        summary: "Agent spec invocation requires an active parent session.",
        errors: ["Missing session_id or delegate runtime."],
        errorCode: "AGENT_SPEC_SESSION_REQUIRED",
        retryable: false,
        recoverable: true,
        recoverySuggestion: "Create or resume a WorkSession, then invoke the agent spec with session_id."
      };
    }
    const task = requiredStringArg(args, ["task", "prompt", "objective", "description"], "Agent spec invocation requires task or prompt.");
    const context = optionalStringArg(args, ["context"]);
    const runInBackground = args.run_in_background === true || args.runInBackground === true;
    const preferredMode = runInBackground ? "parallel" : agentInvocationModeArg(args.mode ?? args.preferred_mode ?? args.invocation_mode);
    const action: AgentDelegateAction = {
      type: "agent.delegate",
      capability: capability.name,
      task,
      context,
      preferred_agent_spec_id: agentSpecIdForCapability(capability),
      preferred_mode: preferredMode,
      run_in_background: runInBackground,
      file_scope: stringArrayArg(args.file_scope ?? args.fileScope ?? args.paths),
      harness: optionalStringArg(args, ["harness"])
    };
    return this.input.delegate(action, sessionId, taskId);
  }

  private async invokeMcpResource(
    capability: CapabilityDescriptor,
    args: Record<string, unknown>,
    sessionId?: string
  ): Promise<ToolResult> {
    const serverId = capabilityStringMetadata(capability, "server_id") ?? mcpServerIdFromProvider(capability.providerId);
    const uri = stringArg(args, "uri") ?? capabilityStringMetadata(capability, "uri");
    if (!serverId || !uri) {
      throw new Error(`MCP resource capability is missing server_id or uri metadata: ${capability.id}`);
    }
    const raw = await this.input.capabilityPlane.readMcpResource(serverId, uri);
    const materialized = await this.input.materializeMcp?.({
      kind: "resource",
      serverId,
      nameOrUri: uri,
      result: raw,
      sessionId
    }) ?? raw;
    return {
      action: capability.name,
      status: "success",
      summary: `MCP resource read: ${serverId}:${uri}`,
      content: JSON.stringify(materialized, null, 2),
      data: materialized,
      metadata: {
        server_id: serverId,
        uri,
        capability_id: capability.id,
        materialized: Boolean(this.input.materializeMcp)
      }
    };
  }

  private async invokeMcpPrompt(
    capability: CapabilityDescriptor,
    args: Record<string, unknown>,
    sessionId?: string
  ): Promise<ToolResult> {
    const serverId = capabilityStringMetadata(capability, "server_id") ?? mcpServerIdFromProvider(capability.providerId);
    const name = stringArg(args, "name") ?? stringArg(args, "prompt") ?? stringArg(args, "prompt_name") ?? capabilityStringMetadata(capability, "prompt_name");
    if (!serverId || !name) {
      throw new Error(`MCP prompt capability is missing server_id or prompt_name metadata: ${capability.id}`);
    }
    const promptArgs = promptArguments(args);
    const raw = await this.input.capabilityPlane.getMcpPrompt(serverId, name, promptArgs);
    const materialized = await this.input.materializeMcp?.({
      kind: "prompt",
      serverId,
      nameOrUri: name,
      result: raw,
      sessionId,
      args: promptArgs
    }) ?? raw;
    return {
      action: capability.name,
      status: "success",
      summary: `MCP prompt materialized: ${serverId}:${name}`,
      content: JSON.stringify(materialized, null, 2),
      data: materialized,
      metadata: {
        server_id: serverId,
        prompt_name: name,
        capability_id: capability.id,
        materialized: Boolean(this.input.materializeMcp)
      }
    };
  }

  private async ensureApproval(
    capability: CapabilityDescriptor,
    args: Record<string, unknown>,
    sessionId: string | undefined,
    taskId: string,
    options: CapabilityInvokeOptions
  ): Promise<void> {
    const request = this.createApprovalRequest(capability, args, sessionId, taskId, options.source ?? "runtime");
    if (!request) {
      return;
    }
    if (request.governance && shouldRecordGovernanceEvidence(request) && request.permission_decision === "allow") {
      if (this.input.emitGovernance) {
        this.input.emitGovernance(request.governance);
      } else {
        this.input.emitApproval(request, "approved");
      }
      return;
    }
    if (!this.input.approvalHandler) {
      throw new Error(`Capability requires approval but no approval handler is available: ${capability.permissionName}`);
    }
    this.input.emitApproval(request, "pending");
    const approved = await this.input.approvalHandler(request);
    this.input.emitApproval(request, approved ? "approved" : "denied");
    if (!approved) {
      throw new Error(`Capability denied: ${capability.permissionName}`);
    }
  }

  private createApprovalRequest(
    capability: CapabilityDescriptor,
    args: Record<string, unknown>,
    sessionId: string | undefined,
    taskId: string,
    source: string
  ): ToolApprovalRequest | undefined {
    if (capability.kind === "local_tool" || capability.id.startsWith("local_tool.")) {
      const action = normalizeToolAction({ ...args, action: localActionNameForCapability(capability) });
      const permissionDecision = decideToolPermission(action, this.input.settings, { workspace: this.input.workspaceForSession(sessionId) });
      if (permissionDecision.decision === "deny") {
        throw new Error(`Tool action denied by ~/.swarm/settings.json permissions: ${capability.permissionName}`);
      }
      if (permissionDecision.decision !== "ask") {
        const evidenceRequest = createToolApprovalRequest(action, permissionDecision);
        if (!shouldRecordGovernanceEvidence(evidenceRequest)) {
          return undefined;
        }
        const request = {
          ...evidenceRequest,
          session_id: sessionId,
          task_id: taskId,
          detail: [
            evidenceRequest.detail,
            "",
            `Capability: ${capability.id}`,
            `Provider: ${capability.providerId}`,
            `Permission: ${capability.permissionName}`,
            `Source: ${source}`
          ].join("\n")
        };
        return attachApprovalGovernance(request, {
          status: "evidence",
          decision_source: `capability.${source}`,
          actor_id: source === "gateway" ? "gateway.local" : "main_swarm"
        });
      }
      const request = createToolApprovalRequest(action, permissionDecision);
      return attachApprovalGovernance({
        ...request,
        session_id: sessionId,
        task_id: taskId,
        detail: [
          request.detail,
          "",
          `Capability: ${capability.id}`,
          `Provider: ${capability.providerId}`,
          `Permission: ${capability.permissionName}`,
          `Source: ${source}`
        ].join("\n")
      }, {
        status: "requested",
        decision_source: `capability.${source}`,
        actor_id: source === "gateway" ? "gateway.local" : "main_swarm"
      });
    }
    if (!capabilityRequiresApproval(capability, this.input.settings)) {
      if (!["yolo", "full-auto", "auto"].includes(this.input.settings.permissions.defaultMode) || capability.riskClass === "r0") {
        return undefined;
      }
      const request: ToolApprovalRequest = {
        ...createCapabilityApprovalRequest(capability, args, sessionId, taskId, source),
        permission_decision: "allow",
        permission_reason: `Allowed by ${this.input.settings.permissions.defaultMode} permission mode with governance evidence.`,
        permission_mode: this.input.settings.permissions.defaultMode,
        permission_name: capability.permissionName
      };
      return attachApprovalGovernance(request, {
        status: "evidence",
        decision_source: `capability.${source}`,
        actor_id: source === "gateway" ? "gateway.local" : "main_swarm"
      });
    }
    return createCapabilityApprovalRequest(capability, args, sessionId, taskId, source);
  }

  private assertCapabilityUsable(capability: CapabilityDescriptor): void {
    if (capability.trust === "disabled" || capability.status === "disabled") {
      throw new Error(`Capability is disabled: ${capability.id}`);
    }
    if (matchesCapabilityPermission(capability, this.input.settings.permissions.deny)) {
      throw new Error(`Capability denied by settings: ${capability.permissionName}`);
    }
    if (capability.trust === "untrusted") {
      throw new Error(`Capability is not trusted in this workspace: ${capability.id}`);
    }
    if (capability.status === "failed") {
      throw new Error(`Capability provider is failed: ${capability.id}`);
    }
  }

  private invokeSkillActivation(args: Record<string, unknown>, sessionId?: string): ToolResult {
    const name = typeof args.name === "string" ? args.name : typeof args.skill === "string" ? args.skill : "";
    if (!name.trim()) {
      return {
        action: SKILL_ACTIVATE_CAPABILITY_ID,
        status: "failed",
        summary: "Skill activation failed: missing skill name.",
        errors: ["Missing required input: name"],
        errorCode: "SKILL_NAME_MISSING",
        recoverable: true,
        retryable: true,
        recoverySuggestion: "Call skill.activate with a trusted skill name from the capabilities catalog."
      };
    }
    const reason = typeof args.reason === "string" ? args.reason : "model requested skill activation";
    try {
      const skill = this.input.activateSkill(name, sessionId, reason);
      return {
        action: SKILL_ACTIVATE_CAPABILITY_ID,
        status: "success",
        summary: `Skill activated: ${skill.name}.`,
        content: [
          `Skill: ${skill.displayName} (${skill.name})`,
          skill.description,
          "",
          skill.content
        ].join("\n"),
        data: {
          name: skill.name,
          title: skill.displayName,
          description: skill.description,
          path: skill.path,
          directory: skill.directory,
          allowed_tools: skill.allowedTools,
          resource_paths: skill.resourcePaths,
          activated_at: skill.activatedAt,
          durable_context: true
        },
        metadata: {
          skill: skill.name,
          scope: skill.scope,
          trust: skill.trust,
          durable_context: true
        }
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        action: SKILL_ACTIVATE_CAPABILITY_ID,
        status: "failed",
        summary: `Skill activation failed: ${message}`,
        errors: [message],
        errorCode: "SKILL_ACTIVATE_FAILED",
        recoverable: true,
        retryable: false,
        recoverySuggestion: "Inspect /skills or GET /v1/skills, then retry with an available trusted skill."
      };
    }
  }
}

function riskClassForInvocation(capability: CapabilityDescriptor, args: Record<string, unknown>): RiskClass {
  if (capability.kind !== "local_tool" && !capability.id.startsWith("local_tool.")) {
    return capability.riskClass;
  }
  try {
    return riskClassForAction(normalizeToolAction({ ...args, action: localActionNameForCapability(capability) }));
  } catch {
    return capability.riskClass;
  }
}

export function rollbackPlanForCapability(capability: CapabilityDescriptor): string {
  if (capability.kind === "local_tool") {
    return "Use recorded tool output, workspace change audit, and git diff to revert any workspace changes.";
  }
  if (capability.kind === "mcp_tool") {
    return "No automatic rollback is guaranteed for external MCP behavior; inspect provider output and audit records.";
  }
  if (capability.id === SKILL_ACTIVATE_CAPABILITY_ID) {
    return "Start a new session or deactivate/avoid the skill in subsequent turns if the context is no longer desired.";
  }
  return "No automatic rollback is guaranteed; inspect audit and follow up with a corrective action.";
}

export function capabilityStringMetadata(capability: CapabilityDescriptor, key: string): string | undefined {
  const value = capability.metadata?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function participantIdForCapability(capability: CapabilityDescriptor): string {
  if (capability.providerId.startsWith("mcp:")) {
    return `capability:mcp:${capability.providerId.slice("mcp:".length)}`;
  }
  if (capability.providerId.startsWith("lsp:")) {
    return `capability:lsp:${capability.providerId.slice("lsp:".length)}`;
  }
  if (capability.kind === "skill" && capability.id !== SKILL_ACTIVATE_CAPABILITY_ID) {
    return `capability:skill:${capability.name}`;
  }
  return `capability:${capability.providerId}`;
}

function mcpServerIdFromProvider(providerId: string): string | undefined {
  return providerId.startsWith("mcp:") ? providerId.slice("mcp:".length) : undefined;
}

function stringArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function optionalStringArg(args: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = stringArg(args, key);
    if (value) {
      return value;
    }
  }
  return undefined;
}

function requiredStringArg(args: Record<string, unknown>, keys: string[], message: string): string {
  const value = optionalStringArg(args, keys);
  if (!value) {
    throw new Error(message);
  }
  return value;
}

function agentInvocationModeArg(value: unknown): AgentDelegateAction["preferred_mode"] {
  return value === "handoff" || value === "parallel" || value === "call_subagent" ? value : undefined;
}

function stringArrayArg(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items = value.map((item) => String(item).trim()).filter(Boolean);
  return items.length ? items : undefined;
}

export function wildcardMatch(value: string, pattern: string): boolean {
  const source = pattern
    .replace(/[\\^$+?.()|[\]{}]/g, "\\$&")
    .replace(/\*/g, ".*");
  return new RegExp(`^${source}$`).test(value);
}
