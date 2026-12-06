import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { assertReadableByDenyRules, displayPath, resolveReadablePath, resolveShellCwd } from "../permissions.js";
import { ensureWorkspaceIndex } from "../workspace-index.js";
import type { LocalToolContext, ToolAction, ToolResult } from "@swarm/protocol";
import type { ShellCommandResult } from "../file-grep.js";
import { runShellCommand } from "@swarm/protocol";
import { classifyProcessError, isRetryableProcessError, recoverySuggestionForToolFailure, shellQuote, validateShellCommandForHost } from "./shell-process-tools.js";

export async function executeCodeTest(action: Extract<ToolAction, { type: "code.test" }>, context: LocalToolContext): Promise<ToolResult> {
  if (!action.command.trim()) {
    throw new Error("code.test requires command");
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
        ? "Rewrite the test command using PowerShell syntax, or explicitly invoke an available shell such as bash/wsl/cmd when that is intentional."
        : "Rewrite the test command for the configured host shell."
    };
  }
  const cwd = resolveShellCwd(action.cwd, context);
  const timeoutMs = Math.max(5000, action.timeoutMs ?? 300_000);
  const result = await runShellCommand(action.command, { cwd, timeoutMs, maxOutputBytes: 500_000 });

  if (result.error) {
    return {
      action: "code.test",
      status: "failed",
      summary: `test command failed: ${result.error}`,
      content: `$ ${action.command}\nERROR: ${result.error}`,
      errors: [result.error],
      errorCode: classifyProcessError(result),
      retryable: isRetryableProcessError(result),
      recoverable: true,
      recoverySuggestion: recoverySuggestionForToolFailure(action.type, classifyProcessError(result), result.error, result),
      metadata: { cwd: displayPath(cwd, context.workspace), error: result.error }
    };
  }

  const passed = result.exitCode === 0;
  return {
    action: "code.test",
    status: passed && !result.timedOut ? "success" : "failed",
    summary: passed ? "tests passed" : `tests failed (exit ${result.exitCode})`,
    content: [`$ ${action.command}`, result.stdout, result.stderr ? `stderr:\n${result.stderr}` : ""].filter(Boolean).join("\n").trim(),
    errorCode: passed && !result.timedOut ? undefined : classifyProcessError(result),
    retryable: passed && !result.timedOut ? undefined : isRetryableProcessError(result),
    recoverable: passed && !result.timedOut ? undefined : true,
    recoverySuggestion: passed && !result.timedOut ? undefined : recoverySuggestionForToolFailure(action.type, classifyProcessError(result), `${result.stdout}\n${result.stderr}`, result),
    data: {
      cwd: displayPath(cwd, context.workspace),
      passed,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      truncated: result.truncated
    }
  };
}

export async function executeCodeBuild(action: Extract<ToolAction, { type: "code.build" }>, context: LocalToolContext): Promise<ToolResult> {
  if (!action.command.trim()) {
    throw new Error("code.build requires command");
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
        ? "Rewrite the build command using PowerShell syntax, or explicitly invoke an available shell such as bash/wsl/cmd when that is intentional."
        : "Rewrite the build command for the configured host shell."
    };
  }
  const cwd = resolveShellCwd(action.cwd, context);
  const timeoutMs = Math.max(5000, action.timeoutMs ?? 300_000);
  const maxOutputBytes = Math.max(1024, action.maxOutputBytes ?? 500_000);
  const result = await runShellCommand(action.command, { cwd, timeoutMs, maxOutputBytes });
  const content = [`$ ${action.command}`, result.stdout, result.stderr ? `stderr:\n${result.stderr}` : ""].filter(Boolean).join("\n").trim();
  if (result.error) {
    return {
      action: action.type,
      status: "failed",
      summary: `build command failed: ${result.error}`,
      content: `$ ${action.command}\nERROR: ${result.error}`,
      errors: [result.error],
      errorCode: classifyProcessError(result),
      retryable: isRetryableProcessError(result),
      recoverable: true,
      recoverySuggestion: recoverySuggestionForToolFailure(action.type, classifyProcessError(result), result.error, result),
      metadata: { cwd: displayPath(cwd, context.workspace), error: result.error }
    };
  }
  return {
    action: action.type,
    status: result.exitCode === 0 && !result.timedOut ? "success" : "failed",
    summary: result.exitCode === 0 ? "build succeeded" : `build failed (exit ${result.exitCode})`,
    content,
    errorCode: result.exitCode === 0 && !result.timedOut ? undefined : classifyProcessError(result),
    retryable: result.exitCode === 0 && !result.timedOut ? undefined : isRetryableProcessError(result),
    recoverable: result.exitCode === 0 && !result.timedOut ? undefined : true,
    recoverySuggestion: result.exitCode === 0 && !result.timedOut ? undefined : recoverySuggestionForToolFailure(action.type, classifyProcessError(result), content, result),
    data: {
      cwd: displayPath(cwd, context.workspace),
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      truncated: result.truncated
    }
  };
}

