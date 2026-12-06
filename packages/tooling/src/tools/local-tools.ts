import { assertToolAllowedByPermissions } from "./permissions.js";
import type { LocalToolContext, ToolAction, ToolResult } from "@swarm/protocol";
import { runLspTool } from "../lsp/tools.js";
import { runShellCommand } from "@swarm/protocol";
import { globLocalFiles, grepLocalFiles, listLocalFiles, readLocalFile, resolveLocalPath, statLocalPath } from "./local/file-read-tools.js";
import { copyLocalPath, deleteLocalPath, editLocalFile, makeLocalDirectory, moveLocalPath, patchLocalFile, writeLocalFile } from "./local/file-write-tools.js";
import { editJsonFile, editNotebook, readJsonFile } from "./local/json-notebook-tools.js";
import { agentControlToolContext, listBlackboard, readBlackboard, searchBlackboard, writeBlackboard, writeTodos } from "./local/blackboard-todo-tools.js";
import { executeExec, executeProcessGrep, executeProcessList, executeProcessStart, executeProcessStatus, executeProcessStop, executeProcessTail, executeShell } from "./local/shell-process-tools.js";
import { webFetch, webSearch } from "./local/web-tools.js";
import { detectProject, executeCodeBuild, executeCodeLint, executeCodeTest, executeGitBranch, executeGitDiff, executeGitLog, executeGitShow, executeGitStatus, executePackageInstall, readPackageInfo } from "./local/git-package-tools.js";
import { isLspToolAction } from "./local/normalize.js";

export { normalizeToolAction } from "./local/normalize.js";
export { webFetchHttpFailureMetadata } from "./local/web-tools.js";
export { aggregateLintResults } from "./local/git-package-tools.js";

