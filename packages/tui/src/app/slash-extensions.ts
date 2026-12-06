import type { ParsedSlashCommand } from "@swarm/tooling/extensions";
import type { SwarmAppContext } from "./context.js";
import type { SlashCommandResult } from "./types.js";
import { installPluginRoot, removePluginRoot, setCapabilityEnabled, setCapabilityModelVisible, setPluginEnabled } from "@swarm/config";
import { formatWhyReport, formatWorkerBrief, formatWorkerDetail } from "@swarm/runtime";
import { rawSlashArgsAfter } from "@swarm/tooling/extensions";
import { formatSwarmSurface, formatSwarmTopologySummary, formatSwarmWorkbench } from "../swarm-surface.js";
import { appendDetailShortcut } from "../shortcuts.js";
import { buildTuiSwarmSurface, hasAdvancedSurfaceFlag, hasCapabilityCommandFilter, listTrustedPluginSlashCommands, parseCapabilityCommandFilter, parseKeyValueArgs, parseSwarmWorkbenchSelection, stripAdvancedSurfaceFlags } from "./helpers.js";
import { formatActivatedSkill, formatCapabilities, formatCapabilitySummary, formatCustomCommands, formatCustomCommandsSummary, formatHandoff, formatMcpPrompt, formatMcpPromptResult, formatMcpResource, formatMcpResourceReadResult, formatMcpServers, formatMcpServersSummary, formatPlugins, formatPluginSlashCommands, formatPluginSlashCommandsSummary, formatPluginsSummary, formatSkills, formatSkillsSummary } from "./formatters.js";

export async function runSlashExtensions(
  ctx: SwarmAppContext,
  command: string,
  args: string[],
  parsed?: ParsedSlashCommand
): Promise<SlashCommandResult | undefined> {
  const { detailHeight, events, lastSessionId, runtime, terminalColumns } = ctx;

if (command === "capabilities") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const includeAdvanced = hasAdvancedSurfaceFlag(args);
      const surfaceArgs = stripAdvancedSurfaceFlags(args);
      const filter = parseCapabilityCommandFilter(surfaceArgs);
      const [capabilities, providers] = await Promise.all([
        runtime.listCapabilities(filter),
        runtime.listCapabilityProviders()
      ]);
      const detail = includeAdvanced || hasCapabilityCommandFilter(filter)
        ? formatCapabilities(capabilities, providers)
        : formatCapabilitySummary(capabilities, providers);
      return {
        brief: includeAdvanced || hasCapabilityCommandFilter(filter)
          ? appendDetailShortcut(`${capabilities.length} capabilities across ${providers.length} providers`)
          : `${capabilities.length} capabilities across ${providers.length} providers. Use /capabilities all for the full catalog.`,
        detail
      };
    }

if (command === "capability-enable" || command === "capability-disable" || command === "capability-show" || command === "capability-hide") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const capabilityId = args[0];
      if (!capabilityId) {
        throw new Error(`Usage: /${command} <capability_id>`);
      }
      if (command === "capability-enable" || command === "capability-disable") {
        setCapabilityEnabled(capabilityId, command === "capability-enable");
      } else {
        setCapabilityModelVisible(capabilityId, command === "capability-show");
      }
      runtime.reloadSettings();
      await runtime.refreshCapabilities();
      const capability = await runtime.getCapability(capabilityId);
      return {
        brief: appendDetailShortcut(`Capability ${capabilityId} updated`),
        detail: capability ? formatCapabilities([capability], await runtime.listCapabilityProviders()) : `Capability setting saved for ${capabilityId}.`
      };
    }

if (command === "plugins") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const includeAdvanced = hasAdvancedSurfaceFlag(args);
      const surfaceArgs = stripAdvancedSurfaceFlags(args);
      const pluginId = surfaceArgs[0];
      const plugins = runtime.listPlugins();
      const selected = pluginId ? plugins.filter((plugin) => plugin.id === pluginId) : plugins;
      if (pluginId && selected.length === 0) {
        throw new Error(`Unknown plugin: ${pluginId}`);
      }
      return {
        brief: includeAdvanced || pluginId
          ? appendDetailShortcut(`${selected.length} plugin${selected.length === 1 ? "" : "s"}`)
          : `${plugins.length} plugins discovered. Use /plugins all for the full catalog.`,
        detail: includeAdvanced || pluginId ? formatPlugins(selected) : formatPluginsSummary(plugins)
      };
    }

