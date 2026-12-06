#!/usr/bin/env node
import { loadSwarmVersion } from "@swarm/runtime";
import "@swarm/symphony";
import "@swarm/superagent/directory";
import { registerTuiEvalsLoader } from "@swarm/tui";
import { launchChat, runHeadless } from "./cli/run-command.js";
import { printHelp } from "./cli/help.js";
import { runLiveControlCommand, runLiveStatusCommand, runRunsCommand, runSessionsCommand, runWatchCommand } from "./cli/sessions-command.js";
import { defaultSessionSelectorArgs, parseOptions } from "./cli/args.js";
import { runApprovalsCommand, runCheckpointsCommand } from "./cli/approvals-checkpoints-command.js";
import { runHandoffsCommand, runWorkersCommand } from "./cli/workers-handoffs-command.js";
import { runBenchCommand, runDoctorCommand, runLogsCommand } from "./cli/diagnostics-command.js";
import { runCapabilitiesCommand, runMcpCommand, runPluginsCommand, runSkillsCommand } from "./cli/capabilities-extensions-command.js";
import { runSymphonyCommand } from "./cli/symphony-command.js";

registerTuiEvalsLoader(() => import("./evals/local-evals.js"));

process.removeAllListeners("warning");

const [, , rawCommand, ...rawArgs] = process.argv;

let command: string | undefined = rawCommand;

export let args = rawArgs;

// If a flag was passed where a command is expected, treat it as an arg
const KNOWN_FLAGS = new Set(["--debug", "--verbose", "-v", "--debug-trace", "--yolo", "--mode", "--workspace"]);

if (command && KNOWN_FLAGS.has(command)) {
  args = [command, ...args];
  command = undefined;
}

// Parse --debug / --verbose early so env is set before any imports
if (args.includes("--debug") || args.includes("--verbose") || args.includes("-v")) {
  process.env.SWARM_DEBUG = "true";
}

if (args.includes("--debug-trace")) {
  process.env.SWARM_DEBUG = "true";
  process.env.SWARM_DEBUG_LEVEL = "trace";
}

if (args.includes("--yolo") || command === "yolo") {
  process.env.SWARM_PERMISSION_MODE = "yolo";
  if (command === "yolo") {
    command = undefined;
  }
}