export async function runLocalTool(action: ToolAction, context: LocalToolContext): Promise<ToolResult> {
  assertToolAllowedByPermissions(action, context.settings, { workspace: context.workspace });

  if (action.type === "file.read") {
    return readLocalFile(action, context);
  }
  if (action.type === "file.list") {
    return listLocalFiles(action, context);
  }
  if (action.type === "file.glob") {
    return globLocalFiles(action, context);
  }
  if (action.type === "file.grep") {
    return grepLocalFiles(action, context);
  }
  if (action.type === "file.stat") {
    return statLocalPath(action, context);
  }
  if (action.type === "file.resolve") {
    return resolveLocalPath(action, context);
  }
  if (action.type === "file.write") {
    if (!context.settings.tools.directWrite) {
      throw new Error("Direct file writes are disabled by ~/.swarm/settings.json");
    }
    return writeLocalFile(action, context);
  }
  if (action.type === "file.edit") {
    if (!context.settings.tools.directWrite) {
      throw new Error("Direct file writes are disabled by ~/.swarm/settings.json");
    }
    return editLocalFile(action, context);
  }
  if (action.type === "file.mkdir") {
    if (!context.settings.tools.directWrite) {
      throw new Error("Direct file writes are disabled by ~/.swarm/settings.json");
    }
    return makeLocalDirectory(action, context);
  }
  if (action.type === "file.move") {
    if (!context.settings.tools.directWrite) {
      throw new Error("Direct file writes are disabled by ~/.swarm/settings.json");
    }
    return moveLocalPath(action, context);
  }
  if (action.type === "file.copy") {
    if (!context.settings.tools.directWrite) {
      throw new Error("Direct file writes are disabled by ~/.swarm/settings.json");
    }
    return copyLocalPath(action, context);
  }
  if (action.type === "file.delete") {
    if (!context.settings.tools.directWrite) {
      throw new Error("Direct file writes are disabled by ~/.swarm/settings.json");
    }
    return deleteLocalPath(action, context);
  }
  if (action.type === "file.patch") {
    if (!context.settings.tools.directWrite) {
      throw new Error("Direct file writes are disabled by ~/.swarm/settings.json");
    }
    return patchLocalFile(action, context);
  }
  if (action.type === "json.read") {
    return readJsonFile(action, context);
  }
  if (action.type === "json.edit") {
    if (!context.settings.tools.directWrite) {
      throw new Error("Direct file writes are disabled by ~/.swarm/settings.json");
    }
    return editJsonFile(action, context);
  }
  if (action.type === "todo.write") {
    return writeTodos(action, context);
  }
  if (action.type === "blackboard.write") {
    return writeBlackboard(action, context);
  }
  if (action.type === "blackboard.read") {
    return readBlackboard(action, context);
  }
  if (action.type === "blackboard.search") {
    return searchBlackboard(action, context);
  }
  if (action.type === "blackboard.list") {
    return listBlackboard(action, context);
  }
  if (action.type === "shell.exec") {
    return executeShell(action, context);
  }
  if (action.type === "exec") {
    return executeExec(action, context);
  }
  if (action.type === "process.start") {
    return executeProcessStart(action, context);
  }
  if (action.type === "process.status") {
    return executeProcessStatus(action, context);
  }
  if (action.type === "process.list") {
    return executeProcessList(action, context);
  }
  if (action.type === "process.tail") {
    return executeProcessTail(action, context);
  }
  if (action.type === "process.grep") {
    return executeProcessGrep(action, context);
  }
  if (action.type === "process.stop") {
    return executeProcessStop(action, context);
  }
  if (action.type === "web.search") {
    if (!context.settings.tools.webSearch) {
      throw new Error("Web search is disabled by ~/.swarm/settings.json");
    }
    return webSearch(action, context);
  }
  if (action.type === "web.fetch") {
    if (!context.settings.tools.webSearch) {
      throw new Error("Web fetch is disabled by ~/.swarm/settings.json");
    }
    return webFetch(action);
  }
  if (action.type === "notebook.edit") {
    if (!context.settings.tools.directWrite) {
      throw new Error("Direct notebook edits are disabled by ~/.swarm/settings.json");
    }
    return editNotebook(action, context);
  }
  if (action.type === "code.test") {
    return executeCodeTest(action, context);
  }
  if (action.type === "code.lint") {
    return executeCodeLint(action, context);
  }
  if (action.type === "code.build") {
    return executeCodeBuild(action, context);
  }
  if (action.type === "git.status") {
    return executeGitStatus(action, context);
  }
  if (action.type === "git.diff") {
    return executeGitDiff(action, context);
  }
  if (action.type === "git.log") {
    return executeGitLog(action, context);
  }
  if (action.type === "git.branch") {
    return executeGitBranch(action, context);
  }
  if (action.type === "git.show") {
    return executeGitShow(action, context);
  }
  if (action.type === "package.install") {
    return executePackageInstall(action, context);
  }
  if (action.type === "package.info") {
    return readPackageInfo(action, context);
  }
  if (action.type === "project.detect") {
    return detectProject(action, context);
  }
  if (isLspToolAction(action)) {
    return runLspTool(action, context);
  }
  if (action.type === "agent.delegate") {
    if (!context.delegate) {
      throw new Error("agent.delegate is only available within a swarm agent process");
    }
    return context.delegate(action);
  }
  if (action.type === "agent.list") {
    if (!context.agentControl) {
      throw new Error("agent.list is only available within a swarm agent process");
    }
    return context.agentControl.list(action, agentControlToolContext(context));
  }
  if (action.type === "agent.status") {
    if (!context.agentControl) {
      throw new Error("agent.status is only available within a swarm agent process");
    }
    return context.agentControl.status(action, agentControlToolContext(context));
  }
  if (action.type === "agent.stop") {
    if (!context.agentControl) {
      throw new Error("agent.stop is only available within a swarm agent process");
    }
    return context.agentControl.stop(action, agentControlToolContext(context));
  }
  if (action.type === "agent.continue") {
    if (!context.agentControl) {
      throw new Error("agent.continue is only available within a swarm agent process");
    }
    return context.agentControl.continue(action, agentControlToolContext(context));
  }
  if (action.type === "swarm.directory" || action.type === "swarm.read" || action.type === "swarm.dispatch") {
    if (!context.swarm) {
      throw new Error(`${action.type} is only available in the main Swarm session`);
    }
    if (action.type === "swarm.directory") return context.swarm.directory(action);
    if (action.type === "swarm.read") return context.swarm.read(action);
    return context.swarm.dispatch(action);
  }
  throw new Error(`Unsupported tool action: ${(action as ToolAction).type}`);
}

export function renderToolResultDetail(result: ToolResult): string {
  const recovery = result.recoverySuggestion ? `Recovery: ${result.recoverySuggestion}` : undefined;
  const body = result.content
    ? result.content
    : result.outputRef
      ? `Full output: ${result.outputRef}`
      : JSON.stringify(result.data ?? result.metadata ?? {}, null, 2);
  return [body, recovery].filter(Boolean).join("\n\n");
}

export { runShellCommand };