if (command === "plugin-install" || command === "plugin-remove-root") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const root = args[0];
      if (!root) {
        throw new Error(`Usage: /${command} <root_path>`);
      }
      if (command === "plugin-install") {
        installPluginRoot(root);
      } else {
        removePluginRoot(root);
      }
      runtime.reloadSettings();
      await runtime.refreshCapabilities();
      const plugins = runtime.listPlugins();
      return {
        brief: appendDetailShortcut(`Plugin root ${command === "plugin-install" ? "installed" : "removed"}`, "plugin list"),
        detail: formatPlugins(plugins)
      };
    }

if (command === "plugin-update") {
      if (!runtime) throw new Error("Runtime is not ready.");
      runtime.reloadSettings();
      await runtime.refreshCapabilities();
      const plugins = runtime.listPlugins();
      return {
        brief: appendDetailShortcut(`Plugin catalog refreshed: ${plugins.length} plugin${plugins.length === 1 ? "" : "s"}`),
        detail: formatPlugins(plugins)
      };
    }

if (command === "plugin-enable" || command === "plugin-disable") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const pluginId = args[0];
      if (!pluginId) {
        throw new Error(`Usage: /${command} <plugin_id>`);
      }
      const enabled = command === "plugin-enable";
      setPluginEnabled(pluginId, enabled);
      runtime.reloadSettings();
      await runtime.refreshCapabilities();
      const plugins = runtime.listPlugins();
      const selected = plugins.find((plugin) => plugin.id === pluginId);
      return {
        brief: appendDetailShortcut(`Plugin ${pluginId} ${enabled ? "enabled" : "disabled"}`, "plugin list"),
        detail: selected ? formatPlugins([selected]) : formatPlugins(plugins)
      };
    }

if (command === "commands") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const commands = runtime.listCustomCommands();
      const plugins = runtime.listPlugins();
      const pluginSlashCommands = listTrustedPluginSlashCommands(plugins);
      const active = commands.filter((item) => !item.shadowedBy).length;
      return {
        brief: hasAdvancedSurfaceFlag(args)
          ? appendDetailShortcut(`${active} custom commands, ${pluginSlashCommands.length} plugin slash commands, ${commands.length - active} shadowed`)
          : `${active} custom commands, ${pluginSlashCommands.length} plugin slash commands, ${commands.length - active} shadowed. Use /commands all for the full catalog.`,
        detail: hasAdvancedSurfaceFlag(args)
          ? [
            formatCustomCommands(commands),
            formatPluginSlashCommands(pluginSlashCommands)
          ].filter(Boolean).join("\n\n")
          : [
            formatCustomCommandsSummary(commands),
            formatPluginSlashCommandsSummary(pluginSlashCommands)
          ].filter(Boolean).join("\n\n")
      };
    }

if (command === "skills") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const skills = runtime.listSkills();
      const active = skills.filter((skill) => !skill.shadowedBy).length;
      return {
        brief: hasAdvancedSurfaceFlag(args)
          ? appendDetailShortcut(`${active} active skills, ${skills.length - active} shadowed`)
          : `${active} active skills, ${skills.length - active} shadowed. Use /skills all for the full catalog.`,
        detail: hasAdvancedSurfaceFlag(args) ? formatSkills(skills) : formatSkillsSummary(skills)
      };
    }

if (command === "skill") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const name = args[0];
      if (!name) throw new Error("Usage: /skill <name>");
      const skill = runtime.activateSkill(name, lastSessionId, "tui slash command");
      return {
        brief: appendDetailShortcut(`Skill activated: ${skill.name}`, "instructions"),
        detail: formatActivatedSkill(skill)
      };
    }

