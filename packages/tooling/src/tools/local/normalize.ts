import type { SwarmDirectoryAction, ToolAction } from "@swarm/protocol";
import { isRecord } from "./json-notebook-tools.js";

const AGENT_TOOL_DEFAULT_CAPABILITY = "code.research";

/** The sections SwarmDirectory answers one of, as the directory names them (src/directory/types.ts). */
const SWARM_DIRECTORY_SECTIONS: readonly string[] = ["nodes", "harnesses", "tools", "sources", "commands"] satisfies readonly NonNullable<SwarmDirectoryAction["section"]>[];

export function normalizeToolAction(inputs: Record<string, unknown>, capability?: string): ToolAction {
  const rawAction = String(inputs.action ?? capability ?? "").trim();
  const action = isRunCommandAlias(rawAction)
    ? runCommandAliasTarget(inputs.command)
    : normalizeActionName(rawAction);
  const isVisibleAgentAction = rawAction === "Agent" || rawAction === "Task";
  if (action === "file.read") {
    return {
      type: "file.read",
      path: optionalStringInput(inputs.file_path ?? inputs.filePath ?? inputs.path),
      paths: stringArrayInput(inputs.paths),
      startLine: numberInput(inputs.startLine ?? inputs.start_line ?? inputs.start),
      endLine: numberInput(inputs.endLine ?? inputs.end_line ?? inputs.end),
      offset: numberInput(inputs.offset),
      limit: numberInput(inputs.limit),
      maxBytes: numberInput(inputs.maxBytes ?? inputs.max_bytes)
    };
  }
  if (action === "file.list") {
    return {
      type: "file.list",
      root: stringInput(inputs.root || inputs.path || "."),
      maxFiles: numberInput(inputs.maxFiles ?? inputs.max_files),
      maxDepth: numberInput(inputs.maxDepth ?? inputs.max_depth)
    };
  }
  if (action === "file.glob") {
    return {
      type: "file.glob",
      root: stringInput(inputs.root || inputs.path || "."),
      pattern: stringInput(inputs.pattern || inputs.glob || "**/*"),
      maxResults: numberInput(inputs.maxResults ?? inputs.max_results),
      maxDepth: numberInput(inputs.maxDepth ?? inputs.max_depth)
    };
  }
  if (action === "file.grep") {
    return {
      type: "file.grep",
      root: stringInput(inputs.root || inputs.path || "."),
      pattern: stringInput(inputs.pattern || inputs.query),
      include: optionalStringInput(inputs.include ?? inputs.glob),
      maxMatches: numberInput(inputs.maxMatches ?? inputs.max_matches ?? inputs.head_limit),
      contextLines: numberInput(inputs.contextLines ?? inputs.context_lines ?? inputs.context ?? inputs["-C"])
    };
  }
  if (action === "file.stat") {
    return { type: "file.stat", path: stringInput(inputs.path) };
  }
  if (action === "file.resolve") {
    return { type: "file.resolve", path: requiredStringInput(inputs.path, "file.resolve requires path") };
  }
  if (action === "file.write") {
    return { type: "file.write", path: requiredStringInput(inputs.file_path ?? inputs.filePath ?? inputs.path, "file.write requires path"), content: stringInput(inputs.content) };
  }
  if (action === "file.edit") {
    return {
      type: "file.edit",
      path: requiredStringInput(inputs.file_path ?? inputs.filePath ?? inputs.path, "file.edit requires path"),
      operation: String(inputs.operation ?? inputs.command ?? "str_replace") === "insert" ? "insert" : "str_replace",
      oldText: optionalStringInput(inputs.old_string ?? inputs.oldText ?? inputs.old_text ?? inputs.oldString ?? inputs.old_string),
      newText: optionalStringInput(inputs.new_string ?? inputs.newText ?? inputs.new_text ?? inputs.newString ?? inputs.new_string),
      replaceAll: inputs.replaceAll === true || inputs.replace_all === true || inputs.replaceAll === "true" || inputs.replace_all === "true",
      line: numberInput(inputs.line ?? inputs.insertLine ?? inputs.insert_line),
      content: optionalStringInput(inputs.content ?? inputs.insertText ?? inputs.insert_text)
    };
  }
  if (action === "file.mkdir") {
    return {
      type: "file.mkdir",
      path: requiredStringInput(inputs.path, "file.mkdir requires path"),
      recursive: inputs.recursive !== false && inputs.recursive !== "false"
    };
  }
  if (action === "file.move") {
    return {
      type: "file.move",
      source: requiredStringInput(inputs.source ?? inputs.from ?? inputs.src, "file.move requires source"),
      destination: requiredStringInput(inputs.destination ?? inputs.to ?? inputs.dest, "file.move requires destination"),
      overwrite: inputs.overwrite === true || inputs.overwrite === "true"
    };
  }
  if (action === "file.copy") {
    return {
      type: "file.copy",
      source: requiredStringInput(inputs.source ?? inputs.from ?? inputs.src, "file.copy requires source"),
      destination: requiredStringInput(inputs.destination ?? inputs.to ?? inputs.dest, "file.copy requires destination"),
      overwrite: inputs.overwrite === true || inputs.overwrite === "true",
      recursive: inputs.recursive === true || inputs.recursive === "true"
    };
  }
  if (action === "file.delete") {
    return {
      type: "file.delete",
      path: requiredStringInput(inputs.path, "file.delete requires path"),
      recursive: inputs.recursive === true || inputs.recursive === "true"
    };
  }
  if (action === "file.patch") {
    return {
      type: "file.patch",
      path: requiredStringInput(inputs.path, "file.patch requires path"),
      hunks: patchHunksInput(inputs.hunks ?? inputs.replacements ?? inputs.patch)
    };
  }
  if (action === "json.read") {
    return {
      type: "json.read",
      path: requiredStringInput(inputs.path, "json.read requires path"),
      pointer: optionalStringInput(inputs.pointer ?? inputs.jsonPointer ?? inputs.json_pointer)
    };
  }
  if (action === "json.edit") {
    return {
      type: "json.edit",
      path: requiredStringInput(inputs.path, "json.edit requires path"),
      operation: jsonEditOperationInput(inputs.operation ?? inputs.command),
      pointer: requiredStringInput(inputs.pointer ?? inputs.jsonPointer ?? inputs.json_pointer, "json.edit requires pointer"),
      value: inputs.value
    };
  }
  if (action === "todo.write") {
    return {
      type: "todo.write",
      todos: todoListInput(inputs.todos)
    };
  }
  if (action === "blackboard.write") {
    return {
      type: "blackboard.write",
      key: requiredStringInput(inputs.key, "BlackboardWrite requires key"),
      value: inputs.value ?? inputs.content,
      entryType: blackboardEntryTypeInput(inputs.entryType ?? inputs.entry_type ?? inputs.type),
      visibility: blackboardVisibilityInput(inputs.visibility),
      tags: stringListInput(inputs.tags),
      sessionId: optionalStringInput(inputs.sessionId ?? inputs.session_id),
      taskId: optionalStringInput(inputs.taskId ?? inputs.task_id)
    };
  }
  if (action === "blackboard.read") {
    const entryId = optionalStringInput(inputs.entryId ?? inputs.entry_id);
    const key = optionalStringInput(inputs.key);
    if (!entryId && !key) {
      throw new Error("BlackboardRead requires entry_id or key");
    }
    return {
      type: "blackboard.read",
      entryId,
      key,
      sessionId: optionalStringInput(inputs.sessionId ?? inputs.session_id),
      limit: numberInput(inputs.limit)
    };
  }
  if (action === "blackboard.search") {
    return {
      type: "blackboard.search",
      query: optionalStringInput(inputs.query),
      entryType: optionalBlackboardEntryTypeInput(inputs.entryType ?? inputs.entry_type ?? inputs.type),
      tag: optionalStringInput(inputs.tag),
      keyPrefix: optionalStringInput(inputs.keyPrefix ?? inputs.key_prefix),
      taskId: optionalStringInput(inputs.taskId ?? inputs.task_id),
      agentId: optionalStringInput(inputs.agentId ?? inputs.agent_id),
      sessionId: optionalStringInput(inputs.sessionId ?? inputs.session_id),
      limit: numberInput(inputs.limit)
    };
  }
  if (action === "blackboard.list") {
    return {
      type: "blackboard.list",
      entryType: optionalBlackboardEntryTypeInput(inputs.entryType ?? inputs.entry_type ?? inputs.type),
      tag: optionalStringInput(inputs.tag),
      keyPrefix: optionalStringInput(inputs.keyPrefix ?? inputs.key_prefix),
      taskId: optionalStringInput(inputs.taskId ?? inputs.task_id),
      agentId: optionalStringInput(inputs.agentId ?? inputs.agent_id),
      sessionId: optionalStringInput(inputs.sessionId ?? inputs.session_id),
      limit: numberInput(inputs.limit)
    };
  }
  if (action === "shell.exec") {
    return {
      type: "shell.exec",
      command: stringInput(inputs.command),
      cwd: optionalStringInput(inputs.cwd),
      timeoutMs: numberInput(inputs.timeoutMs ?? inputs.timeout_ms ?? inputs.timeout),
      maxOutputBytes: numberInput(inputs.maxOutputBytes ?? inputs.max_output_bytes),
      runInBackground: booleanInput(inputs.runInBackground ?? inputs.run_in_background ?? inputs.background),
      description: optionalStringInput(inputs.description),
      maxLogBytes: numberInput(inputs.maxLogBytes ?? inputs.max_log_bytes)
    };
  }
  if (action === "exec") {
    return {
      type: "exec",
      command: stringInput(inputs.command),
      cwd: optionalStringInput(inputs.cwd),
      timeoutMs: numberInput(inputs.timeoutMs ?? inputs.timeout_ms ?? inputs.timeout),
      maxOutputBytes: numberInput(inputs.maxOutputBytes ?? inputs.max_output_bytes),
      runInBackground: booleanInput(inputs.runInBackground ?? inputs.run_in_background ?? inputs.background),
      description: optionalStringInput(inputs.description),
      maxLogBytes: numberInput(inputs.maxLogBytes ?? inputs.max_log_bytes)
    };
  }
  if (action === "process.start") {
    return {
      type: "process.start",
      command: stringInput(inputs.command),
      cwd: optionalStringInput(inputs.cwd),
      description: optionalStringInput(inputs.description),
      timeoutMs: numberInput(inputs.timeoutMs ?? inputs.timeout_ms ?? inputs.timeout),
      maxLogBytes: numberInput(inputs.maxLogBytes ?? inputs.max_log_bytes)
    };
  }
  if (action === "process.status") {
    return {
      type: "process.status",
      processId: optionalStringInput(inputs.processId ?? inputs.process_id ?? inputs.id),
      sessionId: optionalStringInput(inputs.sessionId ?? inputs.session_id)
    };
  }
  if (action === "process.list") {
    return {
      type: "process.list",
      sessionId: optionalStringInput(inputs.sessionId ?? inputs.session_id),
      status: processStatusInput(inputs.status),
      limit: numberInput(inputs.limit)
    };
  }
  if (action === "process.tail") {
    return {
      type: "process.tail",
      processId: requiredStringInput(inputs.processId ?? inputs.process_id ?? inputs.id, "process.tail requires processId"),
      sessionId: optionalStringInput(inputs.sessionId ?? inputs.session_id),
      lines: numberInput(inputs.lines ?? inputs.limit),
      maxBytes: numberInput(inputs.maxBytes ?? inputs.max_bytes)
    };
  }
  if (action === "process.grep") {
    return {
      type: "process.grep",
      processId: requiredStringInput(inputs.processId ?? inputs.process_id ?? inputs.id, "process.grep requires processId"),
      sessionId: optionalStringInput(inputs.sessionId ?? inputs.session_id),
      pattern: requiredStringInput(inputs.pattern ?? inputs.query, "process.grep requires pattern"),
      maxMatches: numberInput(inputs.maxMatches ?? inputs.max_matches ?? inputs.head_limit),
      contextLines: numberInput(inputs.contextLines ?? inputs.context_lines ?? inputs.context)
    };
  }
  if (action === "process.stop") {
    return {
      type: "process.stop",
      processId: requiredStringInput(inputs.processId ?? inputs.process_id ?? inputs.id, "process.stop requires processId"),
      sessionId: optionalStringInput(inputs.sessionId ?? inputs.session_id)
    };
  }
  if (action === "web.search") {
    return {
      type: "web.search",
      query: stringInput(inputs.query),
      allowed_domains: stringListInput(inputs.allowed_domains ?? inputs.allowedDomains ?? inputs.allowDomains),
      blocked_domains: stringListInput(inputs.blocked_domains ?? inputs.blockedDomains ?? inputs.blockDomains),
      maxUses: numberInput(inputs.maxUses ?? inputs.max_uses)
    };
  }
  if (action === "web.fetch") {
    return {
      type: "web.fetch",
      url: stringInput(inputs.url),
      prompt: optionalStringInput(inputs.prompt),
      timeoutMs: numberInput(inputs.timeoutMs ?? inputs.timeout_ms),
      maxBytes: numberInput(inputs.maxBytes ?? inputs.max_bytes)
    };
  }
  if (action === "notebook.edit") {
    return {
      type: "notebook.edit",
      notebookPath: requiredStringInput(inputs.notebook_path ?? inputs.notebookPath ?? inputs.path, "NotebookEdit requires notebook_path"),
      cellId: optionalStringInput(inputs.cell_id ?? inputs.cellId),
      newSource: optionalStringInput(inputs.new_source ?? inputs.newSource),
      cellType: notebookCellTypeInput(inputs.cell_type ?? inputs.cellType),
      editMode: notebookEditModeInput(inputs.edit_mode ?? inputs.editMode)
    };
  }
  if (action === "code.test") {
    return {
      type: "code.test",
      command: stringInput(inputs.command),
      cwd: optionalStringInput(inputs.cwd),
      timeoutMs: numberInput(inputs.timeoutMs ?? inputs.timeout_ms ?? inputs.timeout)
    };
  }
  if (action === "code.lint") {
    return {
      type: "code.lint",
      root: optionalStringInput(inputs.root ?? inputs.path),
      include: optionalStringInput(inputs.include)
    };
  }
  if (action === "code.build") {
    return {
      type: "code.build",
      command: stringInput(inputs.command),
      cwd: optionalStringInput(inputs.cwd),
      timeoutMs: numberInput(inputs.timeoutMs ?? inputs.timeout_ms ?? inputs.timeout),
      maxOutputBytes: numberInput(inputs.maxOutputBytes ?? inputs.max_output_bytes)
    };
  }
  if (action === "git.status") {
    return { type: "git.status", cwd: optionalStringInput(inputs.cwd) };
  }
  if (action === "git.diff") {
    return {
      type: "git.diff",
      cwd: optionalStringInput(inputs.cwd),
      staged: inputs.staged === true || inputs.staged === "true"
    };
  }
  if (action === "git.log") {
    return {
      type: "git.log",
      cwd: optionalStringInput(inputs.cwd),
      maxCommits: numberInput(inputs.maxCommits ?? inputs.max_commits)
    };
  }
  if (action === "git.branch") {
    const branchAction = String(inputs.operation ?? inputs.branchAction ?? inputs.branch_action ?? inputs.command ?? "list");
    return {
      type: "git.branch",
      cwd: optionalStringInput(inputs.cwd),
      action: branchAction === "create" ? "create" : branchAction === "switch" ? "switch" : "list",
      name: optionalStringInput(inputs.name)
    };
  }
  if (action === "git.show") {
    return {
      type: "git.show",
      cwd: optionalStringInput(inputs.cwd),
      revision: optionalStringInput(inputs.revision ?? inputs.rev ?? inputs.ref),
      path: optionalStringInput(inputs.path),
      maxOutputBytes: numberInput(inputs.maxOutputBytes ?? inputs.max_output_bytes)
    };
  }
  if (action === "package.install") {
    return {
      type: "package.install",
      command: stringInput(inputs.command),
      cwd: optionalStringInput(inputs.cwd),
      timeoutMs: numberInput(inputs.timeoutMs ?? inputs.timeout_ms ?? inputs.timeout)
    };
  }
  if (action === "package.info") {
    return {
      type: "package.info",
      cwd: optionalStringInput(inputs.cwd),
      manifest: optionalStringInput(inputs.manifest ?? inputs.path)
    };
  }
  if (action === "project.detect") {
    return {
      type: "project.detect",
      root: optionalStringInput(inputs.root ?? inputs.cwd ?? inputs.path)
    };
  }
  if (isLspActionType(action)) {
    return normalizeLspAction(action, inputs);
  }
  if (action === "agent.list") {
    return {
      type: "agent.list",
      parent_session_id: optionalStringInput(inputs.parent_session_id ?? inputs.parentSessionId ?? inputs.session_id ?? inputs.sessionId),
      status: agentWorkerStatusInput(inputs.status),
      limit: numberInput(inputs.limit)
    };
  }
  if (action === "agent.status") {
    return {
      type: "agent.status",
      worker_id: requiredStringInput(inputs.worker_id ?? inputs.workerId ?? inputs.agent_id ?? inputs.agentId, "agent.status requires worker_id")
    };
  }
  if (action === "agent.stop") {
    return {
      type: "agent.stop",
      worker_id: requiredStringInput(inputs.worker_id ?? inputs.workerId ?? inputs.agent_id ?? inputs.agentId, "agent.stop requires worker_id")
    };
  }
  if (action === "agent.continue") {
    return {
      type: "agent.continue",
      worker_id: requiredStringInput(inputs.worker_id ?? inputs.workerId ?? inputs.agent_id ?? inputs.agentId, "agent.continue requires worker_id"),
      message: requiredStringInput(inputs.message ?? inputs.prompt ?? inputs.instruction ?? inputs.task, "agent.continue requires message"),
      run_in_background: booleanInput(inputs.runInBackground ?? inputs.run_in_background)
    };
  }
  if (action === "agent.delegate") {
    const runInBackground = booleanInput(inputs.runInBackground ?? inputs.run_in_background);
    const preferredMode = agentInvocationModeInput(inputs.preferred_mode ?? inputs.invocation_mode ?? inputs.mode);
    return {
      type: "agent.delegate",
      capability: requiredStringInput(inputs.capability ?? inputs.subagent_type ?? inputs.agent_type ?? (isVisibleAgentAction ? AGENT_TOOL_DEFAULT_CAPABILITY : undefined), "agent.delegate requires capability"),
      task: requiredStringInput(inputs.task ?? inputs.prompt ?? inputs.description ?? inputs.objective, "agent.delegate requires task"),
      context: optionalStringInput(inputs.context),
      preferred_agent_spec_id: optionalStringInput(inputs.preferred_agent_spec_id ?? inputs.agent_spec_id ?? inputs.agent ?? inputs.subagent_type),
      preferred_mode: runInBackground === true ? "parallel" : preferredMode,
      run_in_background: runInBackground,
      file_scope: stringArrayInput(inputs.file_scope ?? inputs.fileScope ?? inputs.paths),
      harness: optionalStringInput(inputs.harness)
    };
  }
  if (action === "swarm.directory") {
    const section = optionalStringInput(inputs.section)?.trim() || undefined;
    if (section !== undefined && !SWARM_DIRECTORY_SECTIONS.includes(section)) {
      throw new Error(`SwarmDirectory section must be one of ${SWARM_DIRECTORY_SECTIONS.join(", ")}`);
    }
    return {
      type: "swarm.directory",
      ...(section ? { section: section as SwarmDirectoryAction["section"] } : {}),
      ...(booleanInput(inputs.refresh) ? { refresh: true } : {})
    };
  }
  if (action === "swarm.read") {
    const args = typeof inputs.args === "string" ? inputs.args.split(/\s+/).filter(Boolean) : stringArrayInput(inputs.args);
    return {
      type: "swarm.read",
      name: requiredStringInput(inputs.name ?? inputs.command, "SwarmRead requires name"),
      ...(args?.length ? { args } : {})
    };
  }
  if (action === "swarm.dispatch") {
    const on = optionalStringInput(inputs.on)?.trim();
    const harness = optionalStringInput(inputs.harness)?.trim();
    return {
      type: "swarm.dispatch",
      text: requiredStringInput(inputs.text ?? inputs.prompt ?? inputs.task, "Dispatch requires text"),
      ...(on ? { on } : {}),
      ...(harness ? { harness } : {})
    };
  }
  throw new Error(`Unsupported tool action: ${rawAction || "(empty)"}`);
}

