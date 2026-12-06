import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { CHECK_TIMEOUT_MS, CLAUDE_READ_ONLY_RULES, CLAUDE_READ_ONLY_TOOLS, CLAUDE_SETTINGS, claudeUsage, type Event, exec, type HarnessKind, HarnessSetupError, type HarnessUsage, KIMI_AGENT, kimiAgent, kimiHome, list, mcpTool, NO_ATTRIBUTION, num, obj, OPENCODE_AGENT, OPENCODE_INSTRUCTIONS, OPENCODE_READ_ONLY, providerProtocol, str, stripAnsi, toml, type ToolsServer, VARIABLE } from "./shared.js";

/**
 * Claude Code: `claude -p` with stream-json events, the ticket tools from `--mcp-config` and only those
 * (`--strict-mcp-config`), allowed without asking, and no attribution in what it commits. full-auto is its auto mode,
 * whose classifier blocks risky actions, and yolo skips its permission checks; nothing can answer a prompt, so whatever
 * would ask is denied. Its `--settings` comes after the profile's arguments, so a profile cannot turn attribution back on;
 * a profile's own variables go in them too (a file in the turn's scratch directory, as they hold its keys), because the
 * user's settings, such as an `ANTHROPIC_BASE_URL` for a relay, would otherwise override the environment.
 */
const CLAUDE: HarnessKind = {
  label: "Claude Code",
  program: "claude",
  protocol: "anthropic-messages",
  tool: mcpTool,
  args: (request) => {
    const readOnly = request.permission === "read-only";
    const own = Object.keys(request.own ?? {}).length > 0 && request.scratch;
    return [
      "-p", "--output-format", "stream-json", "--verbose",
      ...request.extra,
      "--settings", own ? join(request.scratch!, CLAUDE_SETTINGS) : JSON.stringify(NO_ATTRIBUTION),
      ...(request.session ? ["--resume", request.session] : []),
      ...(request.model ? ["--model", request.model] : []),
      "--append-system-prompt", request.instructions,
      ...(request.tools ? ["--mcp-config", JSON.stringify({ mcpServers: { ticket: { type: "stdio", ...request.tools } } })] : []),
      "--strict-mcp-config",
      ...(readOnly ? ["--tools", CLAUDE_READ_ONLY_TOOLS.join(",")] : []),
      ...(readOnly || request.tools ? ["--allowedTools", ...(readOnly ? CLAUDE_READ_ONLY_RULES : []), ...(request.tools ? ["mcp__ticket"] : [])] : []),
      ...(request.blockedCommands.length ? ["--disallowedTools", ...request.blockedCommands.flatMap((name) => [`Bash(${name})`, `Bash(${name} *)`])] : []),
      ...(readOnly ? ["--permission-mode", "dontAsk"] : request.permission === "yolo" ? ["--dangerously-skip-permissions"] : ["--permission-mode", "auto"]),
      "--permission-prompts", "none"
    ];
  },
  prepare(request) {
    if (!request.scratch || !Object.keys(request.own ?? {}).length) return {};
    writeFileSync(join(request.scratch, CLAUDE_SETTINGS), JSON.stringify({ ...NO_ATTRIBUTION, env: request.own }), { mode: 0o600 });
    return {};
  },
  read(event, turn) {
    const type = event.type;
    if (type === "system" && event.subtype === "init") {
      turn.session = str(event.session_id) ?? turn.session;
      turn.model = str(event.model) ?? turn.model;
      const server = list(event.mcp_servers).map(obj).find((item) => item.name === "ticket");
      if (server && server.status !== "connected") turn.toolsDown = String(server.status ?? "missing");
      return;
    }
    if (type === "system" && event.subtype === "api_retry") {
      turn.error = `API error ${String(event.error_status ?? "")} ${String(event.error ?? "")}`.trim();
      return;
    }
    if (type === "assistant") {
      // Each content block of a message comes as its own event with the message's id.
      const message = obj(event.message);
      const id = str(message.id);
      if (!id || id !== turn.message) turn.steps += 1;
      turn.message = id;
      if (id && message.usage) (turn.messages ??= {})[id] = claudeUsage(obj(message.usage));
      for (const block of list(message.content).map(obj)) {
        if (block.type === "tool_use") turn.toolCalls += 1;
        if (block.type === "text" && str(block.text)?.trim()) turn.text = String(block.text);
      }
      return;
    }
    if (type !== "result") return;
    turn.session = str(event.session_id) ?? turn.session;
    turn.usage = { ...claudeUsage(obj(event.usage)), ...(typeof event.total_cost_usd === "number" ? { costUsd: event.total_cost_usd } : {}) };
    // The model of the turn is the one that used the most output tokens, when it delegated to others.
    const models = Object.entries(obj(event.modelUsage)).sort(([, a], [, b]) => num(obj(b).outputTokens) - num(obj(a).outputTokens));
    if (models[0]) turn.model = models[0][0];
    const words = str(event.result) ?? "";
    if (event.is_error === true || event.subtype !== "success") {
      turn.error = [words, ...list(event.errors).map(String)].filter((item) => item.trim()).join("; ") || String(event.subtype ?? "error");
      return;
    }
    turn.text = words || turn.text;
    turn.done = true;
  },
  signedIn: {
    args: ["auth", "status", "--json"],
    check: (code, stdout) => {
      try {
        const status = JSON.parse(stdout) as { loggedIn?: unknown; apiProvider?: unknown };
        return status.loggedIn === true || (typeof status.apiProvider === "string" && status.apiProvider !== "firstParty");
      } catch { return code === 0; }
    },
    login: "auth login"
  },
  // A Claude Code session, such as the desktop app, gives its tools its own session and the provider it manages; a
  // harness started under it would take them and not find the account it signs in with.
  unset: ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SESSION_ATTENDED",
    "CLAUDE_CODE_HOST_SESSION_ID", "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST", "CLAUDE_CODE_HOST_AUTH_ENV_VAR", "CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH",
    "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_CODE_MESSAGING_TOKEN", "CLAUDE_CODE_SIMPLE"],
  lost: (output) => output.includes("No conversation found with session ID"),
  readOnly: "Claude Code runs in its dontAsk mode with only Read, Grep, Glob and git's status, diff, log and show allowed: it cannot edit files, run other commands or reach MCP servers.",
  permissionFlags: ["--dangerously-skip-permissions", "--allow-dangerously-skip-permissions", "--permission-mode", "--tools",
    "--allowedTools", "--allowed-tools", "--disallowedTools", "--disallowed-tools", "--mcp-config", "--settings", "--add-dir"],
  settle(turn) {
    const messages = Object.values(turn.messages ?? {});
    if (turn.usage || !messages.length) return;
    const sum = (field: "inputTokens" | "outputTokens" | "cachedInputTokens" | "cacheCreationInputTokens" | "reasoningOutputTokens") =>
      messages.reduce((total, usage) => total + (usage[field] ?? 0), 0);
    turn.usage = { inputTokens: sum("inputTokens"), outputTokens: sum("outputTokens"), cachedInputTokens: sum("cachedInputTokens"),
      cacheCreationInputTokens: sum("cacheCreationInputTokens"), reasoningOutputTokens: sum("reasoningOutputTokens"), partial: true };
  }
};

