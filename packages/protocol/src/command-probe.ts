import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

/** Runs a CLI command and returns stdout; tests inject a fake probe. */
export type Probe = (argv: readonly string[]) => Promise<string>;

export function commandProbe(cwd: string, env: NodeJS.ProcessEnv = process.env): Probe {
  return async (argv) => {
    const [program, ...args] = argv;
    const { stdout } = await exec(program!, args, { cwd, env, timeout: 60_000, maxBuffer: 4 * 1024 * 1024 });
    return stdout;
  };
}
