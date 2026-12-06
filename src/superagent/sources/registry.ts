/** Registry of installed Source kinds, their configured instances, and the Engine's SourceScope implementation (from dsh-superagent's sources/registry.ts). */
import type { ChannelRef, OutboundMessage, ScopeResult, SourceScope, Trigger } from '../core/index.js'
import type { Commands } from '../commands.js'
import { HealthBoard, type Health, type HealthEntry } from '@swarm/protocol'
import { AdmissionTableSchema, CeilingsSchema, RolesSchema, type Settings } from '../settings.js'
import type { BoundSourceFiles, ChannelLink, ChannelLinks, SendHost, SourceInstance, SourceKind, TriggerContext, VariableSpec } from './kind.js'
import type { ChatAgent, ChatKind } from './chat.js'
import type { Deployment } from '../setup.js'


/**
 * Manages registered SourceKind plugins, validates their instance and policy configurations, and implements SourceScope for the Engine.
 * Claims each registered kind's health entries on HealthBoard and mediates access to source channels, links, environment variables, and thread context readers for Runtime, Settings, Outbox, and MasterAssessor.
 */
export class SourceRegistry implements SourceScope {
  private readonly kinds = new Map<string, SourceKind>()
  private readonly health = new Map<string, HealthEntry>()
  constructor(private readonly settings: () => Settings, private readonly board: Pick<HealthBoard, 'claim'> = new HealthBoard(),
    private readonly registered: (kind: SourceKind) => () => void = () => () => {}) {}

