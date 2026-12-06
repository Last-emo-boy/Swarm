import { spawn } from "node:child_process";
import { basename } from "node:path";

/** The variable naming directories a Swarm process keeps first on PATH in login shells. */
export const SHELL_PATH_FIRST = "SWARM_SHELL_PATH_FIRST";
const POSIX_SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "ash"]);
const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

/** `command` as a login `shell` runs it with `env`'s directories first on PATH; unchanged without them or in a shell that is not POSIX. */
export function withPathFirst(command: string, shell: string, env: NodeJS.ProcessEnv = process.env): string {
  const first = env[SHELL_PATH_FIRST];
  if (!first || !POSIX_SHELLS.has(basename(shell))) return command;
  return `PATH=${quote(first)}:"$PATH"; export PATH\n${command}`;
}

export type ShellCommandResult = {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
  error?: string;
};

/** Shared shell runner used by tools that wrap shell commands, and by the shell a mesh node lends its peers. */
export async function runShellCommand(
  command: string,
  options: { cwd: string; timeoutMs: number; maxOutputBytes: number }
): Promise<ShellCommandResult> {
  const shell = process.platform === "win32" ? "powershell.exe" : process.env.SHELL || "/bin/sh";
  const args = process.platform === "win32" ? ["-NoProfile", "-Command", command] : ["-lc", withPathFirst(command, shell)];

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

    const child = spawn(shell, args, { cwd: options.cwd, env: process.env, windowsHide: true });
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
    child.on("error", (error) => {
      clearTimeout(timer);
      finish({ error: error.message });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      finish({ exitCode: code, signal });
    });
  });
}
