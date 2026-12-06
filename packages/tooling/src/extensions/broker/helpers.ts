import { randomUUID } from "node:crypto";
import type { SwarmSettings } from "@swarm/config";
import type { RiskClass } from "@swarm/protocol";
import { formatSandboxFailureDetail, type SandboxDecision, type SandboxWritePolicy } from "../../tools/sandbox-policy.js";
import { attachApprovalGovernance } from "@swarm/protocol";
import { taskContractForToolAction } from "../../tools/tool-task-sandbox.js";
import { writeTaskOutput } from "@swarm/storage";
import { normalizeToolAction } from "../../tools/local-tools.js";
import type { ToolApprovalRequest, ToolResult } from "@swarm/protocol";
import { SKILL_ACTIVATE_CAPABILITY_ID } from "../skills.js";
import type { CapabilityDescriptor } from "@swarm/protocol";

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

export function wildcardMatch(value: string, pattern: string): boolean {
  const source = pattern
    .replace(/[\\^$+?.()|[\]{}]/g, "\\$&")
    .replace(/\*/g, ".*");
  return new RegExp(`^${source}$`).test(value);
}

export function taskContractForCapability(
  capability: CapabilityDescriptor,
  args: Record<string, unknown>,
  options: CapabilityInvokeOptions
): {
  write_policy?: SandboxWritePolicy;
  file_scope?: string[];
} {
  if (capability.kind === "local_tool" || capability.id.startsWith("local_tool.")) {
    const actionName = localActionNameForCapability(capability);
    try {
      const action = normalizeToolAction({ ...args, action: args.action ?? capability.name ?? actionName }, actionName);
      return taskContractForToolAction(action, {
        writePolicy: options.writePolicy,
        fileScope: options.fileScope
      });
    } catch {
      // Fall through to capability-level contract.
    }
  }
  if (options.writePolicy === "read_only" || capability.readOnly === true) {
    return { write_policy: "read_only" };
  }
  if (options.writePolicy === "scoped_write") {
    return {
      write_policy: "scoped_write",
      ...(options.fileScope?.length ? { file_scope: options.fileScope } : {})
    };
  }
  if (options.writePolicy === "workspace_write") {
    return {
      write_policy: "workspace_write",
      ...(options.fileScope?.length ? { file_scope: options.fileScope } : {})
    };
  }
  if (options.fileScope?.length) {
    return {
      write_policy: "scoped_write",
      file_scope: options.fileScope
    };
  }
  return {};
}

export function capabilityRequiresApproval(capability: CapabilityDescriptor, settings: SwarmSettings): boolean {
  if (matchesCapabilityPermission(capability, settings.permissions.deny)) {
    throw new Error(`Capability denied by settings: ${capability.permissionName}`);
  }
  if (matchesCapabilityPermission(capability, settings.permissions.allow)) {
    return false;
  }
  if (settings.permissions.defaultMode === "yolo" || settings.permissions.defaultMode === "full-auto" || settings.permissions.defaultMode === "auto") {
    return false;
  }
  return capability.trust === "untrusted" ||
    capability.riskClass !== "r0" ||
    matchesCapabilityPermission(capability, settings.permissions.ask);
}

export function createCapabilityApprovalRequest(
  capability: CapabilityDescriptor,
  args: Record<string, unknown>,
  sessionId: string | undefined,
  taskId: string,
  source: string
): ToolApprovalRequest {
  return attachApprovalGovernance({
    id: `approval_${randomUUID()}`,
    session_id: sessionId,
    task_id: taskId,
    action: capability.name,
    summary: `Use capability: ${capability.title ?? capability.name}`,
    detail: [
      capability.description,
      "",
      `Capability: ${capability.id}`,
      `Provider: ${capability.providerId}`,
      `Permission: ${capability.permissionName}`,
      `Source: ${source}`,
      `Arguments: ${JSON.stringify(redactCapabilityArguments(args), null, 2)}`,
      capability.inputSchema ? `Input schema:\n${JSON.stringify(capability.inputSchema, null, 2)}` : undefined
    ].filter(Boolean).join("\n"),
    risk: riskForCapability(capability),
    risk_class: capability.riskClass,
    target: capability.providerId,
    why_now: `Swarm needs ${capability.name} to continue the current task.`,
    predicted_impact: predictedCapabilityImpact(capability),
    rollback_plan: rollbackPlanForCapability(capability)
  }, {
    status: "requested",
    decision_source: `capability.${source}`,
    actor_id: source === "gateway" ? "gateway.local" : "main_swarm"
  });
}