function normalizeActionName(action: string): ToolAction["type"] {
  if (["Read", "read_file", "tool.file.read", "file.read"].includes(action)) {
    return "file.read";
  }
  if (["LS", "list_files", "tool.file.list", "file.list", "ls"].includes(action)) {
    return "file.list";
  }
  if (["Glob", "glob", "tool.file.glob", "file.glob"].includes(action)) {
    return "file.glob";
  }
  if (["Grep", "grep", "tool.file.grep", "file.grep"].includes(action)) {
    return "file.grep";
  }
  if (["stat", "tool.file.stat", "file.stat"].includes(action)) {
    return "file.stat";
  }
  if (["Write", "write_file", "tool.file.write", "file.write"].includes(action)) {
    return "file.write";
  }
  if (["Edit", "edit_file", "tool.file.edit", "file.edit"].includes(action)) {
    return "file.edit";
  }
  if (["Delete", "delete_file", "tool.file.delete", "file.delete"].includes(action)) {
    return "file.delete";
  }
  if (["TodoWrite", "todo", "todo_write", "todo.write", "tool.todo.write"].includes(action)) {
    return "todo.write";
  }
  if (["BlackboardWrite", "blackboard_write", "blackboard.write"].includes(action)) {
    return "blackboard.write";
  }
  if (["BlackboardRead", "blackboard_read", "blackboard.read"].includes(action)) {
    return "blackboard.read";
  }
  if (["BlackboardSearch", "blackboard_search", "blackboard.search"].includes(action)) {
    return "blackboard.search";
  }
  if (["BlackboardList", "blackboard_list", "blackboard.list"].includes(action)) {
    return "blackboard.list";
  }
  if (["AgentList", "agent_list", "agent.list", "agents.list"].includes(action)) {
    return "agent.list";
  }
  if (["AgentStatus", "agent_status", "agent.status", "worker.status"].includes(action)) {
    return "agent.status";
  }
  if (["AgentStop", "agent_stop", "agent.stop", "worker.stop"].includes(action)) {
    return "agent.stop";
  }
  if (["AgentContinue", "agent_continue", "agent.continue", "continue_agent", "worker.continue"].includes(action)) {
    return "agent.continue";
  }
  if (["Bash", "bash", "shell", "Shell", "RunCommand", "run_command", "run.command", "command", "tool.shell.exec", "shell.exec"].includes(action)) {
    return "shell.exec";
  }
  if (["ProcessStart", "process_start", "process.start", "background.start"].includes(action)) {
    return "process.start";
  }
  if (["ProcessStatus", "process_status", "process.status", "background.status"].includes(action)) {
    return "process.status";
  }
  if (["ProcessList", "process_list", "process.list", "background.list"].includes(action)) {
    return "process.list";
  }
  if (["ProcessTail", "process_tail", "process.tail", "background.tail"].includes(action)) {
    return "process.tail";
  }
  if (["ProcessGrep", "process_grep", "process.grep", "background.grep"].includes(action)) {
    return "process.grep";
  }
  if (["ProcessStop", "process_stop", "process.stop", "TaskStop", "KillShell", "background.stop"].includes(action)) {
    return "process.stop";
  }
  if (["WebSearch", "web_search", "web.search"].includes(action)) {
    return "web.search";
  }
  if (["WebFetch", "web_fetch", "web.fetch", "fetch"].includes(action)) {
    return "web.fetch";
  }
  if (["NotebookEdit", "notebook_edit", "notebook.edit"].includes(action)) {
    return "notebook.edit";
  }
  if (["code_test", "code.test", "run_tests", "run.test", "test"].includes(action)) {
    return "code.test";
  }
  if (["code_lint", "code.lint", "lint"].includes(action)) {
    return "code.lint";
  }
  if (["git_status", "git.status"].includes(action)) {
    return "git.status";
  }
  if (["git_diff", "git.diff"].includes(action)) {
    return "git.diff";
  }
  if (["git_log", "git.log"].includes(action)) {
    return "git.log";
  }
  if (["git_branch", "git.branch"].includes(action)) {
    return "git.branch";
  }
  if (["package_install", "package.install", "install"].includes(action)) {
    return "package.install";
  }
  if (["lsp_diagnostics", "lsp.diagnostics", "LspDiagnostics"].includes(action)) {
    return "lsp.diagnostics";
  }
  if (["lsp_hover", "lsp.hover", "LspHover"].includes(action)) {
    return "lsp.hover";
  }
  if (["lsp_definition", "lsp.definition", "LspDefinition"].includes(action)) {
    return "lsp.definition";
  }
  if (["lsp_references", "lsp.references", "LspReferences"].includes(action)) {
    return "lsp.references";
  }
  if (["lsp_document_symbols", "lsp.document_symbols", "LspDocumentSymbols"].includes(action)) {
    return "lsp.document_symbols";
  }
  if (["lsp_workspace_symbols", "lsp.workspace_symbols", "LspWorkspaceSymbols"].includes(action)) {
    return "lsp.workspace_symbols";
  }
  if (["lsp_completion", "lsp.completion", "LspCompletion"].includes(action)) {
    return "lsp.completion";
  }
  if (["lsp_code_actions", "lsp.code_actions", "LspCodeActions"].includes(action)) {
    return "lsp.code_actions";
  }
  if (["lsp_rename_preview", "lsp.rename_preview", "LspRenamePreview"].includes(action)) {
    return "lsp.rename_preview";
  }
  if (["lsp_format", "lsp.format", "LspFormat"].includes(action)) {
    return "lsp.format";
  }
  if (["Agent", "Task", "agent_delegate", "agent.delegate", "delegate"].includes(action)) {
    return "agent.delegate";
  }
  if (["SwarmDirectory", "swarm_directory", "swarm.directory"].includes(action)) {
    return "swarm.directory";
  }
  if (["SwarmRead", "swarm_read", "swarm.read"].includes(action)) {
    return "swarm.read";
  }
  if (["Dispatch", "dispatch", "swarm.dispatch"].includes(action)) {
    return "swarm.dispatch";
  }
  return action as ToolAction["type"];
}

