import { harnessProfiles, type HarnessProfile } from "@swarm/tooling/harness";
import type { SuperagentClient } from "../client.js";
import { KV } from "../kv.js";
import type { Settings } from "../settings.js";

/** The ticket a VM slot runs, under the lease its guest renews, or ran last. */
export interface VmSlot {
  ticketId: string;
  assignmentId: string;
  /** The SHA-256 of the slot's token, which the guest presents to its gateway; empty once the slot let the ticket go. */
  tokenHash: string;
  at: string;
  expiresAt: string;
  /** The guest's ticket directory, once it started the worker. */
  directory?: string;
  /** How many times in a row a boot of this Assignment reached its guest without the guest starting the worker. */
  boots?: number;
  /** How many times in a row a boot of this Assignment failed to start. */
  fails?: number;
  /** Whether the slot's cluster pod still waits for a node: its boot may take the longest wait, and counts toward no cap yet. */
  starting?: boolean;
  /** A cluster slot's pod for this boot. */
  pod?: string;
  /** Why the last start of a cluster VM failed. */
  error?: string;
}

/** The harness profiles a ticket VM runs: OpenCode's, which its image has. */
export const vmHarnessIds = (configured: Readonly<Record<string, HarnessProfile>>): string[] =>
  Object.entries(harnessProfiles(configured)).filter(([, profile]) => profile.kind === "opencode").map(([id]) => id);

/** A slot's key in the store: this host's by number, the cluster's as `c<index>`. */
export const slotKey = (cluster: boolean, index: number): string => (cluster ? `c${index}` : String(index));

/** Whether a slot's lease holds: a guest runs, or a VM boots, for the ticket it names. */
export const leaseLive = (record: VmSlot | undefined): boolean =>
  !!record?.tokenHash && Date.parse(record.expiresAt) > Date.now();

/** How many of a kind of ticket VM slots there are, how many a ticket's VM holds now, and how many take a new one. */
export interface SlotCount {
  total: number;
  busy: number;
  free: number;
}

/**
 * The ticket VM slots of a host with `executor.vm` settings `vm`, from the leases in its store: this host's, and the
 * cluster's when `kube` is set. Any process that opens the host's state reads them, not only the host's own.
 */
export function vmSlotCounts(
  store: Pick<SuperagentClient["store"], "get">,
  vm: Settings["executor"]["vm"]
): { local: SlotCount; cluster?: SlotCount } {
  const count = (cluster: boolean, total: number): SlotCount => {
    const busy = Array.from({ length: total }, (_, index) =>
      store.get(KV.vm.slot(slotKey(cluster, index)))
    ).filter(leaseLive).length;
    return { total, busy, free: total - busy };
  };
  return { local: count(false, vm.slots), ...(vm.kube ? { cluster: count(true, vm.kube.slots) } : {}) };
}
