/**
 * Unit & integration tests for the TypeSafe Jev System One "Read-the-Room" (读空气) gate:
 * - DM and `@bot` group mentions ALWAYS bypass Jev (100% reply).
 * - Unaddressed group messages consult Jev with group conversation context before invoking the main LLM
 *   in `ModelAssessor.route`, `ModelAssessor.assess`, `ChatterRoom.consider`, and `ChatterRoom.attend`.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { ModelAssessor } from "./assessor.js";
import { ChatterRoom } from "./chatter.js";
import { SuperagentClient } from "./client.js";
import { KV } from "./kv.js";
import { posted } from "./people.js";
import { formatReadRoomState, judgeReadRoomWithJev, mustAlwaysReply, type ReadRoomDecision, type ReadRoomInput } from "./read-room.js";
import { ReadRoomSchema, settingsPath, writeSettings } from "./settings.js";
import { feishuTrigger } from "./sources/feishu.js";
import { localTrigger } from "./sources/local.js";
import type { Deployment } from "./setup.js";

let stateDir: string;
let client: SuperagentClient;

function fakeDeployment(): Deployment {
  return {
    stateDir,
    admissionContextMaxPages: 10,
    admissionContextTimeoutMs: 15_000,
    repository: "",
    feishu: {
      cli: "/usr/bin/fake-lark",
      appId: "cli_test",
      brand: "feishu",
      botId: "ou_bot",
      name: "w33d"
    }
  };
}

function configureGroupWithReadRoom(threshold = 0.55): void {
  writeSettings({
    sources: {
      feishu: {
        enabled: true,
        config: {
          cli: "/usr/bin/fake-lark",
          chats: [{ chatId: "oc_team", name: "Dev Team", listen: "all" }],
          directMessages: true,
          otherChats: "all"
        }
      }
    },
    policy: {
      sources: {
        feishu: {
          allowed: [{ id: "ou_alice", name: "Alice" }],
          roles: { ou_alice: "owner" },
          admission: {
            oc_team: { listedUnaddressed: "explicit", unlistedAddressed: "explicit", unlistedUnaddressed: "explicit" },
            other: { listedUnaddressed: "explicit", unlistedAddressed: "explicit", unlistedUnaddressed: "explicit" }
          }
        }
      }
    },
    chatter: {
      everywhere: true,
      persona: "你是 w33d，团队写代码同事。",
      readRoom: {
        enabled: true,
        endpoint: "https://api.typesafe.ai/v1/systemone",
        model: "jev-latest",
        apiKeyEnv: "SWARM_TEST_JEV_KEY",
        threshold
      }
    }
  }, settingsPath(stateDir));
}

beforeEach(() => {
  stateDir = mkdtempSync(join(tmpdir(), "swarm-read-room-"));
  client = new SuperagentClient({ stateDir, deployment: () => fakeDeployment() });
});

afterEach(() => {
  client.close();
  rmSync(stateDir, { recursive: true, force: true });
});

test("mustAlwaysReply returns true for DM, @mention, and local, and false for unaddressed group messages", () => {
  const dm = feishuTrigger({
    message_id: "om_dm",
    chat_id: "oc_dm",
    chat_type: "p2p",
    sender_id: "ou_alice",
    sender_type: "user",
    content: "在吗",
    create_time: String(Date.now()),
    mentions: []
  }, "ou_bot", "cli_test")!;
  const mention = feishuTrigger({
    message_id: "om_at",
    chat_id: "oc_team",
    chat_type: "group",
    sender_id: "ou_alice",
    sender_type: "user",
    content: "@_user_1 帮我看下",
    create_time: String(Date.now()),
    mentions: [{ key: "@_user_1", id: "ou_bot", name: "w33d" }]
  }, "ou_bot", "cli_test")!;
  const unaddressed = feishuTrigger({
    message_id: "om_grp",
    chat_id: "oc_team",
    chat_type: "group",
    sender_id: "ou_alice",
    sender_type: "user",
    content: "今天中午吃拉面吧",
    create_time: String(Date.now()),
    mentions: []
  }, "ou_bot", "cli_test")!;
  const local = localTrigger({ id: "loc_1", text: "check status", actor: "w33d" });

  assert.equal(mustAlwaysReply(dm), true);
  assert.equal(mustAlwaysReply(mention), true);
  assert.equal(mustAlwaysReply(local), true);
  assert.equal(mustAlwaysReply(unaddressed), false);
});

test("judgeReadRoomWithJev calls POST /v1/systemone, evaluates noul + choice, and fails safely on errors", async () => {
  const config = ReadRoomSchema.parse({
    enabled: true,
    apiKeyEnv: "SWARM_TEST_MISSING_ENV_XYZ",
    apiKey: "test-token-not-real",
    threshold: 0.55
  });
  const input: ReadRoomInput = {
    botName: "w33d",
    chatName: "Dev Team",
    messages: [{ from: "Alice", text: "中午吃啥" }],
    latest: { from: "Bob", text: "去吃拉面吧" },
    mode: "route"
  };

  assert.ok(formatReadRoomState(input).includes("Latest message (unaddressed): [Bob]: 去吃拉面吧"));

  let capturedUrl = "";
  let capturedAuth = "";
  let capturedBody: Record<string, unknown> = {};
  const silentFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(url);
    capturedAuth = String((init?.headers as Record<string, string>)?.Authorization ?? "");
    capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return new Response(JSON.stringify({
      model: "jev-1.14.0",
      answers: {
        should_reply: { type: "noul", noul: 0.06 },
        action: { type: "choice", choice: "stay_silent", probabilities: { stay_silent: 0.99, reply: 0.01 } }
      }
    }), { status: 200 });
  }) as typeof fetch;

  const silent = await judgeReadRoomWithJev(input, config, silentFetch);
  assert.equal(capturedUrl, "https://api.typesafe.ai/v1/systemone");
  assert.equal(capturedAuth, "Bearer test-token-not-real");
  assert.equal(capturedBody.model, "jev-latest");
  assert.equal(silent.shouldReply, false);
  assert.equal(silent.choice, "stay_silent");

  const replyFetch = (async () => new Response(JSON.stringify({
    model: "jev-1.14.0",
    answers: {
      should_reply: { type: "noul", noul: 0.91 },
      action: { type: "choice", choice: "reply", probabilities: { stay_silent: 0.03, reply: 0.97 } }
    }
  }), { status: 200 })) as typeof fetch;

  const reply = await judgeReadRoomWithJev(input, config, replyFetch);
  assert.equal(reply.shouldReply, true);
  assert.equal(reply.choice, "reply");
  assert.ok((reply.combinedScore ?? 0) >= 0.9);

  // HTTP 500 respects failOpen: false (stay silent)
  const errFetch = (async () => new Response("upstream error", { status: 500 })) as typeof fetch;
  const failed = await judgeReadRoomWithJev(input, config, errFetch);
  assert.equal(failed.shouldReply, false);
  assert.equal(failed.error, "http_500");

  // Missing API key with failOpen: true allows through
  const prevAmbient = process.env.TYPESAFE_API_KEY;
  delete process.env.TYPESAFE_API_KEY;
  try {
    const openRes = await judgeReadRoomWithJev(
      input,
      ReadRoomSchema.parse({ enabled: true, apiKeyEnv: "SWARM_TEST_MISSING_ENV_XYZ", failOpen: true })
    );
    assert.equal(openRes.shouldReply, true);
    assert.equal(openRes.error, "missing_api_key");
  } finally {
    if (prevAmbient !== undefined) process.env.TYPESAFE_API_KEY = prevAmbient;
  }
});

test("ModelAssessor bypasses Jev 100% for DM and @bot, and gates unaddressed group messages via Jev", async () => {
  configureGroupWithReadRoom();
  const judgeCalls: ReadRoomInput[] = [];
  let completeCalls = 0;
  let nextDecision: ReadRoomDecision = { shouldReply: false, choice: "stay_silent", reason: "casual chatter" };

  const assessor = new ModelAssessor({
    client,
    configured: () => true,
    complete: async () => {
      completeCalls++;
      return JSON.stringify({ kind: "chat", reply: "收到啦" });
    },
    readRoom: async (input) => {
      judgeCalls.push(input);
      return nextDecision;
    }
  });

  // 1. Unaddressed group message -> Jev says stay_silent -> main LLM NOT called, ignored
  const grpSilent = feishuTrigger({
    message_id: "om_grp_silent",
    chat_id: "oc_team",
    chat_type: "group",
    sender_id: "ou_alice",
    sender_type: "user",
    content: "中午去吃拉面吧",
    create_time: String(Date.now()),
    mentions: []
  }, "ou_bot", "cli_test")!;
  client.engine.receive(grpSilent);
  client.engine.evaluateDue();
  await assessor.judge(grpSilent.id, client.engine.candidate(grpSilent.id)!.evalId);
  assert.equal(judgeCalls.length, 1);
  assert.equal(completeCalls, 0);

  // 2. Unaddressed group message -> Jev says reply -> main LLM IS called
  nextDecision = { shouldReply: true, choice: "reply", reason: "unanswered question" };
  const grpReply = feishuTrigger({
    message_id: "om_grp_reply",
    chat_id: "oc_team",
    chat_type: "group",
    sender_id: "ou_alice",
    sender_type: "user",
    content: "这个 gateway 403 怎么解决？",
    create_time: String(Date.now() + 1000),
    mentions: []
  }, "ou_bot", "cli_test")!;
  client.engine.receive(grpReply);
  client.engine.evaluateDue();
  await assessor.judge(grpReply.id, client.engine.candidate(grpReply.id)!.evalId);
  assert.equal(judgeCalls.length, 2);
  assert.equal(completeCalls, 1);

  // 3. Direct message -> Jev NEVER called, main LLM IS called (100% reply)
  nextDecision = { shouldReply: false, choice: "stay_silent", reason: "should never run for DM" };
  const dm = feishuTrigger({
    message_id: "om_dm_1",
    chat_id: "oc_dm_alice",
    chat_type: "p2p",
    sender_id: "ou_alice",
    sender_type: "user",
    content: "嗨",
    create_time: String(Date.now() + 2000),
    mentions: []
  }, "ou_bot", "cli_test")!;
  client.engine.receive(dm);
  client.engine.evaluateDue();
  await assessor.judge(dm.id, client.engine.candidate(dm.id)!.evalId);
  assert.equal(judgeCalls.length, 2, "DM must bypass Jev completely");
  assert.equal(completeCalls, 2);

  // 4. Group @bot mention -> Jev NEVER called, main LLM IS called (100% reply)
  const mention = feishuTrigger({
    message_id: "om_at_1",
    chat_id: "oc_team",
    chat_type: "group",
    sender_id: "ou_alice",
    sender_type: "user",
    content: "@_user_1 在吗",
    create_time: String(Date.now() + 3000),
    mentions: [{ key: "@_user_1", id: "ou_bot", name: "w33d" }]
  }, "ou_bot", "cli_test")!;
  client.engine.receive(mention);
  client.engine.evaluateDue();
  await assessor.judge(mention.id, client.engine.candidate(mention.id)!.evalId);
  assert.equal(judgeCalls.length, 2, "Group @mention must bypass Jev completely");
  assert.equal(completeCalls, 3);
});

test("ChatterRoom.consider and ChatterRoom.attend skip main LLM when Jev says stay_silent", async () => {
  configureGroupWithReadRoom();
  client.store.set(KV.sources.labels("feishu"), { oc_team: "Dev Team" });
  client.store.set(KV.feishu.chats, { oc_team: false });
  posted(client.store, "oc_team", "om_bot_prev");

  const ackTrigger = feishuTrigger({
    message_id: "om_ack_1",
    chat_id: "oc_team",
    chat_type: "group",
    sender_id: "ou_alice",
    sender_type: "user",
    content: "好的收到，谢了",
    parent_id: "om_bot_prev",
    create_time: String(Date.now()),
    mentions: []
  }, "ou_bot", "cli_test")!;
  client.engine.receive(ackTrigger);

  let completeCalls = 0;
  const judgeModes: string[] = [];
  const room = new ChatterRoom({
    client,
    complete: async () => {
      completeCalls++;
      return JSON.stringify({ say: "不客气" });
    },
    readRoom: async (input) => {
      judgeModes.push(input.mode);
      return { shouldReply: false, choice: "stay_silent", reason: "pure acknowledgement" };
    }
  });

  await room.consider("oc_team", "feishu");
  await room.attend("oc_team", [ackTrigger.id], "feishu");
  assert.deepEqual(judgeModes, ["chatter", "attend"]);
  assert.equal(completeCalls, 0);
  assert.equal(client.store.get(KV.chatter.chat("oc_team"))?.attendedAt, ackTrigger.at);
});