function isRunCommandAlias(action: string): boolean {
  return ["RunCommand", "run_command", "run.command", "command"].includes(action);
}

function runCommandAliasTarget(command: unknown): ToolAction["type"] {
  return typeof command === "string" && looksLikeVerificationCommand(command)
    ? "code.test"
    : "shell.exec";
}

function looksLikeVerificationCommand(command: string): boolean {
  return /\b(npm|pnpm|yarn)\s+(run\s+)?test\b/i.test(command)
    || /\bnode(?:\.exe)?\b[\s\S]*(?:\btest\b|\bspec\b|src[\\/]+cli\.js)/i.test(command)
    || /\b(smoke|verify|verification)\b/i.test(command);
}

function isLspActionType(action: ToolAction["type"]): action is Extract<ToolAction, { type: `lsp.${string}` }>["type"] {
  return [
    "lsp.diagnostics",
    "lsp.hover",
    "lsp.definition",
    "lsp.references",
    "lsp.document_symbols",
    "lsp.workspace_symbols",
    "lsp.completion",
    "lsp.code_actions",
    "lsp.rename_preview",
    "lsp.format"
  ].includes(action);
}

export function isLspToolAction(action: ToolAction): action is Extract<ToolAction, { type: `lsp.${string}` }> {
  return isLspActionType(action.type);
}

