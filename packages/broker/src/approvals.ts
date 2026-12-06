/**
 * Single-action blocking approval broker and idempotent mutation ledger.
 * Supports interactive approval cards (Feishu Card 2.0 / Gateway Dashboard) and prevents blind duplicate replay.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type ActionApprovalStatus = "pending" | "approved" | "rejected" | "expired";

export interface ActionApprovalRecord {
  id: string;
  code: string;
  taskId: string;
  tool: string;
  fingerprint: string;
  summary: string;
  spaceId?: string;
  channelRef?: Record<string, string>;
  ownerOnly: boolean;
  status: ActionApprovalStatus;
  createdAt: string;
  expiresAt: string;
  decidedAt?: string;
  decidedBy?: string;
  note?: string;
}

export interface ActionApprovalDecision {
  status: Exclude<ActionApprovalStatus, "pending">;
  decidedBy?: string;
  note?: string;
}

export interface RequestApprovalInput {
  taskId: string;
  tool: string;
  fingerprint: string;
  summary: string;
  spaceId?: string;
  channelRef?: Record<string, string>;
  ownerOnly?: boolean;
  ttlMs?: number;
}

export class BrokerConflictError extends Error {
  readonly statusCode = 409;
  constructor(message: string) {
    super(message);
    this.name = "BrokerConflictError";
  }
}

const DEFAULT_APPROVAL_TTL_MS = 15 * 60_000;
const DEFAULT_POLL_INTERVAL_MS = 250;
const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

function fileSig(path: string): string | undefined {
  try {
    const st = statSync(path);
    return `${st.mtimeMs}:${st.size}:${st.ino}`;
  } catch {
    return undefined;
  }
}

function makeApprovalCode(): string {
  const bytes = randomBytes(4);
  let suffix = "";
  for (const byte of bytes) {
    suffix += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  }
  return `AP-${suffix}`;
}

export class ActionApprovalBroker {
  private readonly records = new Map<string, ActionApprovalRecord>();
  private readonly codeToId = new Map<string, string>();
  private readonly waiters = new Map<string, {
    resolve: (decision: ActionApprovalDecision) => void;
    timer?: NodeJS.Timeout;
    poll?: NodeJS.Timeout;
  }>();
  private readonly storePath?: string;
  private readonly pollIntervalMs: number;
  private lastFileSig?: string;

  constructor(options: { storePath?: string; pollIntervalMs?: number } = {}) {
    this.storePath = options.storePath;
    this.pollIntervalMs = Math.max(20, options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
    this.syncFromDisk();
  }

  private syncFromDisk(): void {
    if (!this.storePath || !existsSync(this.storePath)) return;
    const sig = fileSig(this.storePath);
    if (!sig || sig === this.lastFileSig) return;
    let saved: ActionApprovalRecord[];
    try {
      saved = JSON.parse(readFileSync(this.storePath, "utf8")) as ActionApprovalRecord[];
    } catch {
      return;
    }
    if (!Array.isArray(saved)) return;
    this.lastFileSig = sig;
    for (const rec of saved) {
      this.records.set(rec.id, rec);
      this.codeToId.set(rec.code, rec.id);
      if (rec.status !== "pending") {
        const waiter = this.waiters.get(rec.id);
        if (waiter) {
          if (waiter.timer) clearTimeout(waiter.timer);
          if (waiter.poll) clearInterval(waiter.poll);
          this.waiters.delete(rec.id);
          waiter.resolve({
            status: rec.status,
            ...(rec.decidedBy ? { decidedBy: rec.decidedBy } : {}),
            ...(rec.note ? { note: rec.note } : {})
          });
        }
      }
    }
  }

  private persist(): void {
    if (!this.storePath) return;
    mkdirSync(dirname(this.storePath), { recursive: true, mode: 0o700 });
    const temp = `${this.storePath}.${process.pid}.${randomUUID().slice(0, 6)}.tmp`;
    const list = [...this.records.values()]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((r) => ({ ...r }));
    writeFileSync(temp, `${JSON.stringify(list, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, this.storePath);
    this.lastFileSig = fileSig(this.storePath);
  }

  /** Creates a pending approval and returns both the record and a promise settled upon decision or expiry. */
  request(input: RequestApprovalInput): { approval: ActionApprovalRecord; wait: Promise<ActionApprovalDecision> } {
    this.syncFromDisk();
    const nowMs = Date.now();
    const ttlMs = Math.max(100, input.ttlMs ?? DEFAULT_APPROVAL_TTL_MS);
    const id = `appr_${randomUUID().slice(0, 12)}`;
    let code = makeApprovalCode();
    while (this.codeToId.has(code)) code = makeApprovalCode();

    const record: ActionApprovalRecord = {
      id,
      code,
      taskId: input.taskId,
      tool: input.tool,
      fingerprint: input.fingerprint,
      summary: input.summary,
      ...(input.spaceId ? { spaceId: input.spaceId } : {}),
      ...(input.channelRef ? { channelRef: input.channelRef } : {}),
      ownerOnly: input.ownerOnly ?? true,
      status: "pending",
      createdAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + ttlMs).toISOString()
    };
    this.records.set(id, record);
    this.codeToId.set(code, id);
    this.persist();

    const wait = new Promise<ActionApprovalDecision>((resolve) => {
      const timer = setTimeout(() => {
        this.expireOne(id);
      }, ttlMs);
      timer.unref?.();
      const poll = this.storePath
        ? setInterval(() => {
            this.syncFromDisk();
          }, this.pollIntervalMs)
        : undefined;
      poll?.unref?.();
      this.waiters.set(id, { resolve, timer, poll });
    });

    return { approval: { ...record }, wait };
  }

  private expireOne(id: string): void {
    const rec = this.records.get(id);
    if (!rec || rec.status !== "pending") return;
    rec.status = "expired";
    rec.decidedAt = new Date().toISOString();
    rec.note = "Approval timed out";
    this.persist();
    const waiter = this.waiters.get(id);
    if (waiter) {
      if (waiter.timer) clearTimeout(waiter.timer);
      if (waiter.poll) clearInterval(waiter.poll);
      this.waiters.delete(id);
      waiter.resolve({ status: "expired", note: rec.note });
    }
  }

  /** Resolves an approval by ID or short code (`AP-XXXX`). Idempotent if already settled. */
  decide(
    idOrCode: string,
    decision: "approved" | "rejected",
    decidedBy: string,
    note?: string
  ): { changed: boolean; approval: ActionApprovalRecord | undefined } {
    this.syncFromDisk();
    const id = this.records.has(idOrCode) ? idOrCode : this.codeToId.get(idOrCode.toUpperCase());
    if (!id) return { changed: false, approval: undefined };
    this.expireStale();
    const rec = this.records.get(id);
    if (!rec) return { changed: false, approval: undefined };
    if (rec.status !== "pending") {
      return { changed: false, approval: { ...rec } };
    }
    rec.status = decision;
    rec.decidedAt = new Date().toISOString();
    rec.decidedBy = decidedBy;
    if (note) rec.note = note;
    this.persist();
    const waiter = this.waiters.get(id);
    if (waiter) {
      if (waiter.timer) clearTimeout(waiter.timer);
      if (waiter.poll) clearInterval(waiter.poll);
      this.waiters.delete(id);
      waiter.resolve({ status: decision, decidedBy, ...(note ? { note } : {}) });
    }
    return { changed: true, approval: { ...rec } };
  }

  get(idOrCode: string): ActionApprovalRecord | undefined {
    this.syncFromDisk();
    this.expireStale();
    const id = this.records.has(idOrCode) ? idOrCode : this.codeToId.get(idOrCode.toUpperCase());
    const rec = id ? this.records.get(id) : undefined;
    return rec ? { ...rec } : undefined;
  }

  list(filter?: { status?: ActionApprovalStatus; taskId?: string }): ActionApprovalRecord[] {
    this.syncFromDisk();
    this.expireStale();
    return [...this.records.values()]
      .filter((r) => (!filter?.status || r.status === filter.status) && (!filter?.taskId || r.taskId === filter.taskId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((r) => ({ ...r }));
  }

  expireStale(nowMs = Date.now()): number {
    this.syncFromDisk();
    let count = 0;
    for (const rec of this.records.values()) {
      if (rec.status === "pending" && Date.parse(rec.expiresAt) <= nowMs) {
        this.expireOne(rec.id);
        count++;
      }
    }
    return count;
  }

  dispose(): void {
    for (const waiter of this.waiters.values()) {
      if (waiter.timer) clearTimeout(waiter.timer);
      if (waiter.poll) clearInterval(waiter.poll);
    }
    this.waiters.clear();
  }
}

export interface IdempotencyRecord {
  key: string;
  state: "in_flight" | "settled" | "failed" | "uncertain";
  result?: unknown;
  error?: string;
  updatedAt: string;
}

/**
 * Guarantees once-only execution for mutating broker actions:
 * - Already settled -> returns cached result.
 * - Currently in-flight or uncertain after crash -> throws 409 Conflict instead of blindly replaying.
 */
export class IdempotencyLedger {
  private readonly entries = new Map<string, IdempotencyRecord>();
  private readonly storePath?: string;
  private lastFileSig?: string;

  constructor(options: { storePath?: string } = {}) {
    this.storePath = options.storePath;
    if (this.storePath && existsSync(this.storePath)) {
      const saved = JSON.parse(readFileSync(this.storePath, "utf8")) as Record<string, IdempotencyRecord>;
      for (const [k, rec] of Object.entries(saved)) {
        // An entry still marked in_flight on disk after a process restart has an uncertain side effect.
        this.entries.set(k, rec.state === "in_flight" ? { ...rec, state: "uncertain" } : rec);
      }
      this.lastFileSig = fileSig(this.storePath);
    }
  }

  private syncFromDisk(): void {
    if (!this.storePath || !existsSync(this.storePath)) return;
    const sig = fileSig(this.storePath);
    if (!sig || sig === this.lastFileSig) return;
    let saved: Record<string, IdempotencyRecord>;
    try {
      saved = JSON.parse(readFileSync(this.storePath, "utf8")) as Record<string, IdempotencyRecord>;
    } catch {
      return;
    }
    if (!saved || typeof saved !== "object") return;
    this.lastFileSig = sig;
    this.entries.clear();
    for (const [k, rec] of Object.entries(saved)) {
      this.entries.set(k, rec);
    }
  }

  private persist(): void {
    if (!this.storePath) return;
    mkdirSync(dirname(this.storePath), { recursive: true, mode: 0o700 });
    const obj = Object.fromEntries(this.entries.entries());
    const temp = `${this.storePath}.${process.pid}.${randomUUID().slice(0, 6)}.tmp`;
    writeFileSync(temp, `${JSON.stringify(obj, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, this.storePath);
    this.lastFileSig = fileSig(this.storePath);
  }

  get(key: string): IdempotencyRecord | undefined {
    this.syncFromDisk();
    const rec = this.entries.get(key);
    return rec ? { ...rec } : undefined;
  }

  /** Marks an uncertain entry resolved manually by an operator. */
  clear(key: string): boolean {
    this.syncFromDisk();
    const deleted = this.entries.delete(key);
    if (deleted) this.persist();
    return deleted;
  }

  async recorded<T>(key: string, fn: () => Promise<T>): Promise<{ value: T; replayed: boolean }> {
    this.syncFromDisk();
    const existing = this.entries.get(key);
    if (existing) {
      if (existing.state === "settled") {
        return { value: existing.result as T, replayed: true };
      }
      if (existing.state === "in_flight" || existing.state === "uncertain") {
        throw new BrokerConflictError(
          `Operation "${key}" is ${existing.state}; refusing duplicate execution to prevent double side effects`
        );
      }
    }
    this.entries.set(key, { key, state: "in_flight", updatedAt: new Date().toISOString() });
    this.persist();
    try {
      const value = await fn();
      this.entries.set(key, { key, state: "settled", result: value, updatedAt: new Date().toISOString() });
      this.persist();
      return { value, replayed: false };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.entries.set(key, { key, state: "failed", error: msg, updatedAt: new Date().toISOString() });
      this.persist();
      throw error;
    }
  }
}
