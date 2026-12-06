import { resolve as resolvePath } from "node:path";
import { collectPositionals, collectPositionalsWithValueFlags, looksLikeCapabilityFilterToken, normalizeOptionalValue, parseBooleanOption, parseCapabilityCliFilter, parseCapabilityWritePolicy, parseCommaSeparatedOption, parseKeyValueArgs, parseOptions, parseStructuredKeyValueArgs } from "./args.js";

export async function runPluginsCommand(values: string[]): Promise<void> {
  const options = parseOptions(values);
  if (options.help === "true") {
    console.log("Usage: swarm plugins [list] [--workspace <path>] [--json]");
    console.log("       swarm plugins show <plugin_id> [--workspace <path>] [--json]");
    console.log("       swarm plugins install <root_path> [--workspace <path>] [--json]");
    console.log("       swarm plugins remove-root <root_path> [--workspace <path>] [--json]");
    console.log("       swarm plugins refresh [--workspace <path>] [--json]");
    console.log("       swarm plugins update [--workspace <path>] [--json]");
    console.log("       swarm plugins enable <plugin_id> [--workspace <path>] [--json]");
    console.log("       swarm plugins disable <plugin_id> [--workspace <path>] [--json]");
    console.log("       swarm plugins validate [plugin_id] [--workspace <path>] [--json]");
    return;
  }

  const positionals = collectPositionals(values);
  let subcommand = positionals[0] ?? "list";
  const implicitSelector = subcommand !== "list"
    && subcommand !== "show"
    && subcommand !== "install"
    && subcommand !== "remove-root"
    && subcommand !== "refresh"
    && subcommand !== "update"
    && subcommand !== "enable"
    && subcommand !== "disable"
    && subcommand !== "validate";
  if (implicitSelector) {
    subcommand = "show";
  }

  const jsonOutput = parseBooleanOption(options.json);
  const { installPluginRoot, removePluginRoot, setPluginEnabled } = await import("@swarm/config");
  const { SwarmRuntime } = await import("@swarm/runtime");
  const {
    buildPluginDetailReport,
    buildPluginListReport,
    buildPluginValidationReport,
    resolvePluginSelector
  } = await import("@swarm/tooling/extensions");
  const runtime = new SwarmRuntime({ workspace: options.workspace });
  try {
    if (subcommand === "list") {
      const report = buildPluginListReport(runtime);
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    if (subcommand === "show") {
      const selector = implicitSelector ? positionals[0] : positionals[1];
      if (!selector) {
        console.error("Usage: swarm plugins show <plugin_id> [--workspace <path>] [--json]");
        process.exitCode = 1;
        return;
      }
      const report = await buildPluginDetailReport(runtime, selector);
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    if (subcommand === "validate") {
      const selector = positionals[1];
      const report = buildPluginValidationReport(runtime, selector);
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      if (report.ok === false) {
        process.exitCode = 1;
      }
      return;
    }

    if (subcommand === "install" || subcommand === "remove-root") {
      const root = positionals[1];
      if (!root) {
        console.error(`Usage: swarm plugins ${subcommand} <root_path> [--workspace <path>] [--json]`);
        process.exitCode = 1;
        return;
      }
      if (subcommand === "install") {
        installPluginRoot(root);
      } else {
        removePluginRoot(root);
      }
      runtime.reloadSettings();
      await runtime.refreshCapabilities();
      const report = buildPluginListReport(runtime);
      const data = {
        action: subcommand,
        root_path: resolvePath(root),
        ...report.data
      };
      if (jsonOutput) {
        console.log(JSON.stringify(data, null, 2));
      } else {
        console.log(`Plugin root ${subcommand === "install" ? "installed" : "removed"}: ${resolvePath(root)}`);
        console.log("");
        console.log(report.detail);
      }
      return;
    }

    if (subcommand === "refresh" || subcommand === "update") {
      runtime.reloadSettings();
      await runtime.refreshCapabilities();
      const report = buildPluginListReport(runtime);
      const data = {
        action: subcommand,
        ...report.data
      };
      if (jsonOutput) {
        console.log(JSON.stringify(data, null, 2));
      } else {
        console.log("Plugin catalog refreshed.");
        console.log("");
        console.log(report.detail);
      }
      return;
    }

    if (subcommand === "enable" || subcommand === "disable") {
      const selector = positionals[1];
      if (!selector) {
        console.error(`Usage: swarm plugins ${subcommand} <plugin_id> [--workspace <path>] [--json]`);
        process.exitCode = 1;
        return;
      }
      const resolution = resolvePluginSelector(runtime, selector);
      if (!resolution.pluginId) {
        console.error(resolution.error ?? `Unknown plugin: ${selector}`);
        process.exitCode = 1;
        return;
      }
      setPluginEnabled(resolution.pluginId, subcommand === "enable");
      runtime.reloadSettings();
      await runtime.refreshCapabilities();
      const report = await buildPluginDetailReport(runtime, resolution.pluginId);
      const data = {
        action: subcommand,
        ...report.data
      };
      if (jsonOutput) {
        console.log(JSON.stringify(data, null, 2));
      } else {
        console.log(`Plugin ${resolution.pluginId} ${subcommand === "enable" ? "enabled" : "disabled"}.`);
        console.log("");
        console.log(report.detail);
      }
      return;
    }

    console.error(`Unknown plugins command: ${subcommand}`);
    process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    runtime.dispose();
  }
}

export async function runCapabilitiesCommand(values: string[]): Promise<void> {
  const options = parseOptions(values);
  const positionals = collectPositionalsWithValueFlags(values, new Set([
    "workspace",
    "kind",
    "provider",
    "provider-id",
    "query",
    "session",
    "write-policy",
    "file-scope"
  ]));
  if (options.help === "true") {
    console.log("Usage: swarm capabilities [list] [kind:<kind>|provider:<provider>|query...] [--all] [--include-disabled] [--workspace <path>] [--json]");
    console.log("       swarm capabilities show <capability_id> [--workspace <path>] [--json]");
    console.log("       swarm capabilities refresh [provider_id] [kind:<kind>|provider:<provider>|query...] [--all] [--include-disabled] [--workspace <path>] [--json]");
    console.log("       swarm capabilities enable <capability_id> [--workspace <path>] [--json]");
    console.log("       swarm capabilities disable <capability_id> [--workspace <path>] [--json]");
    console.log("       swarm capabilities hide <capability_id> [--workspace <path>] [--json]");
    console.log("       swarm capabilities unhide <capability_id> [--workspace <path>] [--json]");
    console.log("       swarm capabilities invoke <capability_id> [key=value...] [--session <session_id>] [--write-policy workspace_write|scoped_write|read_only] [--file-scope path1,path2] [--workspace <path>] [--json]");
    return;
  }

  let subcommand = positionals[0] ?? "list";
  let listAll = parseBooleanOption(options.all);
  let implicitSelector = false;
  if (subcommand === "all") {
    subcommand = "list";
    listAll = true;
  } else if (looksLikeCapabilityFilterToken(subcommand)) {
    subcommand = "list";
  } else if (
    subcommand !== "list"
    && subcommand !== "show"
    && subcommand !== "refresh"
    && subcommand !== "enable"
    && subcommand !== "disable"
    && subcommand !== "hide"
    && subcommand !== "unhide"
    && subcommand !== "invoke"
  ) {
    subcommand = "show";
    implicitSelector = true;
  }

  const jsonOutput = parseBooleanOption(options.json);
  const { setCapabilityEnabled, setCapabilityModelVisible } = await import("@swarm/config");
  const { SwarmRuntime } = await import("@swarm/runtime");
  const {
    buildCapabilityDetailReport,
    buildCapabilityInvocationReport,
    buildCapabilityListReport,
    hasCapabilityCliFilter,
    resolveCapabilitySelector
  } = await import("@swarm/tooling/extensions");
  const runtime = new SwarmRuntime({ workspace: options.workspace });
  try {
    if (subcommand === "list") {
      const listTokens = looksLikeCapabilityFilterToken(positionals[0] ?? "") ? positionals : positionals.slice(1);
      const filter = parseCapabilityCliFilter(listTokens, options);
      const report = await buildCapabilityListReport(runtime, {
        filter,
        includeDisabled: parseBooleanOption(options["include-disabled"]),
        advanced: listAll || hasCapabilityCliFilter(filter)
      });
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    if (subcommand === "refresh") {
      const refreshTokens = positionals.slice(1);
      const providerId = refreshTokens[0] && !looksLikeCapabilityFilterToken(refreshTokens[0]) ? refreshTokens[0] : undefined;
      const filter = parseCapabilityCliFilter(providerId ? refreshTokens.slice(1) : refreshTokens, options);
      runtime.reloadSettings();
      const providers = await runtime.refreshCapabilities(providerId);
      const report = await buildCapabilityListReport(runtime, {
        filter,
        includeDisabled: parseBooleanOption(options["include-disabled"]),
        advanced: listAll || hasCapabilityCliFilter(filter)
      });
      const data = {
        action: "refresh",
        provider_id: providerId,
        refreshed_providers: providers,
        ...report.data
      };
      if (jsonOutput) {
        console.log(JSON.stringify(data, null, 2));
      } else {
        console.log(providerId ? `Capability provider refreshed: ${providerId}` : "Capability providers refreshed.");
        console.log("");
        console.log(report.detail);
      }
      return;
    }

    const selector = implicitSelector ? positionals[0] : positionals[1];
    if (!selector) {
      console.error(`Usage: swarm capabilities ${subcommand} <capability_id> [--workspace <path>] [--json]`);
      process.exitCode = 1;
      return;
    }

    if (subcommand === "show") {
      const report = await buildCapabilityDetailReport(runtime, selector);
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    if (subcommand === "enable" || subcommand === "disable" || subcommand === "hide" || subcommand === "unhide") {
      const resolution = await resolveCapabilitySelector(runtime, selector);
      if (!resolution.capabilityId) {
        console.error(resolution.error ?? `Unknown capability: ${selector}`);
        process.exitCode = 1;
        return;
      }
      if (subcommand === "enable" || subcommand === "disable") {
        setCapabilityEnabled(resolution.capabilityId, subcommand === "enable");
      } else {
        setCapabilityModelVisible(resolution.capabilityId, subcommand === "unhide");
      }
      runtime.reloadSettings();
      await runtime.refreshCapabilities();
      const report = await buildCapabilityDetailReport(runtime, resolution.capabilityId);
      const data = {
        action: subcommand,
        ...report.data
      };
      if (jsonOutput) {
        console.log(JSON.stringify(data, null, 2));
      } else {
        console.log(`Capability ${resolution.capabilityId} ${subcommand === "enable"
          ? "enabled"
          : subcommand === "disable"
            ? "disabled"
            : subcommand === "hide"
              ? "hidden from model"
              : "restored to model visibility"}.`);
        console.log("");
        console.log(report.detail);
      }
      return;
    }

    if (subcommand === "invoke") {
      const args = parseStructuredKeyValueArgs(positionals.slice(2));
      const report = await buildCapabilityInvocationReport(runtime, selector, args, {
        sessionId: normalizeOptionalValue(options.session),
        writePolicy: parseCapabilityWritePolicy(options["write-policy"], parseBooleanOption(options["read-only"])),
        fileScope: parseCommaSeparatedOption(options["file-scope"])
      });
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      const result = report.data.result as { status?: string } | undefined;
      if (result?.status === "failed") {
        process.exitCode = 1;
      }
      return;
    }

    console.error(`Unknown capabilities command: ${subcommand}`);
    process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    runtime.dispose();
  }
}

export async function runSkillsCommand(values: string[]): Promise<void> {
  const options = parseOptions(values);
  if (options.help === "true") {
    console.log("Usage: swarm skills [list] [--workspace <path>] [--json]");
    console.log("       swarm skills show <skill_name> [--workspace <path>] [--json]");
    console.log("       swarm skills activate <skill_name> [--session <session_id>] [--reason <text>] [--workspace <path>] [--json]");
    return;
  }

  const positionals = collectPositionals(values);
  let subcommand = positionals[0] ?? "list";
  const implicitSelector = subcommand !== "list"
    && subcommand !== "show"
    && subcommand !== "activate";
  if (implicitSelector) {
    subcommand = "show";
  }

  const jsonOutput = parseBooleanOption(options.json);
  const { SwarmRuntime } = await import("@swarm/runtime");
  const {
    buildSkillActivationReport,
    buildSkillDetailReport,
    buildSkillListReport
  } = await import("@swarm/tooling/extensions");
  const runtime = new SwarmRuntime({ workspace: options.workspace });
  try {
    if (subcommand === "list") {
      const report = buildSkillListReport(runtime);
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    const selector = implicitSelector ? positionals[0] : positionals[1];
    if (!selector) {
      console.error(`Usage: swarm skills ${subcommand} <skill_name> [--workspace <path>] [--json]`);
      process.exitCode = 1;
      return;
    }

    if (subcommand === "show") {
      const report = await buildSkillDetailReport(runtime, selector);
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    if (subcommand === "activate") {
      const report = buildSkillActivationReport(runtime, selector, {
        sessionId: normalizeOptionalValue(options.session),
        reason: normalizeOptionalValue(options.reason)
      });
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    console.error(`Unknown skills command: ${subcommand}`);
    process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    runtime.dispose();
  }
}

export async function runMcpCommand(values: string[]): Promise<void> {
  const options = parseOptions(values);
  if (options.help === "true") {
    console.log("Usage: swarm mcp [list] [--workspace <path>] [--json]");
    console.log("       swarm mcp show <server_id> [--workspace <path>] [--json]");
    console.log("       swarm mcp refresh <server_id> [--workspace <path>] [--json]");
    console.log("       swarm mcp resources <server_id> [--workspace <path>] [--json]");
    console.log("       swarm mcp read <server_id> <uri> [--session <session_id>] [--workspace <path>] [--json]");
    console.log("       swarm mcp prompts <server_id> [--workspace <path>] [--json]");
    console.log("       swarm mcp prompt <server_id> <name> [key=value...] [--session <session_id>] [--workspace <path>] [--json]");
    return;
  }

  const positionals = collectPositionals(values);
  let subcommand = positionals[0] ?? "list";
  const implicitSelector = subcommand !== "list"
    && subcommand !== "show"
    && subcommand !== "refresh"
    && subcommand !== "resources"
    && subcommand !== "read"
    && subcommand !== "prompts"
    && subcommand !== "prompt";
  if (implicitSelector) {
    subcommand = "show";
  }

  const jsonOutput = parseBooleanOption(options.json);
  const { SwarmRuntime } = await import("@swarm/runtime");
  const {
    buildMcpDetailReport,
    buildMcpListReport,
    buildMcpPromptResultReport,
    buildMcpPromptsReport,
    buildMcpResourceReadReport,
    buildMcpResourcesReport,
    resolveMcpServerSelector
  } = await import("@swarm/tooling/extensions");
  const runtime = new SwarmRuntime({ workspace: options.workspace });
  try {
    if (subcommand === "list") {
      const report = buildMcpListReport(runtime);
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    const selector = implicitSelector ? positionals[0] : positionals[1];
    if (!selector) {
      console.error(`Usage: swarm mcp ${subcommand} <server_id> [--workspace <path>] [--json]`);
      process.exitCode = 1;
      return;
    }
    const resolution = resolveMcpServerSelector(runtime, selector);
    if (!resolution.serverId) {
      console.error(resolution.error ?? `Unknown MCP server: ${selector}`);
      process.exitCode = 1;
      return;
    }
    const resolvedServerId = resolution.serverId;

    if (subcommand === "show") {
      await runtime.refreshMcpServer(resolvedServerId);
      const report = await buildMcpDetailReport(runtime, resolvedServerId);
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    if (subcommand === "refresh") {
      await runtime.refreshMcpServer(resolvedServerId);
      const report = await buildMcpDetailReport(runtime, resolvedServerId);
      const data = {
        action: "refresh",
        ...report.data
      };
      if (jsonOutput) {
        console.log(JSON.stringify(data, null, 2));
      } else {
        console.log(`MCP server refreshed: ${resolvedServerId}`);
        console.log("");
        console.log(report.detail);
      }
      return;
    }

    if (subcommand === "resources") {
      await runtime.refreshMcpServer(resolvedServerId);
      const report = buildMcpResourcesReport(runtime, resolvedServerId);
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    if (subcommand === "read") {
      const uri = positionals[2];
      if (!uri) {
        console.error("Usage: swarm mcp read <server_id> <uri> [--session <session_id>] [--workspace <path>] [--json]");
        process.exitCode = 1;
        return;
      }
      await runtime.refreshMcpServer(resolvedServerId);
      const report = await buildMcpResourceReadReport(runtime, resolvedServerId, uri, normalizeOptionalValue(options.session));
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    if (subcommand === "prompts") {
      await runtime.refreshMcpServer(resolvedServerId);
      const report = buildMcpPromptsReport(runtime, resolvedServerId);
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    if (subcommand === "prompt") {
      const name = positionals[2];
      if (!name) {
        console.error("Usage: swarm mcp prompt <server_id> <name> [key=value...] [--session <session_id>] [--workspace <path>] [--json]");
        process.exitCode = 1;
        return;
      }
      const args = parseKeyValueArgs(positionals.slice(3));
      await runtime.refreshMcpServer(resolvedServerId);
      const report = await buildMcpPromptResultReport(runtime, resolvedServerId, name, args, normalizeOptionalValue(options.session));
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    console.error(`Unknown mcp command: ${subcommand}`);
    process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    runtime.dispose();
  }
}
