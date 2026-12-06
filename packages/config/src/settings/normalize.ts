import { join } from "node:path";
import { defaultModelListProtocol, deriveModelListURL, expandEnv, expandPath, getSwarmPaths, isObject, normalizeMcpToolRiskOverrides, normalizeModelRef, nullablePositiveInteger, positiveInteger, positiveIntegerOrUndefined } from "./helpers.js";
import { type BudgetCap, type McpServerSettings, MODEL_MAX_OUTPUT_TOKENS_UPPER_LIMIT, type ModelPrice, type ProviderDefinition, type SwarmSettings, type UsageSettings } from "./types.js";
import { defaultProviderRegistry } from "./providers-catalog.js";

export function defaultSwarmSettings(paths = getSwarmPaths()): SwarmSettings {
  return {
    version: 1,
    models: {
      defaultProvider: "",
      planner: "",
      worker: "",
      aggregator: "",
      apiKeyEnv: "",
      maxOutputTokens: null
    },
    providers: defaultProviderRegistry(),
    enabledProviders: [],
    disabledProviders: [],
    runtime: {
      maxAgents: 8,
      maxParallelTasks: 3,
      taskTimeoutMs: 120_000,
      databasePath: join(paths.stateDir, "swarm.db"),
      projectArtifactDir: ".swarm/artifacts"
    },
    tools: {
      webSearch: true,
      directWrite: true
    },
    permissions: {
      defaultMode: "ask",
      allow: ["Read(**)", "LS(**)", "Grep(**)", "Glob(**)", "Stat(**)", "WebSearch(*)"],
      ask: [
        "Write(**)",
        "Edit(**)",
        "Bash(*)",
        "WebFetch(*)",
        "CodeTest(*)",
        "CodeLint(*)",
        "CodeBuild(*)",
        "GitBranch(*)",
        "GitShow(*)",
        "PackageInstall(*)",
        "Exec(*)",
        "Agent(*)"
      ],
      deny: [
        "Read(.env)",
        "Read(.env.*)",
        "Read(secrets/**)",
        "Read(config/credentials.json)",
        "Read(**/.swarm/config.json)"
      ],
      additionalDirectories: []
    },
    ui: {
      theme: "default"
    },
    telemetry: {
      enabled: false
    },
    extensions: {
      capabilities: {
        disabled: [],
        hiddenFromModel: []
      },
      skills: {
        enabled: true,
        loadProjectSkills: "trustedWorkspaces",
        roots: [],
        maxSkills: 100
      },
      commands: {
        enabled: true,
        loadProjectCommands: "trustedWorkspaces",
        roots: [],
        maxCommands: 100
      },
      mcp: {
        enabled: false,
        exposeGatewayServer: false,
        servers: {}
      },
      plugins: {
        enabled: true,
        loadProjectPlugins: "trustedWorkspaces",
        roots: [],
        disabled: [],
        maxPlugins: 100
      }
    },
    usage: {
      prices: {},
      budgets: { providers: {}, harnesses: {} }
    }
  };
}

export function deepMerge(...values: unknown[]): unknown {
  const result: Record<string, unknown> = {};
  for (const value of values) {
    if (!isObject(value)) {
      continue;
    }
    for (const [key, next] of Object.entries(value)) {
      const previous = result[key];
      result[key] = isObject(previous) && isObject(next) ? deepMerge(previous, next) : next;
    }
  }
  return result;
}

export function expandSettings(settings: SwarmSettings): SwarmSettings {
  const extensionSettings = settings.extensions ?? defaultSwarmSettings().extensions;
  const skillRoots = Array.isArray(extensionSettings.skills?.roots) ? extensionSettings.skills.roots : [];
  const commandRoots = Array.isArray(extensionSettings.commands?.roots) ? extensionSettings.commands.roots : [];
  const pluginRoots = Array.isArray(extensionSettings.plugins?.roots) ? extensionSettings.plugins.roots : [];
  const mcpServers = isObject(extensionSettings.mcp?.servers) ? extensionSettings.mcp.servers : {};
  return {
    ...settings,
    runtime: {
      ...settings.runtime,
      databasePath: expandPath(settings.runtime.databasePath),
      shellAutoBackgroundMs: positiveIntegerOrUndefined(settings.runtime.shellAutoBackgroundMs)
    },
    models: {
      ...settings.models,
      openaiBaseUrl: settings.models.openaiBaseUrl ? expandEnv(settings.models.openaiBaseUrl) : undefined
    },
    extensions: {
      ...extensionSettings,
      skills: {
        ...extensionSettings.skills,
        roots: skillRoots.map((root) => expandPath(String(root)))
      },
      commands: {
        ...extensionSettings.commands,
        roots: commandRoots.map((root) => expandPath(String(root)))
      },
      plugins: {
        ...extensionSettings.plugins,
        roots: pluginRoots.map((root) => expandPath(String(root)))
      },
      mcp: {
        ...extensionSettings.mcp,
        servers: Object.fromEntries(
          Object.entries(mcpServers).filter(([, server]) => isObject(server)).map(([id, server]) => [
            id,
            {
              ...server,
              cwd: typeof server.cwd === "string" && server.cwd.trim() ? expandPath(server.cwd) : undefined
            }
          ])
        )
      }
    }
  };
}