/**
 * Codex: `codex exec --json`, the ticket tools as `mcp_servers.ticket` approved to run without asking, and Swarm's
 * instructions as its developer instructions. Its workspace-write sandbox keeps the workspace's own git metadata
 * read-only, so a worker in it cannot commit unless someone approves each commit: live trials ended blocked with approvals
 * off, and with `--approve-for-me` when the provider did not serve Codex's reviewer or the model did not ask it. A ticket's
 * work is commits, so full-auto runs without that sandbox and with approvals off, as Swarm's own worker runs as the OS
 * user; yolo bypasses approvals and the sandbox outright, and read-only is its read-only sandbox.
 */
const CODEX: HarnessKind = {
  label: "Codex",
  program: "codex",
  protocol: "openai-responses",
  cachedInInput: true,
  tool: mcpTool,
  args: (request) => {
    const config = (key: string, value: string | number | boolean | readonly string[]) => ["-c", `${key}=${toml(value)}`];
    const server = "mcp_servers.ticket";
    const tools = request.tools;
    const env = Object.entries(tools?.env ?? {}).filter(([name]) => VARIABLE.test(name));
    return [
      "exec", ...request.extra, "--json", "--skip-git-repo-check", "-C", request.directory,
      ...(request.model ? ["-m", request.model] : []),
      ...(request.permission === "yolo" ? ["--dangerously-bypass-approvals-and-sandbox"]
        : ["-s", request.permission === "read-only" ? "read-only" : "danger-full-access", ...config("approval_policy", "never")]),
      ...config("developer_instructions", request.instructions),
      ...(tools ? [
        ...config(`${server}.command`, tools.command),
        ...config(`${server}.args`, tools.args),
        ...env.flatMap(([name, value]) => config(`${server}.env.${name}`, value)),
        ...config(`${server}.env_vars`, request.variables.filter((name) => VARIABLE.test(name) && !(name in tools.env))),
        ...config(`${server}.default_tools_approval_mode`, "approve"),
        ...config(`${server}.startup_timeout_sec`, 60),
        ...config(`${server}.tool_timeout_sec`, 120)
      ] : []),
      ...(request.session ? ["resume", request.session] : []),
      "-"
    ];
  },
  read(event, turn) {
    const type = event.type;
    if (type === "thread.started") { turn.session = str(event.thread_id) ?? turn.session; return; }
    if (type === "turn.completed") {
      const usage = obj(event.usage);
      turn.usage = {
        inputTokens: num(usage.input_tokens), outputTokens: num(usage.output_tokens),
        cachedInputTokens: num(usage.cached_input_tokens), cacheCreationInputTokens: num(usage.cache_write_input_tokens),
        reasoningOutputTokens: num(usage.reasoning_output_tokens)
      };
      turn.done = true;
      return;
    }
    if (type === "turn.failed") { turn.error = str(obj(event.error).message) ?? "The turn failed"; return; }
    // A top-level error is how Codex reports a retry as well as a failure; the turn's end says which it was.
    if (type === "error") { turn.error = str(event.message) ?? turn.error; return; }
    if (type !== "item.completed") return;
    // Items of type "error" are warnings, such as about the configuration; the turn goes on.
    const item = obj(event.item);
    if (item.type === "agent_message") {
      turn.steps += 1;
      if (str(item.text)?.trim()) turn.text = String(item.text);
    } else if (item.type !== "reasoning" && item.type !== "error" && item.type !== "todo_list") {
      turn.toolCalls += 1;
    }
  },
  signedIn: { args: ["login", "status"], check: (code) => code === 0, login: "login" },
  unset: ["CODEX_THREAD_ID", "CODEX_SANDBOX", "CODEX_SANDBOX_NETWORK_DISABLED"],
  lost: (output) => output.includes("no rollout found for thread id"),
  readOnly: "Codex runs in its read-only sandbox with approvals off: its commands cannot write files, but MCP servers from your Codex configuration run outside the sandbox.",
  permissionFlags: ["-s", "--sandbox", "--full-auto", "--dangerously-bypass-approvals-and-sandbox", "--yolo", "-a", "--ask-for-approval", "--add-dir"],
  settle(turn, { env }) {
    if (!turn.model && turn.session) turn.model = codexModel(env.CODEX_HOME || join(homedir(), ".codex"), turn.session);
  }
};

