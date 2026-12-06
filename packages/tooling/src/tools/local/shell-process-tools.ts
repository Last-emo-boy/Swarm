import { spawn } from "node:child_process";
import { getBackgroundProcess, grepBackgroundProcessLog, listBackgroundProcesses, readBackgroundProcessTail, startBackgroundProcess, stopBackgroundProcess } from "../background-processes.js";
import { displayPath, resolveShellCwd } from "../permissions.js";
import { shellAutoBackgroundMs } from "@swarm/config";
import type { LocalToolContext, ToolAction, ToolResult } from "@swarm/protocol";
import type { ShellCommandResult } from "../file-grep.js";
import { runShellCommand } from "@swarm/protocol";

export async function executeShell(action: Extract<ToolAction, { type: "shell.exec" }>, context: LocalToolContext): Promise<ToolResult> {
  if (!action.command.trim()) {
    throw new Error("shell.exec requires command");
  }
  const hostValidationError = validateShellCommandForHost(action.command);
  if (hostValidationError) {
    return {
      action: action.type,
      status: "failed",
      summary: hostValidationError,
      content: [`$ ${action.command}`, `ERROR: ${hostValidationError}`].join("\n"),
      errorCode: "INVALID_INPUT",
      retryable: false,
      recoverable: true,
      recoverySuggestion: process.platform === "win32"
        ? "Rewrite the command using PowerShell syntax, or explicitly invoke an available shell such as bash/wsl/cmd when that is intentional."
        : "Rewrite the command for the configured host shell."
    };
  }
  const cwd = resolveShellCwd(action.cwd, context);
  const timeoutMs = Math.max(1000, action.timeoutMs ?? 120_000);
  const maxOutputBytes = Math.max(1024, action.maxOutputBytes ?? 200_000);
  if (action.runInBackground) {
    const processRecord = await startBackgroundProcess({
      command: action.command,
      cwd,
      sessionId: context.sessionId,
      taskId: context.taskId,
      description: action.description,
      timeoutMs: action.timeoutMs,
      maxLogBytes: action.maxLogBytes
    });
    return backgroundProcessToolResult(action.type, processRecord, context);
  }
  const autoBackgroundMs = shellAutoBackgroundMs(context.settings);
  if (autoBackgroundMs !== undefined && autoBackgroundMs < timeoutMs) {
    return executeShellWithAutoBackground(action, context, cwd, maxOutputBytes, autoBackgroundMs);
  }
  const result = await runShellCommand(action.command, { cwd, timeoutMs, maxOutputBytes });

  if (result.error) {
    const content = [`$ ${action.command}`, `ERROR: ${result.error}`].join("\n");
    return {
      action: action.type,
      status: "failed",
      summary: `command failed: ${result.error}`,
      content,
      metadata: {
        cwd: displayPath(cwd, context.workspace),
        error: result.error,
        timeoutMs
      },
      errorCode: classifyProcessError(result),
      retryable: isRetryableProcessError(result),
      recoverable: true,
      recoverySuggestion: recoverySuggestionForToolFailure(action.type, classifyProcessError(result), result.error, result)
    };
  }

  const content = [`$ ${action.command}`, result.stdout, result.stderr ? `stderr:\n${result.stderr}` : ""]
    .filter(Boolean)
    .join("\n")
    .trim();
  const succeeded = result.exitCode === 0 && !result.timedOut;
  const errorCode = succeeded ? undefined : classifyProcessError(result);
  return {
    action: action.type,
    status: succeeded ? "success" : "failed",
    summary: result.timedOut
      ? `command timed out after ${timeoutMs}ms`
      : `command exited ${result.exitCode ?? result.signal ?? "unknown"}`,
    content,
    errorCode,
    retryable: succeeded ? undefined : isRetryableProcessError(result),
    recoverable: succeeded ? undefined : true,
    recoverySuggestion: succeeded ? undefined : recoverySuggestionForToolFailure(action.type, errorCode, content, result),
    metadata: {
      cwd: displayPath(cwd, context.workspace),
      exitCode: result.exitCode,
      signal: result.signal,
      timedOut: result.timedOut,
      timeoutMs,
      truncated: result.truncated
    }
  };
}

