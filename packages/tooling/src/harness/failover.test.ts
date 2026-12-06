import { strict as assert } from "node:assert";
import test from "node:test";
import { HarnessFailoverManager, buildHandoffPrompt, classifyFailover } from "./failover.js";

test("classifyFailover detects quota, auth, outage, refusal, budget, and toolsDown", () => {
  assert.equal(classifyFailover({ text: "HTTP 429 rate limit exceeded" }), "quota_exceeded");
  assert.equal(classifyFailover({ text: "Claude is not signed in; token expired" }), "auth_expired");
  assert.equal(classifyFailover({ text: "503 Service Unavailable from upstream" }), "provider_outage");
  assert.equal(classifyFailover({ text: "Model safety refusal: cannot assist with that" }), "model_refusal");
  assert.equal(classifyFailover({ isBudgetReached: true }), "budget_reached");
  assert.equal(classifyFailover({ toolsDown: true }), "tools_down");
  assert.equal(classifyFailover({ text: "ordinary syntax error in unit test" }), undefined);
});

test("HarnessFailoverManager orders healthy candidates first and restores after cooldown", () => {
  const mgr = new HarnessFailoverManager({ priority: ["claude", "codex", "kimi"] });
  const t0 = 1_700_000_000_000;
  assert.deepEqual(mgr.selectOrder("claude", ["codex", "kimi"], t0), ["claude", "codex", "kimi"]);

  mgr.markDegraded("claude", "quota_exceeded", "429", 60_000, t0);
  assert.deepEqual(mgr.selectOrder("claude", ["codex", "kimi"], t0 + 10_000), ["codex", "kimi", "claude"]);

  // After cooldown elapses, claude returns to front
  assert.deepEqual(mgr.selectOrder("claude", ["codex", "kimi"], t0 + 61_000), ["claude", "codex", "kimi"]);

  // Handoff brief preserves context
  const brief = buildHandoffPrompt({
    fromHarness: "claude",
    toHarness: "codex",
    reason: "quota_exceeded",
    originalPrompt: "Fix the parser bug",
    lastWords: "Identified issue in line 42",
    gitSummary: "M src/parser.ts"
  });
  assert.ok(brief.includes('Previous harness "claude"'));
  assert.ok(brief.includes('You ("codex")'));
  assert.ok(brief.includes("M src/parser.ts"));
  assert.ok(brief.includes("Fix the parser bug"));
});
