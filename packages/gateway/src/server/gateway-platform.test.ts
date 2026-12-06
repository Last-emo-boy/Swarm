import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { Script } from "node:vm";
import { SwarmGatewayServer } from "./gateway.js";

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

test("SwarmGatewayServer exposes Broker, Knowledge, Channels, Harness Failover APIs and Web Dashboard", async () => {
  const dir = mkdtempSync(join(tmpdir(), "swarm-gw-platform-"));
  dirs.push(dir);
  const gw = new SwarmGatewayServer({
    host: "127.0.0.1",
    port: 0,
    workspace: dir,
    databasePath: join(dir, "runtime.sqlite"),
    platformStateDir: join(dir, "platform")
  });
  const { url } = await gw.start();
  try {
    const mutateHeaders = { "content-type": "application/json", "x-swarm-local-control": "1" };

    // 1. Web Dashboard HTML + inline JS syntax validation
    const dashRes = await fetch(`${url}/dashboard`);
    assert.equal(dashRes.status, 200);
    const html = await dashRes.text();
    assert.ok(html.includes("Swarm Platform Control Dashboard"));
    assert.ok(html.includes('id="sidebar"'));
    assert.ok(html.includes('id="composerInput"'));
    assert.ok(html.includes('id="themeBtn"'));
    const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
    assert.ok(scriptMatch?.[1], "Dashboard must include inline client script");
    assert.doesNotThrow(() => new Script(scriptMatch[1]!), "Dashboard client script must parse with zero syntax errors");

    // 2. Broker: Spaces, AES-256-GCM Credentials (redacted), Capabilities, Approvals, Taint, Egress
    const spRes = await fetch(`${url}/v1/broker/spaces`, {
      method: "POST",
      headers: mutateHeaders,
      body: JSON.stringify({ id: "acme", kind: "company", label: "Acme Corp", channels: [{ source: "feishu", chatIds: ["oc_1"] }] })
    });
    assert.equal(spRes.status, 200);

    const credSave = await fetch(`${url}/v1/broker/credentials`, {
      method: "POST",
      headers: mutateHeaders,
      body: JSON.stringify({ spaceId: "acme", kind: "feishu", record: { appId: "cli_acme", appSecret: "sec_xyz" } })
    });
    assert.equal(credSave.status, 200);
    const credBody = (await credSave.json()) as { credentials: Array<{ fields: Record<string, { preview: string; redacted: boolean }> }> };
    assert.equal(credBody.credentials[0]!.fields.appSecret?.redacted, true);
    assert.equal(credBody.credentials[0]!.fields.appSecret?.preview, "***");

    const apprCreate = await fetch(`${url}/v1/broker/approvals`, {
      method: "POST",
      headers: mutateHeaders,
      body: JSON.stringify({ taskId: "t-1", tool: "lark_workspace", summary: "发布通知" })
    });
    assert.equal(apprCreate.status, 201);
    const { approval } = (await apprCreate.json()) as { approval: { code: string } };

    // Settle via Feishu Card 2.0 callback endpoint
    const cardCb = await fetch(`${url}/v1/channels/feishu/card-action`, {
      method: "POST",
      headers: mutateHeaders,
      body: JSON.stringify({
        operator: { open_id: "ou_owner" },
        action: { value: { approval_code: approval.code, decision: "approved" } }
      })
    });
    assert.equal(cardCb.status, 200);
    const cardResp = (await cardCb.json()) as { approval: { status: string }; card: { data: { schema: string } } };
    assert.equal(cardResp.approval.status, "approved");
    assert.equal(cardResp.card.data.schema, "2.0");

    // Egress SSRF guard
    const egressBlocked = await fetch(`${url}/v1/broker/egress/check`, {
      method: "POST",
      headers: mutateHeaders,
      body: JSON.stringify({ url: "http://169.254.169.254/latest/meta-data", method: "GET" })
    });
    assert.equal(((await egressBlocked.json()) as { allowed: boolean }).allowed, false);

    // 3. Knowledge Base: write Git-backed Markdown page + Chinese trigram search
    const kbWrite = await fetch(`${url}/v1/knowledge/page`, {
      method: "PUT",
      headers: mutateHeaders,
      body: JSON.stringify({ scope: "shared", path: "ops/mesh", title: "节点组网规范", body: "所有配对码默认单次有效并采用签名邮箱。" })
    });
    assert.equal(kbWrite.status, 200);

    const kbSearch = await fetch(`${url}/v1/knowledge/search?q=${encodeURIComponent("签名邮箱")}`);
    assert.equal(kbSearch.status, 200);
    const kbHits = (await kbSearch.json()) as { hits: Array<{ path: string }> };
    assert.equal(kbHits.hits.length, 1);
    assert.equal(kbHits.hits[0]!.path, "ops/mesh.md");

    // 4. Channels inventory + Feishu Card 2.0 challenge & Event 2.0 callback + WebChat messaging
    const chRes = await fetch(`${url}/v1/channels`);
    const { channels } = (await chRes.json()) as { channels: Array<{ id: string }> };
    assert.deepEqual(channels.map((c) => c.id), ["feishu", "qq", "wechat", "webchat"]);

    const challengeRes = await fetch(`${url}/v1/channels/feishu/card-action`, {
      method: "POST",
      headers: mutateHeaders,
      body: JSON.stringify({ challenge: "feishu-verify-token-123" })
    });
    assert.equal(challengeRes.status, 200);
    assert.deepEqual(await challengeRes.json(), { challenge: "feishu-verify-token-123" });

    const ap2Res = await fetch(`${url}/v1/broker/approvals`, {
      method: "POST",
      headers: mutateHeaders,
      body: JSON.stringify({ taskId: "task-v2", tool: "lark_workspace", summary: "v2 card action test" })
    });
    const ap2Body = (await ap2Res.json()) as { approval: { id: string; code: string } };
    const cardV2Res = await fetch(`${url}/v1/channels/feishu/card-action`, {
      method: "POST",
      headers: mutateHeaders,
      body: JSON.stringify({
        schema: "2.0",
        header: { event_type: "card.action.trigger" },
        event: {
          operator: { open_id: "ou_owner" },
          action: { value: { approval_code: ap2Body.approval.code, decision: "approved" } }
        }
      })
    });
    assert.equal(cardV2Res.status, 200);
    const cardV2Body = (await cardV2Res.json()) as { approval: { status: string }; changed: boolean };
    assert.equal(cardV2Body.changed, true);
    assert.equal(cardV2Body.approval.status, "approved");

    const wcPost = await fetch(`${url}/v1/channels/webchat/messages`, {
      method: "POST",
      headers: mutateHeaders,
      body: JSON.stringify({ roomId: "general", text: "你好 Swarm" })
    });
    assert.equal(wcPost.status, 201);

    // 5. Harness failover priority ordering
    const hfPut = await fetch(`${url}/v1/harnesses/failover`, {
      method: "PUT",
      headers: mutateHeaders,
      body: JSON.stringify({ priority: ["codex", "claude", "kimi", "opencode"] })
    });
    assert.equal(hfPut.status, 200);
    const hfBody = (await hfPut.json()) as { priority: string[] };
    assert.deepEqual(hfBody.priority, ["codex", "claude", "kimi", "opencode"]);
  } finally {
    await gw.stop();
  }
});
