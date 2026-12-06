/**
 * Cleanroom Feishu Full Office Workspace Tool (Docs, Wiki, Sheets, Bitable, Drive, Calendar, VC, Minutes, Mail, Task,
 * Contact, IM, and controlled OpenAPI) governed by `@swarm/broker` capabilities, risk classification,
 * dry-run communication protection, single-action approval, idempotency, and automatic tainting.
 */
import { createHash } from "node:crypto";
import {
  BrokerForbiddenError,
  type ActionApprovalBroker,
  type BrokerTaskContext,
  type CapabilityTable,
  type IdempotencyLedger,
  type TaintLabel,
  type TaintTracker
} from "@swarm/broker";
import type { Commands } from "../commands.js";

export type LarkRiskLevel = "read" | "write" | "high_risk" | "forbidden";

export const LARK_OFFICE_DOMAINS = new Set([
  "docs", "docx", "wiki", "sheets", "bitable", "drive",
  "calendar", "vc", "minutes", "mail", "task", "contact", "im", "api", "schema", "skills"
]);

const READ_SHORTCUTS = new Set([
  "skills list", "skills read",
  "im +messages-search", "im +messages-mget", "im +chat-list", "im +chat-search",
  "im +chat-messages-list", "im +threads-messages-list", "im +chat-members-list",
  "docs +fetch", "docx +fetch", "drive +search", "drive +list", "drive +meta",
  "sheets +read", "bitable +search", "bitable +records-list", "contact +search",
  "calendar +agenda", "calendar +list",
  "minutes +detail", "minutes +search",
  "vc +search", "vc +detail", "vc +recording",
  "task +get-my-tasks", "task +get-related-tasks", "task +search"
]);

const PERSONAL_MAIL_DOMAINS = new Set(["mail", "approval"]);
const PERSONAL_MEETING_DOMAINS = new Set(["calendar", "vc", "minutes"]);
const COMMUNICATION_DOMAINS = new Set(["im", "mail", "vc", "calendar", "approval", "task"]);
const LOCAL_MAIL_DRAFTS = new Set(["mail +draft-create", "mail +draft-edit", "mail +reply", "mail +forward"]);
const HIGH_RISK_PATTERN = /(?:^|[ .+_-])(?:send|share|publish|permission|permissions|member|members|collaborator|collaborators|invite|urgent|remind|broadcast|transfer|approve|reject|delete|remove)(?:$|[ .+_-])/i;
const SAFE_COMMAND_PART = /^\+?[a-z][a-z0-9_.-]*$/i;

/** Strips identity flags (`--as bot|user`) before analyzing domain/verb risk. */
export function stripIdentityFlags(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--as") {
      i += 1;
      continue;
    }
    if (args[i]?.startsWith("--as=")) continue;
    out.push(args[i]!);
  }
  return out;
}

/** Classifies a `lark-cli` invocation into `read`, `write`, `high_risk`, or `forbidden`. */
export function classifyLarkRisk(rawArgs: readonly string[]): LarkRiskLevel {
  const args = stripIdentityFlags(rawArgs);
  const domain = (args[0] ?? "").toLowerCase();
  const verb = (args[1] ?? "").toLowerCase();
  const sub = (args[2] ?? "").toLowerCase();

  if (!domain || !LARK_OFFICE_DOMAINS.has(domain)) return "forbidden";
  if (args.includes("--help") || domain === "schema") return "read";

  if (domain === "api") {
    const method = verb.toUpperCase();
    if (method === "DELETE") return "forbidden";
    if (method === "GET" || method === "HEAD") return "read";
    if (method === "POST" || method === "PUT" || method === "PATCH") return "high_risk";
    return "forbidden";
  }

  const pair = `${domain} ${verb}`;
  if (READ_SHORTCUTS.has(pair)) return "read";
  if (domain === "wiki" && ["get", "list", "search"].includes(sub || verb)) return "read";
  if (verb.includes("download") || sub.includes("download")) return "read";
  if (/\b(?:get|list|search|query|read|fetch|detail|agenda|meta)\b/i.test(`${verb} ${sub}`) && !HIGH_RISK_PATTERN.test(`${verb} ${sub}`)) {
    return "read";
  }
  if (LOCAL_MAIL_DRAFTS.has(pair)) return "write";
  if (HIGH_RISK_PATTERN.test(`${verb} ${sub}`) || (COMMUNICATION_DOMAINS.has(domain) && !READ_SHORTCUTS.has(pair))) {
    return "high_risk";
  }
  return "write";
}

