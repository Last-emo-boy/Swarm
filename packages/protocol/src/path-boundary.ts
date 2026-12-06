import { homedir } from "node:os";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import type { LocalToolContext } from "./tool-types.js";

export function resolveReadablePath(path: string, context: LocalToolContext): string {
  const resolved = resolveToolPath(path, context.workspace);
  assertInsideReadRoots(resolved, context);
  assertReadableByDenyRules(resolved, context);
  return resolved;
}

export function resolveWritablePath(path: string, context: LocalToolContext, permissionName: "Write" | "Edit" = "Write"): string {
  const resolved = resolveToolPath(path, context.workspace);
  if (!isInsidePath(resolved, context.workspace)) {
    throw new Error(`Write denied outside startup workspace: ${path}`);
  }
  assertWritableByDenyRules(resolved, context, permissionName);
  return resolved;
}

export function resolveShellCwd(path: string | undefined, context: LocalToolContext): string {
  const resolved = resolveToolPath(path?.trim() || ".", context.workspace);
  if (!isInsidePath(resolved, context.workspace)) {
    throw new Error(`Shell cwd denied outside startup workspace: ${path}`);
  }
  return resolved;
}

export function displayPath(path: string, workspace: string): string {
  const rel = relative(workspace, path);
  if (!rel.startsWith("..") && !isAbsolute(rel)) {
    return rel.replace(/\\/g, "/") || ".";
  }
  return path;
}

export function assertReadableByDenyRules(path: string, context: LocalToolContext): void {
  if (isDeniedReadPath(path, context)) {
    throw new Error(`Read denied by ~/.swarm/settings.json permissions: ${displayPath(path, context.workspace)}`);
  }
}

export function assertWritableByDenyRules(path: string, context: LocalToolContext, permissionName: "Write" | "Edit"): void {
  if (isDeniedPathByPermission(path, context, permissionName)) {
    throw new Error(`${permissionName} denied by ~/.swarm/settings.json permissions: ${displayPath(path, context.workspace)}`);
  }
}

export function isDeniedReadPath(path: string, context: LocalToolContext): boolean {
  return isDeniedPathByPermission(path, context, "Read");
}

function isDeniedPathByPermission(path: string, context: LocalToolContext, permissionName: "Read" | "Write" | "Edit"): boolean {
  const normalized = path.replace(/\\/g, "/");
  const relativeToWorkspace = relative(context.workspace, path).replace(/\\/g, "/");
  const candidates = [normalized, relativeToWorkspace, basename(path)];
  const prefix = `${permissionName}(`;
  for (const pattern of context.settings.permissions.deny) {
    if (!pattern.startsWith(prefix) || !pattern.endsWith(")")) {
      continue;
    }
    const rule = pattern.slice(prefix.length, -1).replace(/\\/g, "/");
    if (matchesReadDenyRule(rule, candidates)) {
      return true;
    }
  }
  return false;
}

export function getReadRoots(context: LocalToolContext): string[] {
  return [
    resolve(context.workspace),
    ...context.settings.permissions.additionalDirectories
      .map((directory) => expandPath(directory))
      .filter((directory) => directory.trim())
      .map((directory) => resolve(directory))
  ];
}

function assertInsideReadRoots(path: string, context: LocalToolContext): void {
  const roots = getReadRoots(context);
  if (!roots.some((root) => isInsidePath(path, root))) {
    throw new Error(formatReadRootDenial(path, context, roots));
  }
}

export function formatReadRootDenial(path: string, context: LocalToolContext, roots = getReadRoots(context)): string {
  const target = resolve(path);
  const additional = context.settings.permissions.additionalDirectories
    .map((directory) => resolve(expandPath(directory)))
    .filter((directory) => directory.trim());
  const suggestedRoot = suggestedAdditionalReadRoot(target, context.workspace);
  return [
    `Read denied outside startup workspace and configured additionalDirectories: ${displayPath(target, context.workspace)}`,
    `workspace=${resolve(context.workspace)}`,
    `read_roots=${roots.map((root) => displayPath(root, context.workspace)).join(", ") || "(none)"}`,
    `additionalDirectories=${additional.length ? additional.map((directory) => displayPath(directory, context.workspace)).join(", ") : "(none)"}`,
    `suggestion=Add a read root before retrying: /add-dir ${suggestedRoot} or swarm run --add-dir ${suggestedRoot} ...`
  ].join("\n");
}

function suggestedAdditionalReadRoot(path: string, workspace: string): string {
  const parent = dirname(resolve(path));
  const workspaceParent = dirname(resolve(workspace));
  return isInsidePath(path, workspaceParent) ? workspaceParent : parent;
}

export function isInsidePath(path: string, root: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function resolveToolPath(path: string, workspace: string): string {
  if (isAbsolute(path)) {
    return resolve(path);
  }
  return resolve(workspace, trimRepeatedWorkspacePrefix(path, workspace));
}

function trimRepeatedWorkspacePrefix(path: string, workspace: string): string {
  const normalizedPath = path.replace(/\\/g, "/").replace(/^\.\/+/, "");
  const normalizedWorkspace = resolve(workspace).replace(/\\/g, "/");
  const workspaceParts = normalizedWorkspace.split("/").filter(Boolean);
  const pathParts = normalizedPath.split("/").filter(Boolean);

  for (let start = 0; start < workspaceParts.length; start += 1) {
    const suffix = workspaceParts.slice(start);
    if (suffix.length < 2 || suffix.length > pathParts.length) {
      continue;
    }
    if (suffix.every((part, index) => pathSegmentEquals(part, pathParts[index]!))) {
      return pathParts.slice(suffix.length).join("/") || ".";
    }
  }
  return path;
}

function pathSegmentEquals(left: string, right: string): boolean {
  return process.platform === "win32"
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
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
    const character = pattern[index]!;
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

function matchesReadDenyRule(rule: string, candidates: string[]): boolean {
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
  if (rule.includes("*")) {
    return false;
  }
  return path === rule || path.endsWith(`/${rule}`);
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