if (command === "mcp") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const includeAdvanced = hasAdvancedSurfaceFlag(args);
      const surfaceArgs = stripAdvancedSurfaceFlags(args);
      const serverId = surfaceArgs[0];
      const servers = runtime.listMcpServers();
      const selected = serverId ? servers.filter((server) => server.id === serverId) : servers;
      if (serverId && selected.length === 0) {
        throw new Error(`Unknown MCP server: ${serverId}`);
      }
      return {
        brief: includeAdvanced || serverId
          ? appendDetailShortcut(`${selected.length} MCP server${selected.length === 1 ? "" : "s"}`)
          : `${servers.length} MCP servers configured. Use /mcp all for the full catalog.`,
        detail: includeAdvanced || serverId ? formatMcpServers(selected) : formatMcpServersSummary(servers)
      };
    }

if (command === "mcp-refresh") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const serverId = args[0];
      if (!serverId) throw new Error("Usage: /mcp-refresh <server_id>");
      const server = await runtime.refreshMcpServer(serverId);
      const capabilities = await runtime.listCapabilities({ providerId: `mcp:${serverId}`, includeDisabled: true });
      return {
        brief: appendDetailShortcut(`MCP ${server.id}: ${server.status}, tools=${server.toolCount}`),
        detail: [
          formatMcpServers([server]),
          "",
          "Capabilities",
          capabilities.length ? capabilities.map((capability) => `${capability.id} ${capability.title ?? capability.name}`).join("\n") : "(none)"
        ].join("\n")
      };
    }

if (command === "mcp-resources") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const serverId = args[0];
      if (!serverId) throw new Error("Usage: /mcp-resources <server_id>");
      const resources = runtime.listMcpResources(serverId);
      return {
        brief: appendDetailShortcut(`${resources.length} MCP resources from ${serverId}`),
        detail: resources.length ? resources.map(formatMcpResource).join("\n\n") : "No MCP resources exposed."
      };
    }

if (command === "mcp-read") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const serverId = args[0];
      const uri = args[1];
      if (!serverId || !uri) throw new Error("Usage: /mcp-read <server_id> <uri>");
      const result = await runtime.readMcpResource(serverId, uri);
      return {
        brief: appendDetailShortcut(`MCP resource ${uri}`, "contents"),
        detail: formatMcpResourceReadResult(result)
      };
    }

if (command === "mcp-prompts") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const serverId = args[0];
      if (!serverId) throw new Error("Usage: /mcp-prompts <server_id>");
      const prompts = runtime.listMcpPrompts(serverId);
      return {
        brief: appendDetailShortcut(`${prompts.length} MCP prompts from ${serverId}`),
        detail: prompts.length ? prompts.map(formatMcpPrompt).join("\n\n") : "No MCP prompts exposed."
      };
    }

if (command === "mcp-prompt") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const serverId = args[0];
      const name = args[1];
      if (!serverId || !name) throw new Error("Usage: /mcp-prompt <server_id> <name> [key=value...]");
      const result = await runtime.getMcpPrompt(serverId, name, parseKeyValueArgs(args.slice(2)));
      return {
        brief: appendDetailShortcut(`MCP prompt ${name}`, "rendered messages"),
        detail: formatMcpPromptResult(result)
      };
    }

if (command === "agents") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const specs = runtime.listAgentSpecs();
      const detail = specs.map((spec) => [
        `${spec.id} [${spec.role}/${spec.write_policy}]`,
        spec.description,
        `when: ${spec.when_to_use}`,
        `tools: ${spec.tools.join(", ")}`
      ].join("\n")).join("\n\n");
      return { brief: appendDetailShortcut(`${specs.length} agent specs`), detail };
    }

if (command === "swarm") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const selection = parseSwarmWorkbenchSelection(args);
      const surface = buildTuiSwarmSurface(runtime, selection.mode === "summary" ? 30 : 100);
      return {
        brief: appendDetailShortcut(`Swarm: ${formatSwarmTopologySummary(surface)}`),
        detail: formatSwarmWorkbench(surface, {
          mode: selection.mode,
          actorId: selection.actorId,
          columns: terminalColumns,
          rows: detailHeight,
          limit: terminalColumns < 100 ? 6 : 14
        })
      };
    }

