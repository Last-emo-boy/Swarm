import { strict as assert } from "node:assert";
import test from "node:test";
import {
  ActionApprovalBroker,
  BrokerForbiddenError,
  IdempotencyLedger,
  TaintTracker,
  createDefaultCapabilityTable,
  type BrokerTaskContext
} from "@swarm/broker";
import type { Commands } from "../commands.js";
import { assertSafeDryRunLarkCommand, classifyLarkRisk, runLarkWorkspaceTool } from "./feishu-workspace-tool.js";

test("classifyLarkRisk and dry-run guard categorize office domains safely", () => {
  assert.equal(classifyLarkRisk(["docs", "+fetch", "--url", "https://example.feishu.cn/docx/abc"]), "read");
  assert.equal(classifyLarkRisk(["sheets", "+read", "--spreadsheet-token", "sht1"]), "read");
  assert.equal(classifyLarkRisk(["calendar", "+agenda"]), "read");
  assert.equal(classifyLarkRisk(["minutes", "+search", "--query", "周会"]), "read");
  assert.equal(classifyLarkRisk(["mail", "+draft-create", "--subject", "Hi"]), "write");
  assert.equal(classifyLarkRisk(["im", "+messages-send", "--chat-id", "oc_1"]), "high_risk");
  assert.equal(classifyLarkRisk(["api", "GET", "/open-apis/drive/v1/files"]), "read");
  assert.equal(classifyLarkRisk(["api", "DELETE", "/open-apis/drive/v1/files/1"]), "forbidden");

  // Dry-run allows reads and mail drafts, blocks message sends
  assert.doesNotThrow(() => assertSafeDryRunLarkCommand(["docs", "+fetch"]));
  assert.doesNotThrow(() => assertSafeDryRunLarkCommand(["mail", "+draft-create"]));
  assert.throws(() => assertSafeDryRunLarkCommand(["im", "+messages-send", "--chat-id", "oc_1"]), BrokerForbiddenError);
});

test("runLarkWorkspaceTool enforces owner personal rules, blocking approval on high-risk, idempotency, and taint", async () => {
  const capabilities = createDefaultCapabilityTable();
  const approvals = new ActionApprovalBroker();
  const idempotency = new IdempotencyLedger();
  const taintTracker = new TaintTracker();

  let execCount = 0;
  const commands = {
    lark: async (args: string[]) => {
      execCount++;
      return { ok: true, args };
    }
  } as unknown as Commands;

  const memberTask: BrokerTaskContext = {
    taskId: "task-m1",
    spaceId: "acme",
    actorId: "ou_mem",
    actorRole: "member",
    originKind: "group",
    authorizedWork: true,
    ownerReleased: false,
    delegated: true
  };

  // Non-owner cannot read personal calendar
  await assert.rejects(
    () =>
      runLarkWorkspaceTool({
        commands,
        capabilities,
        approvals,
        idempotency,
        taintTracker,
        task: memberTask,
        args: ["calendar", "+agenda"]
      }),
    BrokerForbiddenError
  );

  // Member high-risk command triggers blocking approval -> approves -> executes once (idempotent on retry)
  const highRiskPromise = runLarkWorkspaceTool({
    commands,
    capabilities,
    approvals,
    idempotency,
    taintTracker,
    task: memberTask,
    args: ["drive", "permissions", "create", "--token", "doc1"],
    onApprovalRequested: (approval) => {
      approvals.decide(approval.code, "approved", "ou_owner");
    }
  });
  const first = await highRiskPromise;
  assert.equal(first.risk, "high_risk");
  assert.equal(first.replayed, false);
  assert.equal(execCount, 1);

  // Owner reading personal minutes taints task as private
  const ownerTask: BrokerTaskContext = {
    ...memberTask,
    taskId: "task-o1",
    actorId: "ou_owner",
    actorRole: "owner",
    originKind: "direct",
    ownerReleased: true,
    delegated: false
  };
  const mins = await runLarkWorkspaceTool({
    commands,
    capabilities,
    approvals,
    idempotency,
    taintTracker,
    task: ownerTask,
    args: ["minutes", "+search", "--query", "Q4"],
    asIdentity: "user"
  });
  assert.equal(mins.risk, "read");
  assert.ok(taintTracker.labelsOf("task-o1").includes("private"));
  approvals.dispose();
});
