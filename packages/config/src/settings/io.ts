import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { SwarmConfig, SwarmPaths, SwarmSettings } from "./types.js";
import { defaultProviderRegistry } from "./providers-catalog.js";
import { deepMerge, expandSettings, normalizeSwarmSettings } from "./normalize.js";
import { isRetryableAtomicWriteError, readTextIfExists, STALE_ATOMIC_TEMP_FILE_AGE_MS } from "../settings.js";

export function getSwarmPaths(): SwarmPaths {
  const home = resolve(process.env.SWARM_HOME ?? join(homedir(), ".swarm"));
  return {
    home,
    settingsPath: join(home, "settings.json"),
    configPath: join(home, "config.json"),
    stateDir: join(home, "state"),
    sessionsDir: join(home, "sessions"),
    artifactsDir: join(home, "artifacts"),
    logsDir: join(home, "logs"),
    cacheDir: join(home, "cache"),
    agentsDir: join(home, "agents"),
    commandsDir: join(home, "commands"),
    skillsDir: join(home, "skills"),
    pluginsDir: join(home, "plugins"),
    projectsDir: join(home, "projects")
  };
}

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

export function ensureSwarmHome(): { paths: SwarmPaths; settings: SwarmSettings; created: string[] } {
  const paths = getSwarmPaths();
  const created: string[] = [];
  for (const dir of [
    paths.home,
    paths.stateDir,
    paths.sessionsDir,
    paths.artifactsDir,
    paths.logsDir,
    paths.cacheDir,
    paths.agentsDir,
    paths.commandsDir,
    paths.skillsDir,
    paths.pluginsDir,
    paths.projectsDir
  ]) {
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
      created.push(dir);
    }
  }

  if (!existsSync(paths.settingsPath)) {
    writeJson(paths.settingsPath, defaultSwarmSettings(paths));
    created.push(paths.settingsPath);
  }

  if (!existsSync(paths.configPath)) {
    writeJson(paths.configPath, defaultSwarmConfig());
    created.push(paths.configPath);
  }

  const readmePath = join(paths.home, "README.md");
  if (!existsSync(readmePath)) {
    writeFileSync(
      readmePath,
      [
        "# Swarm home",
        "",
        "This directory stores user-level Swarm CLI configuration and runtime state.",
        "",
        "- `settings.json`: global settings, model defaults, permissions, tool behavior",
        "- `config.json`: local metadata and plaintext API keys",
        "- `state/`: SQLite state databases",
        "- `sessions/`: future transcript/session files",
        "- `agents/`, `commands/`, `skills/`, `plugins/`: extension points",
        "",
        "Project-specific artifacts are written under the workspace `.swarm/` directory by default."
      ].join("\n"),
      "utf8"
    );
    created.push(readmePath);
  }

  cleanupStaleAtomicWriteTemps(paths.settingsPath);
  cleanupStaleAtomicWriteTemps(paths.configPath);

  return { paths, settings: loadSwarmSettings(), created };
}

export function defaultSwarmConfig(): SwarmConfig {
  return {
    version: 1,
    created_at: new Date().toISOString(),
    primaryProvider: "",
    primaryApiKey: "",
    providerApiKeys: Object.fromEntries(Object.keys(defaultProviderRegistry()).map((provider) => [provider, ""])),
    modelProviderApiKeys: {
      openai: ""
    },
    note: "Local Swarm metadata. API keys are stored in plaintext by design for this local CLI."
  };
}

export function loadSwarmConfig(): SwarmConfig {
  const paths = getSwarmPaths();
  const raw = readJsonIfExists(paths.configPath);
  const config = deepMerge(defaultSwarmConfig(), raw) as SwarmConfig;
  config.providerApiKeys = {
    ...Object.fromEntries(Object.keys(defaultProviderRegistry()).map((provider) => [provider, ""])),
    ...config.providerApiKeys,
    openai: config.providerApiKeys.openai || config.modelProviderApiKeys.openai
  };
  if (config.note.includes("Keep secrets in environment variables")) {
    config.note = defaultSwarmConfig().note;
  }
  return config;
}

export function saveSwarmConfig(config: SwarmConfig): void {
  writeJson(getSwarmPaths().configPath, config);
}

export function saveSwarmSettings(settings: SwarmSettings): void {
  const paths = getSwarmPaths();
  writeJson(paths.settingsPath, normalizeSwarmSettings(expandSettings(settings)));
}

export function loadSwarmSettings(workspace = process.cwd()): SwarmSettings {
  const paths = getSwarmPaths();
  const defaults = defaultSwarmSettings(paths);
  const userSettings = readJsonIfExists(paths.settingsPath);
  const projectSettings = readJsonIfExists(resolve(workspace, ".swarm", "settings.json"));
  const localSettings = readJsonIfExists(resolve(workspace, ".swarm", "settings.local.json"));
  const merged = deepMerge(defaults, userSettings, projectSettings, localSettings) as SwarmSettings;
  return normalizeSwarmSettings(expandSettings(merged));
}

export function readJsonIfExists(path: string): unknown {
  if (!existsSync(path)) {
    return {};
  }
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const nextText = `${JSON.stringify(value, null, 2)}\n`;
  if (readTextIfExists(path) === nextText) {
    cleanupStaleAtomicWriteTemps(path);
    return;
  }
  const tempPath = `${path}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(tempPath, nextText, "utf8");
  try {
    replaceFileWithRetry(tempPath, path, nextText);
    cleanupStaleAtomicWriteTemps(path);
  } catch (error) {
    try {
      unlinkSync(tempPath);
    } catch {
      // Best effort cleanup for failed atomic writes.
    }
    throw error;
  }
}

function replaceFileWithRetry(tempPath: string, path: string, nextText: string): void {
  let lastError: unknown;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      renameSync(tempPath, path);
      return;
    } catch (error) {
      lastError = error;
      if (readTextIfExists(path) === nextText) {
        try {
          unlinkSync(tempPath);
        } catch {
          // Best effort cleanup for a losing concurrent writer.
        }
        return;
      }
      if (!isRetryableAtomicWriteError(error) || attempt === 5) {
        break;
      }
      sleepSync(15 * (attempt + 1));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function cleanupStaleAtomicWriteTemps(path: string): void {
  const parentDir = dirname(path);
  if (!existsSync(parentDir)) {
    return;
  }
  const prefix = `${basename(path)}.`;
  const now = Date.now();
  for (const entry of readdirSync(parentDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.startsWith(prefix) || !entry.name.endsWith(".tmp")) {
      continue;
    }
    const fullPath = resolve(parentDir, entry.name);
    try {
      const ageMs = now - statSync(fullPath).mtimeMs;
      if (ageMs < STALE_ATOMIC_TEMP_FILE_AGE_MS) {
        continue;
      }
      unlinkSync(fullPath);
    } catch {
      // Best effort cleanup for stale temp files that might still be busy.
    }
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