export async function executeExec(action: Extract<ToolAction, { type: "exec" }>, context: LocalToolContext): Promise<ToolResult> {
  if (!action.command.trim()) {
    throw new Error("exec requires command");
  }
  const shellAction: Extract<ToolAction, { type: "shell.exec" }> = {
    type: "shell.exec",
    command: action.command,
    cwd: action.cwd,
    timeoutMs: action.timeoutMs,
    maxOutputBytes: action.maxOutputBytes,
    runInBackground: action.runInBackground,
    description: action.description,
    maxLogBytes: action.maxLogBytes
  };
  const result = await executeShell(shellAction, context);
  return {
    ...result,
    action: action.type,
    summary: result.summary.replace(/^command/, "exec command")
  };
}

export async function executeProcessStart(action: Extract<ToolAction, { type: "process.start" }>, context: LocalToolContext): Promise<ToolResult> {
  if (!action.command.trim()) {
    throw new Error("process.start requires command");
  }
  const hostValidationError = validateShellCommandForHost(action.command);
  if (hostValidationError) {
    return {
      action: action.type,
      status: "failed",
      summary: hostValidationError,
      content: [`$ ${action.command}`, `ERROR: ${hostValidationError}`].join("\n"),
      errorCode: "INVALID_INPUT",
      retryable: false,
      recoverable: true,
      recoverySuggestion: process.platform === "win32"
        ? "Rewrite the command using PowerShell syntax, or explicitly invoke an available shell such as bash/wsl/cmd when that is intentional."
        : "Rewrite the command for the configured host shell."
    };
  }
  const cwd = resolveShellCwd(action.cwd, context);
  const record = await startBackgroundProcess({
    command: action.command,
    cwd,
    sessionId: context.sessionId,
    taskId: context.taskId,
    description: action.description,
    timeoutMs: action.timeoutMs,
    maxLogBytes: action.maxLogBytes
  });
  return backgroundProcessToolResult(action.type, record, context);
}

export async function executeProcessStatus(action: Extract<ToolAction, { type: "process.status" }>, context: LocalToolContext): Promise<ToolResult> {
  if (!action.processId) {
    const records = await listBackgroundProcesses({ sessionId: action.sessionId ?? context.sessionId, limit: 20 });
    return {
      action: action.type,
      status: "success",
      summary: `listed ${records.length} background process(es)`,
      content: renderProcessList(records, context),
      data: { processes: records }
    };
  }
  const record = await getBackgroundProcess(action.processId, action.sessionId ?? context.sessionId);
  return {
    action: action.type,
    status: record.status === "failed" ? "failed" : "success",
    summary: `process ${record.processId} is ${record.status}`,
    content: renderProcessRecord(record, context),
    data: { process: record },
    errorCode: record.status === "failed" ? "PROCESS_FAILED" : undefined,
    recoverable: record.status === "failed" ? true : undefined,
    recoverySuggestion: record.status === "failed" ? `Inspect the log with process.tail or file.read: ${record.logPath}` : undefined
  };
}

export async function executeProcessList(action: Extract<ToolAction, { type: "process.list" }>, context: LocalToolContext): Promise<ToolResult> {
  const records = await listBackgroundProcesses({
    sessionId: action.sessionId ?? context.sessionId,
    status: action.status,
    limit: action.limit
  });
  return {
    action: action.type,
    status: "success",
    summary: `listed ${records.length} background process(es)`,
    content: renderProcessList(records, context),
    data: { processes: records }
  };
}