/**
 * Dry-run / test-mode safety guard: blocks any command that could notify real people in Feishu IM,
 * mail, calendar, VC, approval, or task domains while allowing reads, `--help`, and unsent mail drafts.
 */
export function assertSafeDryRunLarkCommand(rawArgs: readonly string[]): void {
  const args = stripIdentityFlags(rawArgs);
  if (args.at(-1) === "--help" && args.slice(0, -1).every((p) => SAFE_COMMAND_PART.test(p))) return;
  const domain = (args[0] ?? "").toLowerCase();
  if (!SAFE_COMMAND_PART.test(domain)) {
    throw new BrokerForbiddenError("lark.dryRun", "Test/dry-run mode forbids invalid lark command syntax");
  }
  if (domain === "schema") return;
  const hasExplicitNotifyFlag = args.some((a) => /^--(?:[\w-]*(?:notif|remind)|confirm-send|schedule-send|send-at)/i.test(a));
  if (hasExplicitNotifyFlag) {
    throw new BrokerForbiddenError("lark.dryRun", "Test/dry-run mode blocks notification or scheduled-send flags");
  }
  const pair = `${domain} ${(args[1] ?? "").toLowerCase()}`;
  if (LOCAL_MAIL_DRAFTS.has(pair)) return;
  const risk = classifyLarkRisk(args);
  if (risk !== "read" && (COMMUNICATION_DOMAINS.has(domain) || HIGH_RISK_PATTERN.test(args.slice(0, 3).join(" ")))) {
    throw new BrokerForbiddenError("lark.dryRun", "Test/dry-run mode forbids sending Feishu messages, invites, or notifications");
  }
}

export interface RunLarkWorkspaceInput {
  commands: Commands;
  capabilities: CapabilityTable;
  approvals: ActionApprovalBroker;
  idempotency: IdempotencyLedger;
  taintTracker: TaintTracker;
  task: BrokerTaskContext;
  args: readonly string[];
  /** Identity mode: bot (default) or user (owner OAuth token when configured). */
  asIdentity?: "bot" | "user";
  /** Space ID if borrowing another company's Feishu connection. */
  borrowedFromSpaceId?: string;
  /** When true, blocks any real communication/notification side effects. */
  dryRun?: boolean;
  /** Optional callback invoked when a high-risk operation spawns an interactive approval request. */
  onApprovalRequested?: (approval: ReturnType<ActionApprovalBroker["request"]>["approval"]) => void | Promise<void>;
  /** Approval timeout in milliseconds (defaults to 15 minutes). */
  approvalTtlMs?: number;
}

export interface RunLarkWorkspaceResult {
  risk: LarkRiskLevel;
  replayed: boolean;
  taintAdded: TaintLabel[];
  output: unknown;
}

/**
 * Executes a governed Feishu workspace command through `lark-cli` with full broker enforcement:
 * capability checks, risk classification, dry-run guard, blocking owner approval on high-risk writes,
 * idempotency deduplication, and automatic taint tagging on sensitive reads.
 */
