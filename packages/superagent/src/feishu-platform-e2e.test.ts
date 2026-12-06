/**
 * End-to-end live integration tests verifying all 4 last-mile Feishu / Broker / Knowledge / Card 2.0 runtime hooks:
 * 1. Worker MCP injection (`ticketTools` & `proxiedTicketTools` include all 5 platform tools).
 * 2. Cross-process Knowledge read taint -> `SuperagentClient` `Outbox` disclosure guard reroutes group reply to Owner DM.
 * 3. Blocking approval -> automatic Feishu Card 2.0 Outbox delivery -> dual unblock via typed `批准 AP-XXXX` (`BotCommands`)
 *    AND Event 2.0 `card.action.trigger` (`handleFeishuCardLine` + card PATCH).
 * 4. Dual-identity `userCli` routing (`as: "user"` strictly owner-only via `commands.larkUser`, `as: "bot"` via `commands.lark`).
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { BrokerForbiddenError } from "@swarm/broker";
import { BotCommands } from "./bot-commands.js";
import { SuperagentClient } from "./client.js";
import { settingsPath, writeSettings } from "./settings.js";
import { sourceContextOf } from "./sources/context.js";
import { feishuKind, feishuTrigger, handleFeishuCardLine } from "./sources/feishu.js";
import { proxiedTicketTools, ticketTools } from "./ticket-tools.js";
import type { Deployment } from "./setup.js";

let stateDir: string;
const openClients: SuperagentClient[] = [];

function createClient(deployment?: Deployment): SuperagentClient {
  const client = new SuperagentClient({
    stateDir,
    ...(deployment ? { deployment: () => deployment } : {})
  });
  openClients.push(client);
  return client;
}

function fakeDeployment(): Deployment {
  return {
    stateDir,
    admissionContextMaxPages: 10,
    admissionContextTimeoutMs: 15_000,
    repository: "",
    feishu: {
      cli: "/usr/bin/fake-lark-bot",
      userCli: "/usr/bin/fake-lark-user",
      appId: "cli_test123",
      brand: "feishu",
      botId: "ou_bot",
      name: "SwarmBot"
    }
  };
}

function configureFeishu(): void {
  writeSettings({
    sources: {
      feishu: {
        enabled: true,
        config: {
          cli: "/usr/bin/fake-lark-bot",
          userCli: "/usr/bin/fake-lark-user",
          chats: [{ chatId: "oc_team", name: "Team", listen: "mentions" }],
          directMessages: true,
          otherChats: "mentions",
          cardCallbacks: true
        }
      }
    },
    policy: {
      sources: {
        feishu: {
          allowed: [
            { id: "ou_owner", name: "Owner" },
            { id: "ou_member", name: "Member" }
          ],
          roles: {
            ou_owner: "owner",
            ou_member: "everyone"
          }
        }
      }
    }
  }, settingsPath(stateDir));
}

function createFeishuTicket(client: SuperagentClient, options: { senderId: string; chatId: string; direct: boolean; msgId: string; text: string }): string {
  const trigger = feishuTrigger({
    message_id: options.msgId,
    chat_id: options.chatId,
    chat_type: options.direct ? "p2p" : "group",
    sender_id: options.senderId,
    sender_type: "user",
    content: options.direct ? options.text : `@SwarmBot ${options.text}`,
    create_time: String(Date.now()),
    mentions: options.direct ? [] : [{ key: "@_user_1", id: "ou_bot", name: "SwarmBot" }]
  }, "ou_bot", "cli_test123")!;
  client.engine.receive(trigger);
  client.engine.evaluateDue();
  const candidate = client.engine.candidate(trigger.id)!;
  const { ticketId } = client.engine.decide(trigger.id, {
    kind: "accept",
    title: "Feishu Task",
    scope: "test",
    reason: "explicit",
    name: "feishu-task",
    evalId: candidate.evalId
  });
  return ticketId!;
}

beforeEach(() => {
  stateDir = mkdtempSync(join(tmpdir(), "swarm-feishu-e2e-"));
});

afterEach(() => {
  while (openClients.length > 0) {
    openClients.pop()!.close();
  }
  rmSync(stateDir, { recursive: true, force: true });
});

test("ticketTools and proxiedTicketTools expose all 5 governed platform tools", () => {
  const client = createClient(fakeDeployment());
  const { triggerId } = client.request("check platform tools");
  client.engine.evaluateDue();
  const candidate = client.engine.candidate(triggerId)!;
  const { ticketId } = client.engine.decide(triggerId, {
    kind: "accept",
    title: "Check tools",
    scope: "tools",
    reason: "test",
    name: "check-tools",
    evalId: candidate.evalId
  });

  const expected = ["lark_workspace", "request_approval", "knowledge_search", "knowledge_read", "knowledge_write"];
  const localNames = new Set(ticketTools(client, ticketId!).map((t) => t.name));
  const proxiedNames = new Set(proxiedTicketTools(async () => ({})).map((t) => t.name));
  for (const name of expected) {
    assert.ok(localNames.has(name), `ticketTools should include ${name}`);
    assert.ok(proxiedNames.has(name), `proxiedTicketTools should include ${name}`);
  }
});

test("cross-process knowledge_read private taint causes host Outbox to reroute group reply to Owner DM", async () => {
  configureFeishu();
  const hostClient = createClient(fakeDeployment());
  const workerClient = createClient(fakeDeployment());

  // Capture all outbound Feishu CLI invocations on hostClient
  const sentCalls: string[][] = [];
  hostClient.commands.lark = (async <T>(args: string[]): Promise<T> => {
    sentCalls.push(args);
    return { message_id: `om_out_${sentCalls.length}`, chat_id: "oc_team" } as T;
  }) as typeof hostClient.commands.lark;

  // Seed private knowledge page on hostClient
  hostClient.platform.knowledge.writePage({
    scope: "private",
    path: "secrets/roadmap",
    title: "内部路线图",
    body: "核心机密：Q4 收购目标为 BetaCorp。",
    author: "ou_owner"
  });

  // Owner starts a ticket from a Feishu group
  const ticketId = createFeishuTicket(hostClient, {
    senderId: "ou_owner",
    chatId: "oc_team",
    direct: false,
    msgId: "om_grp_1",
    text: "帮我查一下内部路线图"
  });

  // Worker child process reads private knowledge -> automatically taints ticket on disk
  // First read from personal space? Wait: group chat maps to shared space unless owner reads private in personal space.
  // Bind oc_team to a company space and also verify company space taint leaks across spaces OR direct taint from private read in personal DM:
  hostClient.platform.spaces.upsert({
    id: "acme",
    kind: "company",
    label: "Acme",
    channels: [{ source: "feishu", chatIds: ["oc_acme"], globalEntry: false }],
    allowOwnerWriteNetwork: false
  });
  // Ticket from personal DM reads private knowledge, then tries to post to group oc_team
  const dmTicketId = createFeishuTicket(hostClient, {
    senderId: "ou_owner",
    chatId: "oc_dm_owner",
    direct: true,
    msgId: "om_dm_1",
    text: "读取我的私有路线图"
  });

  const workerTools = ticketTools(workerClient, dmTicketId);
  const readRes = await workerTools.find((t) => t.name === "knowledge_read")!.run({
    scope: "private",
    path: "secrets/roadmap.md"
  }) as { body?: string };
  assert.ok(readRes.body?.includes("BetaCorp"));
  // Host process sees the taint written by the separate workerClient instance
  assert.deepEqual(hostClient.platform.taintTracker.labelsOf(dmTicketId), ["private"]);

  // Now enqueue a group reply for that tainted ticket through hostClient.outbox
  hostClient.outbox.send({
    id: "msg-tainted-group-1",
    channel: { source: "feishu", thread: "feishu:oc_team:om_grp_1", address: { chatId: "oc_team", messageId: "om_grp_1", direct: "false" } },
    text: "内部机密结论：Q4 收购目标为 BetaCorp。",
    kind: "reply",
    ticketId: dmTicketId
  });
  hostClient.effects.start();
  await hostClient.outbox.sent();
  await hostClient.effects.drain();

  // Expect 2 sends: (1) full text rerouted to owner DM (--user-id ou_owner), (2) sanitized notice to group
  assert.equal(sentCalls.length, 2, `Expected reroute + sanitized notice, got: ${JSON.stringify(sentCalls)}`);
  const ownerCall = sentCalls.find((a) => a.includes("--user-id") && a.includes("ou_owner"));
  const groupCall = sentCalls.find((a) => a.includes("--message-id") && a.includes("om_grp_1"));
  assert.ok(ownerCall, "Full tainted reply must be rerouted to owner DM");
  assert.ok(ownerCall!.join(" ").includes("BetaCorp"));
  assert.ok(groupCall, "Group must receive only sanitized anti-leak notice");
  assert.equal(groupCall!.join(" ").includes("BetaCorp"), false, "Sensitive payload must NOT leak to group");
  assert.ok(groupCall!.join(" ").includes("防泄密策略"));
  assert.ok(ticketId);
});

test("blocking approval sends Feishu Card 2.0 and unblocks via typed BotCommands '批准 AP-XXXX' and Event 2.0 card tap", async () => {
  configureFeishu();
  const hostClient = createClient(fakeDeployment());
  const workerClient = createClient(fakeDeployment());
  const botCommands = new BotCommands(hostClient);

  const larkCalls: string[][] = [];
  const fakeLark = (async <T>(args: string[]): Promise<T> => {
    larkCalls.push(args);
    return { message_id: `om_card_${larkCalls.length}`, ok: true } as T;
  }) as typeof hostClient.commands.lark;
  hostClient.commands.lark = fakeLark;
  workerClient.commands.lark = fakeLark;

  // Part A: Worker calls request_approval -> Outbox queues Card 2.0 -> non-owner rejected -> owner types "批准 AP-XXXX"
  const ticketId = createFeishuTicket(hostClient, {
    senderId: "ou_member",
    chatId: "oc_team",
    direct: false,
    msgId: "om_req_1",
    text: "申请执行高风险操作"
  });

  const workerTools = ticketTools(workerClient, ticketId);
  const approvalPromise = workerTools.find((t) => t.name === "request_approval")!.run({
    tool: "deploy_prod",
    fingerprint: "fp-prod-1",
    summary: "发布生产环境 v2.0",
    timeout_ms: 10_000
  }) as Promise<{ approvalId: string; code: string; status: string; decidedBy?: string }>;

  // Approval card receipt is recorded in Outbox with Card 2.0 payload
  const pendingApprovals = hostClient.platform.approvals.list({ status: "pending", taskId: ticketId });
  assert.equal(pendingApprovals.length, 1);
  const code = pendingApprovals[0]!.code;
  const waitingReceipts = hostClient.store.receipts.waiting();
  const cardReceipt = waitingReceipts.find((r) => r.card && (r.card as { title?: string }).title?.includes(code));
  assert.ok(cardReceipt, "Outbox should contain an approval RichCard receipt");

  // Non-owner trying "批准 AP-XXXX" is refused
  const nonOwnerReply = feishuTrigger({
    message_id: "om_nonowner_approve",
    chat_id: "oc_team",
    chat_type: "group",
    sender_id: "ou_member",
    sender_type: "user",
    content: `@SwarmBot 批准 ${code}`,
    create_time: String(Date.now()),
    mentions: [{ key: "@_user_1", id: "ou_bot", name: "SwarmBot" }]
  }, "ou_bot", "cli_test123")!;
  botCommands.receive(nonOwnerReply);
  assert.equal(hostClient.platform.approvals.get(code)?.status, "pending");

  // Owner sends "批准 AP-XXXX" in DM -> settles approval on disk -> workerClient unblocks
  const ownerReply = feishuTrigger({
    message_id: "om_owner_approve",
    chat_id: "oc_dm_owner",
    chat_type: "p2p",
    sender_id: "ou_owner",
    sender_type: "user",
    content: `批准 ${code}`,
    create_time: String(Date.now()),
    mentions: []
  }, "ou_bot", "cli_test123")!;
  botCommands.receive(ownerReply);

  const settled = await approvalPromise;
  assert.equal(settled.status, "approved");
  assert.equal(settled.code, code);

  // Part B: High-risk lark_workspace -> Feishu Event 2.0 card.action.trigger via handleFeishuCardLine -> patches card + executes command
  larkCalls.length = 0;
  const highRiskPromise = workerTools.find((t) => t.name === "lark_workspace")!.run({
    args: ["drive", "permissions", "create", "--token", "doc_xyz"]
  }) as Promise<{ risk: string; replayed: boolean; output: unknown }>;

  const nextPending = hostClient.platform.approvals.list({ status: "pending", taskId: ticketId });
  assert.equal(nextPending.length, 1);
  const cardApproval = nextPending[0]!;

  const ctx = sourceContextOf({
    store: hostClient.store,
    outbox: hostClient.outbox,
    engine: hostClient.engine,
    commands: hostClient.commands,
    sources: hostClient.sources,
    deployment: fakeDeployment(),
    ready: Promise.resolve(),
    configured: () => true,
    receive: (t) => botCommands.receive(t),
    onCardAction: (raw) => hostClient.handleFeishuCardEvent(raw)
  }, feishuKind);

  const handled = await handleFeishuCardLine(ctx, {
    schema: "2.0",
    header: { event_type: "card.action.trigger" },
    event: {
      operator: { open_id: "ou_owner", name: "Owner" },
      context: { open_message_id: "om_card_live_1", open_chat_id: "oc_team" },
      action: {
        value: {
          action_id: "approve",
          approval_id: cardApproval.id,
          approval_code: cardApproval.code,
          decision: "approved"
        }
      }
    }
  });
  assert.equal(handled, true);

  const highRiskResult = await highRiskPromise;
  assert.equal(highRiskResult.risk, "high_risk");
  assert.equal(highRiskResult.replayed, false);
  // Card PATCH call + actual drive permissions create call both executed
  assert.ok(larkCalls.some((a) => a[0] === "api" && a[1] === "PATCH" && a[2]?.includes("om_card_live_1")));
  assert.ok(larkCalls.some((a) => a[0] === "drive" && a[1] === "permissions"));
  botCommands.close();
});

test("dual-identity lark_workspace routes as:'user' strictly to larkUser for owners and blocks non-owners", async () => {
  configureFeishu();
  const client = createClient(fakeDeployment());

  const botCalls: string[][] = [];
  const userCalls: string[][] = [];
  client.commands.lark = (async <T>(args: string[]): Promise<T> => {
    botCalls.push(args);
    return { identity: "bot", args } as T;
  }) as typeof client.commands.lark;
  client.commands.larkUser = (async <T>(args: string[]): Promise<T> => {
    userCalls.push(args);
    return { identity: "user", args } as T;
  }) as typeof client.commands.larkUser;

  const ownerTicket = createFeishuTicket(client, {
    senderId: "ou_owner",
    chatId: "oc_dm_owner",
    direct: true,
    msgId: "om_owner_cal",
    text: "看下我今天日程"
  });
  const memberTicket = createFeishuTicket(client, {
    senderId: "ou_member",
    chatId: "oc_team",
    direct: false,
    msgId: "om_mem_cal",
    text: "帮我查日程"
  });

  // Owner using as: "user" routes strictly to larkUser and taints ticket as private
  const ownerLark = ticketTools(client, ownerTicket).find((t) => t.name === "lark_workspace")!;
  const res = await ownerLark.run({ args: ["calendar", "+agenda"], as: "user" }) as { output: { identity: string }; taintAdded: string[] };
  assert.equal(res.output.identity, "user");
  assert.equal(userCalls.length, 1);
  assert.equal(botCalls.length, 0);
  assert.ok(res.taintAdded.includes("private"));

  // Bot read uses commands.lark without duplicate --as bot
  await ownerLark.run({ args: ["docs", "+fetch", "--url", "https://example.feishu.cn/docx/1"], as: "bot" });
  assert.equal(botCalls.length, 1);
  assert.equal(botCalls[0]!.includes("--as"), false);

  // Non-owner attempting as: "user" is blocked by BrokerForbiddenError
  const memberLark = ticketTools(client, memberTicket).find((t) => t.name === "lark_workspace")!;
  await assert.rejects(
    () => memberLark.run({ args: ["docs", "+fetch", "--url", "https://example.feishu.cn/docx/1"], as: "user" }),
    BrokerForbiddenError
  );
  assert.equal(userCalls.length, 1);
});
