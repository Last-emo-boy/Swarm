import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import {
  ActionApprovalBroker,
  BrokerConflictError,
  BrokerForbiddenError,
  CredentialVault,
  IdempotencyLedger,
  SpaceRegistry,
  TaintTracker,
  checkDisclosure,
  createDefaultCapabilityTable,
  evaluateEgress,
  readableKnowledgeScopes,
  writableKnowledgeScopes,
  type BrokerTaskContext
} from "./index.js";

const dirs: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "swarm-broker-test-"));
  dirs.push(dir);
  return dir;
};

after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

test("CredentialVault encrypts secrets at rest with AES-256-GCM and redacts listings", () => {
  const base = tempDir();
  const vault = new CredentialVault({
    dataDir: join(base, "data"),
    masterKeyPath: join(base, "keys", "master.key")
  });
  vault.set("acme", "feishu", { appId: "cli_123", appSecret: "super-secret-value", userToken: "u-tok-999" });
  const rawCiphertext = readFileSync(vault.storePath, "utf8");
  assert.equal(rawCiphertext.includes("super-secret-value"), false);
  assert.equal(rawCiphertext.includes("u-tok-999"), false);

  const decrypted = vault.get("acme", "feishu");
  assert.deepEqual(decrypted, { appId: "cli_123", appSecret: "super-secret-value", userToken: "u-tok-999" });

  const redacted = vault.listRedacted("acme");
  assert.equal(redacted.length, 1);
  assert.equal(redacted[0]!.fields.appId?.preview, "cli_123");
  assert.equal(redacted[0]!.fields.appSecret?.redacted, true);
  assert.equal(redacted[0]!.fields.appSecret?.preview, "***");
  assert.equal(vault.delete("acme", "feishu"), true);
  assert.equal(vault.get("acme", "feishu"), undefined);
});

test("SpaceRegistry resolves chats to spaces and computes readable knowledge scopes", () => {
  const base = tempDir();
  const registry = new SpaceRegistry({ storePath: join(base, "spaces.json") });
  registry.upsert({
    id: "acme",
    kind: "company",
    label: "Acme Corp",
    channels: [{ source: "feishu", chatIds: ["oc_acme_1"], globalEntry: false }],
    allowOwnerWriteNetwork: false
  });
  const resolved = registry.resolveSpaceForChat("feishu", "oc_acme_1");
  assert.equal(resolved.space.id, "acme");
  assert.deepEqual(readableKnowledgeScopes(resolved.space), ["space:acme", "shared"]);
  assert.deepEqual(
    readableKnowledgeScopes(registry.get("personal")!, { allCompanySpaceIds: registry.companySpaceIds() }),
    ["private", "shared", "space:acme"]
  );
  assert.deepEqual(readableKnowledgeScopes(resolved.space, { isWebhook: true }), ["shared"]);
});

test("TaintTracker and disclosure guard prevent cross-space and private leaks", () => {
  const base = tempDir();
  const tracker = new TaintTracker({ storePath: join(base, "taint.json") });
  tracker.taint("task-1", ["private", "space:acme"]);
  assert.deepEqual(tracker.labelsOf("task-1"), ["private", "space:acme"]);

  const toGroup = checkDisclosure(tracker.labelsOf("task-1"), { spaceId: "acme" });
  assert.equal(toGroup.allowed, false);
  if (!toGroup.allowed) {
    assert.deepEqual(toGroup.blockedLabels, ["private"]);
    assert.equal(toGroup.rerouteToOwner, true);
  }

  const toOtherCompany = checkDisclosure(["space:acme"], { spaceId: "beta" });
  assert.equal(toOtherCompany.allowed, false);

  const toOwner = checkDisclosure(tracker.labelsOf("task-1"), { ownerSeat: true });
  assert.equal(toOwner.allowed, true);

  assert.deepEqual(writableKnowledgeScopes(["private"], { spaceId: "acme", ownerAuthorized: false }), ["private"]);
  assert.deepEqual(writableKnowledgeScopes(["space:acme"], { spaceId: "acme", ownerAuthorized: false }), ["space:acme", "private"]);
  assert.deepEqual(writableKnowledgeScopes(["space:acme", "space:beta"], { spaceId: "acme", ownerAuthorized: false }), ["private"]);
});