function normalizeLspAction(action: Extract<ToolAction, { type: `lsp.${string}` }>["type"], inputs: Record<string, unknown>): ToolAction {
  const common = {
    provider: optionalStringInput(inputs.provider ?? inputs.lspProvider ?? inputs.lsp_provider),
    root: optionalStringInput(inputs.root ?? inputs.cwd),
    timeoutMs: numberInput(inputs.timeoutMs ?? inputs.timeout_ms ?? inputs.timeout),
    maxResults: numberInput(inputs.maxResults ?? inputs.max_results ?? inputs.maxItems ?? inputs.max_items ?? inputs.limit)
  };
  const fileInput = () => requiredStringInput(inputs.file ?? inputs.file_path ?? inputs.filePath ?? inputs.path, `${action} requires file`);
  const optionalFileInput = () => optionalStringInput(inputs.file ?? inputs.file_path ?? inputs.filePath ?? inputs.path);
  const document = () => ({
    ...common,
    path: fileInput(),
    file: fileInput()
  });
  const lineInput = () => {
    const line = numberInput(inputs.line);
    if (line !== undefined) {
      return line;
    }
    const zeroBased = numberInput(inputs.lineZeroBased ?? inputs.line_zero_based ?? inputs.line0 ?? inputs.lspLine ?? inputs.lsp_line);
    return zeroBased === undefined ? 1 : zeroBased + 1;
  };
  const columnInput = () => {
    const column = numberInput(inputs.column);
    if (column !== undefined) {
      return column;
    }
    const character = numberInput(inputs.character ?? inputs.ch);
    return character === undefined ? 1 : character + 1;
  };
  const position = () => ({
    ...document(),
    line: lineInput(),
    character: Math.max(0, columnInput() - 1),
    column: columnInput()
  });
  if (action === "lsp.diagnostics") {
    return {
      type: action,
      ...document(),
      contextLines: numberInput(inputs.contextLines ?? inputs.context_lines),
      diagnosticsTimeoutMs: numberInput(inputs.diagnosticsTimeoutMs ?? inputs.diagnostics_timeout_ms)
    };
  }
  if (action === "lsp.hover") {
    return { type: action, ...position() };
  }
  if (action === "lsp.definition") {
    return { type: action, ...position(), contextLines: numberInput(inputs.contextLines ?? inputs.context_lines) };
  }
  if (action === "lsp.references") {
    return {
      type: action,
      ...position(),
      includeDeclaration: inputs.includeDeclaration === false || inputs.include_declaration === false ? false : undefined,
      contextLines: numberInput(inputs.contextLines ?? inputs.context_lines)
    };
  }
  if (action === "lsp.document_symbols") {
    return { type: action, ...document() };
  }
  if (action === "lsp.workspace_symbols") {
    return {
      type: action,
      ...common,
      query: requiredStringInput(inputs.query, "lsp.workspace_symbols requires query")
    };
  }
  if (action === "lsp.completion") {
    return {
      type: action,
      ...position(),
      triggerCharacter: optionalStringInput(inputs.triggerCharacter ?? inputs.trigger_character),
      prefix: optionalStringInput(inputs.prefix)
    };
  }
  if (action === "lsp.code_actions") {
    const range = lspRangeInput(inputs);
    return {
      type: action,
      ...document(),
      line: numberInput(inputs.line),
      character: Math.max(0, columnInput() - 1),
      column: columnInput(),
      range,
      startLine: range?.start.line,
      startCharacter: range ? Math.max(0, range.start.column - 1) : undefined,
      endLine: range?.end.line,
      endCharacter: range ? Math.max(0, range.end.column - 1) : undefined
    };
  }
  if (action === "lsp.rename_preview") {
    return {
      type: action,
      ...position(),
      newName: requiredStringInput(inputs.newName ?? inputs.new_name, "lsp.rename_preview requires newName"),
      contextLines: numberInput(inputs.contextLines ?? inputs.context_lines)
    };
  }
  return {
    type: "lsp.format",
    ...document(),
    tabSize: numberInput(inputs.tabSize ?? inputs.tab_size),
    insertSpaces: booleanInput(inputs.insertSpaces ?? inputs.insert_spaces)
  };
}

