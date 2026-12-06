import { spawnSync } from "node:child_process";
import type { EvalCaseResult } from "../helpers.js";

export function checkCapabilitiesCliBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";

const home = resolve(tmpdir(), "swarm-capabilities-cli-eval");
rmSync(home, { recursive: true, force: true });
mkdirSync(join(home, "state"), { recursive: true });
mkdirSync(join(home, "logs"), { recursive: true });
const workspace = join(home, "workspace");
mkdirSync(workspace, { recursive: true });
writeFileSync(join(workspace, "note.txt"), "hello from capability invoke\\n", "utf8");

writeFileSync(join(home, "settings.json"), JSON.stringify({
  version: 1,
  models: {
    defaultProvider: "openai",
    planner: "openai/gpt-5.5",
    worker: "openai/gpt-5.5",
    aggregator: "openai/gpt-5.5",
    apiKeyEnv: "",
    maxOutputTokens: null
  },
  providers: {
    openai: {
      id: "openai",
      name: "OpenAI",
      protocol: "openai-responses",
      baseURL: "https://api.openai.com/v1",
      modelListProtocol: "openai",
      modelListURL: "https://api.openai.com/v1/models",
      apiKeyEnv: "OPENAI_API_KEY",
      apiKeyRequired: true,
      auth: "bearer",
      models: {
        "gpt-5.5": { name: "GPT-5.5", default: true }
      }
    }
  },
  enabledProviders: [],
  disabledProviders: [],
  runtime: {
    maxAgents: 2,
    maxParallelTasks: 1,
    taskTimeoutMs: 1000,
    databasePath: join(home, "state", "swarm.db"),
    projectArtifactDir: ".swarm/artifacts"
  },
  tools: { webSearch: true, directWrite: true },
  permissions: { defaultMode: "ask", allow: [], ask: [], deny: [], additionalDirectories: [] },
  ui: { theme: "default" },
  telemetry: { enabled: false },
  extensions: {
    capabilities: { disabled: [], hiddenFromModel: [] },
    skills: { enabled: true, loadProjectSkills: "trustedWorkspaces", roots: [], maxSkills: 100 },
    commands: { enabled: true, loadProjectCommands: "trustedWorkspaces", roots: [], maxCommands: 100 },
    mcp: { enabled: false, exposeGatewayServer: false, servers: {} },
    plugins: { enabled: true, loadProjectPlugins: "trustedWorkspaces", roots: [], disabled: [], maxPlugins: 100 }
  }
}, null, 2), "utf8");

writeFileSync(join(home, "config.json"), JSON.stringify({
  version: 1,
  created_at: "2026-05-10T00:00:00.000Z",
  primaryProvider: "openai",
  primaryApiKey: "token",
  providerApiKeys: { openai: "token" },
  modelProviderApiKeys: { openai: "token" },
  note: "eval"
}, null, 2), "utf8");

function runCli(args) {
  return spawnSync(process.execPath, args, {
    cwd: process.cwd(),
    env: { ...process.env, SWARM_HOME: home },
    encoding: "utf8",
    timeout: 10000
  });
}

function parseJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function parseJsonLines(value) {
  return value.split(/\\r?\\n/).filter(Boolean).map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  }).filter(Boolean);
}

const listed = runCli(["./dist/index.js", "capabilities", "--workspace", workspace]);
const listedAll = runCli(["./dist/index.js", "capabilities", "--all", "local_tool", "--workspace", workspace]);
const shown = runCli(["./dist/index.js", "capabilities", "show", "local_tool.Read", "--workspace", workspace, "--json"]);
const hidden = runCli(["./dist/index.js", "capabilities", "hide", "local_tool.Read", "--workspace", workspace, "--json"]);
const unhidden = runCli(["./dist/index.js", "capabilities", "unhide", "local_tool.Read", "--workspace", workspace, "--json"]);
const disabled = runCli(["./dist/index.js", "capabilities", "disable", "local_tool.Read", "--workspace", workspace, "--json"]);
const enabled = runCli(["./dist/index.js", "capabilities", "enable", "local_tool.Read", "--workspace", workspace, "--json"]);
const refreshed = runCli(["./dist/index.js", "capabilities", "refresh", "local-tools", "kind:local_tool", "--workspace", workspace, "--json"]);
const invoked = runCli(["./dist/index.js", "capabilities", "invoke", "local_tool.Read", "path=note.txt", "--workspace", workspace, "--json"]);