/**
 * The model of a Codex session, which its events do not name: its session file records it with each turn. The file is
 * under the local date the session started, which a thread id (a version 7 UUID) carries in its first 48 bits.
 */
function codexModel(home: string, thread: string): string | undefined {
  const started = Number.parseInt(thread.replace(/-/g, "").slice(0, 12), 16);
  if (!Number.isFinite(started)) return undefined;
  for (const offset of [0, -1, 1]) {
    const day = new Date(started + offset * 86_400_000);
    const directory = join(home, "sessions", String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, "0"), String(day.getDate()).padStart(2, "0"));
    try {
      const file = readdirSync(directory).find((name) => name.startsWith("rollout-") && name.endsWith(`${thread}.jsonl`));
      if (!file) continue;
      const contexts = readFileSync(join(directory, file), "utf8").split("\n").filter((line) => line.startsWith("{") && line.includes("\"turn_context\""))
        .map((line) => JSON.parse(line) as { type?: unknown; payload?: { model?: unknown } }).filter((entry) => entry.type === "turn_context");
      const model = contexts.at(-1)?.payload?.model;
      return typeof model === "string" ? model : undefined;
    } catch { /* No session directory for that day, or a file being written; the model stays unknown. */ }
  }
  return undefined;
}

/**
 * Adds the ticket tools to the project-level `.kimi-code/mcp.json` in `directory`, keeping what is there, and returns how
 * to put the file back as it was.
 */