function lspRangeInput(inputs: Record<string, unknown>): { start: { line: number; column: number }; end: { line: number; column: number } } | undefined {
  const rawRange = inputs.range;
  if (isRecord(rawRange) && isRecord(rawRange.start) && isRecord(rawRange.end)) {
    return {
      start: {
        line: numberInput(rawRange.start.line) ?? 1,
        column: lspColumnInput(rawRange.start.column, rawRange.start.character)
      },
      end: {
        line: numberInput(rawRange.end.line) ?? 1,
        column: lspColumnInput(rawRange.end.column, rawRange.end.character)
      }
    };
  }
  const startLine = numberInput(inputs.startLine ?? inputs.start_line);
  const endLine = numberInput(inputs.endLine ?? inputs.end_line);
  if (startLine === undefined && endLine === undefined) {
    return undefined;
  }
  return {
    start: {
      line: startLine ?? endLine ?? 1,
      column: lspColumnInput(inputs.startColumn ?? inputs.start_column, inputs.startCharacter ?? inputs.start_character)
    },
    end: {
      line: endLine ?? startLine ?? 1,
      column: lspColumnInput(inputs.endColumn ?? inputs.end_column, inputs.endCharacter ?? inputs.end_character)
    }
  };
}

function lspColumnInput(column: unknown, character: unknown): number {
  const oneBased = numberInput(column);
  if (oneBased !== undefined) {
    return oneBased;
  }
  const zeroBased = numberInput(character);
  return zeroBased === undefined ? 1 : zeroBased + 1;
}

