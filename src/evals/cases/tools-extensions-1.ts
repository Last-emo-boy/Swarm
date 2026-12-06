import { existsSync, readFileSync } from "node:fs";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { defaultSwarmSettings } from "@swarm/config";
import { formatHeadlessProgress, formatRuntimeEventBrief } from "@swarm/runtime";
import { formatToolFailureContent } from "@swarm/runtime";
import { aggregateLintResults, normalizeToolAction } from "@swarm/tooling/tools";
import { BuiltinLocalToolProvider } from "@swarm/tooling/extensions";
import { applyRuntimeMcpConfig, loadRuntimeMcpConfigSources } from "@swarm/tooling/extensions";
import { buildHeadlessRunArtifacts } from "@swarm/runtime";
import { SwarmRuntime } from "@swarm/runtime";
import { LOCAL_TOOL_SCHEMAS, localToolSchemaForModel, validateLocalToolActionInputs } from "@swarm/tooling/tools";
import { TOOL_RESULT_REPLACEMENT_TAG } from "@swarm/runtime";
import { catchesMessage, type EvalCaseResult, fileContains } from "../helpers.js";

export function checkLocalToolStructuredContractBehavior(): EvalCaseResult {
  const writeSchema = LOCAL_TOOL_SCHEMAS["file.write"];
  const editSchema = LOCAL_TOOL_SCHEMAS["file.edit"];
  const delegateSchema = LOCAL_TOOL_SCHEMAS["agent.delegate"];
  const missingWritePath = validateLocalToolActionInputs({ type: "file.write", path: "", content: "x" });
  const missingWriteContent = validateLocalToolActionInputs({ type: "file.write", path: "a.txt", content: "" });
  const missingEditInsertContent = validateLocalToolActionInputs({ type: "file.edit", path: "a.txt", operation: "insert" });
  const missingEditOldText = validateLocalToolActionInputs({ type: "file.edit", path: "a.txt", operation: "str_replace", newText: "b" });
  const validEdit = validateLocalToolActionInputs({ type: "file.edit", path: "a.txt", operation: "str_replace", oldText: "a", newText: "b" });
  const missingDelegateTask = validateLocalToolActionInputs({ type: "agent.delegate", capability: "code.research", task: "" });
  const missingProcessGrep = validateLocalToolActionInputs({ type: "process.grep", processId: "proc_1", pattern: "" });
  const ok = writeSchema?.required?.includes("path")
    && writeSchema.required.includes("content")
    && editSchema?.required_when?.some((rule) => rule.when.operation === "insert" && rule.required_any?.[0]?.includes("content"))
    && editSchema?.required_when?.some((rule) => rule.when.operation === "str_replace" && rule.required?.includes("oldText"))
    && delegateSchema?.required?.includes("capability")
    && delegateSchema.required.includes("task")
    && missingWritePath?.includes("missing required input: path")
    && missingWriteContent?.includes("missing required input: content")
    && missingEditInsertContent?.includes("missing required input: content or newText")
    && missingEditOldText?.includes("missing required input: oldText")
    && validEdit === undefined
    && missingDelegateTask?.includes("missing required input: task")
    && missingProcessGrep?.includes("missing required input: pattern");
  return ok
    ? { name: "local tool contracts expose structured required inputs", status: "pass", message: "tool schemas carry required/conditional input rules and runtime validation is derived from those contracts" }
    : {
        name: "local tool contracts expose structured required inputs",
        status: "fail",
        message: `write=${JSON.stringify(writeSchema)} edit=${JSON.stringify(editSchema)} delegate=${JSON.stringify(delegateSchema)} missingWritePath=${missingWritePath} missingWriteContent=${missingWriteContent} missingEditInsertContent=${missingEditInsertContent} missingEditOldText=${missingEditOldText} validEdit=${validEdit} missingDelegateTask=${missingDelegateTask} missingProcessGrep=${missingProcessGrep}`
      };
}

