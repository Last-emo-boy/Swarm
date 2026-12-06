/**
 * Information-flow taint tracker and disclosure guard.
 * Records every sensitive scope a task reads and blocks outbound leaks across spaces or into public chats.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { KnowledgeScope } from "./spaces.js";

export type TaintLabel =
  | "shared"
  | "private"
  | "owner-im"
  | "guest"
  | `space:${string}`
  | `mesh:${string}`;

export interface DisclosureDestination {
  /** Owner direct chat, dashboard, or personal seat: allowed to view all labels. */
  ownerSeat?: boolean;
  /** Global entry group: allows shared, company spaces, and mesh labels, but never private or owner-im. */
  globalEntry?: boolean;
  /** Company/scoped space ID of the destination chat. */
  spaceId?: string;
  /** True for guest-facing external channels. */
  guest?: boolean;
  /** Explicitly permitted mesh node labels for this destination (e.g., maintainer ops group). */
  allowMesh?: boolean;
}

export type DisclosureDecision =
  | { allowed: true }
  | { allowed: false; blockedLabels: TaintLabel[]; reason: string; rerouteToOwner: true };

/** Evaluates whether a message carrying `labels` may be disclosed to `destination`. */
export function checkDisclosure(
  labels: readonly TaintLabel[],
  destination: DisclosureDestination
): DisclosureDecision {
  if (destination.ownerSeat) return { allowed: true };
  const blocked: TaintLabel[] = [];
  for (const label of new Set(labels)) {
    if (label === "shared") continue;
    if (destination.guest) {
      if (label !== "guest") blocked.push(label);
      continue;
    }
    if (label === "private" || label === "owner-im") {
      blocked.push(label);
      continue;
    }
    if (destination.globalEntry) {
      continue;
    }
    if (label.startsWith("space:")) {
      const targetSpace = label.slice("space:".length);
      if (destination.spaceId !== targetSpace) blocked.push(label);
      continue;
    }
    if (label.startsWith("mesh:")) {
      if (!destination.allowMesh) blocked.push(label);
      continue;
    }
    if (label === "guest" && destination.spaceId) {
      continue;
    }
  }
  if (blocked.length === 0) return { allowed: true };
  return {
    allowed: false,
    blockedLabels: blocked,
    reason: `Blocked outbound disclosure of tainted material (${blocked.join(", ")}) to this destination`,
    rerouteToOwner: true
  };
}

/**
 * Computes which knowledge scopes a task carrying `labels` may write to without leaking confidential data
 * into a broader audience.
 */
export function writableKnowledgeScopes(
  labels: readonly TaintLabel[],
  ctx: { spaceId: string; ownerAuthorized: boolean; allowCrossSpaceOverride?: boolean }
): KnowledgeScope[] {
  if (ctx.ownerAuthorized && ctx.allowCrossSpaceOverride) {
    const extra: KnowledgeScope[] = ctx.spaceId && ctx.spaceId !== "personal" && ctx.spaceId !== "shared" && ctx.spaceId !== "guest"
      ? [`space:${ctx.spaceId}`]
      : [];
    return ["private", "shared", ...extra];
  }
  const set = new Set(labels);
  const companyTaints = [...set].filter((l): l is `space:${string}` => l.startsWith("space:"));
  if (set.has("private") || set.has("owner-im")) {
    return ["private"];
  }
  if (companyTaints.length > 1) {
    // Mixed data from multiple companies cannot safely be written into a single company's shared KB.
    return ["private"];
  }
  if (companyTaints.length === 1) {
    return [companyTaints[0]!, "private"];
  }
  if (set.has("guest")) {
    return ["guest", "private"];
  }
  if (ctx.spaceId === "personal") {
    return ["private", "shared"];
  }
  if (ctx.spaceId === "guest") {
    return ["guest"];
  }
  if (ctx.spaceId === "shared") {
    return ["shared", "private"];
  }
  return [`space:${ctx.spaceId}`, "shared", "private"];
}

export class TaintTracker {
  private readonly map = new Map<string, Set<TaintLabel>>();
  private readonly storePath?: string;
  private lastFileSig?: string;

  constructor(options: { storePath?: string } = {}) {
    this.storePath = options.storePath;
    this.syncFromDisk();
  }

  private fileSig(): string | undefined {
    if (!this.storePath) return undefined;
    try {
      const st = statSync(this.storePath);
      return `${st.mtimeMs}:${st.size}:${st.ino}`;
    } catch {
      return undefined;
    }
  }

  private syncFromDisk(): void {
    if (!this.storePath || !existsSync(this.storePath)) return;
    const sig = this.fileSig();
    if (!sig || sig === this.lastFileSig) return;
    let raw: Record<string, TaintLabel[]>;
    try {
      raw = JSON.parse(readFileSync(this.storePath, "utf8")) as Record<string, TaintLabel[]>;
    } catch {
      return;
    }
    if (!raw || typeof raw !== "object") return;
    this.lastFileSig = sig;
    this.map.clear();
    for (const [taskId, labels] of Object.entries(raw)) {
      if (Array.isArray(labels)) this.map.set(taskId, new Set(labels));
    }
  }

  private persist(): void {
    if (!this.storePath) return;
    mkdirSync(dirname(this.storePath), { recursive: true, mode: 0o700 });
    const serialized: Record<string, TaintLabel[]> = {};
    for (const [taskId, set] of this.map.entries()) {
      if (set.size > 0) serialized[taskId] = [...set].sort();
    }
    const temp = `${this.storePath}.${process.pid}.${randomUUID().slice(0, 6)}.tmp`;
    writeFileSync(temp, `${JSON.stringify(serialized, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, this.storePath);
    this.lastFileSig = this.fileSig();
  }

  taint(taskId: string, labels: readonly TaintLabel[]): TaintLabel[] {
    this.syncFromDisk();
    let set = this.map.get(taskId);
    if (!set) {
      set = new Set();
      this.map.set(taskId, set);
    }
    for (const label of labels) set.add(label);
    this.persist();
    return [...set].sort();
  }

  labelsOf(taskId: string): TaintLabel[] {
    this.syncFromDisk();
    return [...(this.map.get(taskId) ?? [])].sort();
  }

  clear(taskId: string): void {
    this.syncFromDisk();
    this.map.delete(taskId);
    this.persist();
  }

  snapshot(): Record<string, TaintLabel[]> {
    this.syncFromDisk();
    const out: Record<string, TaintLabel[]> = {};
    for (const [taskId, set] of this.map.entries()) {
      out[taskId] = [...set].sort();
    }
    return out;
  }
}