if (command === "ownership") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const surface = buildTuiSwarmSurface(runtime, 40);
      return {
        brief: appendDetailShortcut(`Ownership: ${surface.summary.ownership_items} items, ${surface.summary.conflicts} conflicts`),
        detail: formatSwarmSurface(surface, { mode: "ownership", limit: 30 })
      };
    }

if (command === "mailbox") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const actorId = args[0];
      if (!actorId) throw new Error("Usage: /mailbox <actor_id>");
      const surface = buildTuiSwarmSurface(runtime, 100);
      return {
        brief: appendDetailShortcut(`Mailbox ${actorId}`),
        detail: formatSwarmSurface(surface, { mode: "mailbox", actorId, limit: 30 })
      };
    }

if (command === "agent") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const agentId = args[0];
      if (!agentId) throw new Error("Usage: /agent <actor_id|agent_spec_id>");
      if (runtime.agentActorStore.get(agentId)) {
        const surface = buildTuiSwarmSurface(runtime, 100);
        return {
          brief: appendDetailShortcut(`Agent actor ${agentId}`),
          detail: formatSwarmSurface(surface, { mode: "agent", actorId: agentId, limit: 30 })
        };
      }
      const detail = runtime.renderAgentSpec(agentId);
      if (!detail) throw new Error(`Unknown agent actor or spec: ${agentId}`);
      return { brief: appendDetailShortcut(`Agent spec ${agentId}`), detail };
    }

if (command === "workers") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const rows = runtime.listRecentWorkersForWorkspace(30);
      const detail = rows.length
        ? rows.map(formatWorkerBrief).join("\n")
        : "No persisted workers yet.";
      return { brief: appendDetailShortcut(`${rows.length} workers in this workspace`), detail };
    }

if (command === "worker") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const workerId = args[0];
      if (!workerId) throw new Error("Usage: /worker <worker_id>");
      const worker = runtime.workerStateStore.get(workerId);
      if (!worker) throw new Error(`Unknown worker: ${workerId}`);
      return { brief: appendDetailShortcut(`${worker.worker_id}: ${worker.status}`), detail: formatWorkerDetail(worker) };
    }

if (command === "stop-worker") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const workerId = args[0];
      if (!workerId) throw new Error("Usage: /stop-worker <worker_id>");
      runtime.stopWorker(workerId);
      return { brief: `Stop requested for ${workerId}.` };
    }

if (command === "continue-agent") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const workerId = args[0];
      const message = parsed ? rawSlashArgsAfter(parsed, 1) : args.slice(1).join(" ").trim();
      if (!workerId || !message) throw new Error("Usage: /continue-agent <worker_id> <message>");
      const result = await runtime.continueAgent(workerId, message);
      return { brief: result.summary, detail: result.content ?? JSON.stringify(result.data, null, 2) };
    }

if (command === "handoffs") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const rows = runtime.listHandoffsForWorkspace(30);
      const detail = rows.length
        ? rows.map(formatHandoff).join("\n\n")
        : "No handoff sessions yet.";
      return { brief: appendDetailShortcut(`${rows.length} handoffs in this workspace`), detail };
    }

if (command === "handoff") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const handoffId = args[0];
      if (!handoffId) throw new Error("Usage: /handoff <handoff_id>");
      const handoff = runtime.getHandoff(handoffId);
      if (!handoff) throw new Error(`Unknown handoff: ${handoffId}`);
      return { brief: appendDetailShortcut(`${handoff.handoff_id}: ${handoff.status}`), detail: formatHandoff(handoff) };
    }

if (command === "takeback") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const handoffId = args[0];
      if (!handoffId) throw new Error("Usage: /takeback <handoff_id>");
      const handoff = runtime.takeBackHandoff(handoffId);
      return { brief: `Handoff ${handoff.handoff_id} is ${handoff.status}.` };
    }

if (command === "why") {
      const detail = formatWhyReport(events);
      return { brief: "Recent route, delegation, worker, review, and verification decisions.", detail };
    }
  return undefined;
}