export function checkLocalToolInputSchemaBehavior(root: string): EvalCaseResult {
  const readSchema = localToolSchemaForModel(LOCAL_TOOL_SCHEMAS["file.read"]);
  const writeSchema = localToolSchemaForModel(LOCAL_TOOL_SCHEMAS["file.write"]);
  const editSchema = localToolSchemaForModel(LOCAL_TOOL_SCHEMAS["file.edit"]);
  const blackboardSchema = localToolSchemaForModel(LOCAL_TOOL_SCHEMAS["blackboard.write"]);
  const script = `
import { CodingAgentLoop } from "@swarm/runtime";
import { RuntimeEvents } from "@swarm/runtime";
import { defaultSwarmSettings } from "@swarm/config";

const settings = defaultSwarmSettings();
settings.permissions.defaultMode = "yolo";
let captured;
function promptTexts(value) {
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => promptTexts(item));
  }
  if (value && typeof value === "object") {
    return Object.values(value).flatMap((item) => promptTexts(item));
  }
  return [];
}
const provider = {
  workerModel: "eval-model",
  async generateText(request) {
    const blocks = promptTexts(request.user);
    captured = JSON.parse(blocks.find((block) => block.includes('"tool_schemas"')) ?? "{}");
    return JSON.stringify({
      status: "completed",
      summary: "captured",
      message: "captured",
      files_touched: [],
      next_actions: [],
      tool_calls: []
    });
  }
};
const loop = new CodingAgentLoop({
  workspace: process.cwd(),
  settings,
  provider,
  events: new RuntimeEvents(),
  maxTurns: 1,
  emitFinal: false,
  emitProgress: false,
  allowedTools: ["file.write", "file.read", "mcp__demo__search"],
  listModelCapabilities: async () => [
    {
      id: "mcp.demo.search",
      kind: "mcp_tool",
      source: "mcp",
      trust: "trusted",
      providerId: "demo",
      name: "mcp__demo__search",
      title: "Demo Search",
      description: "Demo MCP tool",
      inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
      riskClass: "r0",
      permissionName: "mcp.demo.search",
      modelVisible: true,
      userVisible: true,
      status: "available",
      alwaysLoad: true,
      readOnly: true,
      concurrencyClass: "read_parallel"
    }
  ]
});
await loop.run("Capture schemas.");
const schemas = captured.tool_schemas;
console.log(JSON.stringify({
  write: schemas.find((schema) => schema.action === "file.write"),
  read: schemas.find((schema) => schema.action === "file.read"),
  dynamic: schemas.find((schema) => schema.action === "mcp__demo__search")
}));
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    write?: { input_schema?: { required?: string[]; properties?: Record<string, unknown> } };
    read?: { input_schema?: { allOf?: Array<{ anyOf?: Array<{ required?: string[] }> }> } };
    dynamic?: { input_schema?: { required?: string[]; properties?: Record<string, unknown> } };
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const readAnyOf = readSchema.input_schema.allOf?.[0]?.anyOf ?? [];
  const editCondition = editSchema.input_schema.allOf?.find((clause) =>
    clause.if?.properties.operation?.const === "insert"
  );
  const ok = writeSchema.input_schema.required?.includes("path")
    && writeSchema.input_schema.required?.includes("content")
    && writeSchema.input_schema.properties.content?.type === "string"
    && readAnyOf.some((item) => item.required.includes("path"))
    && readAnyOf.some((item) => item.required.includes("paths"))
    && editCondition?.then?.allOf?.[0]?.anyOf?.some((item) => item.required.includes("content"))
    && editCondition.then.allOf[0].anyOf.some((item) => item.required.includes("newText"))
    && blackboardSchema.input_schema.required?.includes("key")
    && Boolean(blackboardSchema.input_schema.allOf?.[0]?.anyOf?.some((item) => item.required.includes("entryType")))
    && Boolean(blackboardSchema.input_schema.allOf?.[0]?.anyOf?.some((item) => item.required.includes("type")))
    && parsed.write?.input_schema?.required?.includes("path")
    && parsed.write.input_schema.required.includes("content")
    && Boolean(parsed.read?.input_schema?.allOf?.[0]?.anyOf?.some((item) => item.required?.includes("paths")))
    && parsed.dynamic?.input_schema?.required?.includes("query");
  return ok
    ? { name: "local tool contracts expose model input_schema", status: "pass", message: "local tool schemas derive JSON-schema-like input_schema and coding loop forwards local and dynamic schemas to the model" }
    : {
        name: "local tool contracts expose model input_schema",
        status: "fail",
        message: `read=${JSON.stringify(readSchema.input_schema)} write=${JSON.stringify(writeSchema.input_schema)} edit=${JSON.stringify(editSchema.input_schema)} blackboard=${JSON.stringify(blackboardSchema.input_schema)} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkToolRecoveryFormattingBehavior(): EvalCaseResult {
  const event = {
    type: "tool_result" as const,
    session_id: "recovery_eval",
    task_id: "tool_eval",
    title: "Shell failed",
    action: "shell.exec",
    summary: "command exited 1",
    status: "failed" as const,
    errorCode: "EXIT_1",
    recoverySuggestion: "Read stderr, patch the relevant code, then rerun the same command."
  };
  const brief = formatRuntimeEventBrief(event);
  const headless = formatHeadlessProgress(event);
  const ok = brief.includes("recovery=")
    && brief.includes("Read stderr")
    && headless?.includes("recovery=Read stderr");
  return ok
    ? { name: "tool recovery guidance formats for TUI and headless output", status: "pass", message: "tool_result recoverySuggestion is visible in compact and headless progress" }
    : { name: "tool recovery guidance formats for TUI and headless output", status: "fail", message: `brief=${brief} headless=${headless ?? "-"}` };
}

export function checkToolResultContractVisibilityBehavior(): EvalCaseResult {
  const event = {
    type: "tool_result" as const,
    session_id: "tool_contract_visibility_eval",
    task_id: "tool_patch",
    title: "Patch file",
    action: "file.edit",
    summary: "edited src/app.ts",
    status: "success" as const,
    write_policy: "scoped_write" as const,
    file_scope: ["src/app.ts"]
  };
  const brief = formatRuntimeEventBrief(event);
  const headless = formatHeadlessProgress(event);
  const artifacts = buildHeadlessRunArtifacts({
    objective: "Patch src/app.ts",
    workspace: process.cwd(),
    mode: "coding_loop",
    startedAt: new Date(0).toISOString(),
    endedAt: new Date(1_000).toISOString(),
    durationMs: 1_000,
    capturedEvents: [{ at: new Date(0).toISOString(), event }],
    result: { session_id: "tool_contract_visibility_eval", content: "Patched.", status: "completed" }
  });
  const step = artifacts.trajectory.steps.find((item) => item.tool_calls?.[0]?.function_name === "file.edit");
  const toolCall = step?.tool_calls?.[0];
  const observation = step?.observation?.results?.[0];
  const stepExtra = step?.extra as { write_policy?: string; file_scope?: string[] } | undefined;
  const ok = brief.includes("policy=scoped_write")
    && brief.includes("scope=src/app.ts")
    && headless?.includes("policy=scoped_write")
    && headless.includes("scope=src/app.ts")
    && toolCall?.arguments?.write_policy === "scoped_write"
    && Array.isArray(toolCall?.arguments?.file_scope)
    && (toolCall?.arguments?.file_scope as string[]).join(",") === "src/app.ts"
    && observation?.extra?.write_policy === "scoped_write"
    && Array.isArray(observation?.extra?.file_scope)
    && (observation?.extra?.file_scope as string[]).join(",") === "src/app.ts"
    && stepExtra?.write_policy === "scoped_write"
    && stepExtra.file_scope?.join(",") === "src/app.ts";
  return ok
    ? { name: "tool results surface task contracts in formatters and artifacts", status: "pass", message: "compact/headless output plus ATIF trajectory retain tool write policy and file scope even without sandbox denials" }
    : {
        name: "tool results surface task contracts in formatters and artifacts",
        status: "fail",
        message: `brief=${brief} headless=${headless ?? "-"} step=${JSON.stringify(step)}`
      };
}

export function checkToolFailureContentBehavior(): EvalCaseResult {
  const content = formatToolFailureContent(
    "file.edit",
    "Refusing to modify src/index.ts before reading it in this session",
    "PERMISSION_DENIED",
    "Inspect the approval or permission rule, then retry with a narrower command."
  );
  const ok = content.includes("ERROR: Refusing to modify")
    && content.includes("Error code: PERMISSION_DENIED")
    && content.includes("Recovery: Inspect the approval")
    && content.includes("Action: file.edit");
  return ok
    ? { name: "tool exception failures include expandable detail content", status: "pass", message: "coding-loop tool exceptions carry ERROR, error code, recovery, and action detail for TUI detail panes" }
    : { name: "tool exception failures include expandable detail content", status: "fail", message: content };
}

export function checkCapabilityBrokerSlashCommandInvokeBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CapabilityBroker } from "./dist/extensions/broker.js";
import { createCapabilityPlane } from "./dist/extensions/capability-plane.js";
import { defaultSwarmSettings } from "@swarm/config";