export function normalizeSwarmSettings(settings: SwarmSettings): SwarmSettings {
  const legacyProvider = settings.models.provider?.trim() ?? "";
  const defaultProvider = settings.models.defaultProvider?.trim() || legacyProvider;
  const permissions = normalizePermissions(settings.permissions);
  return {
    ...settings,
    models: {
      ...settings.models,
      defaultProvider,
      planner: normalizeModelRef(settings.models.planner, defaultProvider),
      worker: normalizeModelRef(settings.models.worker, defaultProvider),
      aggregator: normalizeModelRef(settings.models.aggregator, defaultProvider),
      maxOutputTokens: nullablePositiveInteger(
        settings.models.maxOutputTokens,
        MODEL_MAX_OUTPUT_TOKENS_UPPER_LIMIT
      )
    },
    permissions,
    providers: normalizeProviderRegistry(settings.providers),
    enabledProviders: Array.isArray(settings.enabledProviders) ? settings.enabledProviders : [],
    disabledProviders: Array.isArray(settings.disabledProviders) ? settings.disabledProviders : [],
    extensions: normalizeExtensionSettings(settings.extensions),
    usage: normalizeUsageSettings(settings.usage)
  };
}

/** Prices and caps as settings give them; an entry whose numbers are missing or negative is left out rather than guessed. */
function normalizeUsageSettings(usage: unknown): UsageSettings {
  const raw = isObject(usage) ? usage : {};
  const budgets = isObject(raw.budgets) ? raw.budgets : {};
  const amount = (value: unknown): number | undefined => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
  const rates = (value: Record<string, unknown>) => {
    const input = amount(value.input);
    const output = amount(value.output);
    if (input === undefined || output === undefined) return undefined;
    const cachedInput = amount(value.cachedInput);
    const cacheWrite = amount(value.cacheWrite);
    return { input, output, ...(cachedInput === undefined ? {} : { cachedInput }), ...(cacheWrite === undefined ? {} : { cacheWrite }) };
  };
  const prices: Record<string, ModelPrice> = {};
  for (const [key, value] of Object.entries(isObject(raw.prices) ? raw.prices : {})) {
    const base = isObject(value) ? rates(value) : undefined;
    if (!key.includes("/") || !base || !isObject(value)) continue;
    const long = isObject(value.long) ? rates(value.long) : undefined;
    const above = isObject(value.long) ? amount(value.long.above) : undefined;
    const peak = isObject(value.peak) ? value.peak : undefined;
    const hoursUtc = Array.isArray(peak?.hoursUtc)
      ? peak.hoursUtc.filter((range): range is [number, number] => Array.isArray(range) && range.length === 2
        && range.every((hour) => typeof hour === "number" && hour >= 0 && hour <= 24) && range[0] < range[1])
      : [];
    const factor = amount(peak?.factor);
    prices[key] = {
      ...base,
      currency: typeof value.currency === "string" && value.currency.trim() ? value.currency.trim().toUpperCase() : "USD",
      ...(long && above !== undefined ? { long: { above, ...long } } : {}),
      ...(hoursUtc.length && factor ? { peak: { hoursUtc, factor } } : {})
    };
  }
  const caps = (value: unknown): Record<string, BudgetCap> => Object.fromEntries(Object.entries(isObject(value) ? value : {}).flatMap(([id, cap]) => {
    if (!id.trim() || !isObject(cap)) return [];
    const limits = Object.fromEntries((["daily", "monthly", "dailyTokens", "monthlyTokens"] as const)
      .flatMap((field) => amount(cap[field]) === undefined ? [] : [[field, amount(cap[field])]]));
    if (!Object.keys(limits).length) return [];
    const currency = typeof cap.currency === "string" && cap.currency.trim() ? cap.currency.trim().toUpperCase() : "USD";
    return [[id, { ...limits, ...(limits.daily !== undefined || limits.monthly !== undefined ? { currency } : {}) }]];
  }));
  return { prices, budgets: { providers: caps(budgets.providers), harnesses: caps(budgets.harnesses) } };
}

