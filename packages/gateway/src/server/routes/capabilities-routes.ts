import type { GatewayHost } from "./types.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { URL } from "node:url";
import { buildSessionWorkBoard, buildWorkspaceWorkBoard } from "@swarm/runtime";
import { installPluginRoot, removePluginRoot, setCapabilityEnabled, setCapabilityModelVisible, setPluginEnabled } from "@swarm/config";
import { summarizeCapabilityCatalog, summarizeMcpCatalog, summarizePluginCatalog, summarizeSkillCatalog } from "@swarm/tooling/extensions";
import { mcpSettingsSnapshot } from "@swarm/tooling/extensions";
import { skillSettingsSnapshot } from "@swarm/tooling/extensions";
import { getGlobalLspManager } from "@swarm/tooling/lsp";
import { HttpError, integerParam, readJsonBody, sendJson } from "../gateway-http.js";
import { capabilityFilterFromUrl, capabilityInvocationArguments, capabilityInvocationFileScope, capabilityInvocationWritePolicy, isRecord, optionalString, stringField, stringRecord } from "./http-helpers.js";

  export async function handleCheckpointsImpl(host: GatewayHost, request: IncomingMessage, response: ServerResponse, url: URL, checkpointId?: string, action?: string): Promise<void> {
    if (request.method === "GET" && !checkpointId) {
      const checkpoints = await host.runtime.listCheckpoints(integerParam(url, "limit", 20));
      sendJson(response, 200, { workspace: host.runtime.workspaceRoot(), checkpoints });
      return;
    }

    if (request.method === "POST" && !checkpointId) {
      const body = await readJsonBody(request);
      const checkpoint = await host.runtime.createCheckpoint(stringField(body, "name"), optionalString(body.reason));
      sendJson(response, 201, { workspace: host.runtime.workspaceRoot(), checkpoint });
      return;
    }

    if (request.method === "POST" && checkpointId && action === "revert") {
      const selector = checkpointId === "last" ? undefined : checkpointId;
      const checkpoint = await host.runtime.revertCheckpoint(selector);
      if (!checkpoint) {
        throw new HttpError(404, selector ? `Unknown checkpoint: ${selector}` : "No checkpoint found to revert.");
      }
      sendJson(response, 200, { workspace: host.runtime.workspaceRoot(), checkpoint });
      return;
    }

    throw new HttpError(404, "Unknown checkpoint route.");
  }

  export function handleWorkBoardImpl(host: GatewayHost, request: IncomingMessage, response: ServerResponse, url: URL, sessionId?: string): void {
    if (request.method !== "GET") {
      throw new HttpError(405, "Method not allowed.");
    }
    const targetSessionId = sessionId ?? optionalString(url.searchParams.get("session_id") ?? url.searchParams.get("session"));
    const limit = integerParam(url, "limit", 25);
    const board = targetSessionId
      ? buildSessionWorkBoard(host.runtime, targetSessionId)
      : buildWorkspaceWorkBoard(host.runtime, { limit });
    sendJson(response, 200, board);
  }

  export async function handleLspImpl(host: GatewayHost, request: IncomingMessage, response: ServerResponse, url: URL, action?: string): Promise<void> {
    if (request.method === "GET" && (!action || action === "status")) {
      const provider = optionalString(url.searchParams.get("provider"));
      const report = await getGlobalLspManager(host.runtime.workspaceRoot()).status(provider);
      sendJson(response, 200, report);
      return;
    }

    throw new HttpError(404, "Unknown LSP route.");
  }

  export async function handleCapabilitiesImpl(host: GatewayHost, request: IncomingMessage, response: ServerResponse, url: URL, capabilityId?: string, action?: string): Promise<void> {
    if (request.method === "GET" && !capabilityId) {
      const filter = capabilityFilterFromUrl(url);
      const [capabilities, providers] = await Promise.all([
        host.runtime.listCapabilities(filter),
        host.runtime.listCapabilityProviders()
      ]);
      sendJson(response, 200, { capabilities, providers, summary: summarizeCapabilityCatalog(capabilities, providers) });
      return;
    }

    if (request.method === "GET" && capabilityId && !action) {
      const capability = await host.runtime.getCapability(capabilityId);
      if (!capability) {
        throw new HttpError(404, `Unknown capability: ${capabilityId}`);
      }
      sendJson(response, 200, { capability });
      return;
    }

    if (request.method === "POST" && capabilityId && capabilityId !== "refresh") {
      const body = await readJsonBody(request);
      if (action === "enable" || action === "disable" || action === "show" || action === "hide") {
        if (action === "enable" || action === "disable") {
          setCapabilityEnabled(capabilityId, action === "enable");
        } else {
          setCapabilityModelVisible(capabilityId, action === "show");
        }
        host.runtime.reloadSettings();
        const providers = await host.runtime.refreshCapabilities();
        const capability = await host.runtime.getCapability(capabilityId);
        sendJson(response, 200, { capability, providers });
        return;
      }
      if (action !== "invoke") {
        throw new HttpError(404, "Unknown capabilities route.");
      }
      const capability = await host.runtime.getCapability(capabilityId);
      if (!capability) {
        throw new HttpError(404, `Unknown capability: ${capabilityId}`);
      }
      if (capability.trust === "disabled" || capability.status === "disabled") {
        throw new HttpError(409, `Capability is disabled: ${capabilityId}`);
      }
      const args = capabilityInvocationArguments(body);
      const sessionId = optionalString(body.session_id ?? body.sessionId);
      const taskId = optionalString(body.task_id ?? body.taskId) ?? `capability_${randomUUID()}`;
      const result = await host.runtime.invokeCapability(capability.id, args, sessionId, {
        taskId,
        title: `Gateway invoke ${capability.title ?? capability.name}`,
        source: "gateway",
        writePolicy: capabilityInvocationWritePolicy(body),
        fileScope: capabilityInvocationFileScope(body)
      });
      sendJson(response, result.status === "failed" ? 500 : 200, { capability, result });
      return;
    }

    if (request.method === "POST" && capabilityId === "refresh") {
      const body = await readJsonBody(request);
      const providerId = optionalString(body.provider_id ?? body.providerId ?? url.searchParams.get("provider_id") ?? url.searchParams.get("provider"));
      const providers = await host.runtime.refreshCapabilities(providerId);
      const capabilities = await host.runtime.listCapabilities(capabilityFilterFromUrl(url));
      sendJson(response, 200, { providers, capabilities, summary: summarizeCapabilityCatalog(capabilities, providers) });
      return;
    }

    throw new HttpError(404, "Unknown capabilities route.");
  }

  export async function handleSkillsImpl(host: GatewayHost, request: IncomingMessage, response: ServerResponse, skillName?: string, action?: string): Promise<void> {
    if (request.method === "GET" && !skillName) {
      const skills = host.runtime.listSkills();
      const settings = skillSettingsSnapshot(host.runtime);
      sendJson(response, 200, { skills, settings, summary: summarizeSkillCatalog(skills, settings) });
      return;
    }

    if (request.method === "GET" && skillName) {
      const skill = host.runtime.listSkills().find((item) => item.name === skillName && !item.shadowedBy);
      if (!skill) {
        throw new HttpError(404, `Unknown skill: ${skillName}`);
      }
      sendJson(response, 200, { skill });
      return;
    }

    if (request.method === "POST" && skillName && action === "activate") {
      const body = await readJsonBody(request);
      const skill = host.runtime.activateSkill(
        skillName,
        optionalString(body.session_id ?? body.sessionId),
        optionalString(body.reason)
      );
      sendJson(response, 200, { skill });
      return;
    }

    throw new HttpError(404, "Unknown skills route.");
  }

  export async function handlePluginsImpl(host: GatewayHost, request: IncomingMessage, response: ServerResponse, pluginId?: string, action?: string): Promise<void> {
    if (request.method === "GET" && !pluginId) {
      const plugins = host.runtime.listPlugins();
      sendJson(response, 200, { plugins, summary: summarizePluginCatalog(plugins) });
      return;
    }

    if (request.method === "POST" && pluginId === "install") {
      const body = await readJsonBody(request);
      installPluginRoot(stringField(body, "path"));
      host.runtime.reloadSettings();
      const providers = await host.runtime.refreshCapabilities();
      sendJson(response, 200, { plugins: host.runtime.listPlugins(), providers });
      return;
    }

    if (request.method === "POST" && pluginId === "update") {
      host.runtime.reloadSettings();
      const providers = await host.runtime.refreshCapabilities();
      sendJson(response, 200, { plugins: host.runtime.listPlugins(), providers });
      return;
    }

    if (request.method === "POST" && pluginId === "remove-root") {
      const body = await readJsonBody(request);
      removePluginRoot(stringField(body, "path"));
      host.runtime.reloadSettings();
      const providers = await host.runtime.refreshCapabilities();
      sendJson(response, 200, { plugins: host.runtime.listPlugins(), providers });
      return;
    }

    if (request.method === "GET" && pluginId && !action) {
      const plugin = host.runtime.listPlugins().find((item) => item.id === pluginId);
      if (!plugin) {
        throw new HttpError(404, `Unknown plugin: ${pluginId}`);
      }
      const capabilities = await host.runtime.listCapabilities({ providerId: `plugin:${pluginId}`, includeDisabled: true });
      sendJson(response, 200, { plugin, capabilities });
      return;
    }

    if (request.method === "POST" && pluginId && (action === "enable" || action === "disable")) {
      setPluginEnabled(pluginId, action === "enable");
      host.runtime.reloadSettings();
      const providers = await host.runtime.refreshCapabilities();
      const plugins = host.runtime.listPlugins();
      sendJson(response, 200, { plugins, providers });
      return;
    }

    throw new HttpError(404, "Unknown plugins route.");
  }

  export async function handleMcpImpl(host: GatewayHost, request: IncomingMessage, response: ServerResponse, resource?: string, serverId?: string, action?: string, subAction?: string): Promise<void> {
    if (resource === "servers" && request.method === "GET" && !serverId) {
      const servers = host.runtime.listMcpServers();
      const settings = mcpSettingsSnapshot(host.runtime);
      sendJson(response, 200, { servers, settings, summary: summarizeMcpCatalog(servers, settings) });
      return;
    }

    if (resource === "servers" && request.method === "GET" && serverId) {
      const server = host.runtime.listMcpServers().find((item) => item.id === serverId);
      if (!server) {
        throw new HttpError(404, `Unknown MCP server: ${serverId}`);
      }
      const settings = mcpSettingsSnapshot(host.runtime);
      sendJson(response, 200, { server, settings, summary: summarizeMcpCatalog([server], settings) });
      return;
    }

    if (resource === "servers" && request.method === "POST" && serverId && action === "refresh") {
      const server = await host.runtime.refreshMcpServer(serverId);
      const capabilities = await host.runtime.listCapabilities({ providerId: `mcp:${serverId}`, includeDisabled: true });
      const settings = mcpSettingsSnapshot(host.runtime);
      sendJson(response, 200, { server, capabilities, settings, summary: summarizeMcpCatalog([server], settings) });
      return;
    }

    if (resource === "servers" && request.method === "GET" && serverId && action === "resources") {
      sendJson(response, 200, { server_id: serverId, resources: host.runtime.listMcpResources(serverId) });
      return;
    }

    if (resource === "servers" && request.method === "POST" && serverId && action === "resources" && (!subAction || subAction === "read")) {
      const body = await readJsonBody(request);
      const uri = stringField(body, "uri");
      const result = await host.runtime.readMcpResource(serverId, uri, optionalString(body.session_id ?? body.sessionId));
      sendJson(response, 200, { server_id: serverId, uri, result });
      return;
    }

    if (resource === "servers" && request.method === "GET" && serverId && action === "prompts") {
      sendJson(response, 200, { server_id: serverId, prompts: host.runtime.listMcpPrompts(serverId) });
      return;
    }

    if (resource === "servers" && request.method === "POST" && serverId && action === "prompts" && (!subAction || subAction === "get")) {
      const body = await readJsonBody(request);
      const name = stringField(body, "name");
      const args = isRecord(body.arguments) ? stringRecord(body.arguments) : undefined;
      const result = await host.runtime.getMcpPrompt(serverId, name, args, optionalString(body.session_id ?? body.sessionId));
      sendJson(response, 200, { server_id: serverId, name, result });
      return;
    }

    throw new HttpError(404, "Unknown MCP route.");
  }