export function matchesCapabilityPermission(capability: CapabilityDescriptor, rules: string[]): boolean {
  if (rules.includes(capability.permissionName) || rules.includes(`${capability.permissionName}(*)`)) {
    return true;
  }
  const match = /^([A-Za-z][A-Za-z0-9_-]*)\((.*)\)$/.exec(capability.permissionName);
  if (!match) {
    return false;
  }
  const permissionName = match[1];
  const permissionTarget = match[2];
  return rules.some((rule) => {
    const parsed = /^([A-Za-z][A-Za-z0-9_-]*)\((.*)\)$/.exec(rule);
    if (!parsed || parsed[1] !== permissionName) {
      return false;
    }
    return parsed[2] === "*" || parsed[2] === permissionTarget || wildcardMatch(permissionTarget, parsed[2]);
  });
}

export function capabilityEvent(capability: CapabilityDescriptor, riskClass = capability.riskClass): { id: string; providerId: string; permissionName: string; riskClass: RiskClass } {
  return {
    id: capability.id,
    providerId: capability.providerId,
    permissionName: capability.permissionName,
    riskClass
  };
}

export function localActionNameForCapability(capability: CapabilityDescriptor): string {
  return typeof capability.metadata?.action === "string"
    ? capability.metadata.action
    : capability.id.replace(/^local_tool\./, "");
}

export function agentSpecIdForCapability(capability: CapabilityDescriptor): string {
  return capability.id.startsWith("agent_spec.")
    ? capability.id.slice("agent_spec.".length)
    : capability.name;
}

export function slashCommandRawArgs(args: Record<string, unknown>): string {
  return [
    args.rawArgs,
    args.raw_args,
    args.arguments,
    args.args,
    args.input
  ].find((value) => typeof value === "string" && value.trim()) as string | undefined ?? "";
}

export function customCommandNameForCapability(capability: CapabilityDescriptor): string {
  return capability.id.startsWith("custom-command.")
    ? capability.id.slice("custom-command.".length)
    : capability.name.replace(/^\//, "");
}

export function pluginSlashContributionIdForCapability(capability: CapabilityDescriptor): string {
  const metadataContribution = capabilityStringMetadata(capability, "contribution_id");
  if (metadataContribution) {
    return metadataContribution;
  }
  const parts = capability.id.split(".");
  return parts[parts.length - 1] || capability.name.replace(/^\//, "");
}

export function slashCommandNotInvokable(capability: CapabilityDescriptor): ToolResult {
  return {
    action: capability.name,
    status: "failed",
    summary: `Slash command capability is inspect-only: ${capability.name}`,
    errors: [`No runtime executor is available for ${capability.id}.`],
    errorCode: "SLASH_COMMAND_NOT_INVOKABLE",
    retryable: false,
    recoverable: true,
    recoverySuggestion: "Use the command in the TUI, or invoke a custom/plugin slash command through a runtime that provides a slash objective executor."
  };
}

export function formatCapabilityFailureContent(
  capability: CapabilityDescriptor,
  summary: string,
  errorCode: string,
  recoverySuggestion: string,
  sandbox?: SandboxDecision
): string {
  return [
    `ERROR: ${summary}`,
    `Error code: ${errorCode}`,
    `Recovery: ${recoverySuggestion}`,
    `Capability: ${capability.id}`,
    `Provider: ${capability.providerId}`,
    `Permission: ${capability.permissionName}`,
    sandbox ? formatSandboxFailureDetail(sandbox) : undefined
  ].filter(Boolean).join("\n");
}

export async function prepareBrokerOutput(
  sessionId: string,
  taskId: string,
  result: ToolResult,
  detail: string
): Promise<{ content?: string; outputRef?: string; data?: unknown }> {
  const data = result.data ?? result.metadata;
  const bytes = Buffer.byteLength(detail, "utf8");
  if (bytes <= LONG_OUTPUT_THRESHOLD_BYTES) {
    return { content: detail, outputRef: result.outputRef, data };
  }
  const ref = await writeTaskOutput({ sessionId, taskId, attempt: 0, content: detail });
  return {
    content: truncateMiddle(detail, LONG_OUTPUT_PREVIEW_BYTES, ref.bytes, ref.lines, ref.path),
    outputRef: ref.path,
    data: isRecord(data) ? { ...data, outputRef: ref } : { value: data, outputRef: ref }
  };
}

function riskForCapability(capability: CapabilityDescriptor): ToolApprovalRequest["risk"] {
  if (capability.permissionName.startsWith("Mcp") || capability.kind === "mcp_tool") {
    return capability.riskClass === "r0" ? "web" : "shell";
  }
  if (capability.permissionName.startsWith("Skill")) {
    return "delegate";
  }
  if (capability.permissionName === "PackageInstall") {
    return "install";
  }
  if (capability.permissionName === "WebSearch" || capability.permissionName === "WebFetch") {
    return "web";
  }
  if (capability.riskClass === "r2" || capability.riskClass === "r3" || capability.riskClass === "r4") {
    return "shell";
  }
  return capability.riskClass === "r1" ? "write" : "web";
}

function predictedCapabilityImpact(capability: CapabilityDescriptor): string {
  if (capability.kind === "mcp_tool") {
    return "External MCP server code may read local or remote data according to its own implementation; Swarm records and gates the invocation but cannot enforce the server internals.";
  }
  if (capability.kind === "local_tool") {
    return capability.riskClass === "r0"
      ? "Read-only or low-risk local tool call inside Swarm workspace policy."
      : "Local tool call may change workspace state or run commands under Swarm permission policy.";
  }
  if (capability.id === SKILL_ACTIVATE_CAPABILITY_ID) {
    return "Adds trusted skill instructions as durable session context.";
  }
  return capability.riskClass === "r0" ? "Read-only or low-risk capability call." : "Capability call may affect local or external state.";
}

function redactCapabilityArguments(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redactCapabilityArguments);
  }
  if (!isRecord(value)) {
    return value;
  }
  return Object.fromEntries(Object.entries(value).map(([key, next]) => [
    key,
    /token|secret|password|api[_-]?key|authorization/i.test(key)
      ? "[redacted]"
      : redactCapabilityArguments(next)
    ]));
}

