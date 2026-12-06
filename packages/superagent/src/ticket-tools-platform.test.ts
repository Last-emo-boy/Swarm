import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import {
  ActionApprovalBroker,
  IdempotencyLedger,
  TaintTracker,
  createDefaultCapabilityTable,
  type BrokerTaskContext
} from "@swarm/broker";
import { KnowledgeLibrary } from "@swarm/knowledge";
import type { Commands } from "./commands.js";
import { handleFeishuCardAction } from "./sources/feishu-cards.js";
import { platformTicketTools } from "./ticket-tools-platform.js";

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

test("platformTicketTools integrates knowledge read/write/search, auto-tainting, Card 2.0 approval, and lark_workspace", async () => {
  const dir = mkdtempSync(join(tmpdir(), "swarm-platform-tools-"));
  dirs.push(dir);
  const knowledge = new KnowledgeLibrary({ rootDir: join(dir, "kb") });
  const capabilities = createDefaultCapabilityTable();
  const approvals = new ActionApprovalBroker();
  const idempotency = new IdempotencyLedger();
  const taintTracker = new TaintTracker();

  const commands = {
    lark: async (args: string[]) => ({ ok: true, args })
  } as unknown as Commands;

  const task: BrokerTaskContext = {
    taskId: "tkt-plat-1",
    spaceId: "acme",
    actorId: "ou_owner",
    actorRole: "owner",
    originKind: "direct",
    authorizedWork: true,
    ownerReleased: true,
    delegated: false
  };

  let sentCardTitle = "";
  const tools = platformTicketTools({
    commands,
    task,
    space: { id: "acme", kind: "company" },
    capabilities,
    approvals,
    idempotency,
    taintTracker,
    knowledge,
    onApprovalCard: (card) => {
      sentCardTitle = card.title;
      const res = handleFeishuCardAction(
        approvals,
        {
          source: "feishu",
          actionId: "approve",
          operatorId: "ou_owner",
          approvalCode: card.actions[0]!.approvalCode,
          decision: "approved",
          card
        },
        (id) => id === "ou_owner"
      );
      assert.equal(res.status, "approved");
    }
  });

  const byName = new Map(tools.map((t) => [t.name, t]));
  try {
    // 1. Write & search Chinese knowledge page
    await byName.get("knowledge_write")!.run({
      scope: "space:acme",
      path: "ops/feishu",
      title: "飞书机器人接入指引",
      body: "启用互动卡片审批与表情回执功能。"
    });
    const searchRes = (await byName.get("knowledge_search")!.run({ query: "互动卡片审批" })) as { hits: Array<{ path: string }> };
    assert.equal(searchRes.hits.length, 1);
    assert.equal(searchRes.hits[0]!.path, "ops/feishu.md");
    assert.ok(taintTracker.labelsOf("tkt-plat-1").includes("space:acme"));

    // 2. Blocking approval settled via Feishu Card 2.0 callback
    const apprRes = (await byName.get("request_approval")!.run({
      tool: "deploy",
      fingerprint: "prod-v1",
      summary: "发布生产环境"
    })) as { status: string };
    assert.equal(apprRes.status, "approved");
    assert.ok(sentCardTitle.includes("操作审批"));

    // 3. Governed Feishu office read tool
    const larkRes = (await byName.get("lark_workspace")!.run({
      args: ["docs", "+fetch", "--url", "https://example.feishu.cn/docx/123"]
    })) as { risk: string; output: { ok: boolean } };
    assert.equal(larkRes.risk, "read");
    assert.equal(larkRes.output.ok, true);
  } finally {
    approvals.dispose();
    knowledge.close();
  }
});