export async function runLarkWorkspaceTool(input: RunLarkWorkspaceInput): Promise<RunLarkWorkspaceResult> {
  const cleanArgs = stripIdentityFlags(input.args);
  const domain = (cleanArgs[0] ?? "").toLowerCase();
  const verb = (cleanArgs[1] ?? "").toLowerCase();

  if (input.dryRun) {
    assertSafeDryRunLarkCommand(cleanArgs);
  }

  const risk = classifyLarkRisk(cleanArgs);
  if (risk === "forbidden") {
    throw new BrokerForbiddenError("lark.forbidden", `Feishu command "${cleanArgs.slice(0, 3).join(" ")}" is forbidden`);
  }

  if (input.borrowedFromSpaceId && input.borrowedFromSpaceId !== input.task.spaceId) {
    input.capabilities.must(input.task, "lark.borrowed", { borrowedFromSpaceId: input.borrowedFromSpaceId });
  }
  if (PERSONAL_MAIL_DOMAINS.has(domain)) {
    input.capabilities.must(input.task, "lark.personalMail", { domain });
  }
  if (PERSONAL_MEETING_DOMAINS.has(domain)) {
    input.capabilities.must(input.task, "lark.personalMeetings", { domain });
  }
  if (domain === "im" && cleanArgs.some((a) => /p2p|direct|user_id/i.test(a))) {
    input.capabilities.must(input.task, "lark.ownerPrivateChats", { domain });
  }
  if (domain === "api") {
    input.capabilities.must(input.task, "lark.openapi", { method: verb.toUpperCase() });
  }
  if (input.asIdentity === "user") {
    input.capabilities.must(input.task, "lark.ownerPrivateChats", { domain, as: "user" });
  }
  if (risk === "write" || risk === "high_risk") {
    input.capabilities.must(input.task, "lark.write", { download: false });
  }

  const finalArgs = input.asIdentity === "user" ? [...cleanArgs, "--as", "user"] : [...cleanArgs];
  const execute = async (): Promise<unknown> => {
    if (input.asIdentity === "user") {
      if (typeof input.commands.larkUser === "function") {
        return input.commands.larkUser(cleanArgs);
      }
      return input.commands.lark(finalArgs);
    }
    return input.commands.lark(cleanArgs);
  };

  let output: unknown;
  let replayed = false;

  if (risk === "read") {
    output = await execute();
  } else {
    if (risk === "high_risk") {
      const denied = input.capabilities.can(input.task, "lark.highRisk", { risk });
      if (denied) {
        const fingerprint = createHash("sha256").update(JSON.stringify(finalArgs)).digest("hex").slice(0, 16);
        const { approval, wait } = input.approvals.request({
          taskId: input.task.taskId,
          tool: "lark_workspace",
          fingerprint,
          summary: `执行高风险飞书操作：lark-cli ${finalArgs.join(" ")}`,
          spaceId: input.task.spaceId,
          ttlMs: input.approvalTtlMs
        });
        await input.onApprovalRequested?.(approval);
        const decision = await wait;
        if (decision.status !== "approved") {
          throw new BrokerForbiddenError(
            "lark.highRisk",
            `High-risk Feishu operation was ${decision.status} (code ${approval.code})`
          );
        }
      }
    }
    const opKey = `lark:${input.task.taskId}:${createHash("sha256").update(JSON.stringify(finalArgs)).digest("hex").slice(0, 20)}`;
    const res = await input.idempotency.recorded(opKey, execute);
    output = res.value;
    replayed = res.replayed;
  }

  // Automatic taint propagation for sensitive reads
  const taintAdded: TaintLabel[] = [];
  if (PERSONAL_MAIL_DOMAINS.has(domain) || PERSONAL_MEETING_DOMAINS.has(domain) || input.asIdentity === "user") {
    taintAdded.push("private");
  }
  if (domain === "im" && cleanArgs.some((a) => /p2p|direct/i.test(a))) {
    taintAdded.push("owner-im");
  }
  if (input.borrowedFromSpaceId) {
    taintAdded.push(`space:${input.borrowedFromSpaceId}`);
  } else if (input.task.spaceId && !["shared", "personal", "guest"].includes(input.task.spaceId)) {
    taintAdded.push(`space:${input.task.spaceId}`);
  }
  if (taintAdded.length > 0) {
    input.taintTracker.taint(input.task.taskId, taintAdded);
  }

  return { risk, replayed, taintAdded, output };
}
