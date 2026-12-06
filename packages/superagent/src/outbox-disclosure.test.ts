import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { SpaceRegistry, TaintTracker } from "@swarm/broker";
import { HealthBoard } from "@swarm/protocol";
import type { OutboundMessage } from "./core/index.js";
import type { Commands } from "./commands.js";
import { Effects } from "./effects.js";
import { Outbox } from "./outbox.js";
import { Store } from "./store.js";

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

test("Outbox reroutes tainted messages to owner direct channel and posts safe notice in group", async () => {
  const dir = mkdtempSync(join(tmpdir(), "swarm-outbox-taint-"));
  dirs.push(dir);
  const store = new Store(join(dir, "state.sqlite"));
  const effects = new Effects(store, new HealthBoard());
  const tracker = new TaintTracker();
  const spaces = new SpaceRegistry();
  spaces.upsert({
    id: "acme",
    kind: "company",
    label: "Acme",
    channels: [{ source: "feishu", chatIds: ["oc_acme"], globalEntry: false }],
    allowOwnerWriteNetwork: false
  });
  tracker.taint("tkt-secret", ["private"]);

  const sent: OutboundMessage[] = [];
  const outbox = new Outbox({
    store,
    effects,
    commands: {} as Commands,
    paused: () => false,
    disclosure: {
      tracker,
      spaces,
      ownerChannel: () => ({ source: "feishu", thread: "feishu:owner", address: { userId: "ou_owner", mode: "user", direct: "true" } })
    },
    sources: {
      instance: (() => ({ id: "feishu", kind: "feishu", enabled: true, config: {} })) as never,
      channelAllowed: () => true,
      chatKind: () => undefined,
      send: async (msg) => {
        sent.push(msg);
        return "sent";
      }
    }
  });

  outbox.send({
    id: "msg-tainted-1",
    kind: "reply",
    ticketId: "tkt-secret",
    text: "Confidential salary details from personal mail",
    channel: { source: "feishu", thread: "feishu:oc_acme", address: { chatId: "oc_acme", messageId: "om_1" } }
  });
  effects.start();
  await outbox.sent();
  await effects.drain();
  store.close();

  assert.equal(sent.length, 2);
  assert.equal(sent[0]!.channel.address.userId, "ou_owner");
  assert.equal(sent[0]!.text, "Confidential salary details from personal mail");
  assert.equal(sent[1]!.channel.address.chatId, "oc_acme");
  assert.ok(sent[1]!.text.includes("私信发送给管理员"));
  assert.equal(sent[1]!.text.includes("Confidential salary"), false);
});