const previousHome = process.env.SWARM_HOME;
const previousTrustedRoot = process.env.SWARM_TRUSTED_WORKSPACE_ROOT;
const home = mkdtempSync(join(tmpdir(), "swarm-slash-broker-home-"));
const workspace = mkdtempSync(join(tmpdir(), "swarm-slash-broker-workspace-"));
try {
  process.env.SWARM_HOME = home;
  process.env.SWARM_TRUSTED_WORKSPACE_ROOT = workspace;
  const userCommands = join(home, "commands");
  const pluginDir = join(home, "plugins", "release-plugin");
  mkdirSync(userCommands, { recursive: true });
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(join(userCommands, "summarize.md"), [
    "---",
    "description: Summarize the target.",
    "argument-hint: <target>",
    "---",
    "Summarize $ARGUMENTS with evidence."
  ].join("\\n"), "utf8");
  writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify({
    id: "release-plugin",
    title: "Release Plugin",
    description: "Release automation helpers.",
    contributes: {
      slashCommands: [
        {
          name: "release-note",
          description: "Draft release notes.",
          prompt: "Draft release notes for the requested scope."
        }
      ]
    }
  }), "utf8");

  const settings = defaultSwarmSettings();
  settings.permissions.defaultMode = "yolo";
  const plane = createCapabilityPlane({ settings, workspace });
  const invocations = [];
  const emitted = [];
  const broker = new CapabilityBroker({
    capabilityPlane: plane,
    settings,
    workspaceForSession: () => workspace,
    emitApproval: () => undefined,
    emitToolResult: (event) => emitted.push(event),
    activateSkill: () => { throw new Error("not used"); },
    runSlashCommandObjective: async (objective, input) => {
      invocations.push({
        capabilityId: input.capability.id,
        name: input.capability.name,
        sessionId: input.sessionId,
        taskId: input.taskId,
        objective
      });
      return {
        action: input.capability.name,
        status: "success",
        summary: "ran slash command",
        content: objective,
        data: { child_session_id: "child_eval" }
      };
    }
  });
  const custom = await broker.invoke("custom-command.summarize", { rawArgs: "src/index.ts" }, "sess_slash", { taskId: "task_custom" });
  const plugin = await broker.invoke("plugin.release-plugin.slash_command.release-note", { rawArgs: "v1.2.3" }, "sess_slash", { taskId: "task_plugin" });
  const builtin = await broker.invoke("slash.help", { rawArgs: "" }, "sess_slash", { taskId: "task_builtin" });
  console.log(JSON.stringify({
    customStatus: custom.status,
    pluginStatus: plugin.status,
    builtinStatus: builtin.status,
    builtinError: builtin.errorCode,
    invocations,
    emitted: emitted.map((event) => ({ action: event.action, status: event.status, task_id: event.task_id }))
  }));
} finally {
  if (previousHome === undefined) delete process.env.SWARM_HOME;
  else process.env.SWARM_HOME = previousHome;
  if (previousTrustedRoot === undefined) delete process.env.SWARM_TRUSTED_WORKSPACE_ROOT;
  else process.env.SWARM_TRUSTED_WORKSPACE_ROOT = previousTrustedRoot;
  rmSync(home, { recursive: true, force: true });
  rmSync(workspace, { recursive: true, force: true });
}
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    customStatus?: string;
    pluginStatus?: string;
    builtinStatus?: string;
    builtinError?: string;
    invocations?: Array<{ capabilityId?: string; name?: string; sessionId?: string; taskId?: string; objective?: string }>;
    emitted?: Array<{ action?: string; status?: string; task_id?: string }>;
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const customInvocation = parsed.invocations?.find((item) => item.capabilityId === "custom-command.summarize");
  const pluginInvocation = parsed.invocations?.find((item) => item.capabilityId === "plugin.release-plugin.slash_command.release-note");
  const ok = result.status === 0
    && parsed.customStatus === "success"
    && parsed.pluginStatus === "success"
    && parsed.builtinStatus === "failed"
    && parsed.builtinError === "SLASH_COMMAND_NOT_INVOKABLE"
    && parsed.invocations?.length === 2
    && customInvocation?.objective?.includes("Summarize src/index.ts with evidence.")
    && customInvocation?.taskId === "task_custom"
    && pluginInvocation?.objective?.includes("Draft release notes for the requested scope.")
    && pluginInvocation?.objective?.includes("Arguments: v1.2.3")
    && parsed.emitted?.some((event) => event.action === "/summarize" && event.status === "success")
    && parsed.emitted?.some((event) => event.action === "/release-note" && event.status === "success")
    && parsed.emitted?.some((event) => event.action === "/help" && event.status === "failed");
  return ok
    ? { name: "capability broker invokes custom and plugin slash commands", status: "pass", message: "custom/plugin slash capabilities render objectives through broker while built-in TUI slash commands return a structured inspect-only result" }
    : {
        name: "capability broker invokes custom and plugin slash commands",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkLocalGitToolsSkipNonRepositoryBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { defaultSwarmSettings } from "@swarm/config";
import { runLocalTool } from "@swarm/tooling/tools";

const workspace = mkdtempSync(join(tmpdir(), "swarm-git-skip-eval-"));
try {
  const context = { workspace, settings: defaultSwarmSettings() };
  const status = await runLocalTool({ type: "git.status" }, context);
  const diff = await runLocalTool({ type: "git.diff" }, context);
  console.log(JSON.stringify({
    statusStatus: status.status,
    statusSummary: status.summary,
    diffStatus: diff.status,
    diffSummary: diff.summary
  }));
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: { statusStatus?: string; statusSummary?: string; diffStatus?: string; diffSummary?: string } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.statusStatus === "success"
    && parsed.diffStatus === "success"
    && parsed.statusSummary?.includes("skipped")
    && parsed.diffSummary?.includes("skipped");
  return ok
    ? { name: "git status and diff skip cleanly outside git repositories", status: "pass", message: "non-git workspaces no longer produce failed git tool results" }
    : {
        name: "git status and diff skip cleanly outside git repositories",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkHeadlessToolPolicyWhitespaceSplitBehavior(root: string): EvalCaseResult {
  const content = readFileSync(resolve(root, "src/index.ts"), "utf8");
  const ok = content.includes("split(/[,\\s]+/)");
  return ok
    ? { name: "headless tool policy accepts comma or whitespace separated tools", status: "pass", message: "--allowed-tools parsing handles PowerShell comma joining and ordinary comma lists" }
    : { name: "headless tool policy accepts comma or whitespace separated tools", status: "fail", message: "parseToolListOption does not split on both comma and whitespace" };
}

export function checkRuntimeMcpConfigBehavior(): EvalCaseResult {
  const dir = mkdtempSync(resolve(tmpdir(), "swarm-runtime-mcp-config-"));
  try {
    const filePath = resolve(dir, "mcp.json");
    writeFileSync(filePath, JSON.stringify({
      mcpServers: {
        fileServer: {
          type: "stdio",
          command: "node",
          args: ["file-server.js"],
          cwd: ".",
          env: { TOKEN: "file-token" }
        }
      }
    }), "utf8");
    const jsonConfig = JSON.stringify({
      mcpServers: {
        jsonServer: {
          type: "stdio",
          command: "node",
          args: ["json-server.js"]
        }
      }
    });
    const sources = loadRuntimeMcpConfigSources([filePath, jsonConfig], dir);
    const settings = defaultSwarmSettings();
    settings.extensions.mcp.enabled = false;
    settings.extensions.mcp.servers = {
      persisted: {
        transport: "stdio",
        command: "node",
        args: ["persisted.js"],
        trust: "user"
      }
    };
    const loose = applyRuntimeMcpConfig(settings, { sources, strict: false });
    const strict = applyRuntimeMcpConfig(settings, { sources, strict: true });
    const looseIds = Object.keys(loose.extensions.mcp.servers).sort();
    const strictIds = Object.keys(strict.extensions.mcp.servers).sort();
    const fileSource = sources[0];
    const jsonSource = sources[1];
    const fileCwdResolved = fileSource.servers.fileServer?.cwd === dir;
    const ok = loose.extensions.mcp.enabled === true
      && strict.extensions.mcp.enabled === true
      && looseIds.join(",") === "fileServer,jsonServer,persisted"
      && strictIds.join(",") === "fileServer,jsonServer"
      && strict.extensions.mcp.runtimeConfig?.strict === true
      && fileSource.source === "file"
      && jsonSource.source === "json"
      && fileSource.serverIds.join(",") === "fileServer"
      && jsonSource.serverIds.join(",") === "jsonServer"
      && fileCwdResolved;
    return ok
      ? { name: "runtime MCP config applies without persisting and supports strict mode", status: "pass", message: "file/JSON --mcp-config sources merge in order, enable MCP for the run, and strict mode drops persisted servers" }
      : { name: "runtime MCP config applies without persisting and supports strict mode", status: "fail", message: `loose=${looseIds} strict=${strictIds} sources=${JSON.stringify(sources.map((source) => ({ source: source.source, serverIds: source.serverIds })))} fileCwdResolved=${fileCwdResolved}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function checkBuiltinToolSurfaceBehavior(): EvalCaseResult {
  const capabilities = new BuiltinLocalToolProvider().listCapabilities();
  const names = new Set(capabilities.map((capability) => capability.name));
  const modelVisibleNames = capabilities.filter((capability) => capability.modelVisible).map((capability) => capability.name).sort();
  const modelVisible = new Set(modelVisibleNames);
  const lspTools = [
    "lsp_code_actions",
    "lsp_completion",
    "lsp_definition",
    "lsp_diagnostics",
    "lsp_document_symbols",
    "lsp_format",
    "lsp_hover",
    "lsp_references",
    "lsp_rename_preview",
    "lsp_workspace_symbols"
  ];
  const agentControlTools = ["AgentContinue", "AgentList", "AgentStatus", "AgentStop"];
  const required = ["Read", "Write", "Edit", "file.delete", "Glob", "Grep", "NotebookEdit", "TodoWrite", "BlackboardWrite", "BlackboardSearch", "BlackboardRead", "BlackboardList", "Bash", "ProcessStart", "ProcessStatus", "ProcessList", "ProcessTail", "ProcessGrep", "ProcessStop", "WebSearch", "WebFetch", "Agent", ...agentControlTools, ...lspTools].sort();
  const missing = required.filter((name) => !modelVisible.has(name));
  const extraVisible = modelVisibleNames.filter((name) => !required.includes(name));
  const forbidden = [`solid${"ity"}.compile`, `Solid${"ity"}Compile`];
  const presentForbidden = forbidden.filter((name) => names.has(name) || modelVisible.has(name));
  const legacyListHidden = names.has("LS") && !modelVisible.has("LS");
  const normalizedRead = normalizeToolAction({ action: "Read", file_path: "src/index.ts" });
  const normalizedEdit = normalizeToolAction({ action: "Edit", file_path: "a.txt", old_string: "x", new_string: "y", replace_all: true });
  const normalizedDelete = normalizeToolAction({ action: "Delete", path: "tmp.txt" });
  const normalizedBash = normalizeToolAction({ action: "Bash", command: "npm run check", timeout: 1000 });
  const normalizedExec = normalizeToolAction({ action: "exec", command: "npm run check", timeout: 2000 });
  const normalizedTest = normalizeToolAction({ action: "code.test", command: "npm test", timeout: 3000 });
  const normalizedRunTest = normalizeToolAction({ action: "RunCommand", command: "npm test", timeout: 4000 });
  const normalizedRunShell = normalizeToolAction({ action: "RunCommand", command: "node scripts/build.js", timeout: 5000 });
  const lspVisible = lspTools.every((name) => modelVisible.has(name));
  const agentControlVisible = agentControlTools.every((name) => modelVisible.has(name));
  const ok = missing.length === 0
    && extraVisible.length === 0
    && presentForbidden.length === 0
    && legacyListHidden
    && lspVisible
    && agentControlVisible
    && normalizedRead.type === "file.read"
    && normalizedRead.path === "src/index.ts"
    && normalizedEdit.type === "file.edit"
    && normalizedEdit.replaceAll === true
    && normalizedDelete.type === "file.delete"
    && normalizedDelete.path === "tmp.txt"
    && normalizedBash.type === "shell.exec"
    && normalizedBash.timeoutMs === 1000
    && normalizedExec.type === "exec"
    && normalizedExec.timeoutMs === 2000
    && normalizedTest.type === "code.test"
    && normalizedTest.timeoutMs === 3000
    && normalizedRunTest.type === "code.test"
    && normalizedRunTest.timeoutMs === 4000
    && normalizedRunShell.type === "shell.exec"
    && normalizedRunShell.timeoutMs === 5000;
  return ok
    ? { name: "built-in tool surface exposes generic coding tools", status: "pass", message: "model-visible tools include generic coding, LSP semantic helpers, and Agent control while LS is compat-hidden and domain-specific compile tooling is absent" }
    : { name: "built-in tool surface exposes generic coding tools", status: "fail", message: `missing=${missing.join(",") || "-"} extra=${extraVisible.join(",") || "-"} forbidden=${presentForbidden.join(",") || "-"} legacyListHidden=${legacyListHidden} read=${JSON.stringify(normalizedRead)} edit=${JSON.stringify(normalizedEdit)} delete=${JSON.stringify(normalizedDelete)} bash=${JSON.stringify(normalizedBash)} exec=${JSON.stringify(normalizedExec)} test=${JSON.stringify(normalizedTest)} runTest=${JSON.stringify(normalizedRunTest)} runShell=${JSON.stringify(normalizedRunShell)}` };
}

export function checkToolResultBudgetReplayBehavior(): EvalCaseResult {
  const dir = mkdtempSync(resolve(tmpdir(), "swarm-tool-budget-eval-"));
  try {
    const script = `
      import { SwarmDatabase } from "@swarm/storage";
      import { ToolContentReplacementStore } from "@swarm/storage";
      import { applyToolResultBudget, createContentReplacementState, TOOL_RESULT_REPLACEMENT_TAG } from "@swarm/runtime";
      const database = new SwarmDatabase(${JSON.stringify(resolve(dir, "swarm.db"))});
      try {
        const store = new ToolContentReplacementStore(database);
        const state = createContentReplacementState({ sessionId: "tool_budget_session", scopeKind: "session", scopeId: "tool_budget_session" });
        const largeContent = "HEAD\\n" + "x".repeat(12000) + "\\nTAIL";
        const first = await applyToolResultBudget([
          { id: "tool_large", action: "file.read", status: "success", summary: "large read", content: largeContent },
          { id: "tool_small", action: "git.status", status: "success", summary: "small status", content: "clean" }
        ], {
          sessionId: "tool_budget_session",
          taskIdPrefix: "eval",
          state,
          store,
          maxFreshBytes: 8000,
          maxTotalBytes: 9000,
          previewBytes: 400
        });
        const records = store.listForScope("session", "tool_budget_session");
        const replayState = createContentReplacementState({ sessionId: "tool_budget_session", scopeKind: "session", scopeId: "tool_budget_session", records });
        const replay = await applyToolResultBudget([
          { id: "tool_large", action: "file.read", status: "success", summary: "large read", content: largeContent }
        ], {
          sessionId: "tool_budget_session",
          taskIdPrefix: "eval",
          state: replayState,
          store,
          maxFreshBytes: 8000,
          maxTotalBytes: 9000,
          previewBytes: 400
        });
        const ok = first[0]?.content?.includes(TOOL_RESULT_REPLACEMENT_TAG)
          && first[0]?.content === records[0]?.replacement_content
          && replay[0]?.content === first[0]?.content
          && first[1]?.content === "clean"
          && records.length === 1
          && records[0]?.tool_result_id === "tool_large";
        console.log(JSON.stringify({ ok, first, records, replay }));
        process.exit(ok ? 0 : 1);
      } finally {
        database.close();
      }
    `;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 30_000
    });
    const ok = result.status === 0 && result.stdout.includes(TOOL_RESULT_REPLACEMENT_TAG);
    return ok
      ? { name: "tool result budget replacements replay exactly after resume", status: "pass", message: "large tool output is persisted once, replaced deterministically, and reconstructed from replacement records" }
      : { name: "tool result budget replacements replay exactly after resume", status: "fail", message: `exit=${result.status} stdout=${result.stdout.slice(0, 700)} stderr=${result.stderr.slice(0, 700)}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function checkSyntheticToolContractBehavior(): EvalCaseResult {
  const dir = mkdtempSync(resolve(tmpdir(), "swarm-synthetic-tool-contract-eval-"));
  const workspace = resolve(dir, "workspace");
  mkdirSync(workspace, { recursive: true });
  const runtime = new SwarmRuntime({ swarmTools: false, databasePath: resolve(dir, "swarm.db"), workspace });
  try {
    const sessionId = "synthetic_tool_contract_eval";
    runtime.ensureTuiChatSession(sessionId);
    runtime.events.emitEvent({
      type: "tool_result",
      session_id: sessionId,
      task_id: "tool_write_eval",
      title: "Patch file",
      action: "file.edit",
      summary: "edited src/app.ts",
      status: "success",
      write_policy: "scoped_write",
      file_scope: ["src/app.ts"]
    });
    const snapshot = runtime.getWorkSnapshot(sessionId);
    const graph = runtime.getTaskGraph(sessionId);
    const detail = runtime.getTaskDetail(sessionId, "tool_write_eval");
    const ok = snapshot.task_contracts.summary.total === 1
      && snapshot.task_contracts.summary.completed === 1
      && snapshot.task_contracts.summary.scoped_write === 1
      && snapshot.task_contracts.summary.scoped_targets.join(",") === "src/app.ts"
      && snapshot.task_contracts.tasks.some((task) => task.task_id === "tool_write_eval"
        && task.capability === "file.edit"
        && task.write_policy === "scoped_write"
        && task.file_scope?.join(",") === "src/app.ts")
      && graph.tasks.some((task) => task.task_id === "tool_write_eval"
        && task.capability === "file.edit"
        && task.write_policy === "scoped_write"
        && task.file_scope?.join(",") === "src/app.ts")
      && detail.task_contract?.task_id === "tool_write_eval"
      && detail.task_contract?.capability === "file.edit"
      && detail.task_contract?.write_policy === "scoped_write"
      && detail.task_contract?.file_scope?.join(",") === "src/app.ts";
    return ok
      ? { name: "synthetic tool results persist stable task contracts", status: "pass", message: "interactive tool_result events populate task snapshot, graph, and detail policy/scope contracts through the synthetic task path" }
      : {
          name: "synthetic tool results persist stable task contracts",
          status: "fail",
          message: JSON.stringify({ snapshot: snapshot.task_contracts, graph: graph.tasks, detail: detail.task_contract }, null, 2)
        };
  } finally {
    runtime.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
}

export function checkFileToolInputValidationBehavior(root: string): EvalCaseResult {
  const missingWritePath = catchesMessage(
    () => normalizeToolAction({ action: "file.write", content: "content" }),
    "file.write requires path"
  );
  const missingEditPath = catchesMessage(
    () => normalizeToolAction({ action: "file.edit", oldText: "a", newText: "b" }),
    "file.edit requires path"
  );
  const hasDirectoryGuard = fileContains(root, "src/tools/local-tools.ts", "target is a ${targetType}, not a file")
    && fileContains(root, "src/tools/local-tools.ts", "select a concrete file, then retry file.read")
    && fileContains(root, "src/tools/local-tools.ts", "retry ${action} with a full file path including a filename")
    && fileContains(root, "src/tools/local-tools.ts", "code === \"ENOTDIR\" || code === \"EISDIR\"");
  const ok = missingWritePath && missingEditPath && hasDirectoryGuard;
  return ok
    ? { name: "file tools validate path inputs before raw fs errors", status: "pass", message: "file.read/file.write/file.edit reject invalid paths and directory targets as INVALID_INPUT" }
    : { name: "file tools validate path inputs before raw fs errors", status: "fail", message: `missingWritePath=${missingWritePath} missingEditPath=${missingEditPath} hasDirectoryGuard=${hasDirectoryGuard}` };
}

export function checkLintFailureAggregationBehavior(): EvalCaseResult {
  const result = aggregateLintResults([
    {
      action: "code.lint",
      status: "failed",
      summary: "lint command exited 1",
      content: "$ npm run lint\nstderr:\nno-unused-vars",
      errors: ["lint command exited 1"],
      errorCode: "EXIT_1",
      retryable: false,
      recoverable: true,
      recoverySuggestion: "Read lint output, patch the relevant code, then rerun the same command.",
      data: { command: "npm run lint", exitCode: 1 }
    },
    {
      action: "code.lint",
      status: "success",
      summary: "lint command exited 0",
      content: "$ cargo clippy",
      data: { command: "cargo clippy", exitCode: 0 }
    }
  ]);
  const ok = result.status === "failed"
    && result.errorCode === "EXIT_1"
    && result.retryable === false
    && result.recoverable === true
    && result.recoverySuggestion?.includes("Read lint output")
    && result.content?.includes("stderr:")
    && result.errors?.[0] === "lint command exited 1";
  return ok
    ? { name: "code.lint failures aggregate recovery metadata", status: "pass", message: "lint failures carry stderr, error code, retryability, and recovery guidance into the combined result" }
    : {
        name: "code.lint failures aggregate recovery metadata",
        status: "fail",
        message: `status=${result.status} error=${result.errorCode ?? "-"} retry=${String(result.retryable)} recovery=${result.recoverySuggestion ?? "-"} errors=${result.errors?.join(",") ?? "-"}`
      };
}

export function checkCodeLintSkipsMissingNodeConfigBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultSwarmSettings } from "@swarm/config";
import { runLocalTool } from "@swarm/tooling/tools";

const workspace = mkdtempSync(join(tmpdir(), "swarm-lint-no-config-eval-"));
try {
  writeFileSync(join(workspace, "package.json"), JSON.stringify({ type: "module", scripts: { test: "node --test" } }), "utf8");
  writeFileSync(join(workspace, "index.js"), "export const value = 1;\\n", "utf8");
  const result = await runLocalTool({ type: "code.lint", root: "." }, { workspace, settings: defaultSwarmSettings() });
  console.log(JSON.stringify({ status: result.status, summary: result.summary, content: result.content ?? "" }));
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: { status?: string; summary?: string; content?: string } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.status === "success"
    && parsed.summary === "no recognized linter configuration found"
    && !parsed.content?.includes("eslint");
  return ok
    ? { name: "code.lint skips Node projects without lint configuration", status: "pass", message: "package.json alone no longer triggers a speculative npx eslint failure" }
    : {
        name: "code.lint skips Node projects without lint configuration",
        status: "fail",
        message: `exit=${result.status} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkCodeLintMalformedPackageJsonBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultSwarmSettings } from "@swarm/config";
import { runLocalTool } from "@swarm/tooling/tools";

const workspace = mkdtempSync(join(tmpdir(), "swarm-lint-malformed-eval-"));
try {
  // Trailing comma -> not valid JSON; must degrade gracefully, not abort lint.
  writeFileSync(join(workspace, "package.json"), '{"name":"x","scripts":{"build":"tsc"},}', "utf8");
  const result = await runLocalTool({ type: "code.lint", root: "." }, { workspace, settings: defaultSwarmSettings() });
  console.log(JSON.stringify({ status: result.status, summary: result.summary }));
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: { status?: string; summary?: string } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.status === "success"
    && parsed.summary === "no recognized linter configuration found";
  return ok
    ? { name: "code.lint degrades on malformed package.json", status: "pass", message: "a malformed package.json no longer aborts lint before the cargo/fallback branches" }
    : {
        name: "code.lint degrades on malformed package.json",
        status: "fail",
        message: `exit=${result.status} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}
