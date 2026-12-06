/**
 * Typed key-value store keys grouped by the component that owns and writes each family (from dsh-superagent's kv.ts).
 * Readers and writers refer to a record by its entry here so each key is spelled once with its value type.
 */
import type { Ask } from './asks.js'
import type { Directory } from '../directory/types.js'
import type { Devices } from './devices.js'
import type { GithubLink } from './github-link.js'
import type { Health } from '@swarm/protocol'
import type { Lease, Placement } from './placement.js'
import type { Members, Said } from './people.js'
import type { Retry } from './sources/github.js'
import type { VmSlot } from './vm/vm-work.js'

/** Key of a KV record whose value has type `V`. */
export type Key<V> = string & { readonly __value?: V }
/** Family of KV records sharing a prefix: callable to build a key from its name parts, and exposing `prefix` for listing. */
export type Family<V, A extends unknown[]> = ((...name: A) => Key<V>) & { readonly prefix: string }
export const record = <V>(key: string) => key as Key<V>
export function family<V, A extends unknown[] = [string]>(prefix: string, format = (...name: A) => name.join(':')): Family<V, A> {
  return Object.assign((...name: A) => `${prefix}${format(...name)}` as Key<V>, { prefix })
}

export const KV = {
  /** Store: current database schema version. */
  store: { schema: record<number>('schema') },
  /** Host: the process that holds the lock, the settings version it last applied, and its health, devices and directory snapshots for other processes. */
  host: {
    owner: record<{ pid: number; startedAt: string; heartbeatAt: string }>('host-owner'),
    applied: record<{ policyVersion: string; settings: unknown }>('host-applied-settings'),
    health: record<{ at: string; entries: Record<string, Health> }>('host-health'),
    /** What it runs its tickets' work on, as it last read it (devices.ts), which its tickets' workers ask about wherever they run. */
    devices: record<{ at: string; devices: Devices }>('host-devices'),
    /** Who can do what now (src/directory), rewritten every minute, which readers in other processes and ticket VMs read. */
    directory: record<Directory>('host-directory'),
  },
  /** Per-Source resolved display names mapping a named ID (such as a Feishu chat ID) to its display name. */
  sources: { labels: family<Record<string, string>, [source: string]>('source-labels:') },
  /** Local Source: the requests a Swarm TUI or CLI queued that the host has taken in, by request id; and messages a TUI queued for the host to take in as chat. */
  local: { taken: record<string>('local-taken-at'), inbox: family<{ id: string; text: string; actor: string; at: string }, [message: string]>('local-inbox:') },
  /**
   * Mesh: where a ticket's worker runs, by ticket id or by the id of the request it was filed with, and the lease of the
   * paired node that runs it now, by ticket id. Only the node that owns the tickets writes them.
   */
  mesh: { placement: family<Placement>('mesh-placement:'), lease: family<Lease>('mesh-lease:'),
    /** What a ticket's worker ran on paired nodes through its host's mesh (ticket-tools.ts), latest last, by ticket id, with how each went. */
    calls: family<{ at: string; node: string; tool: string; args: string; ok?: boolean; error?: string; ms?: number }[]>('mesh-calls:') },
  /**
   * People's linked GitHub accounts, by the Source and id they write from (see github-link.ts), and the local tickets someone
   * wants a pull request from before they linked or before the ticket's patch is ready, by ticket id, with the message whose
   * sender wants it, which takes the ticket over once both are there (bot-commands.ts); only the host writes them.
   */
  links: { github: family<GithubLink, [source: string, actor: string]>('github-link:'),
    wanted: family<{ triggerId: string; at: string }, [ticket: string]>('github-link-wanted:'),
    /** The device flow a `swarm superagent link` started and has not finished, which `link --wait` reads to finish it. */
    device: record<{ device: { device_code: string; user_code: string; verification_uri: string; expires_in: number; interval: number }; clientId: string; at: string }>('github-link-device') },
  /**
   * The agent in group chats (chatter.ts): by chat, when it last considered speaking, what it said there lately, from any
   * of its messages to the chat (outbox.ts), with the message it answered and whether that went in its topic, and when it
   * spoke there on its own; and `askedUpTo`, the newest message an attend was already asked about, so a call it left
   * unanswered is read again only when something newer arrives.
   */
  chatter: { chat: family<{ consideredAt?: string; said: Said[]; spoke?: string[]; attendedAt?: string; askedUpTo?: string; answered?: { at: string; bot?: true }[] }, [chat: string]>('chatter:') },
  /**
   * Who is who on Feishu (people.ts): each person's or bot's name by Source and id, and each chat's members as Feishu last
   * listed them, by chat id, which the Feishu Source keeps current.
   */
  people: { person: family<{ name: string; at: string }, [source: string, id: string]>('person:'),
    members: family<Members, [chat: string]>('chatter-members:'),
    /** When a ticket's worker sent its messages to people in the last hour, by ticket id (ticket-tools.ts). */
    sent: family<string[]>('messages-sent:'),
    /** What the agent said in a person's direct messages by their open_id, where it wrote to them rather than replied (outbox.ts). */
    dm: family<Said[], [person: string]>('dm-said:'),
    /** The ids of the messages the agent posted in each chat lately, as Feishu gave them back (outbox.ts), so a reply to one is a reply to it. */
    own: family<string[], [chat: string]>('own-messages:') },
  /** What the agent asked people on someone else's behalf and waits to hear back on, oldest first (asks.ts). */
  asks: { open: record<Ask[]>('asks-open') },
  /**
   * The agent's memory (memories.ts): when it last reflected on each chat and on which of its messages, by chat id, and
   * the direct messages it started on its own lately, to whom and when.
   */
  memory: { reflected: family<{ at: string; from: string; upTo: string }, [chat: string]>('memory-reflected:'), reached: record<{ at: string; person: string }[]>('memory-reached') },
  /**
   * Ticket VMs (vm/vm-work.ts): the ticket each slot runs, under a lease its guest renews, by slot number; the tickets that
   * have a data disk, by ticket id, since their first boot; and of those, the ones whose disk is a volume of the cluster.
   */
  vm: { slot: family<VmSlot, [slot: string]>('vm-slot:'), disk: family<string>('vm-disk:'), cluster: family<string>('vm-cluster-disk:') },
  /** When a ticket's last update went to its person (notices.ts), by ticket id. */
  notices: { progress: family<string>('progress-sent:'),
    /** The reminder a ticket that waits on its person sent them, by ticket id: since when it waits, and when the reminder went. */
    nudged: family<{ since: string; at: string }>('nudge-sent:') },
  /** The harness profile a request was filed to run on, by the request's id, until it becomes a ticket's execution. */
  harness: { chosen: family<string>('harness-chosen:') },
  /**
   * GitHub Source: notification cursor and pending retries; per-Issue/PR read cursor shared by notification and polled reads;
   * per-stream cursor, start times by kind, and ETag; default-branch CI state; and per-PR CI fingerprint and revision.
   */
  github: { since: record<string>('github-since'), retries: record<Record<string, Retry>>('github-retry'),
    cursor: family<string, [number: number]>('github-cursor:'),
    stream: family<{ since: string; started: Record<string, string>; etag?: string }, [stream: string]>('github-stream:'),
    branchCi: record<{ branch?: string; failures?: string[]; revision: number }>('github-branch-ci'),
    ci: family<{ fingerprint: string; revision: number }, [number: number]>('github-ci:') },
  /**
   * Feishu Source: known chats (`true` for direct messages); per-chat history cursor and active topics mapped from topic ID
   * to last-seen timestamp; and per-polled-thread seen message IDs and initialization flag.
   */
  /** What the host read of a message's attachment, by message and file key: its text and size, kept so a chat card shows it without a download. */
  files: { excerpt: family<{ at: string; bytes: number; text?: string; note?: string }, [message: string, file: string]>('files-excerpt:', (...parts) => `${parts[0]}#${parts[1]}`) },
  feishu: { chats: record<Record<string, boolean>>('feishu-chats'), history: family<string, [chat: string]>('feishu-history:'),
    topics: family<Record<string, string>, [chat: string]>('feishu-history-threads:'),
    seen: family<string[], [thread: string]>('thread-seen:'), initialized: family<boolean, [thread: string]>('thread-initialized:') },
}