function patchHunksInput(value: unknown): Array<{ oldText: string; newText: string }> {
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        const record = isRecord(item) ? item : {};
        return {
          oldText: stringInput(record.oldText ?? record.old_text ?? record.oldString ?? record.old_string),
          newText: stringInput(record.newText ?? record.new_text ?? record.newString ?? record.new_string)
        };
      })
      .filter((hunk) => hunk.oldText);
  }
  if (isRecord(value)) {
    return patchHunksInput([value]);
  }
  return [];
}

function jsonEditOperationInput(value: unknown): "set" | "delete" | "merge" {
  return value === "delete" || value === "merge" ? value : "set";
}

function notebookCellTypeInput(value: unknown): "code" | "markdown" | undefined {
  return value === "code" || value === "markdown" ? value : undefined;
}

function notebookEditModeInput(value: unknown): "replace" | "insert" | "delete" | undefined {
  return value === "insert" || value === "delete" || value === "replace" ? value : undefined;
}

function blackboardEntryTypeInput(value: unknown): import("@swarm/protocol").BlackboardEntry["type"] {
  const normalized = optionalBlackboardEntryTypeInput(value);
  if (!normalized) {
    throw new Error("Blackboard entry type must be one of plan, observation, evidence, result, critique, decision, artifact");
  }
  return normalized;
}

