import { basename, relative, resolve } from "node:path";
import { homedir } from "node:os";
import { defaultSwarmSettings, type PermissionMode, type SwarmSettings } from "@swarm/config";
import type { ToolAction } from "@swarm/protocol";
import { isWriteLikeAction, riskClassForAction } from "./command-risk.js";
import { displayPath, type PermissionMatchContext, resolveToolPath } from "../permissions.js";

const DEFAULT_PERMISSION_ASK_RULES = new Set(defaultSwarmSettings().permissions.ask);

export function normalizePermissionMode(mode: SwarmSettings["permissions"]["defaultMode"]): PermissionMode {
  if (mode === "yolo") {
    return "yolo";
  }
  if (mode === "full-auto" || mode === "auto") {
    return "full-auto";
  }
  if (mode === "auto-edit") {
    return "auto-edit";
  }
  return "ask";
}

export function skipsApproval(mode: PermissionMode): boolean {
  return mode === "full-auto" || mode === "yolo";
}

export function requiresExplicitApprovalForRisk(action: ToolAction, mode: PermissionMode): boolean {
  return skipsApproval(mode) && riskClassForAction(action) === "r4";
}

export function findMatchingAskRule(
  action: ToolAction,
  rules: string[],
  mode: PermissionMode,
  context?: PermissionMatchContext
): string | undefined {
  const matches = findMatchingPermissionRules(action, rules, context);
  if (matches.length === 0) {
    return undefined;
  }
  if (!skipsApproval(mode)) {
    if (mode === "auto-edit") {
      return matches.find((rule) => !isAutoEditBaselineBypassRule(action, rule));
    }
    return matches[0];
  }
  return matches.find((rule) => !DEFAULT_PERMISSION_ASK_RULES.has(rule));
}

function isAutoEditBaselineBypassRule(action: ToolAction, rule: string): boolean {
  if (!DEFAULT_PERMISSION_ASK_RULES.has(rule)) {
    return false;
  }
  const parsed = parsePermissionRule(rule);
  if (!parsed || (parsed.name !== "Write" && parsed.name !== "Edit")) {
    return false;
  }
  return isWriteLikeAction(action) || action.type === "json.edit" || action.type === "notebook.edit";
}

function matchesPermissionRules(action: ToolAction, rules: string[], context?: PermissionMatchContext): boolean {
  return Boolean(findMatchingPermissionRule(action, rules, context));
}

export function findMatchingPermissionRule(action: ToolAction, rules: string[], context?: PermissionMatchContext): string | undefined {
  return findMatchingPermissionRules(action, rules, context)[0];
}

function findMatchingPermissionRules(action: ToolAction, rules: string[], context?: PermissionMatchContext): string[] {
  const permissionName = permissionNameForAction(action);
  const contents = permissionRuleContentCandidatesForAction(action, context);
  return rules.filter((rule) => {
    const parsed = parsePermissionRule(rule);
    if (!parsed || parsed.name !== permissionName) {
      return false;
    }
    const ruleContent = parsed.content;
    if (!ruleContent || ruleContent === "*" || ruleContent === "**") {
      return true;
    }
    if (contents.length === 0) {
      return false;
    }
    return contents.some((content) => wildcardMatch(content, ruleContent));
  });
}

export function permissionNameForAction(action: ToolAction): string {
  if (action.type.startsWith("lsp.")) {
    return "Read";
  }
  if (action.type === "shell.exec") {
    return "Bash";
  }
  if (action.type === "exec") {
    return "Exec";
  }
  if (action.type === "process.start" || action.type === "process.stop") {
    return "Bash";
  }
  if (action.type === "process.status" || action.type === "process.list" || action.type === "process.tail" || action.type === "process.grep") {
    return "Read";
  }
  if (action.type === "code.test") {
    return "CodeTest";
  }
  if (action.type === "code.lint") {
    return "CodeLint";
  }
  if (action.type === "code.build") {
    return "CodeBuild";
  }
  if (action.type === "file.write") {
    return "Write";
  }
  if (action.type === "file.edit") {
    return "Edit";
  }
  if (action.type === "file.mkdir") {
    return "Write";
  }
  if (action.type === "file.move" || action.type === "file.copy" || action.type === "file.delete" || action.type === "file.patch" || action.type === "json.edit" || action.type === "notebook.edit") {
    return "Edit";
  }
  if (action.type === "file.resolve") {
    return "Read";
  }
  if (action.type === "json.read" || action.type === "package.info" || action.type === "project.detect") {
    return "Read";
  }
  if (action.type === "web.search") {
    return "WebSearch";
  }
  if (action.type === "web.fetch") {
    return "WebFetch";
  }
  if (action.type === "file.list") {
    return "LS";
  }
  if (action.type === "file.grep") {
    return "Grep";
  }
  if (action.type === "file.glob") {
    return "Glob";
  }
  if (action.type === "file.stat") {
    return "Stat";
  }
  if (action.type === "git.status") {
    return "GitStatus";
  }
  if (action.type === "git.diff") {
    return "GitDiff";
  }
  if (action.type === "git.log") {
    return "GitLog";
  }
  if (action.type === "git.branch") {
    return "GitBranch";
  }
  if (action.type === "git.show") {
    return "GitShow";
  }
  if (action.type === "package.install") {
    return "PackageInstall";
  }
  if (action.type === "agent.delegate" || action.type === "agent.stop" || action.type === "agent.continue") {
    return "Agent";
  }
  if (action.type === "agent.list" || action.type === "agent.status") {
    return "AgentRead";
  }
  if (action.type === "blackboard.write") {
    return "BlackboardWrite";
  }
  if (action.type === "blackboard.read" || action.type === "blackboard.search" || action.type === "blackboard.list") {
    return "BlackboardRead";
  }
  if (action.type === "swarm.directory") {
    return "SwarmDirectory";
  }
  if (action.type === "swarm.read") {
    return "SwarmRead";
  }
  if (action.type === "swarm.dispatch") {
    return "Dispatch";
  }
  return "Read";
}