function addKimiTools(directory: string, tools: ToolsServer): () => void {
  const folder = join(directory, ".kimi-code");
  const file = join(folder, "mcp.json");
  const hadFolder = existsSync(folder);
  let before: string | undefined;
  try { before = readFileSync(file, "utf8"); } catch { before = undefined; }
  let config: Event = {};
  if (before?.trim()) {
    try { config = obj(JSON.parse(before)); } catch {
      throw new HarnessSetupError(`${file} is not valid JSON, so Swarm cannot add the ticket tools to it for Kimi Code: fix or remove it, then retry the ticket.`);
    }
  }
  mkdirSync(folder, { recursive: true });
  const servers = { ...obj(config.mcpServers), ticket: { command: tools.command, args: tools.args, env: tools.env, toolTimeoutMs: 120_000 } };
  writeFileSync(file, `${JSON.stringify({ ...config, mcpServers: servers }, null, 2)}\n`);
  return () => {
    if (before !== undefined) { writeFileSync(file, before); return; }
    rmSync(file, { force: true });
    if (!hadFolder) try { rmdirSync(folder); } catch { /* Kimi left something else there. */ }
  };
}

/** Whether Kimi Code has a model it can call: a provider with a key, or a Kimi account whose token file holds a token. */
function kimiSignedIn(code: number, stdout: string, env: NodeJS.ProcessEnv): boolean {
  if (env.KIMI_MODEL_NAME && env.KIMI_MODEL_API_KEY) return true;
  if (code !== 0) return false;
  let providers: Event;
  try { providers = obj(obj(JSON.parse(stdout)).providers); } catch { return false; }
  return Object.values(providers).map(obj).some((provider) => {
    if (str(provider.apiKey) || Object.values(obj(provider.env)).some((value) => typeof value === "string" && value)) return true;
    const variable = str(provider.apiKeyEnv);
    if (variable && env[variable]) return true;
    const key = str(obj(provider.oauth).key);
    if (!key) return false;
    try {
      const token = obj(JSON.parse(readFileSync(join(kimiHome(env), "credentials", `${basename(key.replace(/^oauth\//, ""))}.json`), "utf8")));
      return !!(str(token.access_token) || str(token.refresh_token));
    } catch { return false; }
  });
}

/** The Kimi Code session a turn ran in: the one it named, else the newest one started in its directory during the turn. */
function kimiSession(home: string, directory: string, started: number, id?: string): { id: string; dir: string } | undefined {
  let lines: string[];
  try { lines = readFileSync(join(home, "session_index.jsonl"), "utf8").split("\n"); } catch { return undefined; }
  let cwd = directory;
  try { cwd = realpathSync(directory); } catch { /* A directory that is gone matches no session. */ }
  const entries = lines.flatMap((line) => {
    try {
      const entry = obj(JSON.parse(line));
      return str(entry.sessionId) && str(entry.sessionDir) ? [{ id: String(entry.sessionId), dir: String(entry.sessionDir), workDir: str(entry.workDir) }] : [];
    } catch { return []; }
  }).reverse();
  if (id) return entries.find((entry) => entry.id === id);
  const created = (dir: string): number => {
    try { return num(obj(JSON.parse(readFileSync(join(dir, "state.json"), "utf8"))).createdAt); } catch { return 0; }
  };
  return entries.find((entry) => entry.workDir === cwd && created(entry.dir) >= started - 1000);
}

/** A Kimi Code session's token counts since `started`, from each agent's `usage.record` entries, and the main agent's model. */
function kimiUsage(dir: string, started: number): { usage: HarnessUsage; model?: string } | undefined {
  let agents: string[];
  try { agents = readdirSync(join(dir, "agents")); } catch { return undefined; }
  const usage: HarnessUsage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheCreationInputTokens: 0 };
  let model: string | undefined;
  let found = false;
  for (const agent of agents) {
    let text: string;
    try { text = readFileSync(join(dir, "agents", agent, "wire.jsonl"), "utf8"); } catch { continue; }
    for (const line of text.split("\n")) {
      if (!line.includes("\"usage.record\"")) continue;
      let record: Event;
      try { record = obj(JSON.parse(line)); } catch { continue; }
      if (record.type !== "usage.record" || num(record.time) < started) continue;
      const counts = obj(record.usage);
      usage.inputTokens += num(counts.inputOther);
      usage.outputTokens += num(counts.output);
      usage.cachedInputTokens += num(counts.inputCacheRead);
      usage.cacheCreationInputTokens += num(counts.inputCacheCreation);
      found = true;
      if (agent === "main") model = str(record.model) ?? model;
    }
  }
  return found ? { usage, ...(model ? { model } : {}) } : undefined;
}