if (!command) {
  await launchChat();
} else if (command === "help" || command === "--help" || command === "-h") {
  printHelp(args);
} else if (command === "version" || command === "--version" || command === "-V") {
  console.log(loadSwarmVersion());
} else if (command === "chat") {
  await launchChat();
} else if (command === "run") {
  await runHeadless(args);
} else if (command === "work") {
  await runHeadless(["--mode", "coding_loop", ...args]);
} else if (command === "watch") {
  await runWatchCommand(args);
} else if (command === "live") {
  await runLiveStatusCommand(args);
} else if (command === "reply" || command === "interrupt") {
  await runLiveControlCommand(command, args);
} else if (command === "attach") {
  await runSessionsCommand(["attach", ...defaultSessionSelectorArgs(args)]);
} else if (command === "resume" || command === "continue") {
  await runSessionsCommand([command, ...args]);
} else if (command === "runs") {
  await runRunsCommand(args);
} else if (command === "checkpoints") {
  await runCheckpointsCommand(args);
} else if (command === "sessions" || command === "ps") {
  await runSessionsCommand(args);
} else if (command === "workers") {
  await runWorkersCommand(args);
} else if (command === "handoffs") {
  await runHandoffsCommand(args);
} else if (command === "doctor") {
  await runDoctorCommand(args);
} else if (command === "logs") {
  await runLogsCommand(args);
} else if (command === "capabilities") {
  await runCapabilitiesCommand(args);
} else if (command === "approvals") {
  await runApprovalsCommand(args);
} else if (command === "plugins") {
  await runPluginsCommand(args);
} else if (command === "skills") {
  await runSkillsCommand(args);
} else if (command === "mcp") {
  await runMcpCommand(args);
} else if (command === "lsp") {
  const { runLspCommand } = await import("@swarm/tooling/lsp");
  await runLspCommand(args);
} else if (command === "superagent") {
  const { runSuperagentCommand } = await import("@swarm/superagent");
  await runSuperagentCommand(args);
} else if (command === "mesh") {
  const { runMeshCommand } = await import("@swarm/superagent/mesh");
  await runMeshCommand(args);
} else if (command === "node") {
  const { runNodeCommand } = await import("@swarm/superagent/mesh");
  await runNodeCommand(args);
} else if (command === "harness") { await (await import("@swarm/superagent")).runHarnessCommand(args);
} else if (command === "directory") {
  const { runDirectoryCommand } = await import("@swarm/superagent/directory");
  await runDirectoryCommand(args);
} else if (command === "update") {
  const { runUpdateCommand } = await import("./update.js");
  await runUpdateCommand(args);
} else if (command === "usage") {
  const [{ runUsageCommand }, { collectMeshPeerUsage }] = await Promise.all([
    import("@swarm/usage"),
    import("@swarm/mesh")
  ]);
  await runUsageCommand(args, { collectPeers: collectMeshPeerUsage });
} else if (command === "tui-artifact") {
  const { runCcGradeVisualArtifactCli } = await import("@swarm/tui");
  runCcGradeVisualArtifactCli(args);
} else if (command === "tui-smoke") {
  const { runTuiSmokeHarnessCli } = await import("@swarm/tui");
  await runTuiSmokeHarnessCli(args);
} else if (command === "smoke") {
  const options = parseOptions(args);
  const { runInstallSmoke, formatInstallSmokeResult } = await import("./smoke.js");
  const result = await runInstallSmoke({ swarmHome: options["swarm-home"] || options.out });
  if (options.json === "true") {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(formatInstallSmokeResult(result));
  }
  if (result.status !== "pass") {
    process.exitCode = 1;
  }
} else if (command === "onboard") {
  await launchChat({ forceOnboarding: true });
} else if (command === "init") {
  const { ensureSwarmHome } = await import("@swarm/config");
  const { paths, created } = ensureSwarmHome();
  console.log(`Swarm home: ${paths.home}`);
  if (created.length === 0) {
    console.log("Already initialized.");
  } else {
    console.log("Created:");
    for (const path of created) {
    console.log(`  ${path}`);
    }
  }
} else if (command === "serve") {
  const options = parseOptions(args);
  const { SwarmGatewayServer } = await import("@swarm/gateway");
  const port = options.port ? Number(options.port) : undefined;
  const server = new SwarmGatewayServer({
    host: options.host,
    port: Number.isFinite(port) ? port : undefined,
    workspace: options.workspace
  });
  const started = await server.start();
  console.log(`Swarm Gateway listening on ${started.url}`);
  console.log(`Swarm Dashboard available at ${started.url}/dashboard`);
  console.log("Press Ctrl+C to stop.");
  const shutdown = async () => {
    await server.stop();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
  await new Promise<void>(() => undefined);
} else if (command === "symphony") {
  await runSymphonyCommand(args);
} else if (command === "config") {
  const subcommand = args[0];
  const { ensureSwarmHome } = await import("@swarm/config");
  const { paths } = ensureSwarmHome();
  if (!subcommand || subcommand === "path") {
    const target = args[1] ?? "settings";
    console.log(target === "config" ? paths.configPath : paths.settingsPath);
  } else if (subcommand === "home") {
    console.log(paths.home);
  } else {
    console.error(`Unknown config command: ${subcommand}`);
    process.exitCode = 1;
  }
} else if (command === "auth") {
  const subcommand = args[0];
  const { ensureSwarmHome, loadSwarmConfig, loadSwarmSettings, setPrimaryApiKey, setProviderApiKey } = await import(
    "@swarm/config"
  );
  const { paths } = ensureSwarmHome();
  if (subcommand === "set-key") {
    const maybeProvider = args[1];
    const maybeKey = args[2];
    const settings = loadSwarmSettings();
    const config = loadSwarmConfig();
    const provider = maybeKey ? maybeProvider : config.primaryProvider;
    const key = maybeKey ?? maybeProvider;
    if (!key) {
      console.error("Usage: swarm auth set-key [provider] <api-key>");
      process.exitCode = 1;
    } else if (!provider) {
      console.error("Provider is required because no primary provider is selected.");
      console.error("Usage: swarm auth set-key <provider> <api-key>");
      process.exitCode = 1;
    } else if (!settings.providers[provider]) {
      console.error(`Unknown provider: ${provider}`);
      process.exitCode = 1;
    } else {
      if (maybeKey) {
        setProviderApiKey(provider, key);
      } else {
        setPrimaryApiKey(key);
      }
      console.log(`Saved plaintext API key for ${provider} to ${paths.configPath}`);
    }
  } else if (!subcommand || subcommand === "status" || subcommand === "list") {
    const config = loadSwarmConfig();
    const settings = loadSwarmSettings();
    console.log(`Config: ${paths.configPath}`);
    console.log(`Primary provider: ${config.primaryProvider || "none selected"}`);
    for (const provider of Object.values(settings.providers)) {
      const key = config.providerApiKeys[provider.id] || process.env[provider.apiKeyEnv] || "";
      const source = config.providerApiKeys[provider.id] ? "plaintext" : process.env[provider.apiKeyEnv] ? "env" : "none";
      console.log(`${provider.id.padEnd(12)} ${key ? `configured (${source}, ${key.length} chars)` : "not configured"}`);
    }
  } else {
    console.error(`Unknown auth command: ${subcommand}`);
    process.exitCode = 1;
  }
} else if (command === "providers") {
  const { addCustomProvider, ensureSwarmHome, getProviderModels, loadSwarmSettings } = await import("@swarm/config");
  ensureSwarmHome();
  const settings = loadSwarmSettings();
  const subcommand = args[0] ?? "list";
  if (subcommand === "list") {
    for (const provider of Object.values(settings.providers)) {
      const disabled = settings.disabledProviders.includes(provider.id) ? " disabled" : "";
      const models = Object.keys(provider.models).slice(0, 3).join(", ");
      console.log(`${provider.id.padEnd(12)} ${provider.protocol.padEnd(23)} ${provider.name}${disabled}`);
      if (models) {
        console.log(`             models: ${models}${Object.keys(provider.models).length > 3 ? ", ..." : ""}`);
      }
    }
  } else if (subcommand === "add" || subcommand === "add-openai" || subcommand === "add-claude") {
    const id = args[1];
    const options = parseOptions(args.slice(2));
    const isClaudeCompatible = subcommand === "add-claude";
    if (!id || !options.name || !options["base-url"]) {
      console.error(
        `Usage: swarm providers ${subcommand} <id> --name <name> --base-url <url> [--model <model>] [--api-key <key>]`
      );
      process.exitCode = 1;
    } else {
      addCustomProvider({
        id,
        name: options.name,
        baseURL: options["base-url"],
        model: options.model,
        apiKey: options["api-key"],
        protocol: isClaudeCompatible ? "anthropic-messages" : "openai-chat-completions",
        auth: isClaudeCompatible ? "x-api-key" : options["api-key"] ? "bearer" : "none",
        apiKeyRequired: isClaudeCompatible ? true : undefined
      });
      console.log(`Added custom ${isClaudeCompatible ? "Claude-compatible" : "OpenAI-compatible"} provider: ${id}`);
    }
  } else if (subcommand === "refresh") {
    const { refreshProviderModels } = await import("@swarm/providers");
    const providerIds = args[1] ? [args[1]] : Object.keys(settings.providers);
    for (const providerId of providerIds) {
      const result = await refreshProviderModels(providerId);
      if (result.error) {
        console.log(`${providerId}: ${result.error}`);
      } else {
        console.log(`${providerId}: discovered ${result.models.length} models`);
      }
    }
  } else if (subcommand === "models") {
    const providerId = args[1] ?? settings.models.defaultProvider;
    if (!providerId) {
      console.error("Provider is required because no default provider is selected.");
      process.exitCode = 1;
    } else {
      const provider = settings.providers[providerId];
      if (!provider) {
        console.error(`Unknown provider: ${providerId}`);
        process.exitCode = 1;
      } else {
        const models = getProviderModels(provider);
        if (provider.lastModelDiscoveryError) {
          console.log(`Last discovery error: ${provider.lastModelDiscoveryError}`);
        }
        for (const model of models) {
          console.log(model);
        }
      }
    }
  } else {
    const provider = settings.providers[subcommand];
    if (!provider) {
      console.error(`Unknown provider: ${subcommand}`);
      process.exitCode = 1;
    } else {
      console.log(JSON.stringify(provider, null, 2));
    }
  }
} else if (command === "models") {
  const subcommand = args[0];
  const { ensureSwarmHome, loadSwarmSettings, setModelSelection } = await import("@swarm/config");
  ensureSwarmHome();
  if (subcommand === "set") {
    const options = parseOptions(args.slice(1));
    try {
      setModelSelection({
        defaultProvider: options["default-provider"],
        planner: options.planner,
        worker: options.worker,
        aggregator: options.aggregator
      });
      console.log("Updated model selection.");
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  } else if (!subcommand || subcommand === "show") {
    const settings = loadSwarmSettings();
    console.log(JSON.stringify(settings.models, null, 2));
  } else {
    console.error(`Unknown models command: ${subcommand}`);
    process.exitCode = 1;
  }
} else if (command === "bench") {
  await runBenchCommand(args);
} else {
  console.error(`Unknown command: ${command}`);
  printHelp(args);
  process.exitCode = 1;
}