test("CapabilityTable is immutable and enforces owner/member/guest rules", () => {
  const table = createDefaultCapabilityTable();
  assert.throws(() => {
    table.define("tool.write", { who: "anyone", check: () => null });
  }, /already defined/);

  const memberCtx: BrokerTaskContext = {
    taskId: "t1",
    spaceId: "acme",
    actorId: "ou_member",
    actorRole: "member",
    originKind: "group",
    authorizedWork: true,
    ownerReleased: false,
    delegated: true
  };
  assert.equal(table.can(memberCtx, "tool.write"), null);
  assert.throws(() => table.must(memberCtx, "lark.personalMail"), BrokerForbiddenError);
  assert.throws(() => table.must(memberCtx, "lark.highRisk", { risk: "high" }), BrokerForbiddenError);

  const ownerCtx: BrokerTaskContext = {
    ...memberCtx,
    actorId: "ou_owner",
    actorRole: "owner",
    originKind: "direct",
    ownerReleased: true,
    delegated: false
  };
  assert.equal(table.can(ownerCtx, "lark.personalMail"), null);
  assert.equal(table.can(ownerCtx, "lark.openapi", { method: "GET" }), null);
  assert.ok(table.can(ownerCtx, "lark.openapi", { method: "DELETE" })?.includes("DELETE"));
});

test("ActionApprovalBroker settles blocking requests idempotently and IdempotencyLedger guards replay", async () => {
  const base = tempDir();
  const broker = new ActionApprovalBroker({ storePath: join(base, "approvals.json") });
  const { approval, wait } = broker.request({
    taskId: "t-9",
    tool: "lark_workspace",
    fingerprint: "send-announcement",
    summary: "Post release note to all-hands",
    ttlMs: 5000
  });
  assert.match(approval.code, /^AP-[A-Z2-9]{4}$/);
  const first = broker.decide(approval.code, "approved", "ou_owner");
  assert.equal(first.changed, true);
  assert.equal(first.approval?.status, "approved");
  const decision = await wait;
  assert.equal(decision.status, "approved");
  const duplicate = broker.decide(approval.code, "rejected", "ou_owner");
  assert.equal(duplicate.changed, false);
  assert.equal(duplicate.approval?.status, "approved");
  broker.dispose();

  const ledgerPath = join(base, "idempotency.json");
  const ledger = new IdempotencyLedger({ storePath: ledgerPath });
  let calls = 0;
  const r1 = await ledger.recorded("op-1", async () => {
    calls++;
    return { sent: true };
  });
  const r2 = await ledger.recorded("op-1", async () => {
    calls++;
    return { sent: false };
  });
  assert.equal(calls, 1);
  assert.equal(r1.replayed, false);
  assert.equal(r2.replayed, true);
  assert.deepEqual(r2.value, { sent: true });

  // Simulate an interrupted in-flight operation on disk -> becomes uncertain (409) after restart
  writeFileSync(ledgerPath, JSON.stringify({
    "op-crash": { key: "op-crash", state: "in_flight", updatedAt: new Date().toISOString() }
  }));
  const restarted = new IdempotencyLedger({ storePath: ledgerPath });
  await assert.rejects(() => restarted.recorded("op-crash", async () => "ok"), BrokerConflictError);
});

test("evaluateEgress blocks SSRF targets and defaults to read-only HTTP methods", () => {
  assert.equal(evaluateEgress("https://example.com/docs", "GET").allowed, true);
  assert.equal(evaluateEgress("http://169.254.169.254/latest/meta-data", "GET").allowed, false);
  assert.equal(evaluateEgress("http://127.0.0.1:38171/v1/runs", "GET").allowed, false);
  assert.equal(evaluateEgress("http://10.0.2.15:38172/health", "GET").allowed, false);
  assert.equal(evaluateEgress("https://api.example.com/items", "POST").allowed, false);
  assert.equal(
    evaluateEgress("https://mcp.example.com/rpc", "POST", { allowedPostEndpoints: ["https://mcp.example.com/rpc"] }).allowed,
    true
  );
  assert.equal(
    evaluateEgress("https://api.example.com/items", "POST", { ownerWrite: true }).allowed,
    true
  );
});
