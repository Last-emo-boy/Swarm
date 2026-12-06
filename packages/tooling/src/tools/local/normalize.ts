import type { SwarmDirectoryAction, ToolAction } from "@swarm/protocol";
import { isRecord } from "./json-notebook-tools.js";
import {
  agentInvocationModeInput,
  agentWorkerStatusInput,
  blackboardEntryTypeInput,
  blackboardVisibilityInput,
  booleanInput,
  isLspActionType,
  isLspToolAction,
  jsonEditOperationInput,
  normalizeLspAction,
  notebookCellTypeInput,
  notebookEditModeInput,
  numberInput,
  optionalBlackboardEntryTypeInput,
  optionalStringInput,
  patchHunksInput,
  processStatusInput,
  requiredStringInput,
  stringArrayInput,
  stringInput,
  stringListInput,
  todoListInput
} from "./normalize-helpers.js";

export { isLspToolAction };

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