export async function executeProcessTail(action: Extract<ToolAction, { type: "process.tail" }>, context: LocalToolContext): Promise<ToolResult> {
  const result = await readBackgroundProcessTail({
    processId: action.processId,
    sessionId: action.sessionId ?? context.sessionId,
    lines: action.lines,
    maxBytes: action.maxBytes
  });
  return {
    action: action.type,
    status: result.process.status === "failed" ? "failed" : "success",
    summary: `tail ${result.process.processId}: ${result.process.status}, ${result.bytesTotal} byte(s)`,
    content: [
      renderProcessRecord(result.process, context),
      "",
      result.content || "(no log output yet)"
    ].join("\n"),
    data: {
      process: result.process,
      bytesTotal: result.bytesTotal,
      bytesRead: result.bytesRead,
      truncated: result.truncated
    },
    errorCode: result.process.status === "failed" ? "PROCESS_FAILED" : undefined,
    recoverable: result.process.status === "failed" ? true : undefined
  };
}

export async function executeProcessGrep(action: Extract<ToolAction, { type: "process.grep" }>, context: LocalToolContext): Promise<ToolResult> {
  const result = await grepBackgroundProcessLog({
    processId: action.processId,
    sessionId: action.sessionId ?? context.sessionId,
    pattern: action.pattern,
    maxMatches: action.maxMatches,
    contextLines: action.contextLines
  });
  return {
    action: action.type,
    status: "success",
    summary: `grep ${result.process.processId}: ${result.totalMatches} match(es)`,
    content: [
      renderProcessRecord(result.process, context),
      "",
      result.matches.length ? result.matches.join("\n") : "(no matches)"
    ].join("\n"),
    data: {
      process: result.process,
      matches: result.matches,
      totalMatches: result.totalMatches,
      truncated: result.truncated
    }
  };
}

export async function executeProcessStop(action: Extract<ToolAction, { type: "process.stop" }>, context: LocalToolContext): Promise<ToolResult> {
  const record = await stopBackgroundProcess(action.processId, action.sessionId ?? context.sessionId);
  return {
    action: action.type,
    status: "success",
    summary: `process ${record.processId} ${record.status}`,
    content: renderProcessRecord(record, context),
    data: { process: record }
  };
}

/**
 * Runs a foreground shell command as a background process from the start and waits up to `autoBackgroundMs`: one that ends
 * in time returns its output as a foreground command does; one still running stays a background process, which the turn
 * can check with process.status and process.tail instead of blocking until a timeout.
 */
async function executeShellWithAutoBackground(
  action: Extract<ToolAction, { type: "shell.exec" }>,
  context: LocalToolContext,
  cwd: string,
  maxOutputBytes: number,
  autoBackgroundMs: number
): Promise<ToolResult> {
  const started = await startBackgroundProcess({
    command: action.command,
    cwd,
    sessionId: context.sessionId,
    taskId: context.taskId,
    description: action.description,
    maxLogBytes: action.maxLogBytes
  });
  let record = started;
  const deadline = Date.now() + autoBackgroundMs;
  while (record.status === "running" && Date.now() < deadline) {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, Math.min(100, Math.max(1, deadline - Date.now()))));
    record = await getBackgroundProcess(started.processId, started.sessionId);
  }
  if (record.status === "running") {
    const result = backgroundProcessToolResult(action.type, record, context);
    return {
      ...result,
      summary: `command still running after ${autoBackgroundMs}ms; it continues as background process ${record.processId}`,
      metadata: { cwd: displayPath(cwd, context.workspace), autoBackgrounded: true, autoBackgroundMs }
    };
  }
  const tail = await readBackgroundProcessTail({ processId: record.processId, sessionId: record.sessionId, maxBytes: maxOutputBytes, lines: 100_000 });
  const output = tail.content.split(/\r?\n/).filter((line) => !line.startsWith("[swarm] ")).join("\n").trim();
  const succeeded = record.status === "completed" && record.exitCode === 0;
  const content = [`$ ${action.command}`, output].filter(Boolean).join("\n").trim();
  return {
    action: action.type,
    status: succeeded ? "success" : "failed",
    summary: `command exited ${record.exitCode ?? record.signal ?? record.status}`,
    content,
    errorCode: succeeded ? undefined : classifyProcessError({ exitCode: record.exitCode ?? null, signal: record.signal ?? null, timedOut: false, error: record.lastError }),
    recoverable: succeeded ? undefined : true,
    metadata: {
      cwd: displayPath(cwd, context.workspace),
      exitCode: record.exitCode,
      signal: record.signal,
      truncated: tail.truncated,
      autoBackgroundMs
    }
  };
}