console.log(JSON.stringify({
  listed: { status: listed.status, stdout: listed.stdout, stderr: listed.stderr },
  listedAll: { status: listedAll.status, stdout: listedAll.stdout, stderr: listedAll.stderr },
  shown: { status: shown.status, json: parseJson(shown.stdout), stderr: shown.stderr },
  hidden: { status: hidden.status, json: parseJson(hidden.stdout), stderr: hidden.stderr },
  unhidden: { status: unhidden.status, json: parseJson(unhidden.stdout), stderr: unhidden.stderr },
  disabled: { status: disabled.status, json: parseJson(disabled.stdout), stderr: disabled.stderr },
  enabled: { status: enabled.status, json: parseJson(enabled.stdout), stderr: enabled.stderr },
  refreshed: { status: refreshed.status, json: parseJson(refreshed.stdout), stderr: refreshed.stderr },
  invoked: { status: invoked.status, json: parseJson(invoked.stdout), stderr: invoked.stderr }
}));
rmSync(home, { recursive: true, force: true });
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 20_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    listed?: { status?: number | null; stdout?: string; stderr?: string };
    listedAll?: { status?: number | null; stdout?: string; stderr?: string };
    shown?: { status?: number | null; json?: { capability?: { id?: string; providerId?: string } } | null; stderr?: string };
    hidden?: { status?: number | null; json?: { action?: string; capability?: { modelVisible?: boolean } } | null; stderr?: string };
    unhidden?: { status?: number | null; json?: { action?: string; capability?: { modelVisible?: boolean } } | null; stderr?: string };
    disabled?: { status?: number | null; json?: { action?: string; capability?: { trust?: string; status?: string } } | null; stderr?: string };
    enabled?: { status?: number | null; json?: { action?: string; capability?: { trust?: string; status?: string } } | null; stderr?: string };
    refreshed?: { status?: number | null; json?: { action?: string; provider_id?: string; capabilities?: Array<{ id?: string }> } | null; stderr?: string };
    invoked?: { status?: number | null; json?: { capability?: { id?: string }; result?: { status?: string; content?: string } } | null; stderr?: string };
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // fall through
  }
  const listedOut = parsed.listed?.stdout ?? "";
  const listedAllOut = parsed.listedAll?.stdout ?? "";
  const ok = result.status === 0
    && parsed.listed?.status === 0
    && parsed.listedAll?.status === 0
    && parsed.shown?.status === 0
    && parsed.hidden?.status === 0
    && parsed.unhidden?.status === 0
    && parsed.disabled?.status === 0
    && parsed.enabled?.status === 0
    && parsed.refreshed?.status === 0
    && parsed.invoked?.status === 0
    && listedOut.includes("Swarm Capabilities")
    && listedOut.includes("Capability summary")
    && listedOut.includes("local_tool")
    && listedAllOut.includes("local_tool.Read")
    && parsed.shown?.json?.capability?.id === "local_tool.Read"
    && parsed.shown?.json?.capability?.providerId === "local-tools"
    && parsed.hidden?.json?.action === "hide"
    && parsed.hidden?.json?.capability?.modelVisible === false
    && parsed.unhidden?.json?.action === "unhide"
    && parsed.unhidden?.json?.capability?.modelVisible === true
    && parsed.disabled?.json?.action === "disable"
    && parsed.disabled?.json?.capability?.trust === "disabled"
    && parsed.disabled?.json?.capability?.status === "disabled"
    && parsed.enabled?.json?.action === "enable"
    && parsed.enabled?.json?.capability?.trust === "builtin"
    && parsed.enabled?.json?.capability?.status === "available"
    && parsed.refreshed?.json?.action === "refresh"
    && parsed.refreshed?.json?.provider_id === "local-tools"
    && Boolean(parsed.refreshed?.json?.capabilities?.some((capability) => capability.id === "local_tool.Read"))
    && parsed.invoked?.json?.capability?.id === "local_tool.Read"
    && parsed.invoked?.json?.result?.status === "success"
    && Boolean(parsed.invoked?.json?.result?.content?.includes("hello from capability invoke"));
  return ok
    ? { name: "CLI capabilities lists, inspects, refreshes, toggles, and invokes capability surfaces", status: "pass", message: "swarm capabilities exposes the capability plane and broker without requiring the TUI or Gateway" }
    : {
        name: "CLI capabilities lists, inspects, refreshes, toggles, and invokes capability surfaces",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkPluginsCliBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";

const home = resolve(tmpdir(), "swarm-plugins-cli-eval");
rmSync(home, { recursive: true, force: true });
mkdirSync(join(home, "state"), { recursive: true });
mkdirSync(join(home, "logs"), { recursive: true });
const workspace = join(home, "workspace");
mkdirSync(join(workspace, ".swarm", "plugins", "workspace-demo", ".codex-plugin"), { recursive: true });
const explicitRoot = join(home, "extra-plugins");
mkdirSync(join(explicitRoot, "user-demo", ".codex-plugin"), { recursive: true });

writeFileSync(join(workspace, ".swarm", "plugins", "workspace-demo", ".codex-plugin", "plugin.json"), JSON.stringify({
  id: "workspace-demo",
  name: "Workspace Demo",
  version: "1.0.0",
  description: "Workspace plugin for CLI eval.",
  contributes: {
    slashCommands: [
      {
        name: "workspace-hello",
        description: "Say hello from the workspace plugin."
      }
    ]
  }
}, null, 2), "utf8");

writeFileSync(join(explicitRoot, "user-demo", ".codex-plugin", "plugin.json"), JSON.stringify({
  id: "user-demo",
  name: "User Demo",
  description: "Explicit root plugin for CLI eval.",
  contributes: {
    slashCommands: [
      {
        name: "user-hello",
        description: "Say hello from the explicit root."
      }
    ],
    skills: [
      {
        name: "missing-skill",
        path: "skills/missing.md",
        description: "This file is intentionally missing."
      }
    ]
  }
}, null, 2), "utf8");

writeFileSync(join(home, "settings.json"), JSON.stringify({
  version: 1,
  models: {
    defaultProvider: "openai",
    planner: "openai/gpt-5.5",
    worker: "openai/gpt-5.5",
    aggregator: "openai/gpt-5.5",
    apiKeyEnv: "",
    maxOutputTokens: null
  },
  providers: {
    openai: {
      id: "openai",
      name: "OpenAI",
      protocol: "openai-responses",
      baseURL: "https://api.openai.com/v1",
      modelListProtocol: "openai",
      modelListURL: "https://api.openai.com/v1/models",
      apiKeyEnv: "OPENAI_API_KEY",
      apiKeyRequired: true,
      auth: "bearer",
      models: {
        "gpt-5.5": { name: "GPT-5.5", default: true }
      }
    }
  },
  enabledProviders: [],
  disabledProviders: [],
  runtime: {
    maxAgents: 2,
    maxParallelTasks: 1,
    taskTimeoutMs: 1000,
    databasePath: join(home, "state", "swarm.db"),
    projectArtifactDir: ".swarm/artifacts"
  },
  tools: { webSearch: true, directWrite: true },
  permissions: { defaultMode: "ask", allow: [], ask: [], deny: [], additionalDirectories: [] },
  ui: { theme: "default" },
  telemetry: { enabled: false },
  extensions: {
    capabilities: { disabled: [], hiddenFromModel: [] },
    skills: { enabled: true, loadProjectSkills: "always", roots: [], maxSkills: 100 },
    commands: { enabled: true, loadProjectCommands: "always", roots: [], maxCommands: 100 },
    mcp: { enabled: false, exposeGatewayServer: false, servers: {} },
    plugins: { enabled: true, loadProjectPlugins: "always", roots: [], disabled: [], maxPlugins: 100 }
  }
}, null, 2), "utf8");

writeFileSync(join(home, "config.json"), JSON.stringify({
  version: 1,
  created_at: "2026-05-10T00:00:00.000Z",
  primaryProvider: "openai",
  primaryApiKey: "token",
  providerApiKeys: { openai: "token" },
  modelProviderApiKeys: { openai: "token" },
  note: "eval"
}, null, 2), "utf8");

function runCli(args) {
  return spawnSync(process.execPath, args, {
    cwd: process.cwd(),
    env: { ...process.env, SWARM_HOME: home },
    encoding: "utf8",
    timeout: 10000
  });
}

function parseJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

const listed = runCli(["./dist/index.js", "plugins", "--workspace", workspace]);
const shown = runCli(["./dist/index.js", "plugins", "show", "workspace-demo", "--workspace", workspace, "--json"]);
const installed = runCli(["./dist/index.js", "plugins", "install", explicitRoot, "--workspace", workspace, "--json"]);
const validated = runCli(["./dist/index.js", "plugins", "validate", "user-demo", "--workspace", workspace, "--json"]);
const disabled = runCli(["./dist/index.js", "plugins", "disable", "user-demo", "--workspace", workspace, "--json"]);
const enabled = runCli(["./dist/index.js", "plugins", "enable", "user-demo", "--workspace", workspace, "--json"]);
const removed = runCli(["./dist/index.js", "plugins", "remove-root", explicitRoot, "--workspace", workspace, "--json"]);

console.log(JSON.stringify({
  listed: { status: listed.status, stdout: listed.stdout, stderr: listed.stderr },
  shown: { status: shown.status, json: parseJson(shown.stdout), stderr: shown.stderr },
  installed: { status: installed.status, json: parseJson(installed.stdout), stderr: installed.stderr },
  validated: { status: validated.status, json: parseJson(validated.stdout), stderr: validated.stderr },
  disabled: { status: disabled.status, json: parseJson(disabled.stdout), stderr: disabled.stderr },
  enabled: { status: enabled.status, json: parseJson(enabled.stdout), stderr: enabled.stderr },
  removed: { status: removed.status, json: parseJson(removed.stdout), stderr: removed.stderr }
}));
rmSync(home, { recursive: true, force: true });
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 20_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    listed?: { status?: number | null; stdout?: string; stderr?: string };
    shown?: { status?: number | null; json?: { plugin?: { id?: string }; capabilities?: Array<{ id?: string }> } | null; stderr?: string };
    installed?: { status?: number | null; json?: { action?: string; settings?: { configured_roots?: string[] }; plugins?: Array<{ id?: string }> } | null; stderr?: string };
    validated?: { status?: number | null; json?: { ok?: boolean; warnings?: number; plugins?: Array<{ diagnostics?: Array<{ code?: string }> }> } | null; stderr?: string };
    disabled?: { status?: number | null; json?: { action?: string; plugin?: { trust?: string } } | null; stderr?: string };
    enabled?: { status?: number | null; json?: { action?: string; plugin?: { trust?: string } } | null; stderr?: string };
    removed?: { status?: number | null; json?: { action?: string; settings?: { configured_roots?: string[] }; plugins?: Array<{ id?: string }> } | null; stderr?: string };
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // fall through
  }
  const listedOut = parsed.listed?.stdout ?? "";
  const installedJson = parsed.installed?.json;
  const validatedJson = parsed.validated?.json;
  const removedJson = parsed.removed?.json;
  const validationCodes = validatedJson?.plugins?.flatMap((item) => item.diagnostics?.map((diagnostic) => diagnostic.code ?? "") ?? []) ?? [];
  const ok = result.status === 0
    && parsed.listed?.status === 0
    && parsed.shown?.status === 0
    && parsed.installed?.status === 0
    && parsed.validated?.status === 0
    && parsed.disabled?.status === 0
    && parsed.enabled?.status === 0
    && parsed.removed?.status === 0
    && listedOut.includes("Swarm Plugins")
    && listedOut.includes("workspace-demo")
    && parsed.shown?.json?.plugin?.id === "workspace-demo"
    && Boolean(parsed.shown?.json?.capabilities?.some((item) => item.id?.includes("workspace-demo")))
    && installedJson?.action === "install"
    && Boolean(installedJson.settings?.configured_roots?.length)
    && Boolean(installedJson.plugins?.some((plugin) => plugin.id === "user-demo"))
    && validatedJson?.ok === true
    && (validatedJson.warnings ?? 0) >= 1
    && validationCodes.includes("PLUGIN_SKILL_PATH_MISSING")
    && parsed.disabled?.json?.action === "disable"
    && parsed.disabled?.json?.plugin?.trust === "disabled"
    && parsed.enabled?.json?.action === "enable"
    && parsed.enabled?.json?.plugin?.trust === "trusted"
    && removedJson?.action === "remove-root"
    && !removedJson.settings?.configured_roots?.length
    && !removedJson.plugins?.some((plugin) => plugin.id === "user-demo");
  return ok
    ? { name: "CLI plugins lists, inspects, validates, and manages plugin roots", status: "pass", message: "swarm plugins exposes the plugin lifecycle already present in TUI and Gateway" }
    : {
        name: "CLI plugins lists, inspects, validates, and manages plugin roots",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkSkillsCliBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";

const home = resolve(tmpdir(), "swarm-skills-cli-eval");
rmSync(home, { recursive: true, force: true });
mkdirSync(join(home, "state"), { recursive: true });
mkdirSync(join(home, "logs"), { recursive: true });
const workspace = join(home, "workspace");
mkdirSync(join(workspace, ".swarm", "skills", "release-notes"), { recursive: true });

writeFileSync(join(workspace, ".swarm", "skills", "release-notes", "SKILL.md"), [
  "---",
  "name: release-notes",
  "description: Emit concise release notes for changed files",
  "allowed-tools: Read, Grep",
  "---",
  "",
  "# Release Notes",
  "",
  "Write one release-notes paragraph per changed file."
].join("\\n"), "utf8");

writeFileSync(join(home, "settings.json"), JSON.stringify({
  version: 1,
  models: {
    defaultProvider: "openai",
    planner: "openai/gpt-5.5",
    worker: "openai/gpt-5.5",
    aggregator: "openai/gpt-5.5",
    apiKeyEnv: "",
    maxOutputTokens: null
  },
  providers: {
    openai: {
      id: "openai",
      name: "OpenAI",
      protocol: "openai-responses",
      baseURL: "https://api.openai.com/v1",
      modelListProtocol: "openai",
      modelListURL: "https://api.openai.com/v1/models",
      apiKeyEnv: "OPENAI_API_KEY",
      apiKeyRequired: true,
      auth: "bearer",
      models: {
        "gpt-5.5": { name: "GPT-5.5", default: true }
      }
    }
  },
  enabledProviders: [],
  disabledProviders: [],
  runtime: {
    maxAgents: 2,
    maxParallelTasks: 1,
    taskTimeoutMs: 1000,
    databasePath: join(home, "state", "swarm.db"),
    projectArtifactDir: ".swarm/artifacts"
  },
  tools: { webSearch: true, directWrite: true },
  permissions: { defaultMode: "ask", allow: [], ask: [], deny: [], additionalDirectories: [] },
  ui: { theme: "default" },
  telemetry: { enabled: false },
  extensions: {
    capabilities: { disabled: [], hiddenFromModel: [] },
    skills: { enabled: true, loadProjectSkills: "always", roots: [], maxSkills: 100 },
    commands: { enabled: true, loadProjectCommands: "trustedWorkspaces", roots: [], maxCommands: 100 },
    mcp: { enabled: false, exposeGatewayServer: false, servers: {} },
    plugins: { enabled: true, loadProjectPlugins: "trustedWorkspaces", roots: [], disabled: [], maxPlugins: 100 }
  }
}, null, 2), "utf8");

writeFileSync(join(home, "config.json"), JSON.stringify({
  version: 1,
  created_at: "2026-05-10T00:00:00.000Z",
  primaryProvider: "openai",
  primaryApiKey: "token",
  providerApiKeys: { openai: "token" },
  modelProviderApiKeys: { openai: "token" },
  note: "eval"
}, null, 2), "utf8");

function runCli(args) {
  return spawnSync(process.execPath, args, {
    cwd: process.cwd(),
    env: { ...process.env, SWARM_HOME: home },
    encoding: "utf8",
    timeout: 10000
  });
}

function parseJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

const listed = runCli(["./dist/index.js", "skills", "--workspace", workspace]);
const shown = runCli(["./dist/index.js", "skills", "show", "release-notes", "--workspace", workspace, "--json"]);
const activated = runCli(["./dist/index.js", "skills", "activate", "release-notes", "--reason", "cli-eval", "--workspace", workspace, "--json"]);

console.log(JSON.stringify({
  listed: { status: listed.status, stdout: listed.stdout, stderr: listed.stderr },
  shown: { status: shown.status, json: parseJson(shown.stdout), stderr: shown.stderr },
  activated: { status: activated.status, json: parseJson(activated.stdout), stderr: activated.stderr }
}));
rmSync(home, { recursive: true, force: true });
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 20_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    listed?: { status?: number | null; stdout?: string; stderr?: string };
    shown?: { status?: number | null; json?: { skill?: { name?: string; allowedTools?: string[] } } | null; stderr?: string };
    activated?: { status?: number | null; json?: { reason?: string; skill?: { name?: string; content?: string } } | null; stderr?: string };
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // fall through
  }
  const listedOut = parsed.listed?.stdout ?? "";
  const ok = result.status === 0
    && parsed.listed?.status === 0
    && parsed.shown?.status === 0
    && parsed.activated?.status === 0
    && listedOut.includes("Swarm Skills")
    && listedOut.includes("release-notes")
    && parsed.shown?.json?.skill?.name === "release-notes"
    && Boolean(parsed.shown?.json?.skill?.allowedTools?.includes("Read"))
    && parsed.activated?.json?.reason === "cli-eval"
    && parsed.activated?.json?.skill?.name === "release-notes"
    && Boolean(parsed.activated?.json?.skill?.content?.includes("Write one release-notes paragraph per changed file."));
  return ok
    ? { name: "CLI skills lists, inspects, and activates discovered skills", status: "pass", message: "swarm skills exposes the same skill catalog and activation surface as the TUI and Gateway" }
    : {
        name: "CLI skills lists, inspects, and activates discovered skills",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkMcpCliBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const home = resolve(tmpdir(), "swarm-mcp-cli-eval");
rmSync(home, { recursive: true, force: true });
mkdirSync(join(home, "state"), { recursive: true });
mkdirSync(join(home, "logs"), { recursive: true });
const workspace = join(home, "workspace");
mkdirSync(workspace, { recursive: true });
const serverPath = join(home, "mock-mcp-server.mjs");
const mcpServerUrl = pathToFileURL(resolve(process.cwd(), "node_modules", "@modelcontextprotocol", "sdk", "dist", "esm", "server", "mcp.js")).href;
const mcpStdioUrl = pathToFileURL(resolve(process.cwd(), "node_modules", "@modelcontextprotocol", "sdk", "dist", "esm", "server", "stdio.js")).href;
const zodUrl = pathToFileURL(resolve(process.cwd(), "node_modules", "zod", "v4", "index.js")).href;

writeFileSync(serverPath, [
  "import { McpServer } from " + JSON.stringify(mcpServerUrl) + ";",
  "import { StdioServerTransport } from " + JSON.stringify(mcpStdioUrl) + ";",
  "import * as z from " + JSON.stringify(zodUrl) + ";",
  "const server = new McpServer({ name: 'mock-cli-mcp', version: '1.0.0' });",
  "server.registerTool('echo', { description: 'Echo input text', inputSchema: { text: z.string().describe('Text to echo') } }, async ({ text }) => ({ content: [{ type: 'text', text }] }));",
  "server.registerResource('greeting-resource', 'memory://greeting', { mimeType: 'text/plain' }, async () => ({ contents: [{ uri: 'memory://greeting', text: 'Hello from MCP resource.' }] }));",
  "server.registerPrompt('greeting', { description: 'Render a greeting prompt', argsSchema: { name: z.string().describe('Name to greet') } }, async ({ name }) => ({ messages: [{ role: 'user', content: { type: 'text', text: 'Please greet ' + name + ' from MCP.' } }] }));",
  "const transport = new StdioServerTransport();",
  "await server.connect(transport);"
].join("\\n"), "utf8");

writeFileSync(join(home, "settings.json"), JSON.stringify({
  version: 1,
  models: {
    defaultProvider: "openai",
    planner: "openai/gpt-5.5",
    worker: "openai/gpt-5.5",
    aggregator: "openai/gpt-5.5",
    apiKeyEnv: "",
    maxOutputTokens: null
  },
  providers: {
    openai: {
      id: "openai",
      name: "OpenAI",
      protocol: "openai-responses",
      baseURL: "https://api.openai.com/v1",
      modelListProtocol: "openai",
      modelListURL: "https://api.openai.com/v1/models",
      apiKeyEnv: "OPENAI_API_KEY",
      apiKeyRequired: true,
      auth: "bearer",
      models: {
        "gpt-5.5": { name: "GPT-5.5", default: true }
      }
    }
  },
  enabledProviders: [],
  disabledProviders: [],
  runtime: {
    maxAgents: 2,
    maxParallelTasks: 1,
    taskTimeoutMs: 1000,
    databasePath: join(home, "state", "swarm.db"),
    projectArtifactDir: ".swarm/artifacts"
  },
  tools: { webSearch: true, directWrite: true },
  permissions: { defaultMode: "ask", allow: [], ask: [], deny: [], additionalDirectories: [] },
  ui: { theme: "default" },
  telemetry: { enabled: false },
  extensions: {
    capabilities: { disabled: [], hiddenFromModel: [] },
    skills: { enabled: true, loadProjectSkills: "trustedWorkspaces", roots: [], maxSkills: 100 },
    commands: { enabled: true, loadProjectCommands: "trustedWorkspaces", roots: [], maxCommands: 100 },
    mcp: {
      enabled: true,
      exposeGatewayServer: false,
      servers: {
        demo: {
          transport: "stdio",
          command: process.execPath,
          args: [serverPath],
          trust: "user",
          exposeTools: true,
          exposeResources: true,
          exposePrompts: true,
          timeoutMs: 10000
        }
      }
    },
    plugins: { enabled: true, loadProjectPlugins: "trustedWorkspaces", roots: [], disabled: [], maxPlugins: 100 }
  }
}, null, 2), "utf8");

writeFileSync(join(home, "config.json"), JSON.stringify({
  version: 1,
  created_at: "2026-05-10T00:00:00.000Z",
  primaryProvider: "openai",
  primaryApiKey: "token",
  providerApiKeys: { openai: "token" },
  modelProviderApiKeys: { openai: "token" },
  note: "eval"
}, null, 2), "utf8");

function runCli(args) {
  return spawnSync(process.execPath, args, {
    cwd: process.cwd(),
    env: { ...process.env, SWARM_HOME: home },
    encoding: "utf8",
    timeout: 15000
  });
}

function parseJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

const listed = runCli(["./dist/index.js", "mcp", "--workspace", workspace]);
const shown = runCli(["./dist/index.js", "mcp", "show", "demo", "--workspace", workspace, "--json"]);
const refreshed = runCli(["./dist/index.js", "mcp", "refresh", "demo", "--workspace", workspace, "--json"]);
const resources = runCli(["./dist/index.js", "mcp", "resources", "demo", "--workspace", workspace, "--json"]);
const read = runCli(["./dist/index.js", "mcp", "read", "demo", "memory://greeting", "--workspace", workspace, "--json"]);
const prompts = runCli(["./dist/index.js", "mcp", "prompts", "demo", "--workspace", workspace, "--json"]);
const prompt = runCli(["./dist/index.js", "mcp", "prompt", "demo", "greeting", "name=Swarm", "--workspace", workspace, "--json"]);

console.log(JSON.stringify({
  listed: { status: listed.status, stdout: listed.stdout, stderr: listed.stderr },
  shown: { status: shown.status, json: parseJson(shown.stdout), stderr: shown.stderr },
  refreshed: { status: refreshed.status, json: parseJson(refreshed.stdout), stderr: refreshed.stderr },
  resources: { status: resources.status, json: parseJson(resources.stdout), stderr: resources.stderr },
  read: { status: read.status, json: parseJson(read.stdout), stderr: read.stderr },
  prompts: { status: prompts.status, json: parseJson(prompts.stdout), stderr: prompts.stderr },
  prompt: { status: prompt.status, json: parseJson(prompt.stdout), stderr: prompt.stderr }
}));
rmSync(home, { recursive: true, force: true });
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 30_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    listed?: { status?: number | null; stdout?: string; stderr?: string };
    shown?: { status?: number | null; json?: { server?: { id?: string; status?: string }; capabilities?: Array<{ id?: string; name?: string; searchHint?: string }> } | null; stderr?: string };
    refreshed?: { status?: number | null; json?: { action?: string; server?: { id?: string; status?: string; resourceCount?: number; promptCount?: number } } | null; stderr?: string };
    resources?: { status?: number | null; json?: { resources?: Array<{ uri?: string }> } | null; stderr?: string };
    read?: { status?: number | null; json?: { result?: { contents?: Array<{ text?: string }> } } | null; stderr?: string };
    prompts?: { status?: number | null; json?: { prompts?: Array<{ name?: string }> } | null; stderr?: string };
    prompt?: { status?: number | null; json?: { result?: { messages?: Array<{ content?: { text?: string } }> } } | null; stderr?: string };
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // fall through
  }
  const listedOut = parsed.listed?.stdout ?? "";
  const ok = result.status === 0
    && parsed.listed?.status === 0
    && parsed.shown?.status === 0
    && parsed.refreshed?.status === 0
    && parsed.resources?.status === 0
    && parsed.read?.status === 0
    && parsed.prompts?.status === 0
    && parsed.prompt?.status === 0
    && listedOut.includes("Swarm MCP")
    && listedOut.includes("demo")
    && parsed.shown?.json?.server?.id === "demo"
    && parsed.shown?.json?.server?.status === "connected"
    && Boolean(parsed.shown?.json?.capabilities?.some((item) =>
      item.name === "mcp__demo__echo" || item.searchHint === "demo:echo"
    ))
    && parsed.refreshed?.json?.action === "refresh"
    && parsed.refreshed?.json?.server?.status === "connected"
    && (parsed.refreshed?.json?.server?.resourceCount ?? 0) >= 1
    && (parsed.refreshed?.json?.server?.promptCount ?? 0) >= 1
    && Boolean(parsed.resources?.json?.resources?.some((item) => item.uri === "memory://greeting"))
    && parsed.read?.json?.result?.contents?.[0]?.text === "Hello from MCP resource."
    && Boolean(parsed.prompts?.json?.prompts?.some((item) => item.name === "greeting"))
    && parsed.prompt?.json?.result?.messages?.[0]?.content?.text === "Please greet Swarm from MCP.";
  return ok
    ? { name: "CLI mcp lists, refreshes, and reads configured servers", status: "pass", message: "swarm mcp can reconnect a stdio server on demand and expose resources plus prompts in one-shot CLI processes" }
    : {
        name: "CLI mcp lists, refreshes, and reads configured servers",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}
