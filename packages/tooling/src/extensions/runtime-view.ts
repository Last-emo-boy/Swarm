import type { Prompt, Resource } from "@modelcontextprotocol/sdk/types.js";
import type { SwarmSettings } from "@swarm/config";
import type {
  CapabilityDescriptor,
  CapabilityFilter,
  CapabilityProviderSnapshot,
  ToolResult
} from "@swarm/protocol";
import type { CapabilityInvokeOptions } from "./broker.js";
import type { McpServerRecord } from "./mcp.js";
import type { PluginRecord } from "./plugins.js";
import type { ActivatedSkill, SkillRecord } from "./skills.js";

/**
 * Minimal structural projection of SwarmRuntime required by extension report builders.
 * Decouples @swarm/tooling from @swarm/runtime without changing any report signatures.
 */
export interface ExtensionRuntimeView {
  readonly settings: SwarmSettings;
  getWorkspacePath(): string;
  listCapabilities(filter?: CapabilityFilter): Promise<CapabilityDescriptor[]>;
  getCapability(id: string): Promise<CapabilityDescriptor | undefined>;
  listCapabilityProviders(): Promise<CapabilityProviderSnapshot[]>;
  invokeCapability(
    capabilityId: string,
    args: Record<string, unknown>,
    sessionId?: string,
    options?: CapabilityInvokeOptions
  ): Promise<ToolResult>;
  listMcpServers(): McpServerRecord[];
  listMcpResources(serverId: string): Resource[];
  listMcpPrompts(serverId: string): Prompt[];
  readMcpResource(serverId: string, uri: string, sessionId?: string): Promise<{
    contents: Array<{ uri: string; text?: string; blob?: string; mimeType?: string }>;
    _swarm_artifact?: { path: string; bytes: number; lines: number };
  }>;
  getMcpPrompt(serverId: string, name: string, args?: Record<string, string>, sessionId?: string): Promise<{
    description?: string;
    messages: Array<{ role: string; content: unknown }>;
    _swarm_artifact?: { path: string; bytes: number; lines: number };
  }>;
  listPlugins(): PluginRecord[];
  listSkills(): SkillRecord[];
  activateSkill(name: string, sessionId?: string, reason?: string): ActivatedSkill;
}
