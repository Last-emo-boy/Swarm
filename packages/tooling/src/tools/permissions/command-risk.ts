import type { ToolAction } from "@swarm/protocol";
import type { RiskClass } from "@swarm/protocol";
import { personCommandIn } from "@swarm/protocol";

export function riskClassForAction(action: ToolAction): RiskClass {
  if ((action.type === "shell.exec" || action.type === "exec" || action.type === "code.build" || action.type === "process.start") && isDestructiveCommand(action.command)) {
    return "r4";
  }
  if (action.type === "package.install" || action.type === "web.fetch") {
    return "r2";
  }
  if (action.type === "git.branch" && action.action !== "list") {
    return "r2";
  }
  if (action.type === "shell.exec" || action.type === "exec" || action.type === "process.start" || action.type === "process.stop" || action.type === "swarm.dispatch") {
    return "r2";
  }
  if (isWriteLikeAction(action) || action.type === "json.edit" || action.type === "notebook.edit" || action.type === "code.test" || action.type === "code.lint" || action.type === "code.build" || action.type === "agent.delegate" || action.type === "agent.stop" || action.type === "agent.continue") {
    return "r1";
  }
  return "r0";
}

/** The person-only Swarm command a command-running action would run, through `sh -c` and `sudo` too; undefined for any other action. */
export function personOnlyCommand(action: ToolAction) {
  if (!("command" in action) || typeof action.command !== "string") return undefined;
  // The line as written first: the candidates strip quotes around the whole line, which joins `"swarm" mesh grant x "y"` into one string.
  for (const candidate of [action.command, ...commandRiskScanCandidates(action.command)]) {
    const found = personCommandIn(candidate);
    if (found) return found;
  }
  return undefined;
}

export function isShellLikeAction(action: ToolAction): boolean {
  return action.type === "shell.exec" || action.type === "code.test" || action.type === "code.lint" || action.type === "code.build" || action.type === "process.start" || action.type === "process.stop";
}

export function isDestructiveShellAction(action: ToolAction): boolean {
  return (action.type === "shell.exec" || action.type === "exec" || action.type === "code.build" || action.type === "process.start")
    && riskClassForAction(action) === "r4";
}

export function isWriteLikeAction(action: ToolAction): boolean {
  return action.type === "file.write" ||
    action.type === "file.edit" ||
    action.type === "file.mkdir" ||
    action.type === "file.move" ||
    action.type === "file.copy" ||
    action.type === "file.delete" ||
    action.type === "file.patch";
}

function isDestructiveCommand(command: string): boolean {
  return commandRiskScanCandidates(command).some((candidate) => isDestructiveCommandCandidate(candidate));
}

function isDestructiveCommandCandidate(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed) {
    return false;
  }
  return [
    /(?:^|[;&|]\s*)(?:sudo\s+)?rm\b/i,
    /(?:^|[;&|]\s*)(?:sudo\s+)?unlink\b/i,
    /(?:^|[;&|]\s*)(?:del|erase|rmdir|rd)\b/i,
    /(?:^|[;&|]\s*)remove-item\b/i,
    /(?:^|[;&|]\s*)format(?:\.com)?(?:\s|$)/i,
    /(?:^|[;&|]\s*)diskpart\b/i,
    /(?:^|[;&|]\s*)git\s+reset\s+--hard\b/i
  ].some((pattern) => pattern.test(trimmed));
}

function commandRiskScanCandidates(command: string): string[] {
  const pending = [command];
  const seen = new Set<string>();
  const candidates: string[] = [];
  while (pending.length > 0) {
    const raw = pending.pop();
    if (!raw) {
      continue;
    }
    const current = stripOuterQuotes(raw.trim());
    if (!current || seen.has(current)) {
      continue;
    }
    seen.add(current);
    candidates.push(current);
    const withoutSudo = unwrapLeadingSudo(current);
    if (withoutSudo) {
      pending.push(withoutSudo);
    }
    const unwrapped = unwrapShellLauncher(current);
    if (unwrapped) {
      pending.push(unwrapped);
    }
  }
  return candidates;
}

function unwrapLeadingSudo(command: string): string | undefined {
  const tokens = tokenizeCommand(command);
  if (normalizeCommandToken(tokens[0]) !== "sudo" || tokens.length < 2) {
    return undefined;
  }
  return joinCommandTokens(tokens.slice(1));
}

function unwrapShellLauncher(command: string): string | undefined {
  const tokens = tokenizeCommand(command);
  if (tokens.length < 2) {
    return undefined;
  }
  const executable = normalizeCommandToken(tokens[0]);
  if (executable === "cmd" || executable === "cmd.exe") {
    return ["/c", "/k"].includes(normalizeCommandToken(tokens[1]))
      ? joinCommandTokens(tokens.slice(2))
      : undefined;
  }
  if (executable === "powershell" || executable === "powershell.exe" || executable === "pwsh" || executable === "pwsh.exe") {
    for (let index = 1; index < tokens.length; index += 1) {
      const option = normalizeCommandToken(tokens[index]);
      if (option === "-encodedcommand" || option === "-ec") {
        return undefined;
      }
      if (option === "-command" || option === "-c") {
        return joinCommandTokens(tokens.slice(index + 1));
      }
    }
    return undefined;
  }
  if (["bash", "sh", "zsh", "fish"].includes(executable)) {
    return /^-\w*c\w*$/i.test(tokens[1])
      ? joinCommandTokens(tokens.slice(2))
      : undefined;
  }
  if (executable === "wsl" || executable === "wsl.exe") {
    return unwrapWslLauncher(tokens);
  }
  return undefined;
}

function unwrapWslLauncher(tokens: string[]): string | undefined {
  for (let index = 1; index < tokens.length; index += 1) {
    const option = normalizeCommandToken(tokens[index]);
    if (option === "--" || option === "-e" || option === "--exec") {
      return joinCommandTokens(tokens.slice(index + 1));
    }
    if (option === "-d" || option === "--distribution" || option === "-u" || option === "--user" || option === "--cd" || option === "--shell-type") {
      index += 1;
      continue;
    }
    if (/^--(?:distribution|user|cd|shell-type)=/i.test(tokens[index])) {
      continue;
    }
    if (option.startsWith("-")) {
      continue;
    }
    return joinCommandTokens(tokens.slice(index));
  }
  return undefined;
}

function tokenizeCommand(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | "\"" | undefined;
  for (const character of command.trim()) {
    if (quote) {
      if (character === quote) {
        quote = undefined;
      } else {
        current += character;
      }
      continue;
    }
    if (character === "'" || character === "\"") {
      quote = character;
      continue;
    }
    if (/\s/.test(character)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += character;
  }
  if (current) {
    tokens.push(current);
  }
  return tokens;
}

function joinCommandTokens(tokens: string[]): string | undefined {
  const joined = stripOuterQuotes(tokens.join(" ").trim());
  return joined || undefined;
}

function stripOuterQuotes(value: string): string {
  let current = value.trim();
  while (current.length >= 2 && ((current.startsWith("\"") && current.endsWith("\"")) || (current.startsWith("'") && current.endsWith("'")))) {
    current = current.slice(1, -1).trim();
  }
  return current;
}

function normalizeCommandToken(token: string | undefined): string {
  return stripOuterQuotes(token ?? "").toLowerCase();
}
