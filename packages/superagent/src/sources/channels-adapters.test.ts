import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import test from "node:test";
import type { Commands } from "../commands.js";
import { parseQqEvent, qqAttachments, qqKind, sendQq } from "./qq.js";
import { parseWechatEvent, sendWechat, verifyWechatSignature, wechatKind } from "./wechat.js";
import { WebChatHub, createWebchatKind } from "./webchat.js";

test("QQ adapter parses OneBot events, CQ mentions/attachments, scopes, and sends replies", async () => {
  const trigger = parseQqEvent(
    {
      post_type: "message",
      message_type: "group",
      message_id: 9001,
      user_id: 123456,
      group_id: 888888,
      raw_message: "[CQ:at,qq=999999,name=Swarm] 看看这张图 [CQ:image,file=abc.png]",
      sender: { card: "Alice" }
    },
    "999999"
  );
  assert.ok(trigger);
  assert.equal(trigger.addressed, "mention");
  assert.equal(trigger.actor.id, "qq_123456");
  assert.equal(qqAttachments("[CQ:image,file=abc.png][CQ:file,name=spec.pdf]").length, 2);

  const cfg = qqKind.schema.parse({ botQq: "999999", groups: [{ groupId: "888888", listen: "all" }] });
  assert.deepEqual(qqKind.scope!({ meta: trigger.meta }, cfg), { listened: true, observed: true, row: "888888" });

  let calledUrl = "";
  const status = await sendQq(
    { commands: {} as Commands, config: cfg },
    { id: "out-qq-1", kind: "reply", text: "收到", channel: trigger.channel! },
    (async (url: string | URL) => {
      calledUrl = String(url);
      return new Response(JSON.stringify({ status: "ok", data: { message_id: 9002 } }), { status: 200 });
    }) as typeof fetch
  );
  assert.equal(status, "sent");
  assert.ok(calledUrl.endsWith("/send_group_msg"));
});

test("WeChat adapter verifies callback signatures, parses events, and delivers via WeCom webhook or bridge", async () => {
  const token = "wx-secret-token";
  const ts = "1700000000";
  const nonce = "abc123";
  const sig = createHash("sha1").update([token, ts, nonce].sort().join("")).digest("hex");
  assert.equal(verifyWechatSignature(token, ts, nonce, sig), true);
  assert.equal(verifyWechatSignature(token, ts, nonce, "0".repeat(40)), false);

  const trigger = parseWechatEvent({
    messageId: "wxm-1",
    senderId: "u_bob",
    senderName: "Bob",
    roomId: "room_eng",
    text: "@Swarm 查一下发布状态"
  });
  assert.equal(trigger.addressed, "mention");
  assert.equal(trigger.actor.id, "wx_u_bob");

  let sentBody = "";
  const cfg = wechatKind.schema.parse({ mode: "wecom", webhookUrl: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test" });
  const res = await sendWechat(
    { commands: {} as Commands, config: cfg },
    { id: "out-wx-1", kind: "reply", text: "全部正常", channel: trigger.channel! },
    (async (_url: string | URL, init?: RequestInit) => {
      sentBody = String(init?.body ?? "");
      return new Response(JSON.stringify({ errcode: 0 }), { status: 200 });
    }) as typeof fetch
  );
  assert.equal(res, "sent");
  assert.ok(sentBody.includes("全部正常"));
});

test("WebChat adapter hub captures inbound/outbound messages, RichCards, and notifies subscribers", async () => {
  const hub = new WebChatHub(50);
  const kind = createWebchatKind(hub);
  const seen: string[] = [];
  const off = hub.subscribe((msg) => seen.push(`${msg.direction}:${msg.text}`));

  const { trigger } = hub.submit({ roomId: "ops", userId: "w33d", userName: "w33d", text: "检查节点健康" });
  assert.equal(trigger.source, "webchat");
  assert.equal(trigger.addressed, "direct");

  const status = await kind.channel!.send(
    { commands: {} as Commands, config: kind.schema.parse({}) },
    {
      id: "out-wc-1",
      kind: "reply",
      text: "4 个节点均在线",
      channel: trigger.channel!,
      card: { title: "集群状态", tone: "done", lines: ["4/4 online"] }
    }
  );
  off();
  assert.equal(status, "sent");
  assert.deepEqual(seen, ["inbound:检查节点健康", "outbound:4 个节点均在线"]);
  assert.equal(hub.history("ops").length, 2);
  assert.ok(hub.history("ops")[1]!.card);
});