function backgroundProcessToolResult(action: ToolAction["type"] | string, record: Awaited<ReturnType<typeof startBackgroundProcess>>, context: LocalToolContext): ToolResult {
  return {
    action,
    status: record.status === "failed" ? "failed" : "success",
    summary: record.status === "running"
      ? `background process started: ${record.processId}`
      : `background process ${record.processId} ${record.status}`,
    content: [
      renderProcessRecord(record, context),
      "",
      `Use process.tail with processId=${record.processId} to read recent output.`,
      `Use process.grep to search the log, or process.stop to stop it.`
    ].join("\n"),
    outputRef: record.logPath,
    data: { process: record },
    errorCode: record.status === "failed" ? "PROCESS_START_FAILED" : undefined,
    recoverable: record.status === "failed" ? true : undefined,
    recoverySuggestion: record.status === "failed" ? "Inspect the log path and retry with a corrected command or cwd." : undefined
  };
}

function renderProcessList(records: Awaited<ReturnType<typeof listBackgroundProcesses>>, context: LocalToolContext): string {
  if (records.length === 0) {
    return "No background processes found.";
  }
  return records.map((record) => [
    `${record.processId} [${record.status}] pid=${record.pid ?? "-"}`,
    `  command: ${record.command}`,
    `  cwd: ${displayPath(record.cwd, context.workspace)}`,
    `  log: ${record.logPath}`,
    `  started: ${record.startedAt}${record.endedAt ? ` ended: ${record.endedAt}` : ""}`
  ].join("\n")).join("\n");
}

function renderProcessRecord(record: Awaited<ReturnType<typeof getBackgroundProcess>>, context: LocalToolContext): string {
  return [
    `Process: ${record.processId}`,
    `Status: ${record.status}`,
    `PID: ${record.pid ?? "-"}`,
    `Command: ${record.command}`,
    `CWD: ${displayPath(record.cwd, context.workspace)}`,
    `Log: ${record.logPath}`,
    `Metadata: ${record.metadataPath}`,
    `Started: ${record.startedAt}`,
    record.endedAt ? `Ended: ${record.endedAt}` : undefined,
    record.exitCode !== undefined ? `Exit code: ${record.exitCode}` : undefined,
    record.signal ? `Signal: ${record.signal}` : undefined,
    record.lastError ? `Error: ${record.lastError}` : undefined
  ].filter(Boolean).join("\n");
}