export async function executeCodeLint(action: Extract<ToolAction, { type: "code.lint" }>, context: LocalToolContext): Promise<ToolResult> {
  const root = resolveShellCwd(action.root ?? ".", context);

  const statResult = await stat(root).catch(() => null);
  if (!statResult?.isDirectory()) {
    throw new Error(`code.lint root is not a directory: ${displayPath(root, context.workspace)}`);
  }

  const commands: string[] = [];

  const pkgJsonExists = await stat(resolve(root, "package.json")).then(() => true).catch(() => false);
  if (pkgJsonExists) {
    const raw = await readFile(resolve(root, "package.json"), "utf8");
    // A malformed/BOM-prefixed package.json must not abort linting: strip a
    // leading BOM, parse defensively, and on failure fall through to the eslint
    // probe + cargo + fallback instead of throwing past them.
    let pkg: { scripts?: Record<string, string>; eslintConfig?: unknown } | undefined;
    try {
      pkg = JSON.parse(raw.replace(/^\uFEFF/, "")) as { scripts?: Record<string, string>; eslintConfig?: unknown };
    } catch {
      pkg = undefined;
    }
    if (pkg?.scripts?.lint) {
      commands.push(`npm run lint`);
    } else if (pkg?.eslintConfig || await hasEslintConfig(root)) {
      commands.push(`npx eslint .`);
    }
  }

  const cargoExists = await stat(resolve(root, "Cargo.toml")).then(() => true).catch(() => false);
  if (cargoExists) {
    commands.push(`cargo clippy -- -D warnings 2>&1 || true`);
  }

  if (commands.length === 0) {
    return {
      action: "code.lint",
      status: "success",
      summary: "no recognized linter configuration found",
      data: { cwd: displayPath(root, context.workspace) }
    };
  }

  const results: ToolResult[] = [];
  for (const cmd of commands) {
    const shellResult = await runShellCommand(cmd, { cwd: root, timeoutMs: 120_000, maxOutputBytes: 300_000 });
    const status = shellResult.exitCode === 0 && !shellResult.timedOut && !shellResult.error ? "success" : "failed";
    const content = [`$ ${cmd}`, shellResult.stdout, shellResult.stderr ? `stderr:\n${shellResult.stderr}` : ""].filter(Boolean).join("\n").trim();
    const errorCode = status === "failed" ? classifyProcessError(shellResult) : undefined;
    results.push({
      action: "code.lint",
      status,
      summary: `lint command exited ${shellResult.exitCode}`,
      content,
      errors: status === "failed" ? [shellResult.error ?? `lint command exited ${shellResult.exitCode ?? shellResult.signal ?? "unknown"}`] : undefined,
      errorCode,
      retryable: status === "failed" ? isRetryableProcessError(shellResult) : undefined,
      recoverable: status === "failed" ? true : undefined,
      recoverySuggestion: status === "failed" ? recoverySuggestionForToolFailure("code.lint", errorCode, content, shellResult) : undefined,
      data: {
        command: cmd,
        exitCode: shellResult.exitCode,
        timedOut: shellResult.timedOut,
        truncated: shellResult.truncated
      }
    });
  }

  return aggregateLintResults(results);
}

async function hasEslintConfig(root: string): Promise<boolean> {
  const candidates = [
    "eslint.config.js",
    "eslint.config.mjs",
    "eslint.config.cjs",
    ".eslintrc",
    ".eslintrc.js",
    ".eslintrc.cjs",
    ".eslintrc.json",
    ".eslintrc.yaml",
    ".eslintrc.yml"
  ];
  for (const candidate of candidates) {
    if (await stat(resolve(root, candidate)).then(() => true).catch(() => false)) {
      return true;
    }
  }
  return false;
}

