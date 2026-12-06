/**
 * Immutable declarative capability policy table for broker-mediated actions.
 * Rules cannot be redefined once registered, preventing extensions from loosening security invariants.
 */
import type { DisclosureDestination, TaintLabel } from "./taint.js";
import { checkDisclosure } from "./taint.js";

export type BrokerActorRole = "owner" | "maintainer" | "member" | "guest";
export type BrokerOriginKind = "direct" | "group" | "dashboard" | "cli" | "webhook";

export interface BrokerTaskContext {
  taskId: string;
  spaceId: string;
  actorId: string;
  actorRole: BrokerActorRole;
  originKind: BrokerOriginKind;
  authorizedWork: boolean;
  ownerReleased: boolean;
  delegated: boolean;
  taintLabels?: readonly TaintLabel[];
}

export class BrokerForbiddenError extends Error {
  readonly statusCode = 403;
  constructor(readonly capability: string, message: string) {
    super(message);
    this.name = "BrokerForbiddenError";
  }
}

export interface CapabilityRule {
  /** Human-readable description of who is permitted. */
  who: string;
  /** Returns null/undefined when permitted, or a clear refusal reason when denied. */
  check(ctx: BrokerTaskContext, params?: Record<string, unknown>): string | null | undefined;
}

export interface CapabilitySummary {
  name: string;
  who: string;
}

/** True when the task was initiated by the owner. */
export const ownerAsked = (ctx: BrokerTaskContext): boolean => ctx.actorRole === "owner";

/** True when the owner directly spoke in a direct chat, dashboard, or CLI origin. */
export const ownerSpoke = (ctx: BrokerTaskContext): boolean =>
  ctx.actorRole === "owner" && (ctx.originKind === "direct" || ctx.originKind === "dashboard" || ctx.originKind === "cli");

/** True when the task is running as authorized work (not read-only Q&A). */
export const authorizedWork = (ctx: BrokerTaskContext): boolean => ctx.authorizedWork;

/** True when the owner explicitly approved/released this task or high-risk operation. */
export const ownerReleased = (ctx: BrokerTaskContext): boolean => ctx.ownerReleased || (ownerAsked(ctx) && ctx.authorizedWork);

/** True when the task is acting on behalf of a non-owner member. */
export const delegatedTask = (ctx: BrokerTaskContext): boolean => ctx.delegated || ctx.actorRole !== "owner";

export class CapabilityTable {
  private readonly rules = new Map<string, CapabilityRule>();

  /** Registers an immutable capability rule; throws if already defined so nothing can weaken it. */
  define(name: string, rule: CapabilityRule): void {
    if (this.rules.has(name)) {
      throw new Error(`Capability already defined: ${name}`);
    }
    this.rules.set(name, rule);
  }

  /** Registers multiple capability rules in order. */
  defineMany(entries: Record<string, CapabilityRule>): void {
    for (const [name, rule] of Object.entries(entries)) {
      this.define(name, rule);
    }
  }

  /** Evaluates a capability and returns null if allowed, or the denial reason string. */
  can(ctx: BrokerTaskContext, name: string, params?: Record<string, unknown>): string | null {
    const rule = this.rules.get(name);
    if (!rule) {
      return `Unknown capability: ${name}`;
    }
    return rule.check(ctx, params) ?? null;
  }

  /** Enforces a capability, throwing `BrokerForbiddenError` (403) when denied. */
  must(ctx: BrokerTaskContext, name: string, params?: Record<string, unknown>): void {
    const denied = this.can(ctx, name, params);
    if (denied) {
      throw new BrokerForbiddenError(name, denied);
    }
  }

  list(): CapabilitySummary[] {
    return [...this.rules.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, rule]) => ({ name, who: rule.who }));
  }
}

/** Creates the standard Swarm broker capability policy table. */
export function createDefaultCapabilityTable(): CapabilityTable {
  const table = new CapabilityTable();
  table.defineMany({
    "tool.write": {
      who: "Authorized work (non-guest)",
      check: (ctx) =>
        ctx.actorRole === "guest"
          ? "Guest tasks are strictly read-only"
          : authorizedWork(ctx)
            ? null
            : "Write actions require authorized work; ask an owner to approve"
    },
    "message.otherChat": {
      who: "Authorized work for owners or maintainers",
      check: (ctx) =>
        authorizedWork(ctx) && (ctx.actorRole === "owner" || ctx.actorRole === "maintainer")
          ? null
          : "Messaging another chat requires authorized owner or maintainer work"
    },
    "message.disclose": {
      who: "Any task whose taint labels fit the destination audience",
      check: (ctx, params) => {
        const destination = (params?.destination ?? {}) as DisclosureDestination;
        const labels = (params?.labels as readonly TaintLabel[] | undefined) ?? ctx.taintLabels ?? [];
        const decision = checkDisclosure(labels, destination);
        return decision.allowed ? null : decision.reason;
      }
    },
    "lark.write": {
      who: "Authorized work (downloads excluded)",
      check: (ctx, params) =>
        params?.download === true || authorizedWork(ctx)
          ? null
          : "Feishu write actions require authorized work; submit a request for owner approval"
    },
    "lark.highRisk": {
      who: "Owner-released work",
      check: (ctx, params) =>
        ownerReleased(ctx)
          ? null
          : `High-risk Feishu operation (${String(params?.risk ?? "high")}) requires explicit owner approval`
    },
    "lark.personalMail": {
      who: "Owner only",
      check: (ctx) =>
        ownerAsked(ctx) ? null : "Personal mail, calendar, and approvals are private to the owner"
    },
    "lark.personalMeetings": {
      who: "Owner only",
      check: (ctx) =>
        ownerAsked(ctx) ? null : "Meetings, minutes, and recordings are private to the owner"
    },
    "lark.ownerPrivateChats": {
      who: "Owner only",
      check: (ctx) =>
        ownerAsked(ctx) ? null : "Owner private chats cannot be read by non-owner requests"
    },
    "lark.borrowed": {
      who: "Owner-initiated or authorized work when using a borrowed space connection",
      check: (ctx) =>
        ownerAsked(ctx) || authorizedWork(ctx)
          ? null
          : "Borrowed Feishu workspace connection is restricted to owner or authorized work"
    },
    "lark.openapi": {
      who: "Owner only; writes require authorized work; DELETE is always forbidden",
      check: (ctx, params) => {
        const method = String(params?.method ?? "GET").toUpperCase();
        if (!ownerAsked(ctx)) return "Raw Feishu OpenAPI access is restricted to owner-initiated work";
        if (method === "DELETE") return "Raw Feishu OpenAPI DELETE is disabled; delete manually in Feishu";
        return method === "GET" || authorizedWork(ctx)
          ? null
          : "Raw Feishu OpenAPI writes require authorized work";
      }
    }
  });
  return table;
}