/**
 * Kimi Code: `kimi --prompt <prompt> --output-format stream-json`, which runs in Kimi's own auto permission mode (Never
 * Ask) and prints one JSON line per assistant message (its text and tool calls), tool result and notice; the session id
 * comes in the closing `session.resume_hint` notice, which only a completed turn prints. It has no flag for an MCP server
 * or extra instructions: a new session starts with an agent file in the turn's scratch directory (kimiAgent), and a resumed
 * one keeps the agent it started with. A ticket's turn adds the ticket tools to the project-level `.kimi-code/mcp.json` of
 * its directory and puts the file back afterwards, and trusts the directory for that process (`KIMI_CODE_TRUST_WORKSPACE`),
 * without which a headless run skips project-level servers. Token counts are not in its events but in the session's wire
 * files. Blocked commands are not passed on: Kimi's command rules live only in its own config.toml.
 */
const KIMI: HarnessKind = {
  label: "Kimi Code",
  program: "kimi",
  protocol: "openai-chat-completions",
  tool: mcpTool,
  promptArgument: true,
  args: (request) => [
    "--prompt", request.prompt ?? "", "--output-format", "stream-json",
    ...request.extra,
    ...(request.session ? ["--session", request.session] : request.scratch ? ["--agent-file", join(request.scratch, KIMI_AGENT)] : []),
    ...(request.model ? ["--model", request.model] : [])
  ],
  prepare(request) {
    if (!request.session && request.scratch) writeFileSync(join(request.scratch, KIMI_AGENT), kimiAgent(request), { mode: 0o600 });
    if (!request.tools) return {};
    return { env: { KIMI_CODE_TRUST_WORKSPACE: "1" }, undo: addKimiTools(request.directory, request.tools) };
  },
  read(event, turn) {
    if (event.role === "assistant") {
      turn.steps += 1;
      turn.toolCalls += list(event.tool_calls).length;
      if (str(event.content)?.trim()) turn.text = String(event.content);
      return;
    }
    if (event.role !== "meta") return;
    if (event.type === "session.resume_hint") {
      turn.session = str(event.session_id) ?? turn.session;
      turn.done = true;
    } else if (event.type === "turn.step.retrying") {
      turn.error = [str(event.error_name), str(event.error_message)].filter(Boolean).join(": ") || "A model request failed";
    }
  },
  signedIn: { args: ["provider", "list", "--json"], check: kimiSignedIn, login: "login" },
  unset: [],
  lost: (output) => /Session "[^"]*" not found/.test(output),
  detail: (stderr) => [...stderr.matchAll(/failed to run prompt: (.+)/g)].at(-1)?.[1]?.trim(),
  readOnly: "Kimi Code's session starts with an agent that has only Read, Grep, Glob, ReadMediaFile, TodoList, WebSearch and FetchURL: it cannot edit files, run commands or start subagents.",
  permissionFlags: ["--yolo", "-y", "--yes", "--auto", "--auto-approve", "--plan", "--agent", "--agent-file", "--add-dir"],
  settle(turn, { env, directory, started }) {
    const session = kimiSession(kimiHome(env), directory, started, turn.session);
    if (!session) return;
    turn.session ??= session.id;
    const counted = kimiUsage(session.dir, started);
    if (!counted) return;
    turn.usage = counted.usage;
    turn.model ??= counted.model;
  }
};

/**
 * OpenCode: `opencode run --format json` with the prompt on standard input. Swarm's part of its configuration comes in
 * `OPENCODE_CONFIG_CONTENT`, which OpenCode merges above the user's and the project's config for that process: the ticket
 * tools as the local MCP server `ticket` (whose tools it names `ticket_<tool>`), Swarm's instructions as an instructions
 * file in the turn's scratch directory, and an agent `swarm` with the turn's permissions, which every turn names (a resumed
 * session would otherwise go on with OpenCode's default agent). full-auto and yolo allow everything but the blocked
 * commands, with `--auto` for whatever would still ask; read-only allows reading, searching and git's read-only commands,
 * and without `--auto` OpenCode rejects whatever would ask. Its error events say only "Unexpected server error", so turns
 * print its error log on standard error, which holds the cause. Its events name no model: settle reads it from
 * `opencode export`.
 */
