import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface Ran { code: number; stdout: string; stderr: string }
/** Runs a program in a folder and says how it ended; never throws. Tests pass their own. */
export type Run = (command: string, args: string[], cwd: string) => Promise<Ran>;

export const runCommand: Run = (command, args, cwd) => new Promise((resolveRun) => {
  execFile(command, args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
    if (!error) return resolveRun({ code: 0, stdout, stderr });
    const code = typeof error.code === "number" ? error.code : 127;
    resolveRun({ code, stdout, stderr: stderr || error.message });
  });
});

let cachedRoot: string | undefined;
let cachedVersion: string | undefined;
let cachedCommit: string | undefined | null = null;

/**
 * Walks up from `fromUrl` (defaulting to this module) until it finds the root
 * `agent-swarm-cli` package.json. Falls back to the nearest package.json.
 */
export function findSwarmRoot(fromUrl: string = import.meta.url): string {
  let current = dirname(fileURLToPath(fromUrl));
  let fallback: string | undefined;
  while (true) {
    const pkgPath = join(current, "package.json");
    if (existsSync(pkgPath)) {
      fallback ??= current;
      try {
        const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { name?: string };
        if (parsed.name === "agent-swarm-cli") {
          return realpathSync(current);
        }
      } catch {
        // Keep walking up.
      }
    }
    const parent = dirname(current);
    if (parent === current) {
      return fallback ? realpathSync(fallback) : resolve(dirname(fileURLToPath(fromUrl)), "..");
    }
    current = parent;
  }
}

/** The root of this Swarm install: the folder with its root package.json and dist/, and .git in a clone. */
export function swarmRoot(): string {
  cachedRoot ??= findSwarmRoot(import.meta.url);
  return cachedRoot;
}

/** The Swarm CLI version from the root package.json. */
export function loadSwarmVersion(): string {
  if (cachedVersion) {
    return cachedVersion;
  }
  try {
    const raw = readFileSync(join(swarmRoot(), "package.json"), "utf8");
    const parsed = JSON.parse(raw) as { version?: unknown };
    if (typeof parsed.version === "string" && parsed.version.trim()) {
      cachedVersion = parsed.version.trim();
      return cachedVersion;
    }
  } catch {
    // Fallback below.
  }
  return "0.1.0";
}

function checkoutCommit(root: string): string | undefined {
  try {
    const [top, commit] = execFileSync("git", ["-C", root, "rev-parse", "--show-toplevel", "--short", "HEAD"],
      { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n");
    return top && realpathSync(top) === realpathSync(root) ? commit : undefined;
  } catch {
    return undefined;
  }
}

/** The commit this install's checkout is at, short, read once per process; undefined when it is no git checkout. */
export function swarmCommit(): string | undefined {
  if (cachedCommit === null) {
    cachedCommit = checkoutCommit(swarmRoot());
  }
  return cachedCommit;
}
