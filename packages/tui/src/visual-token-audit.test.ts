import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { findSwarmRoot } from "@swarm/config";

const BARE_COLOR_LITERAL = /(?<quote>["'])(?:cyan|gray|yellow|red|green|magenta|blue|white|brightCyan|brightGreen|brightYellow|brightRed|brightMagenta|brightBlue|brightWhite)\k<quote>/gu;

function collectUiSurfaceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectUiSurfaceFiles(full));
    } else if (entry.name.endsWith(".tsx") && !entry.name.endsWith(".test.tsx")) {
      results.push(full);
    }
  }
  return results.sort();
}

test("TUI UI surfaces use semantic visual tokens instead of bare ANSI colors", () => {
  const tuiSrc = join(findSwarmRoot(import.meta.url), "packages/tui/src");
  const files = collectUiSurfaceFiles(tuiSrc);
  assert.ok(files.length >= 10, `expected >= 10 TUI .tsx surface files under ${tuiSrc}`);
  const violations = files.flatMap((file) => bareColorViolations(file));

  assert.deepEqual(violations, []);
});

function bareColorViolations(file: string): string[] {
  const source = readFileSync(file, "utf8");
  const violations: string[] = [];
  for (const match of source.matchAll(BARE_COLOR_LITERAL)) {
    const lineNumber = 1 + source.slice(0, match.index).split(/\r?\n/u).length - 1;
    const line = source.split(/\r?\n/u)[lineNumber - 1]?.trim() ?? "";
    violations.push(`${relative(process.cwd(), file)}:${lineNumber}: ${line}`);
  }
  return violations;
}
