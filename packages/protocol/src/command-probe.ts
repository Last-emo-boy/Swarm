import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

/** Resolve a command name or absolute path to an executable file, skipping `exclude` (the worker shim directory). */
export function executable(name: string, path: string, exclude?: string): string {
  if (name.includes("/") && !isAbsolute(name)) throw new Error(`${name} must be a command name or an absolute path`);
  const candidates = isAbsolute(name)
    ? [name]
    : path.split(delimiter).filter((dir) => isAbsolute(dir) && dir !== exclude).map((dir) => join(dir, name));
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) {
        accessSync(candidate, constants.X_OK);
        return candidate;
      }
    } catch {
      // Not an executable file here; try the next PATH directory.
    }
  }
  throw new Error(`${name} is not an executable file${isAbsolute(name) ? "" : " on PATH"}`);
}

/** Runs a CLI command and returns stdout; tests inject a fake probe. */
export type Probe = (argv: readonly string[]) => Promise<string>;

export function commandProbe(cwd: string, env: NodeJS.ProcessEnv = process.env): Probe {
  return async (argv) => {
    const [program, ...args] = argv;
    const { stdout } = await exec(program!, args, { cwd, env, timeout: 60_000, maxBuffer: 4 * 1024 * 1024 });
    return stdout;
  };
}
