/**
 * Multi-space isolation model: personal, company, shared, and guest spaces.
 * Maps chats/channels to spaces and computes knowledge readability & owner destination rules.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod/v4";

export const SpaceKindSchema = z.enum(["personal", "company", "shared", "guest"]);
export type SpaceKind = z.infer<typeof SpaceKindSchema>;

export const SpaceChannelBindingSchema = z.object({
  source: z.string().trim().min(1),
  chatIds: z.array(z.string().trim().min(1)).default([]),
  globalEntry: z.boolean().default(false)
}).strict();
export type SpaceChannelBinding = z.infer<typeof SpaceChannelBindingSchema>;

export const SpaceConfigSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  kind: SpaceKindSchema,
  label: z.string().trim().min(1).max(120),
  workspaceDir: z.string().trim().optional(),
  channels: z.array(SpaceChannelBindingSchema).default([]),
  borrowFrom: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/).optional(),
  allowOwnerWriteNetwork: z.boolean().default(false)
}).strict();
export type SpaceConfig = z.infer<typeof SpaceConfigSchema>;

export const DEFAULT_SPACES: readonly SpaceConfig[] = [
  { id: "personal", kind: "personal", label: "Personal", channels: [], allowOwnerWriteNetwork: false },
  { id: "shared", kind: "shared", label: "Shared", channels: [], allowOwnerWriteNetwork: false },
  { id: "guest", kind: "guest", label: "Guest", channels: [], allowOwnerWriteNetwork: false }
];

export type KnowledgeScope = "shared" | "private" | "guest" | `space:${string}`;

/** Computes which knowledge scopes a task running inside `space` may read. */
export function readableKnowledgeScopes(
  space: Pick<SpaceConfig, "id" | "kind">,
  options: { isWebhook?: boolean; allCompanySpaceIds?: readonly string[] } = {}
): KnowledgeScope[] {
  if (options.isWebhook) return ["shared"];
  if (space.kind === "personal") {
    const companies = (options.allCompanySpaceIds ?? []).map((id): KnowledgeScope => `space:${id}`);
    return ["private", "shared", ...companies];
  }
  if (space.kind === "company") {
    return [`space:${space.id}`, "shared"];
  }
  if (space.kind === "guest") {
    return ["guest"];
  }
  return ["shared"];
}

/** True when a destination belongs strictly to the owner (personal space or owner direct message). */
export function isOwnerDestination(
  space: Pick<SpaceConfig, "kind"> | undefined,
  isDirect: boolean,
  actorRole: "owner" | "maintainer" | "member" | "guest"
): boolean {
  if (actorRole === "owner" && isDirect) return true;
  if (space?.kind === "personal" && actorRole === "owner") return true;
  return false;
}

export class SpaceRegistry {
  private readonly spaces = new Map<string, SpaceConfig>();
  private readonly storePath?: string;
  private lastFileSig?: string;

  constructor(options: { initial?: readonly SpaceConfig[]; storePath?: string } = {}) {
    this.storePath = options.storePath;
    for (const def of DEFAULT_SPACES) {
      this.spaces.set(def.id, SpaceConfigSchema.parse(def));
    }
    this.syncFromDisk();
    for (const item of options.initial ?? []) {
      const parsed = SpaceConfigSchema.parse(item);
      this.spaces.set(parsed.id, parsed);
    }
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
    let loaded: unknown;
    try {
      loaded = JSON.parse(readFileSync(this.storePath, "utf8")) as unknown;
    } catch {
      return;
    }
    if (!Array.isArray(loaded)) return;
    this.lastFileSig = sig;
    this.spaces.clear();
    for (const def of DEFAULT_SPACES) {
      this.spaces.set(def.id, SpaceConfigSchema.parse(def));
    }
    for (const item of loaded) {
      const parsed = SpaceConfigSchema.safeParse(item);
      if (parsed.success) this.spaces.set(parsed.data.id, parsed.data);
    }
  }

  private persist(): void {
    if (!this.storePath) return;
    mkdirSync(dirname(this.storePath), { recursive: true, mode: 0o700 });
    const temp = `${this.storePath}.${process.pid}.${randomUUID().slice(0, 6)}.tmp`;
    const list = [...this.spaces.values()].sort((a, b) => a.id.localeCompare(b.id));
    writeFileSync(temp, `${JSON.stringify(list, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, this.storePath);
    this.lastFileSig = this.fileSig();
  }

  upsert(config: SpaceConfig): SpaceConfig {
    this.syncFromDisk();
    const parsed = SpaceConfigSchema.parse(config);
    this.spaces.set(parsed.id, parsed);
    this.persist();
    return parsed;
  }

  get(id: string): SpaceConfig | undefined {
    this.syncFromDisk();
    return this.spaces.get(id);
  }

  list(): SpaceConfig[] {
    this.syncFromDisk();
    return [...this.spaces.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  companySpaceIds(): string[] {
    return this.list().filter((s) => s.kind === "company").map((s) => s.id);
  }

  /** Finds the space bound to `(source, chatId)`, plus whether that chat is marked as a global entry group. */
  resolveSpaceForChat(
    source: string,
    chatId: string | undefined,
    isDirect = false
  ): { space: SpaceConfig; globalEntry: boolean } {
    this.syncFromDisk();
    if (chatId) {
      for (const space of this.spaces.values()) {
        for (const binding of space.channels) {
          if (binding.source === source && binding.chatIds.includes(chatId)) {
            return { space, globalEntry: binding.globalEntry };
          }
        }
      }
    }
    if (isDirect) {
      return { space: this.spaces.get("personal")!, globalEntry: false };
    }
    return { space: this.spaces.get("shared")!, globalEntry: false };
  }
}