export function aggregateLintResults(results: ToolResult[]): ToolResult {
  return {
    action: "code.lint",
    status: results.some((result) => result.status === "failed") ? "failed" : "success",
    summary: `ran ${results.length} linter(s)`,
    content: results.map((r) => r.content).filter(Boolean).join("\n\n"),
    errors: results.flatMap((result) => result.errors ?? []),
    errorCode: results.find((result) => result.status === "failed")?.errorCode,
    retryable: results.some((result) => result.retryable),
    recoverable: results.some((result) => result.status === "failed") ? true : undefined,
    recoverySuggestion: results.find((result) => result.status === "failed")?.recoverySuggestion,
    data: results.map((r) => r.data)
  };
}

export async function executeGitStatus(action: Extract<ToolAction, { type: "git.status" }>, context: LocalToolContext): Promise<ToolResult> {
  const cwd = resolveShellCwd(action.cwd, context);
  const result = await runShellCommand("git status --porcelain --branch", { cwd, timeoutMs: 30_000, maxOutputBytes: 200_000 });

  if (result.error) {
    return {
      action: "git.status",
      status: "failed",
      summary: `git status failed: ${result.error}`,
      content: `$ git status --porcelain --branch\nERROR: ${result.error}`,
      errors: [result.error],
      metadata: { cwd: displayPath(cwd, context.workspace), error: result.error }
    };
  }
  if (isNotGitRepositoryResult(result)) {
    return {
      action: "git.status",
      status: "success",
      summary: "git status skipped: not a git repository",
      content: [`$ git status --porcelain --branch`, result.stderr || result.stdout || "not a git repository"].join("\n"),
      data: {
        cwd: displayPath(cwd, context.workspace),
        skipped: true,
        reason: "not_git_repository",
        staged: 0,
        unstaged: 0,
        files: []
      }
    };
  }

  const lines = result.stdout.split(/\r?\n/).filter(Boolean);
  const staged = lines.filter((l) => !l.startsWith("##") && l[1] !== " " && l[2] !== " ").length;
  const unstaged = lines.filter((l) => l[1] === " " || l[2] === " ").length;
  const branchLine = lines.find((l) => l.startsWith("##"));

  return {
    action: "git.status",
    status: result.exitCode === 0 ? "success" : "failed",
    summary: `git status: ${branchLine ?? "unknown branch"}, ${staged} staged, ${unstaged} unstaged`,
    content: result.stdout,
    data: {
      cwd: displayPath(cwd, context.workspace),
      branch: branchLine?.replace("## ", "").split("...")[0] ?? "unknown",
      staged,
      unstaged,
      files: lines.filter((l) => !l.startsWith("##"))
    }
  };
}

export async function executeGitDiff(action: Extract<ToolAction, { type: "git.diff" }>, context: LocalToolContext): Promise<ToolResult> {
  const cwd = resolveShellCwd(action.cwd, context);
  const args = action.staged ? ["diff", "--staged"] : ["diff"];
  const cmd = `git ${args.join(" ")}`;
  const result = await runShellCommand(cmd, { cwd, timeoutMs: 60_000, maxOutputBytes: 300_000 });

  if (result.error) {
    return {
      action: "git.diff",
      status: "failed",
      summary: `git diff failed: ${result.error}`,
      content: `$ ${cmd}\nERROR: ${result.error}`,
      errors: [result.error],
      metadata: { cwd: displayPath(cwd, context.workspace), error: result.error }
    };
  }
  if (isNotGitRepositoryResult(result)) {
    return {
      action: "git.diff",
      status: "success",
      summary: "git diff skipped: not a git repository",
      content: [`$ ${cmd}`, result.stderr || result.stdout || "not a git repository"].join("\n"),
      data: {
        cwd: displayPath(cwd, context.workspace),
        skipped: true,
        reason: "not_git_repository",
        staged: action.staged ?? false,
        bytes: 0,
        truncated: result.truncated
      }
    };
  }

  return {
    action: "git.diff",
    status: result.exitCode === 0 ? "success" : "failed",
    summary: `git ${action.staged ? "diff --staged" : "diff"}: ${result.stdout.length} bytes`,
    content: result.stdout || "(no changes)",
    data: {
      cwd: displayPath(cwd, context.workspace),
      staged: action.staged ?? false,
      bytes: result.stdout.length,
      truncated: result.truncated
    }
  };
}

function isNotGitRepositoryResult(result: ShellCommandResult): boolean {
  return result.exitCode !== 0 && /not a git repository|not a git command|fatal:.*not.*git/i.test(`${result.stderr}\n${result.stdout}`);
}