function normalizeExtensionSettings(extensions: SwarmSettings["extensions"]): SwarmSettings["extensions"] {
  const loadProjectSkills = extensions.skills?.loadProjectSkills;
  const loadProjectCommands = extensions.commands?.loadProjectCommands;
  const loadProjectPlugins = extensions.plugins?.loadProjectPlugins;
  return {
    capabilities: {
      disabled: Array.isArray(extensions.capabilities?.disabled) ? extensions.capabilities.disabled : [],
      hiddenFromModel: Array.isArray(extensions.capabilities?.hiddenFromModel) ? extensions.capabilities.hiddenFromModel : []
    },
    skills: {
      enabled: extensions.skills?.enabled !== false,
      loadProjectSkills: loadProjectSkills === "never" || loadProjectSkills === "always" ? loadProjectSkills : "trustedWorkspaces",
      roots: Array.isArray(extensions.skills?.roots) ? extensions.skills.roots.filter((root): root is string => typeof root === "string" && root.trim().length > 0) : [],
      maxSkills: positiveInteger(extensions.skills?.maxSkills, 100)
    },
    commands: {
      enabled: extensions.commands?.enabled !== false,
      loadProjectCommands: loadProjectCommands === "never" || loadProjectCommands === "always" ? loadProjectCommands : "trustedWorkspaces",
      roots: Array.isArray(extensions.commands?.roots) ? extensions.commands.roots.filter((root): root is string => typeof root === "string" && root.trim().length > 0) : [],
      maxCommands: positiveInteger(extensions.commands?.maxCommands, 100)
    },
    mcp: {
      enabled: extensions.mcp?.enabled === true,
      exposeGatewayServer: extensions.mcp?.exposeGatewayServer === true,
      servers: normalizeMcpServers(extensions.mcp?.servers ?? {})
    },
    plugins: {
      enabled: extensions.plugins?.enabled !== false,
      loadProjectPlugins: loadProjectPlugins === "never" || loadProjectPlugins === "always" ? loadProjectPlugins : "trustedWorkspaces",
      roots: Array.isArray(extensions.plugins?.roots) ? extensions.plugins.roots.filter((root): root is string => typeof root === "string" && root.trim().length > 0) : [],
      disabled: Array.isArray(extensions.plugins?.disabled) ? extensions.plugins.disabled.map(String).filter(Boolean) : [],
      maxPlugins: positiveInteger(extensions.plugins?.maxPlugins, 100)
    }
  };
}

function normalizeMcpServers(servers: Record<string, McpServerSettings>): Record<string, McpServerSettings> {
  return Object.fromEntries(
    Object.entries(servers)
      .filter(([id, server]) => id.trim() && isObject(server))
      .map(([id, server]) => [
        id,
        {
          ...server,
          disabled: server.disabled === true,
          transport: server.transport === "http" ? "http" : "stdio",
          args: Array.isArray(server.args) ? server.args.map(String) : [],
          env: isObject(server.env) ? Object.fromEntries(Object.entries(server.env).map(([key, value]) => [key, String(value)])) : undefined,
          headers: isObject(server.headers) ? Object.fromEntries(Object.entries(server.headers).map(([key, value]) => [key, String(value)])) : undefined,
          toolRiskOverrides: normalizeMcpToolRiskOverrides(server.toolRiskOverrides),
          trust: server.trust === "project" || server.trust === "workspace" ? server.trust : "user",
          exposeTools: server.exposeTools !== false,
          alwaysLoad: server.alwaysLoad === true,
          exposeResources: server.exposeResources === true,
          exposePrompts: server.exposePrompts === true,
          timeoutMs: positiveInteger(server.timeoutMs, 30_000)
        }
      ])
  );
}

function normalizePermissions(permissions: SwarmSettings["permissions"]): SwarmSettings["permissions"] {
  const envMode = process.env.SWARM_PERMISSION_MODE;
  const defaultMode =
    envMode === "yolo" || permissions.defaultMode === "yolo"
      ? "yolo"
      : envMode === "full-auto" || permissions.defaultMode === "full-auto" || permissions.defaultMode === "auto"
      ? "full-auto"
      : envMode === "auto-edit" || permissions.defaultMode === "auto-edit"
        ? "auto-edit"
        : "ask";
  return {
    defaultMode,
    allow: Array.isArray(permissions.allow) ? permissions.allow : [],
    ask: Array.isArray(permissions.ask) ? permissions.ask : ["Write(**)", "Edit(**)", "Bash(*)"],
    deny: Array.isArray(permissions.deny) ? permissions.deny : [],
    additionalDirectories: Array.isArray(permissions.additionalDirectories) ? permissions.additionalDirectories : []
  };
}

function normalizeProviderRegistry(providers: Record<string, ProviderDefinition>): Record<string, ProviderDefinition> {
  const defaults = defaultProviderRegistry();
  const merged = deepMerge(defaults, providers) as Record<string, ProviderDefinition>;
  return Object.fromEntries(
    Object.entries(merged).map(([id, provider]) => [
      id,
      {
        ...provider,
        id,
        modelListProtocol: provider.modelListProtocol ?? defaultModelListProtocol(provider.protocol),
        modelListURL: provider.modelListURL ?? deriveModelListURL(provider.protocol, provider.baseURL),
        discoveredModels: provider.discoveredModels ?? {}
      }
    ])
  );
}