  /** Registers a SourceKind, claims its health entries on HealthBoard (rejecting `sync:` prefixes owned by Settings), and returns an unregister disposer. */
  register<C extends Record<string, unknown>>(kind: SourceKind<C>): () => void {
    if (this.kinds.has(kind.kind)) throw new Error(`Source kind already registered: ${kind.kind}`)
    const refused = (name: string) => new Error(`Source kind ${kind.kind} declares the health entry ${name}, which another part reports`)
    const synced = kind.health.find(name => name.startsWith('sync:'))
    if (synced) throw refused(synced)
    // Ticket `read` sends every `github/` resource to the repository API before asking a kind, so the prefix is taken.
    if (kind.files?.prefix === 'github') throw new Error(`Source kind ${kind.kind} declares the files prefix github, which ticket reads already route`)
    // A check reports on an entry of its own kind: one it did not declare would be claimed by someone else, if anyone.
    if (kind.check && !kind.health.includes(kind.check.entry)) throw refused(kind.check.entry)
    const entries = new Map<string, HealthEntry>()
    const release = () => { for (const [name, entry] of entries) { entry.release(); this.health.delete(name) } }
    for (const name of kind.health) {
      try { entries.set(name, this.board.claim(name, { state: 'starting', detail: '' })) }
      catch { release(); throw refused(name) }
    }
    for (const [name, entry] of entries) this.health.set(name, entry)
    this.kinds.set(kind.kind, kind as unknown as SourceKind)
    const unregistered = this.registered(kind as unknown as SourceKind)
    return () => { this.kinds.delete(kind.kind); release(); unregistered() }
  }
  /**
   * Returns the active health entries for `names`. A Source context writes through the entries it received when built,
   * so reports sent after that registration ended do nothing even if the kind registers again.
   */
  healthEntries(names: readonly string[]): Map<string, HealthEntry> {
    return new Map(names.flatMap(name => { const entry = this.health.get(name); return entry ? [[name, entry] as const] : [] }))
  }
  kind(id: string): SourceKind | undefined { return this.kinds.get(id) }
  /** Every registered kind's instance ordered by ID, followed by stored instances whose kind is not installed (with their config kept as stored). */
  instances(settings = this.settings()): (SourceInstance & { installed: boolean })[] {
    const installed = [...this.kinds.values()].sort((a, b) => a.kind.localeCompare(b.kind)).map(kind => ({ ...this.resolve(kind, settings.sources[kind.kind]), installed: true }))
    const orphaned = Object.entries(settings.sources).filter(([id]) => !this.kinds.has(id)).map(([id, stored]) => ({ id, kind: id, enabled: stored.enabled, config: stored.config, installed: false }))
    return [...installed, ...orphaned]
  }
  instance<C extends Record<string, unknown>>(id: string, settings = this.settings()): SourceInstance<C> | undefined {
    const kind = this.kinds.get(id)
    return kind ? this.resolve(kind, settings.sources[id]) as SourceInstance<C> : undefined
  }
  validate(id: string, value: { enabled: boolean; config: unknown }): { enabled: boolean; config: Record<string, unknown> } {
    const kind = this.kinds.get(id)
    if (!kind) throw new Error(`Source kind not installed: ${id}`)
    return { enabled: value.enabled, config: kind.schema.parse(value.config) }
  }
  /** Validates each Source's part of a submitted Policy against its kind; policy parts for uninstalled Source kinds are kept as stored. */
  validatePolicy(parts: Record<string, Record<string, unknown>>): Record<string, Record<string, unknown> & { allowed: { id: string; name?: string }[] }> {
    return Object.fromEntries(Object.entries(parts).map(([id, part]) => {
      const policy = this.kinds.get(id)?.policy
      // `admission`, `roles` and `ceilings` are validated by the Policy's own schemas (shared across all kinds), while the kind
      // validates the rest of its part.
      const { admission, roles, ceilings, ...rest } = part
      return [id, policy ? { ...policy.schema.parse(rest), admission: AdmissionTableSchema.parse(admission ?? {}),
        ...roles === undefined ? {} : { roles: RolesSchema.parse(roles) }, ...ceilings === undefined ? {} : { ceilings: CeilingsSchema.parse(ceilings) } }
        : part as Record<string, unknown> & { allowed: { id: string; name?: string }[] }]
    }))
  }
  policyPart(id: string, settings = this.settings()) {
    const policy = this.kinds.get(id)?.policy
    if (!policy) return undefined
    const { admission, roles, ceilings, ...rest } = settings.policy.sources[id] ?? {}
    const parsed = policy.schema.safeParse(rest)
    return { ...parsed.success ? parsed.data : policy.schema.parse({}), admission: AdmissionTableSchema.safeParse(admission ?? {}).data ?? {},
      ...roles === undefined ? {} : { roles: RolesSchema.safeParse(roles).data ?? {} },
      ...ceilings === undefined ? {} : { ceilings: CeilingsSchema.safeParse(ceilings).data ?? {} } }
  }
  channelAllowed(channel: { source: string; address: Record<string, string> }, settings = this.settings()): boolean {
    const kind = this.kinds.get(channel.source)
    if (!kind) return false
    const instance = this.resolve(kind, settings.sources[channel.source])
    return instance.enabled && (kind.channel?.allowed?.(channel.address, instance.config) ?? true)
  }
  /** Environment variable declarations for every installed kind, whether enabled or disabled. */
  declarations(): { kind: string; variables: readonly VariableSpec[] }[] {
    return [...this.kinds.values()].sort((a, b) => a.kind.localeCompare(b.kind)).flatMap(kind => kind.environment ? [{ kind: kind.kind, variables: kind.environment.variables }] : [])
  }
  environments(settings = this.settings()) {
    return [...this.kinds.values()].sort((a, b) => a.kind.localeCompare(b.kind)).flatMap(kind => {
      const instance = this.resolve(kind, settings.sources[kind.kind])
      return kind.environment && instance.enabled ? [{ kind, environment: kind.environment, config: instance.config }] : []
    })
  }
  /**
   * Sends a message idempotently through its Channel's kind; returns `'waiting'` while the kind is not installed, or
   * `'gone'` when the target (or a kind without channels) can never receive it.
   */
  async send(message: OutboundMessage, commands: Commands, posted?: SendHost['posted']): Promise<'sent' | 'gone' | 'waiting'> {
    const kind = this.kinds.get(message.channel.source)
    if (!kind) return 'waiting'
    // The kind's validated configuration, resolved as late as the channel's `allowed` reads it, so a settings change
    // between enqueue and delivery applies to both or neither.
    const { config } = this.resolve(kind, this.settings().sources[kind.kind])
    return kind.channel ? kind.channel.send({ commands, config, ...posted ? { posted } : {} }, message) : 'gone'
  }
  /**
   * Runs `id`'s declared check once and writes its entry through the board the registry claimed: `ready` with the
   * detail `verify` returned, or `error` with what it threw. Undefined when the kind declares no check, its instance is
   * off, or no deployment has resolved yet (there is no account to ask about).
   */
  async check(id: string, commands: Commands, deployment: Deployment | undefined): Promise<Health | undefined> {
    const kind = this.kinds.get(id)
    const check = kind?.check
    if (!kind || !check || !deployment) return undefined
    const instance = this.resolve(kind, this.settings().sources[id])
    if (!instance.enabled) return undefined
    const entry = this.health.get(check.entry)
    if (!entry) return undefined
    const at = new Date().toISOString()
    const health = await check.verify(commands, deployment, instance.config)
      .then(detail => ({ state: 'ready' as const, detail, at }), (error: unknown) => ({ state: 'error' as const, detail: error instanceof Error ? error.message : String(error), at }))
    entry.set(health)
    return health
  }
  /** The attachments and chat reads of `source`, with its configuration bound now; a kind without them has none. */
  files(source: string, settings = this.settings()): BoundSourceFiles | undefined {
    const kind = this.kinds.get(source)
    const files = kind?.files
    if (!kind || !files) return undefined
    const { config } = this.resolve(kind, settings.sources[kind.kind])
    // Bound per call, never cached: a settings change makes the next call read the new configuration.
    return { prefix: files.prefix, attachments: trigger => files.attachments(trigger),
      read: (commands, trigger, ref) => files.read(commands, trigger, ref, config),
      readResource: (commands, trigger, resource) => files.readResource(commands, trigger, resource, config) }
  }
  link(channel: ChannelRef, links: ChannelLinks): ChannelLink {
    const link = this.kinds.get(channel.source)?.channel?.link(channel.address, links)
    return link ?? { url: '', label: channel.source }
  }
  find(query: string): { threads: string[]; terms: string[] } {
    const found = [...this.kinds.values()].flatMap(kind => kind.find ? [kind.find(query)] : [])
    return { threads: [...new Set(found.flatMap(item => item.threads))], terms: [...new Set(found.flatMap(item => item.terms))] }
  }
  repliesTo(trigger: Trigger): string | undefined { return this.kinds.get(trigger.source)?.repliesTo?.(trigger) }
  /** The chat knowledge of `source`, when its kind has any. */
  chatKind(source: string): ChatKind | undefined { return this.kinds.get(source)?.chat }
  /**
   * Every installed kind's chat knowledge, in kind order, whether its instance is on or off. Whether a chat may be spoken in
   * is each caller's to judge (the outbox by `channelAllowed`, the tools by `instance().enabled`), so records a kind kept
   * while it was on stay readable here after it is turned off.
   */
  chatKinds(): ChatKind[] {
    return [...this.kinds.values()].sort((a, b) => a.kind.localeCompare(b.kind)).flatMap(kind => kind.chat ? [kind.chat] : [])
  }
  /** The Source whose chat kind's directory holds `id` as a person, when one does (Feishu: `ou_…`). */
  sourceOfPerson(id: string): string | undefined {
    return [...this.kinds.values()].find(kind => kind.chat?.directory.personKey(id) === true)?.kind
  }
  /** The Source whose chat kind's directory holds `id` as a chat, when one does (Feishu: `oc_…`). */
  sourceOfChat(id: string): string | undefined {
    return [...this.kinds.values()].find(kind => kind.chat?.directory.chatKey(id) === true)?.kind
  }
  /** The agent's own identity on `source`, once the deployment resolved it; its configuration is handed in as `send` gets it. */
  agent(source: string, deployment: Deployment | undefined): ChatAgent | undefined {
    const kind = this.kinds.get(source)
    if (!deployment || !kind) return undefined
    const { config } = this.resolve(kind, this.settings().sources[source])
    return kind.chat?.agent(deployment, config)
  }
  threadContext(trigger: Trigger, settings = this.settings()): TriggerContext | undefined {
    const kind = this.kinds.get(trigger.source)
    const context = kind?.threadContext
    if (!kind || !context) return undefined
    const { config } = this.resolve(kind, settings.sources[kind.kind])
    return { messageId: context.messageId(trigger), read: (commands, part, cursor) => context.read(commands, trigger, part, cursor, config) }
  }
  scope(input: { source: string; meta: Record<string, unknown> }, settings = this.settings()): ScopeResult {
    const kind = this.kinds.get(input.source)
    const stored = settings.sources[input.source]
    // Without its kind plugin the stored scope cannot be evaluated, so a configured Source whose plugin is missing listens to nothing.
    if (!kind) return stored ? { listened: false, reason: 'source_not_installed' } : { listened: true, observed: false }
    const instance = this.resolve(kind, stored)
    if (!instance.enabled) return { listened: false, reason: 'source_disabled' }
    return kind.scope ? kind.scope({ meta: input.meta }, instance.config) : { listened: true, observed: false }
  }
  /** Falls back to schema defaults and disables the instance when stored configuration fails validation. */
  private resolve(kind: SourceKind, stored: { enabled: boolean; config: Record<string, unknown> } | undefined): SourceInstance {
    const parsed = kind.schema.safeParse(stored?.config ?? {})
    return { id: kind.kind, kind: kind.kind, enabled: parsed.success && (stored?.enabled ?? kind.enabledByDefault ?? false), config: parsed.success ? parsed.data : kind.schema.parse({}) }
  }
}
