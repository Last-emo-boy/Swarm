import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { BrokerForbiddenError, TaintTracker, type BrokerTaskContext } from "@swarm/broker";
import { KnowledgeDistiller, KnowledgeLibrary } from "./index.js";

const dirs: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "swarm-kb-test-"));
  dirs.push(dir);
  return dir;
};

after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

test("KnowledgeLibrary commits Markdown pages to Git, generates INDEX.md, and searches Chinese trigrams", () => {
  const root = tempDir();
  const lib = new KnowledgeLibrary({ rootDir: root });
  try {
    lib.writePage({
      scope: "shared",
      path: "guides/feishu-cards",
      title: "飞书卡片审批规范",
      body: "所有高危写操作通过飞书互动卡片发送，管理员点击批准按钮后自动原地刷新卡片状态。"
    });
    lib.writePage({
      scope: "space:acme",
      path: "runbook/deploy",
      title: "Acme 生产发布手册",
      body: "发布前必须先通过 release gate 与 smoke 检查，确认所有节点心跳正常。"
    });

    // Verify INDEX.md was generated
    const indexMd = readFileSync(join(root, "shared", "INDEX.md"), "utf8");
    assert.ok(indexMd.includes("飞书卡片审批规范"));
    assert.ok(indexMd.includes("./guides/feishu-cards.md"));

    // Verify Git commit history exists
    const gitLog = execFileSync("git", ["log", "--oneline"], { cwd: root, encoding: "utf8" });
    assert.ok(gitLog.includes("kb(shared): update guides/feishu-cards.md"));
    assert.ok(gitLog.includes("kb(space:acme): update runbook/deploy.md"));

    // Chinese trigram & 2-char bigram search
    const hits1 = lib.search({ query: "飞书卡片审批", scopes: ["shared", "space:acme"] });
    assert.equal(hits1.length, 1);
    assert.equal(hits1[0]!.path, "guides/feishu-cards.md");

    const hits2 = lib.search({ query: "飞书", scopes: ["shared"] });
    assert.equal(hits2.length, 1);

    // Reindex picks up direct on-disk edits
    writeFileSync(join(root, "shared", "direct-edit.md"), "# 外部同步文档\n\n直接写入磁盘的内容也能被检索到。\n", "utf8");
    const sync = lib.reindexAll();
    assert.equal(sync.indexed, 1);
    const hits3 = lib.search({ query: "直接写入磁盘", scopes: ["shared"] });
    assert.equal(hits3.length, 1);
    assert.equal(hits3[0]!.path, "direct-edit.md");
  } finally {
    lib.close();
  }
});

test("KnowledgeLibrary enforces space readability, auto-taints reads, and blocks tainted cross-scope writes", () => {
  const root = tempDir();
  const lib = new KnowledgeLibrary({ rootDir: root });
  const tracker = new TaintTracker();
  try {
    lib.writePage({ scope: "private", path: "owner/secrets", title: "Owner Notes", body: "Personal roadmap details." });
    lib.writePage({ scope: "space:acme", path: "acme/plan", title: "Acme Plan", body: "Q4 internal milestones." });

    const acmeTask: BrokerTaskContext = {
      taskId: "task-acme-1",
      spaceId: "acme",
      actorId: "ou_member",
      actorRole: "member",
      originKind: "group",
      authorizedWork: true,
      ownerReleased: false,
      delegated: true
    };

    // Company space cannot read private scope
    assert.throws(() => {
      lib.readPage({
        scope: "private",
        path: "owner/secrets",
        space: { id: "acme", kind: "company" },
        task: acmeTask,
        taintTracker: tracker
      });
    }, BrokerForbiddenError);

    // Reading space:acme auto-taints the task with space:acme
    const page = lib.readPage({
      scope: "space:acme",
      path: "acme/plan",
      space: { id: "acme", kind: "company" },
      task: acmeTask,
      taintTracker: tracker
    });
    assert.ok(page?.body.includes("Q4 internal milestones"));
    assert.deepEqual(tracker.labelsOf("task-acme-1"), ["space:acme"]);

    // Because task is tainted with space:acme, writing into shared is blocked
    assert.throws(() => {
      lib.writePage({
        scope: "shared",
        path: "leaked",
        title: "Leaked",
        body: "Should not leak.",
        task: acmeTask,
        taintTracker: tracker
      });
    }, BrokerForbiddenError);
  } finally {
    lib.close();
  }
});

test("KnowledgeDistiller extracts deduplicated notes into the target scope", async () => {
  const root = tempDir();
  const lib = new KnowledgeLibrary({ rootDir: root });
  const distiller = new KnowledgeDistiller(lib);
  try {
    const items = [
      { id: "m1", at: "2026-12-06T08:00:00Z", author: "Alice", text: "部署前需要确认 OVH 中继健康检查返回 ok: true" },
      { id: "m2", at: "2026-12-06T08:01:00Z", author: "Bob", text: "好的" }
    ];
    const first = await distiller.distill({ scope: "shared", items });
    assert.equal(first.written.length, 1);
    const second = await distiller.distill({ scope: "shared", items });
    assert.equal(second.written.length, 0);
    assert.equal(second.skipped, 1);
  } finally {
    lib.close();
  }
});