export function shellQuote(value: string): string {
  if (process.platform === "win32") {
    return `"${value.replace(/"/g, '\\"')}"`;
  }
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function classifyProcessError(result: Pick<ShellCommandResult, "exitCode" | "signal" | "timedOut" | "error">): string {
  if (result.timedOut) {
    return "TIMEOUT";
  }
  if (result.error) {
    return /enoent/i.test(result.error) ? "FS_NOT_FOUND" : "PROCESS_ERROR";
  }
  if (result.signal) {
    return `SIGNAL_${result.signal}`;
  }
  if (typeof result.exitCode === "number" && result.exitCode !== 0) {
    return `EXIT_${result.exitCode}`;
  }
  return "TOOL_FAILED";
}

export function isRetryableProcessError(result: Pick<ShellCommandResult, "exitCode" | "timedOut" | "error">): boolean {
  if (result.timedOut) {
    return true;
  }
  if (result.error) {
    return !/enoent|not recognized|not found/i.test(result.error);
  }
  return false;
}

export function recoverySuggestionForToolFailure(
  action: ToolAction["type"],
  errorCode: string | undefined,
  detail: string,
  process?: Pick<ShellCommandResult, "exitCode" | "timedOut" | "truncated">
): string {
  if (errorCode === "FS_NOT_FOUND") {
    return "Confirm the path or command exists with file.list, file.glob, git.status, or a shell which/where command, then retry with the resolved path.";
  }
  if (errorCode === "INVALID_INPUT") {
    return "Fix the tool arguments and retry; inspect the target with file.read, file.grep, or the relevant status command first.";
  }
  if (errorCode === "NETWORK_ERROR") {
    return "Retry once, then narrow the URL/domain/query or use a provider-native web search/fetch path if available.";
  }
  if (errorCode === "TIMEOUT" || process?.timedOut) {
    return "Retry with a longer timeout or a narrower command that emits less output.";
  }
  if (process?.truncated) {
    return "Use the saved full output or rerun with a narrower command before deciding the fix.";
  }
  if (action === "code.test") {
    return "Read the failing test output, edit the smallest relevant code path, then rerun the same test command.";
  }
  if (action === "shell.exec" && /npm|pnpm|yarn|node|python|pytest|cargo|go test/i.test(detail)) {
    return "Treat this as a verification failure: inspect stderr/stdout, patch the relevant code or dependency issue, then rerun the same command.";
  }
  if (action === "file.edit") {
    return "Re-read the target region and retry with a unique oldText or a precise insert line.";
  }
  return "Inspect the output, adjust the command or inputs, and retry from the current workspace state.";
}

export async function runDirectCommand(
  command: string,
  args: string[],
  options: { cwd: string; timeoutMs: number; maxOutputBytes: number }
): Promise<ShellCommandResult | undefined> {
  return new Promise((resolvePromise) => {
    let stdout = "";
    let stderr = "";
    let truncated = false;
    let timedOut = false;
    let settled = false;

    const finish = (extra: { exitCode?: number | null; signal?: NodeJS.Signals | null; error?: string }) => {
      if (settled) return;
      settled = true;
      resolvePromise({ exitCode: extra.exitCode ?? null, signal: extra.signal ?? null, stdout, stderr, timedOut, truncated, error: extra.error });
    };

    const child = spawn(command, args, { cwd: options.cwd, env: process.env, windowsHide: true });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, options.timeoutMs);

    const append = (stream: "stdout" | "stderr", chunk: Buffer) => {
      const text = chunk.toString("utf8");
      const current = stream === "stdout" ? stdout : stderr;
      const next = current + text;
      const nextBytes = Buffer.byteLength(next, "utf8");
      if (nextBytes > options.maxOutputBytes) {
        truncated = true;
        const sliced = Buffer.from(next, "utf8").subarray(0, options.maxOutputBytes).toString("utf8");
        if (stream === "stdout") stdout = sliced;
        else stderr = sliced;
      } else if (stream === "stdout") {
        stdout = next;
      } else {
        stderr = next;
      }
    };

    child.stdout.on("data", (chunk: Buffer) => append("stdout", chunk));
    child.stderr.on("data", (chunk: Buffer) => append("stderr", chunk));
    child.on("error", () => {
      clearTimeout(timer);
      resolvePromise(undefined);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      finish({ exitCode: code, signal });
    });
  });
}

export function validateShellCommandForHost(command: string): string | undefined {
  if (process.platform !== "win32") {
    return undefined;
  }
  if (explicitlyInvokesAlternateShell(command)) {
    return undefined;
  }
  if (usesPowerShellIncompatiblePosix(command)) {
    return "Command uses POSIX-only shell syntax but local commands run in PowerShell on Windows.";
  }
  return undefined;
}

function usesPowerShellIncompatiblePosix(command: string): boolean {
  const trimmed = command.trim();
  return [
    /\bmkdir\s+-p\b/i,
    /<<\s*['"]?EOF['"]?/i,
    /\bcat\s+>\s+\S+\s+<</i,
    /\bcd\s+\$\(pwd\)/i,
    /\s&&\s/,
    /(^|\s)&\s*sleep\b/i
  ].some((pattern) => pattern.test(trimmed));
}

function explicitlyInvokesAlternateShell(command: string): boolean {
  return /^(?:cmd(?:\.exe)?|bash|sh|wsl|pwsh|powershell(?:\.exe)?)\b/i.test(command.trim());
}