export async function executeGitLog(action: Extract<ToolAction, { type: "git.log" }>, context: LocalToolContext): Promise<ToolResult> {
  const cwd = resolveShellCwd(action.cwd, context);
  const maxCommits = Math.max(1, action.maxCommits ?? 20);
  const cmd = `git log --oneline --max-count=${maxCommits}`;
  const result = await runShellCommand(cmd, { cwd, timeoutMs: 30_000, maxOutputBytes: 100_000 });

  if (result.error) {
    return {
      action: "git.log",
      status: "failed",
      summary: `git log failed: ${result.error}`,
      content: `$ ${cmd}\nERROR: ${result.error}`,
      errors: [result.error],
      metadata: { cwd: displayPath(cwd, context.workspace), error: result.error }
    };
  }

  const commits = result.stdout.split(/\r?\n/).filter(Boolean);
  return {
    action: "git.log",
    status: result.exitCode === 0 ? "success" : "failed",
    summary: `git log: ${commits.length} commits`,
    content: result.stdout || "(no commits)",
    data: {
      cwd: displayPath(cwd, context.workspace),
      count: commits.length,
      commits: commits.map((line) => {
        const space = line.indexOf(" ");
        return { hash: line.slice(0, space), message: line.slice(space + 1) };
      })
    }
  };
}

export async function executeGitBranch(action: Extract<ToolAction, { type: "git.branch" }>, context: LocalToolContext): Promise<ToolResult> {
  const cwd = resolveShellCwd(action.cwd, context);

  const cmdError = (cmd: string, error: string): ToolResult => ({
    action: "git.branch",
    status: "failed",
    summary: `git branch failed: ${error}`,
    content: `$ ${cmd}\nERROR: ${error}`,
    errors: [error],
    metadata: { cwd: displayPath(cwd, context.workspace), error }
  });

  if (action.action === "list" || !action.action) {
    const cmd = "git branch --list";
    const result = await runShellCommand(cmd, { cwd, timeoutMs: 30_000, maxOutputBytes: 100_000 });
    if (result.error) return cmdError(cmd, result.error);
    const branches = result.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return {
      action: "git.branch",
      status: result.exitCode === 0 ? "success" : "failed",
      summary: `git branch: ${branches.length} branches`,
      content: result.stdout,
      data: {
        cwd: displayPath(cwd, context.workspace),
        branches: branches.map((b) => ({ name: b.replace(/^\*\s*/, ""), current: b.startsWith("*") }))
      }
    };
  }

  if (action.action === "create" && action.name) {
    const cmd = `git branch "${action.name}"`;
    const result = await runShellCommand(cmd, { cwd, timeoutMs: 30_000, maxOutputBytes: 10_000 });
    if (result.error) return cmdError(cmd, result.error);
    return {
      action: "git.branch",
      status: result.exitCode === 0 ? "success" : "failed",
      summary: `created branch "${action.name}"`,
      content: result.stdout,
      data: { cwd: displayPath(cwd, context.workspace), created: action.name }
    };
  }

  if (action.action === "switch" && action.name) {
    const cmd = `git checkout "${action.name}"`;
    const result = await runShellCommand(cmd, { cwd, timeoutMs: 60_000, maxOutputBytes: 50_000 });
    if (result.error) return cmdError(cmd, result.error);
    return {
      action: "git.branch",
      status: result.exitCode === 0 ? "success" : "failed",
      summary: `switched to branch "${action.name}"`,
      content: result.stdout,
      data: { cwd: displayPath(cwd, context.workspace), switchedTo: action.name }
    };
  }

  throw new Error(`git.branch ${action.action} requires name`);
}

export async function executeGitShow(action: Extract<ToolAction, { type: "git.show" }>, context: LocalToolContext): Promise<ToolResult> {
  const cwd = resolveShellCwd(action.cwd, context);
  const revision = shellQuote(action.revision?.trim() || "HEAD");
  const cmd = action.path
    ? `git show --no-ext-diff -- ${shellQuote(action.path)}`
    : `git show --no-ext-diff --stat --patch ${revision}`;
  const result = await runShellCommand(cmd, { cwd, timeoutMs: 60_000, maxOutputBytes: Math.max(1024, action.maxOutputBytes ?? 300_000) });
  if (result.error) {
    return {
      action: action.type,
      status: "failed",
      summary: `git show failed: ${result.error}`,
      content: `$ ${cmd}\nERROR: ${result.error}`,
      errors: [result.error],
      metadata: { cwd: displayPath(cwd, context.workspace), error: result.error }
    };
  }
  return {
    action: action.type,
    status: result.exitCode === 0 ? "success" : "failed",
    summary: `git show: ${result.stdout.length} bytes`,
    content: result.stdout || "(no output)",
    data: {
      cwd: displayPath(cwd, context.workspace),
      revision: action.revision ?? "HEAD",
      path: action.path,
      bytes: result.stdout.length,
      truncated: result.truncated
    }
  };
}

