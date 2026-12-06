import { strict as assert } from "node:assert";
import test from "node:test";
import { ActionApprovalBroker } from "@swarm/broker";
import type { Commands } from "../commands.js";
import { buildApprovalCard, handleFeishuCardAction, renderFeishuCard } from "./feishu-cards.js";
import { FeishuReactor } from "./feishu-reactions.js";
import { auditFeishuScopes } from "./feishu-scopes.js";
import { sendFeishu } from "./feishu-channel.js";
import { feishuKind } from "./feishu.js";

test("renderFeishuCard produces Card 2.0 JSON, handles interactive approval callback, and enforces owner-only", () => {
  const broker = new ActionApprovalBroker();
  const { approval } = broker.request({
    taskId: "tkt-42",
    tool: "lark_workspace",
    fingerprint: "fp-1",
    summary: "发布版本公告至全员群",
    spaceId: "acme"
  });

  const card = buildApprovalCard({
    approvalId: approval.id,
    approvalCode: approval.code,
    tool: approval.tool,
    summary: approval.summary,
    taskId: approval.taskId,
    spaceId: approval.spaceId
  });
  const json = renderFeishuCard(card);
  assert.ok(json);
  assert.equal(json.schema, "2.0");
  assert.equal((json.header as { template: string }).template, "orange");

  // Non-owner cannot approve
  const denied = handleFeishuCardAction(
    broker,
    {
      source: "feishu",
      actionId: "approve",
      operatorId: "ou_guest",
      approvalCode: approval.code,
      decision: "approved",
      card
    },
    (id) => id === "ou_owner"
  );
  assert.equal(denied.authorized, false);
  assert.equal(broker.get(approval.code)?.status, "pending");

  // Owner approves -> card redraws to green & settled
  const ok = handleFeishuCardAction(
    broker,
    {
      source: "feishu",
      actionId: "approve",
      operatorId: "ou_owner",
      operatorName: "Alice",
      approvalCode: approval.code,
      decision: "approved",
      card
    },
    (id) => id === "ou_owner"
  );
  assert.equal(ok.authorized, true);
  assert.equal(ok.status, "approved");
  assert.equal((ok.updatedCard?.header as { template: string }).template, "green");
  assert.ok(ok.syntheticMessageId?.startsWith("cardtap-"));
  broker.dispose();
});

test("FeishuReactor falls back to OnIt when custom emoji is rejected and sendFeishu sends Card 2.0", async () => {
  const calls: string[][] = [];
  const commands = {
    lark: async (args: string[]) => {
      calls.push(args);
      if (args.some((a) => a.includes("CUSTOM_BAD"))) throw new Error("invalid emoji");
      return { message_id: "om_card_1", chat_id: "oc_1" };
    }
  } as unknown as Commands;

  const reactor = new FeishuReactor();
  assert.equal(await reactor.react(commands, "om_msg_1", "CUSTOM_BAD"), true);
  assert.equal(calls.length, 2);
  assert.ok(calls[1]!.some((a) => a.includes("OnIt")));

  const config = feishuKind.schema.parse({});
  const card = buildApprovalCard({
    approvalId: "appr_1",
    approvalCode: "AP-ABCD",
    tool: "lark_workspace",
    summary: "Approve action",
    taskId: "t1"
  });
  const res = await sendFeishu(
    { commands, config },
    {
      id: "out-1",
      kind: "reply",
      text: "Approve action",
      channel: { source: "feishu", thread: "feishu:oc_1", address: { chatId: "oc_1", messageId: "om_1", direct: "true" } },
      card: card as unknown as Record<string, unknown>
    }
  );
  assert.equal(res, "sent");
  assert.ok(calls.some((args) => args.includes("--card")));
});

test("auditFeishuScopes reports missing required and optional scopes with console URL", async () => {
  const commands = { lark: async () => ({}) } as unknown as Commands;
  const audit = await auditFeishuScopes(commands, {
    appId: "cli_test123",
    knownGranted: ["im:message.group_msg", "im:message:send_as_bot"]
  });
  assert.equal(audit.ok, false);
  assert.equal(audit.consoleUrl, "https://open.feishu.cn/app/cli_test123/auth");
  assert.ok(audit.missing.some((m) => m.scope === "im:message.reactions:write_only"));
  assert.ok(audit.missing.some((m) => m.scope === "docx:document:readonly" && m.optional));
});