function optionalBlackboardEntryTypeInput(value: unknown): import("@swarm/protocol").BlackboardEntry["type"] | undefined {
  if (
    value === "plan" ||
    value === "observation" ||
    value === "evidence" ||
    value === "result" ||
    value === "critique" ||
    value === "decision" ||
    value === "artifact"
  ) {
    return value;
  }
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  return undefined;
}

function blackboardVisibilityInput(value: unknown): import("@swarm/protocol").BlackboardEntry["visibility"] | undefined {
  return value === "private" || value === "team" || value === "public" ? value : undefined;
}

function stringInput(value: unknown): string {
  return value === undefined || value === null ? "" : String(value);
}

function requiredStringInput(value: unknown, message: string): string {
  const text = stringInput(value).trim();
  if (!text) {
    throw new Error(message);
  }
  return text;
}

function optionalStringInput(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  return String(value);
}

function stringListInput(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value === "string") {
    return value.split(",").map((item) => item.trim()).filter(Boolean);
  }
  return undefined;
}

function stringArrayInput(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value.map((item) => String(item)).filter((item) => item.trim());
}

function agentInvocationModeInput(value: unknown): "call_subagent" | "handoff" | "parallel" | undefined {
  if (value === "call_subagent" || value === "handoff" || value === "parallel") {
    return value;
  }
  if (value === "background" || value === "async" || value === "async_launched") {
    return "parallel";
  }
  return undefined;
}

