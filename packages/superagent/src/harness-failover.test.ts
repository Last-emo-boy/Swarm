import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { HarnessFailoverManager, type Harness } from "@swarm/tooling/harness";
import { harnessTurns } from "./harness-turns.js";
import type { WorkLink, WorkStart } from "./work-link.js";

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function fakeHarness(id: string): Harness {
  return {
    id,
    kind: {
      label: id.toUpperCase(),
      tool: (name: string) => `mcp__ticket__${name}`
    } as unknown as Harness["kind"],
    command: id,
    env: {},
    extraArgs: []
  } as unknown as Harness;
}

test("harnessTurns seamlessly fails over from a quota-exhausted harness to the next fallback with handoff context", async () => {
  const dir = mkdtempSync(join(tmpdir(), "swarm-failover-"));
  dirs.push(dir);
  const failover = new HarnessFailoverManager({ priority: ["claude", "codex"] });
  const calls: Array<{ harness: string; prompt: string }> = [];

  const turns = await harnessTurns({
    ticketId: "tkt-failover-1",
    link: { tools: { args: ["superagent", "mcp"], env: {} } } as unknown as WorkLink,
    start: {
      directory: dir,
      prompt: "Base instructions",
      write: "local",
      blockedCommands: []
    } as unknown as WorkStart,
    entry: ["node", "dist/index.js"],
    harness: "claude",
    fallbacks: ["codex"],
    failover,
    limits: { steps: 10, toolCalls: 50 },
    runner: {
      resolve: (id) => fakeHarness(id),
      check: async () => {},
      checkBudget: () => {},
      run: (async (harness: Harness, _req: unknown, prompt: string) => {
        calls.push({ harness: harness.id, prompt });
        if (harness.id === "claude") {
          return { status: "failed", text: "partial progress", error: "HTTP 429 rate limit exceeded", lost: false, durationMs: 10, stderr: "", done: false };
        }
        return { status: "completed", text: "finished cleanly on codex", session: "sess-codex-1", lost: false, durationMs: 10, stderr: "", done: true };
      }) as unknown as NonNullable<Parameters<typeof harnessTurns>[0]["runner"]>["run"]
    }
  });

  assert.ok("run" in turns, "harnessTurns should succeed");
  const result = await turns.run("Implement feature X");
  assert.equal(result.failed, false);
  assert.equal(result.words, "finished cleanly on codex");
  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.harness, "claude");
  assert.equal(calls[1]!.harness, "codex");
  assert.ok(calls[1]!.prompt.includes("[Harness Failover Handoff]"));
  assert.ok(calls[1]!.prompt.includes("quota_exceeded"));
  assert.ok(calls[1]!.prompt.includes("Implement feature X"));
  assert.equal(failover.isDegraded("claude"), true);
  assert.equal(failover.isDegraded("codex"), false);
});
