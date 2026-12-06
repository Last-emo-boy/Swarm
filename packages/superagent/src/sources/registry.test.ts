import { describe, it } from 'node:test'
import { expect, vi } from '../testing/expect.js'
import { z } from 'zod/v4'
import { SettingsSchema } from '../settings.js'
import { SourceRegistry } from './registry.js'
import type { SourceKind } from './kind.js'
import type { OutboundMessage } from '../core/index.js'
import { Commands } from '../commands.js'
import { HealthBoard } from '@swarm/protocol'
import { sourceContextOf, type SourceContextDeps } from './context.js'
import { feishuChannel, feishuTrigger, feishuTriggerId } from './feishu-trigger.js'
import { testDeployment } from '../testing/fixtures.js'
import { feishuKind } from './feishu.js'
import { githubKind } from './github.js'

const probe: SourceKind<{ interval: number }> = {
  kind: 'probe', title: 'Probe', health: [], enabledByDefault: true,
  schema: z.object({ interval: z.number().int().min(1).default(5) }).strict(),
}

describe('Source registry', () => {
  it('lists every installed kind with defaults, in id order, followed by stored instances whose kind is not installed', () => {
    const settings = SettingsSchema.parse({ sources: { probe: { enabled: false, config: { interval: 9 } }, retired: { enabled: true, config: { x: 1 } } } })
    const sources = new SourceRegistry(() => settings)
    sources.register(probe); sources.register(githubKind)
    expect(sources.instances()).toEqual([
      // In Swarm GitHub stays off until it is set up; upstream turned every installed kind on by default.
      { id: 'github', kind: 'github', enabled: false, config: { repository: '', cli: '', pollSeconds: 60, failuresBeforeError: 3,
        observeIssues: false, observePulls: false, observeComments: false, observeCi: false }, installed: true },
      { id: 'probe', kind: 'probe', enabled: false, config: { interval: 9 }, installed: true },
      { id: 'retired', kind: 'retired', enabled: true, config: { x: 1 }, installed: false },
    ])
  })
  it('validates submitted instances with the kind schema and refuses kinds that are not installed', () => {
    const sources = new SourceRegistry(() => SettingsSchema.parse({}))
    sources.register(probe)
    expect(sources.validate('probe', { enabled: true, config: {} })).toEqual({ enabled: true, config: { interval: 5 } })
    expect(() => sources.validate('probe', { enabled: true, config: { interval: 0 } })).toThrow()
    expect(() => sources.validate('missing', { enabled: true, config: {} })).toThrow('not installed')
  })
  it('sends, links and reads a kind\'s Threads through its own channel and context, and nothing for a kind without them', async () => {
    const sources = new SourceRegistry(() => SettingsSchema.parse({ sources: { probe: { enabled: true, config: { interval: 7 } } } }))
    const sent: OutboundMessage[] = []
    const read: unknown[] = []
    sources.register({ ...probe,
      channel: { send: async (_host, message) => { sent.push(message); return 'sent' },
        link: address => ({ url: `https://probe/${address.room}`, label: 'Probe' }) },
      threadContext: { messageId: trigger => String(trigger.meta.id), read: async (_commands, trigger, part, cursor, config) => {
        read.push([trigger.id, part, cursor, config.interval])
        return { messages: [{ id: 'm1', from: 'u', at: '1', text: '' }],
          body: { page: cursor ?? 'first' } }
      } } })
    const commands = {} as Commands
    const message = (source: string): OutboundMessage => ({ id: 'r1', channel: { source, thread: 'probe:1', address: { room: 'r' } },
      text: 'hi', kind: 'reply' })
    expect(await sources.send(message('probe'), commands)).toBe('sent')
    expect(sent).toEqual([message('probe')])
    // A kind that is not installed keeps its replies waiting; links to it have no page.
    expect(await sources.send(message('retired'), commands)).toBe('waiting')
    expect(sources.link(message('probe').channel, {})).toEqual({ url: 'https://probe/r', label: 'Probe' })
    expect(sources.link(message('retired').channel, {})).toEqual({ url: '', label: 'retired' })
    const trigger = { id: 't1', source: 'probe', threads: [{ source: 'probe', id: '1' }], actor: { source: 'probe', id: 'u' }, human: true,
      at: '', text: 'hi', meta: { id: 'm1' } }
    const context = sources.threadContext(trigger)!
    expect(context.messageId).toBe('m1')
    expect(await context.read(commands, 'thread', '2')).toMatchObject({ body: { page: '2' } })
    expect(read).toEqual([['t1', 'thread', '2', 7]])
    // A kind without a channel or a context has neither.
    sources.register({ ...probe, kind: 'quiet' })
    expect(await sources.send(message('quiet'), commands)).toBe('gone')
    expect(sources.threadContext({ ...trigger, source: 'quiet' })).toBeUndefined()
  })
  it('refuses a kind that declares a health entry another kind or dsh-superagent itself reports, and gives up its entries at unregister', () => {
    const board = new HealthBoard()
    // Pre-claim built-in health entries; sync:* entries are reserved for settings sync.
    for (const name of ['runtime', 'reply']) board.claim(name)
    const sources = new SourceRegistry(() => SettingsSchema.parse({}), board)
    const unregister = sources.register(githubKind)
    expect(() => sources.register({ ...probe, health: ['github'] })).toThrow('declares the health entry github')
    for (const name of ['runtime', 'reply', 'sync:github']) expect(() => sources.register({ ...probe, health: ['probe', name] })).toThrow(name)
    expect(sources.kind('probe')).toBeUndefined()
    // A check must report on an entry its own kind declares.
    expect(() => sources.register({ ...probe, health: ['probe'], check: { entry: 'elsewhere', verify: async () => '' } })).toThrow('declares the health entry elsewhere')
    sources.register({ ...probe, health: ['probe'] })
    const context = (kind: { kind: string; health: readonly string[] }) => sourceContextOf({ sources } as unknown as SourceContextDeps, kind)
    const first = context(githubKind)
    first.report('github', { state: 'ready', detail: 'ok' })
    expect(board.all.github).toEqual({ state: 'ready', detail: 'ok' })
    expect(() => first.report('probe', { state: 'ready', detail: '' })).toThrow('has no health entry probe')
    // A report sent after its kind unregisters (such as from an exiting CLI listener) is ignored and does not affect a later registration.
    unregister()
    expect(() => first.report('github', { state: 'error', detail: 'WARN exiting' })).not.toThrow()
    expect(board.all.github).toBeUndefined()
    sources.register(githubKind)
    first.report('github', { state: 'error', detail: 'late' })
    expect(board.all.github).toEqual({ state: 'starting', detail: '' })
    context(githubKind).report('github', { state: 'ready', detail: 'again' })
    expect(board.all.github).toEqual({ state: 'ready', detail: 'again' })
  })
  it('names the Trigger whose message a Trigger\'s message answers, where its kind can', () => {
    const sources = new SourceRegistry(() => SettingsSchema.parse({}))
    sources.register(feishuKind); sources.register(githubKind)
    const reply = feishuTrigger({ message_id: 'om_2', chat_id: 'oc_1', chat_type: 'group', sender_id: 'ou_alice', sender_type: 'user',
      content: 'yes', create_time: '1757376000000', parent_id: 'om_1' }, 'ou_bot', 'cli_bot')!
    expect(sources.repliesTo(reply)).toBe(feishuTriggerId('om_1'))
    expect(sources.repliesTo({ ...reply, meta: { ...reply.meta, parentId: undefined } })).toBeUndefined()
    expect(sources.repliesTo({ ...reply, source: 'github' })).toBeUndefined()
  })
  it('hands a channel its kind\'s validated configuration at send time, and rewrites it only from the settings it resolves', async () => {
    let stored = { enabled: true, config: { interval: 7 } }
    const sources = new SourceRegistry(() => SettingsSchema.parse({ sources: { probe: stored } }))
    const seen: unknown[] = []
    const seenAt: number[] = []
    const configs = [7, 9]
    sources.register({ ...probe, channel: {
      send: async (host, message) => { seen.push(message); seenAt.push(host.config.interval); return 'sent' },
      link: () => ({ url: '', label: 'Probe' }) } })
    const message = { id: 'r1', channel: { source: 'probe', thread: 'probe:1', address: { room: 'r' } }, text: 'hi', kind: 'reply' } as OutboundMessage
    expect(await sources.send(message, {} as Commands)).toBe('sent')
    // The next delivery resolves the settings as they stand, the same moment `allowed` reads them.
    stored = { enabled: true, config: { interval: 9 } }
    expect(await sources.send(message, {} as Commands)).toBe('sent')
    expect(seenAt).toEqual(configs)
  })
  it('runs a kind\'s declared check and writes its entry, and stays quiet while it is off or has no deployment', async () => {
    const board = new HealthBoard()
    const sources = new SourceRegistry(() => SettingsSchema.parse({ sources: { probe: { enabled: true, config: { interval: 7 } } } }), board)
    sources.register({ ...probe, health: ['probe-login'], check: { entry: 'probe-login',
      verify: async (_commands, deployment, config) => { if (deployment.repository !== 'acme/widgets') throw new Error('wrong deployment'); return `ready at ${config.interval}` } } })
    const deployment = testDeployment()
    expect(await sources.check('probe', {} as Commands, deployment)).toEqual({ state: 'ready', detail: 'ready at 7', at: expect.any(String) })
    expect(board.all['probe-login']).toMatchObject({ state: 'ready', detail: 'ready at 7' })
    // A failing check writes its message on the same entry, and an off Source or no deployment runs nothing.
    sources.register({ ...probe, kind: 'fails', health: ['fails-login'], check: { entry: 'fails-login', verify: async () => { throw new Error('signed out') } } })
    expect(await sources.check('fails', {} as Commands, deployment)).toEqual({ state: 'error', detail: 'signed out', at: expect.any(String) })
    expect(board.all['fails-login']).toEqual({ state: 'error', detail: 'signed out', at: expect.any(String) })
    expect(await sources.check('probe', {} as Commands, undefined)).toBeUndefined()
    expect(await sources.check('missing', {} as Commands, deployment)).toBeUndefined()
    const off = new SourceRegistry(() => SettingsSchema.parse({ sources: { probe: { enabled: false, config: {} } } }))
    off.register({ ...probe, health: ['probe-login'], check: { entry: 'probe-login', verify: async () => { throw new Error('must not run') } } })
    // A deployment is supplied, so only the enabled gate can refuse it: a check that ran would have written or thrown.
    expect(await off.check('probe', {} as Commands, testDeployment())).toBeUndefined()
  })
  it('binds a kind\'s files with its configuration now, and gives a kind without them none', async () => {
    const sources = new SourceRegistry(() => SettingsSchema.parse({ sources: { probe: { enabled: true, config: { interval: 3 } } } }))
    const reads: unknown[] = []
    sources.register({ ...probe, files: {
      prefix: 'probe',
      attachments: trigger => [{ file_key: `k-${trigger.id}`, type: 'file' }],
      read: async (_commands, trigger, ref, config) => ({ ...ref, name: ref.file_key, format: 'txt', bytes: 0, note: `interval ${config.interval}` }),
      readResource: async (_commands, trigger, resource, config) => { reads.push([trigger.id, resource, config.interval]); return { ok: true } } } })
    const files = sources.files('probe')!
    const trigger = { id: 't1', source: 'probe', threads: [], actor: { source: 'probe', id: 'u' }, human: true, at: '', text: '', meta: {} }
    expect(files.prefix).toBe('probe')
    expect(files.attachments(trigger)).toEqual([{ file_key: 'k-t1', type: 'file' }])
    expect(await files.read({} as Commands, trigger, files.attachments(trigger)[0]!)).toMatchObject({ note: 'interval 3' })
    expect(await files.readResource({} as Commands, trigger, 'probe/t1/thread')).toEqual({ ok: true })
    expect(reads).toEqual([['t1', 'probe/t1/thread', 3]])
    expect(sources.files('missing')).toBeUndefined()
  })
  it('finds what a search query names in each kind\'s terms', () => {
    const sources = new SourceRegistry(() => SettingsSchema.parse({}))
    sources.register(feishuKind); sources.register(githubKind)
    expect(sources.find('#12')).toEqual({ threads: ['github:12'], terms: [] })
    expect(sources.find('https://github.com/acme/widgets/pull/7#issuecomment-3')).toEqual({ threads: ['github:7'], terms: [] })
    expect(sources.find('see om_abc and om_abc, om_def')).toEqual({ threads: [], terms: ['om_abc', 'om_def'] })
    expect(sources.find('login fails')).toEqual({ threads: [], terms: [] })
  })
  it('refuses a second registration of one kind and forgets a kind after its disposer runs', () => {
    const sources = new SourceRegistry(() => SettingsSchema.parse({}))
    const dispose = sources.register(probe)
    expect(() => sources.register(probe)).toThrow('already registered')
    dispose()
    expect(sources.instance('probe')).toBeUndefined()
  })
  it('refuses the github files prefix, which ticket reads route to the repository API before any kind', () => {
    const sources = new SourceRegistry(() => SettingsSchema.parse({}))
    expect(() => sources.register({ ...probe, files: { prefix: 'github', attachments: () => [], read: async () => { throw new Error('never') },
      readResource: async () => ({}) } })).toThrow('files prefix github')
  })
  it('validates each Source\'s part of the Policy with its kind, keeping parts of kinds that are not installed as stored', () => {
    const sources = new SourceRegistry(() => SettingsSchema.parse({ policy: { sources: { feishu: { allowed: [{ id: 'ou_alice' }] } } } }))
    sources.register(feishuKind); sources.register(githubKind)
    expect(sources.validatePolicy({ feishu: { allowed: [{ id: 'ou_alice', name: 'Alice' }] }, retired: { allowed: [], x: 1 } }))
      .toEqual({ feishu: { allowed: [{ id: 'ou_alice', name: 'Alice' }], syncChat: '', admission: {} }, retired: { allowed: [], x: 1 } })
    expect(() => sources.validatePolicy({ feishu: { allowed: [{ id: 'alice' }] } })).toThrow()
    expect(sources.policyPart('feishu')).toEqual({ allowed: [{ id: 'ou_alice' }], syncChat: '', admission: {} })
    expect(sources.policyPart('github')).toEqual({ allowed: [], admission: {} })
    sources.register(probe)
    expect(sources.policyPart('probe')).toBeUndefined()
  })
  it('allows a reply only on a Channel whose Source still listens to its chat', () => {
    // GitHub is switched on here because in Swarm it stays off until it is set up.
    const settings = SettingsSchema.parse({ sources: { feishu: { enabled: true, config: { chats: [{ chatId: 'oc_team', listen: 'mentions' }], directMessages: false } },
      github: { enabled: true, config: {} } } })
    const sources = new SourceRegistry(() => settings)
    expect(sources.channelAllowed({ source: 'feishu', address: { chatId: 'oc_team' } })).toBe(false)
    sources.register(feishuKind); sources.register(githubKind)
    expect(sources.channelAllowed({ source: 'feishu', address: { chatId: 'oc_team' } })).toBe(true)
    // Every group it is in is heard by default, so a reply goes to any of them.
    expect(sources.channelAllowed({ source: 'feishu', address: { chatId: 'oc_other' } })).toBe(true)
    // A direct chat's id starts with oc_ too; the address says it is direct, and with direct messages off it gets no reply.
    expect(sources.channelAllowed(feishuChannel('oc_dm', 'om_1', true))).toBe(false)
    expect(sources.channelAllowed({ source: 'github', address: { number: '7' } })).toBe(true)
  })
  it('delivers a reply to a direct message under the default settings', async () => {
    // The Feishu Source switched on with its default configuration; in Swarm it stays off until it is set up.
    const sources = new SourceRegistry(() => SettingsSchema.parse({ sources: { feishu: { enabled: true, config: {} } } }))
    sources.register(feishuKind)
    const trigger = feishuTrigger({ message_id: 'om_dm', chat_id: 'oc_dm', chat_type: 'p2p', sender_id: 'ou_alice', sender_type: 'user',
      content: 'fix it', create_time: '1757376000000' }, 'ou_bot', 'cli_bot')!
    const channel = trigger.channel!
    expect(channel.address).toEqual({ chatId: 'oc_dm', messageId: 'om_dm', direct: 'true' })
    expect(sources.channelAllowed(channel)).toBe(true)
    const commands = new Commands(() => testDeployment(), {}, new AbortController().signal)
    const run = vi.spyOn(commands, 'run').mockResolvedValue('{"ok":true,"data":{}}')
    const reply: OutboundMessage = { id: 'reply-1', channel, text: 'Done', kind: 'reply' }
    expect(await sources.send(reply, commands)).toBe('sent')
    expect(run.mock.calls[0]![1]).toEqual(expect.arrayContaining(['+messages-reply', '--message-id', 'om_dm']))
  })
})