export function capabilityLeaseEvidence(
  capability: CapabilityDescriptor,
  options: CapabilityInvokeOptions
): Record<string, unknown> {
  return {
    required: capability.kind !== "local_tool",
    capability: capability.id,
    provider_id: capability.providerId,
    permission: capability.permissionName,
    source: options.source ?? "runtime",
    write_policy: options.writePolicy,
    file_scope: options.fileScope,
    reason: capability.kind === "local_tool"
      ? "Local tools are still gated by run tool policy, permissions, and sandbox policy."
      : "External and durable-context capability calls require capability-plane mediation and recorded lease evidence."
  };
}

export function capabilityEnvelopeEvidence(
  capability: CapabilityDescriptor,
  sessionId: string | undefined,
  taskId: string,
  options: CapabilityInvokeOptions
): Record<string, unknown> {
  return {
    schema_version: "swarm.capability_envelope_evidence.v1",
    actor_id: options.source === "gateway" ? "gateway.local" : options.source === "coding_loop" ? "main_swarm" : "runtime",
    session_id: sessionId,
    task_id: taskId,
    capability_id: capability.id,
    provider_id: capability.providerId,
    participant_id: capabilityStringMetadata(capability, "participant_id") ?? participantIdForCapability(capability),
    source: options.source ?? "runtime",
    envelope_type: "task.progress",
    intent: "capability.invoke"
  };
}

export function promptArguments(args: Record<string, unknown>): Record<string, string> | undefined {
  const raw = isRecord(args.arguments)
    ? args.arguments
    : isRecord(args.args)
      ? args.args
      : undefined;
  if (!raw) {
    return undefined;
  }
  const entries = Object.entries(raw)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => [key, String(value)] as const);
  return entries.length ? Object.fromEntries(entries) : undefined;
}

function truncateMiddle(content: string, maxBytes: number, totalBytes: number, totalLines: number, path: string): string {
  const buffer = Buffer.from(content, "utf8");
  if (buffer.length <= maxBytes) {
    return content;
  }
  const headBytes = Math.floor(maxBytes * 0.7);
  const tailBytes = maxBytes - headBytes;
  const omitted = Math.max(0, totalBytes - headBytes - tailBytes);
  return [
    buffer.subarray(0, headBytes).toString("utf8").trimEnd(),
    "",
    `[... ${omitted} bytes omitted from ${totalLines} lines. Full output: ${path}]`,
    "",
    buffer.subarray(Math.max(headBytes, buffer.length - tailBytes)).toString("utf8").trimStart()
  ].join("\n");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