export async function executePackageInstall(action: Extract<ToolAction, { type: "package.install" }>, context: LocalToolContext): Promise<ToolResult> {
  if (!action.command.trim()) {
    throw new Error("package.install requires command");
  }
  const cwd = resolveShellCwd(action.cwd, context);
  const timeoutMs = Math.max(30_000, action.timeoutMs ?? 300_000);
  const result = await runShellCommand(action.command, { cwd, timeoutMs, maxOutputBytes: 300_000 });

  if (result.error) {
    return {
      action: "package.install",
      status: "failed",
      summary: `install failed: ${result.error}`,
      content: `$ ${action.command}\nERROR: ${result.error}`,
      errors: [result.error],
      metadata: { cwd: displayPath(cwd, context.workspace), error: result.error }
    };
  }

  return {
    action: "package.install",
    status: result.exitCode === 0 && !result.timedOut ? "success" : "failed",
    summary: result.exitCode === 0 ? "install succeeded" : `install failed (exit ${result.exitCode})`,
    content: [`$ ${action.command}`, result.stdout, result.stderr ? `stderr:\n${result.stderr}` : ""].filter(Boolean).join("\n").trim(),
    data: {
      cwd: displayPath(cwd, context.workspace),
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      truncated: result.truncated
    }
  };
}

export async function readPackageInfo(action: Extract<ToolAction, { type: "package.info" }>, context: LocalToolContext): Promise<ToolResult> {
  const cwd = resolveReadablePath(action.cwd ?? ".", context);
  const manifests = action.manifest ? [action.manifest] : ["package.json", "pyproject.toml", "Cargo.toml", "go.mod"];
  const found: Array<{ path: string; content: string }> = [];
  for (const manifest of manifests) {
    const resolved = resolve(cwd, manifest);
    try {
      assertReadableByDenyRules(resolved, context);
      const info = await stat(resolved);
      if (info.isFile()) {
        found.push({ path: displayPath(resolved, context.workspace), content: await readFile(resolved, "utf8") });
      }
    } catch {
      // Absence is expected when probing multiple manifest names.
    }
  }
  return {
    action: action.type,
    status: "success",
    summary: `found ${found.length} package manifest(s)`,
    content: found.map((item) => `--- ${item.path} ---\n${item.content}`).join("\n\n"),
    data: found.map((item) => ({ path: item.path, bytes: Buffer.byteLength(item.content, "utf8") }))
  };
}

export async function detectProject(action: Extract<ToolAction, { type: "project.detect" }>, context: LocalToolContext): Promise<ToolResult> {
  const root = resolveReadablePath(action.root ?? ".", context);
  const index = await ensureWorkspaceIndex(root).catch(() => undefined);
  const manifestNames = [
    "package.json",
    "tsconfig.json",
    "pyproject.toml",
    "Cargo.toml",
    "go.mod",
    "pom.xml",
    "build.gradle"
  ];
  const matches = index
    ? index.files
        .filter((item) => manifestNames.some((name) => item.path.endsWith(name)))
        .map((item) => {
          const kind = item.path.endsWith("package.json")
            ? "node"
            : item.path.endsWith("tsconfig.json")
              ? "typescript"
              : item.path.endsWith("pyproject.toml")
                ? "python"
                : item.path.endsWith("Cargo.toml")
                  ? "rust"
                  : item.path.endsWith("go.mod")
                    ? "go"
                    : item.path.endsWith("pom.xml")
                      ? "java-maven"
                      : "java-gradle";
          return { file: displayPath(resolve(root, item.path), context.workspace), kind };
        })
    : [];
  return {
    action: action.type,
    status: "success",
    summary: matches.length ? `detected ${matches.map((item) => item.kind).join(", ")}${index ? " via workspace index" : ""}` : "no known project manifests detected",
    data: {
      root: displayPath(root, context.workspace),
      index_hit: Boolean(index),
      kinds: [...new Set(matches.map((item) => item.kind))],
      manifests: matches,
      workspace_index: index
        ? {
            detected: index.detected,
            packageManager: index.packageManager,
            files: index.files.length,
            recentFiles: index.recentFiles.slice(0, 10).map((file) => displayPath(file.path, context.workspace))
          }
        : undefined
    }
  };
}