const OPENCODE: HarnessKind = {
  label: "OpenCode",
  program: "opencode",
  protocol: "openai-chat-completions",
  tool: (name) => `ticket_${name}`,
  args: (request) => [
    "run", "--format", "json", ...request.extra, "--print-logs", "--log-level", "ERROR", "--agent", OPENCODE_AGENT,
    ...(request.session ? ["--session", request.session] : []),
    ...(request.model ? ["--model", request.model] : []),
    ...(request.permission === "read-only" ? [] : ["--auto"])
  ],
  prepare(request, env) {
    let own: Event = {};
    try { own = obj(JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? "{}")); } catch { /* Not JSON: OpenCode would refuse it too, and Swarm's replaces it. */ }
    const instructions = join(request.scratch!, OPENCODE_INSTRUCTIONS);
    writeFileSync(instructions, request.instructions, { mode: 0o600 });
    const blocked = Object.fromEntries(request.blockedCommands.flatMap((name) => [[name, "deny"], [`${name} *`, "deny"]]));
    const permission = request.permission === "read-only" ? OPENCODE_READ_ONLY : { "*": "allow", question: "deny", bash: { "*": "allow", ...blocked } };
    const config = {
      ...own,
      ...(request.tools ? { mcp: { ...obj(own.mcp), ticket: { type: "local", command: [request.tools.command, ...request.tools.args],
        environment: request.tools.env, enabled: true, timeout: 120_000 } } } : {}),
      instructions: [...list(own.instructions), instructions],
      agent: { ...obj(own.agent), [OPENCODE_AGENT]: { mode: "primary", description: "Swarm's worker for this session", permission } }
    };
    return { env: { OPENCODE_CONFIG_CONTENT: JSON.stringify(config) } };
  },
  read(event, turn) {
    turn.session = str(event.sessionID) ?? turn.session;
    const part = obj(event.part);
    if (event.type === "step_start") { turn.steps += 1; return; }
    if (event.type === "tool_use") { turn.toolCalls += 1; return; }
    if (event.type === "text") {
      if (str(part.text)?.trim()) turn.text = String(part.text);
      return;
    }
    if (event.type === "step_finish") {
      // Each model call reports its own tokens and cost; a step that called tools is followed by another.
      const tokens = obj(part.tokens);
      const cache = obj(tokens.cache);
      const usage = turn.usage ?? { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheCreationInputTokens: 0, reasoningOutputTokens: 0, costUsd: 0 };
      usage.inputTokens += num(tokens.input);
      usage.outputTokens += num(tokens.output);
      usage.cachedInputTokens += num(cache.read);
      usage.cacheCreationInputTokens += num(cache.write);
      usage.reasoningOutputTokens = (usage.reasoningOutputTokens ?? 0) + num(tokens.reasoning);
      usage.costUsd = (usage.costUsd ?? 0) + num(part.cost);
      turn.usage = usage;
      turn.done = part.reason !== "tool-calls";
      return;
    }
    if (event.type === "error") {
      const error = obj(event.error);
      turn.error = str(obj(error.data).message) ?? str(error.name) ?? "OpenCode reported an error";
      turn.done = false;
    }
  },
  signedIn: {
    args: ["auth", "list"],
    check: (code, stdout) => code === 0 && /\b[1-9]\d* (credentials?|environment variables?)\b/.test(stripAnsi(stdout)),
    login: "auth login"
  },
  unset: [],
  lost: (output) => output.includes("Session not found"),
  detail: (stderr) => [...stderr.matchAll(/level=ERROR .*?\berror="((?:[^"\\]|\\.)*)"/g)].at(-1)?.[1]?.replace(/\\(.)/g, "$1"),
  readOnly: "OpenCode's agent allows only reading, searching, the web and git's status, diff, log and show: edits, other commands, subagents and MCP tools are denied, and it rejects whatever would ask.",
  permissionFlags: ["--auto", "--yolo", "--dangerously-skip-permissions", "--agent"],
  async settle(turn, { command, env }) {
    if (turn.model || !turn.session) return;
    try {
      const { stdout } = await exec(command, ["export", turn.session], { env, timeout: CHECK_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
      const messages = list(obj(JSON.parse(stdout)).messages).map((message) => obj(obj(message).info));
      const last = [...messages].reverse().find((info) => info.role === "assistant" && str(info.modelID));
      if (!last) return;
      const provider = str(last.providerID) ?? "";
      turn.model = provider ? `${provider}/${String(last.modelID)}` : String(last.modelID);
      turn.protocol = providerProtocol(provider);
    } catch { /* The session's model stays unknown; its usage is still recorded. */ }
  }
};

/** The kinds of harness Swarm drives; a profile names one. */
export const HARNESS_KINDS = { claude: CLAUDE, codex: CODEX, kimi: KIMI, opencode: OPENCODE } satisfies Record<string, HarnessKind>;

export type HarnessKindId = keyof typeof HARNESS_KINDS;