function agentWorkerStatusInput(value: unknown): "pending" | "running" | "completed" | "failed" | "stopped" | undefined {
  if (value === "pending" || value === "running" || value === "completed" || value === "failed" || value === "stopped") {
    return value;
  }
  return undefined;
}

function todoListInput(value: unknown): Array<{ content: string; activeForm?: string; status: "pending" | "in_progress" | "completed" }> {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((item) => {
      const record: Record<string, unknown> = item && typeof item === "object" ? item as Record<string, unknown> : { content: item };
      const rawStatus = String(record.status ?? "pending");
      const status: "pending" | "in_progress" | "completed" =
        rawStatus === "completed" || rawStatus === "in_progress" ? rawStatus : "pending";
      return {
        content: String(record.content ?? record.task ?? record.text ?? "").trim(),
        activeForm: optionalStringInput(record.activeForm ?? record.active_form),
        status
      };
    })
    .filter((todo) => todo.content);
}

function numberInput(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function booleanInput(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (value === true || value === false) {
    return value;
  }
  const normalized = String(value).trim().toLowerCase();
  if (["true", "1", "yes", "y"].includes(normalized)) {
    return true;
  }
  if (["false", "0", "no", "n"].includes(normalized)) {
    return false;
  }
  return undefined;
}

function processStatusInput(value: unknown): Extract<ToolAction, { type: "process.list" }>["status"] {
  if (value === "running" || value === "completed" || value === "failed" || value === "stopped" || value === "unknown") {
    return value;
  }
  return undefined;
}