export function permissionRuleContentForAction(action: ToolAction): string | undefined {
  return permissionRuleContentsForAction(action)[0]?.value;
}

function permissionRuleContentCandidatesForAction(action: ToolAction, context?: PermissionMatchContext): string[] {
  const candidates = new Set<string>();
  for (const content of permissionRuleContentsForAction(action)) {
    candidates.add(content.value);
    candidates.add(content.value.replace(/\\/g, "/"));
    if (content.pathLike && context?.workspace) {
      for (const pathCandidate of pathPermissionCandidates(content.value, context.workspace)) {
        candidates.add(pathCandidate);
      }
    }
  }
  return [...candidates].filter(Boolean);
}

function permissionRuleContentsForAction(action: ToolAction): Array<{ value: string; pathLike: boolean }> {
  if (action.type === "file.read") {
    const paths = action.paths?.length ? action.paths : action.path ? [action.path] : [];
    return paths.map((value) => ({ value, pathLike: true }));
  }
  if ("path" in action && typeof action.path === "string") {
    return [{ value: action.path, pathLike: true }];
  }
  if ("root" in action && typeof action.root === "string") {
    return [{ value: action.root, pathLike: true }];
  }
  if ("command" in action && typeof action.command === "string") {
    return [{ value: action.command, pathLike: false }];
  }
  if (action.type === "web.search") {
    return [{ value: action.query, pathLike: false }];
  }
  if (action.type === "web.fetch") {
    return [{ value: action.url, pathLike: false }];
  }
  if (action.type === "git.branch") {
    return [{ value: [action.action ?? "list", action.name].filter(Boolean).join(" "), pathLike: false }];
  }
  if (action.type === "process.status" || action.type === "process.tail" || action.type === "process.grep" || action.type === "process.stop") {
    return [{ value: action.processId ?? "background process", pathLike: false }];
  }
  if (action.type === "process.list") {
    return [{ value: action.sessionId ?? "background processes", pathLike: false }];
  }
  if (action.type === "agent.delegate") {
    return [{ value: action.capability, pathLike: false }];
  }
  if (action.type === "agent.list") {
    return [{ value: action.parent_session_id ?? action.status ?? "agents", pathLike: false }];
  }
  if (action.type === "agent.status" || action.type === "agent.stop" || action.type === "agent.continue") {
    return [{ value: action.worker_id, pathLike: false }];
  }
  if (action.type === "blackboard.write") {
    return [{ value: action.key, pathLike: false }];
  }
  if (action.type === "blackboard.read") {
    return [{ value: action.entryId ?? action.key ?? "blackboard", pathLike: false }];
  }
  if (action.type === "blackboard.search") {
    return [{ value: action.query ?? action.keyPrefix ?? action.tag ?? "blackboard", pathLike: false }];
  }
  if (action.type === "blackboard.list") {
    return [{ value: action.keyPrefix ?? action.tag ?? "blackboard", pathLike: false }];
  }
  return [];
}

function pathPermissionCandidates(path: string, workspace: string): string[] {
  const resolved = resolveToolPath(path, workspace);
  const normalizedResolved = resolved.replace(/\\/g, "/");
  const relativeToWorkspace = relative(resolve(workspace), resolved).replace(/\\/g, "/");
  return [
    normalizedResolved,
    relativeToWorkspace,
    displayPath(resolved, workspace),
    basename(resolved)
  ];
}

function parsePermissionRule(rule: string): { name: string; content?: string } | undefined {
  const match = rule.match(/^([A-Za-z][A-Za-z0-9_-]*)(?:\((.*)\))?$/);
  if (!match) {
    return undefined;
  }
  return { name: match[1], content: match[2] };
}

function wildcardMatch(value: string, pattern: string): boolean {
  const normalizedValue = value.replace(/\\/g, "/");
  const normalizedPattern = pattern.replace(/\\/g, "/");
  if (normalizedPattern === "*" || normalizedPattern === "**") {
    return true;
  }
  const regex = new RegExp(`^${globToRegExpSource(normalizedPattern)}$`);
  return regex.test(normalizedValue);
}

function globToRegExpSource(pattern: string): string {
  let source = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === "*") {
      if (pattern[index + 1] === "*") {
        source += ".*";
        index += 1;
      } else {
        source += "[^/]*";
      }
      continue;
    }
    source += escapeRegExp(character);
  }
  return source;
}

function escapeRegExp(value: string): string {
  return value.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
}

export function matchesReadDenyRule(rule: string, candidates: string[]): boolean {
  const normalizedRule = rule.replace(/\\/g, "/");
  return candidates.some((path) => matchesReadDenyCandidate(path.replace(/\\/g, "/"), normalizedRule));
}

function matchesReadDenyCandidate(path: string, rule: string): boolean {
  if (wildcardMatch(path, rule)) {
    return true;
  }
  if (rule.startsWith("**/") && wildcardMatch(path, rule.slice(3))) {
    return true;
  }
  if (containsGlob(rule)) {
    return false;
  }
  return path === rule || path.endsWith(`/${rule}`);
}

function containsGlob(value: string): boolean {
  return value.includes("*");
}

export function expandPath(path: string): string {
  const expanded = path.replace(/\$\{?([A-Z0-9_]+)\}?/gi, (_, name: string) => process.env[name] ?? "");
  if (expanded === "~") {
    return homedir();
  }
  if (expanded.startsWith("~/") || expanded.startsWith("~\\")) {
    return resolve(homedir(), expanded.slice(2));
  }
  return expanded;
}
