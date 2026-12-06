/**
 * What a node tells its peers about itself: who it is, where to reach it, what kind of machine it is, and how busy its
 * ticket host is. Peers match work and borrowed tools against these abilities.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { promisify } from "node:util";
import { loadSwarmVersion } from "@swarm/config";
import { swarmCommit } from "@swarm/config";
import { hostPort, relayName, relayOf, relaysOf, type Lend, type MembersSummary, type MeshNode } from "./state.js";
import { parseListen } from "./listen.js";
import type { Grant } from "./surfaces.js";

const exec = promisify(execFile);

/**
 * The mesh protocol this Swarm speaks: the formats of its links and its routes. Bump it when they change, so a node can
 * tell that a peer may not understand it. Cards from before the field existed speak 1. 2: dials through the relay are
 * signed, which a node speaking 1 cannot do.
 */
export const MESH_PROTOCOL = 2;

export interface NodeLoad {
  /** Tickets whose workers run on this node now. */
  running: number;
  /** Tickets waiting for a worker slot. */
  queued: number;
  /** How many workers the node runs at once. */
  slots: number;
}

export interface NodeCard {
  id: string;
  name: string;
  /** host:port addresses that may reach it directly, best first. */
  addresses: string[];
  /** The relay it listens at first, and its name there; `relays` names all of them when it listens at several. */
  relay?: string;
  relays?: string[];
  relayName: string;
  /** Its mesh protocol; absent on cards from before the field existed, which speak 1. */
  protocol?: number;
  /** Its Swarm version and, when it runs from a git checkout, the short commit. */
  version: string;
  commit?: string;
  os: NodeJS.Platform;
  arch: string;
  /** Kinds of work the machine is fit for: its OS, `docker` inside a container, `gpu` with an NVIDIA GPU. */
  abilities: string[];
  /** The repository its ticket host watches, when it runs one. */
  repository?: string;
  load?: NodeLoad;
  /** The folders it lends paired peers a shell or file access in, when it lends any. */
  lend?: Lend;
  /** Set when it takes waiting work from paired nodes: only work of these repositories, or any when none. */
  pull?: { repositories: string[] };
  /** A digest of the membership it acts on; absent on nodes from before the field, which never disagree. */
  members?: MembersSummary;
  /** Why each harness profile it has cannot run here, by id; absent on nodes from before the field, which list none. */
  harnessProblems?: Record<string, string>;
  /** False on a node that takes no work put on it, such as one that runs its tickets in VMs; absent means it takes work. */
  takesWork?: false;
  /** The grant this node gives the peer that read the card; absent on nodes from before the field, so unknown. */
  yourGrant?: Grant;
  at: string;
}

/** The Tailscale CLI, where the standalone install or the macOS app puts it. */
const TAILSCALE = ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"];

/** This device's tailnet IPv4 address, or undefined without a running, signed-in Tailscale. */
export async function tailnetAddress(): Promise<string | undefined> {
  for (const cli of TAILSCALE) {
    try {
      const { stdout } = await exec(cli, ["ip", "-4"], { timeout: 5000 });
      const address = stdout.trim().split(/\s+/)[0];
      if (address && /^\d+\.\d+\.\d+\.\d+$/.test(address)) return address;
    } catch { /* Not installed here, or not signed in: try the next place. */ }
  }
  return undefined;
}

const joinHost = (host: string, port: number): string => `${host.includes(":") ? `[${host}]` : host}:${port}`;

/** Virtual/container/P2P bridge interfaces whose addresses should never be advertised to mesh peers. */
const IGNORED_INTERFACE = /^(docker\d*|br-|veth|cni|flannel|cali|cilium|kube-|nodelocaldns|virbr|lxc|lxdbr|podman|awdl|llw|anpi|bridge|vmnet|vboxnet|utun|tun|tap)/i;
const MAX_INTERFACE_ADDRESSES = 6;

/**
 * Filters a host's network interfaces down to routable IPv4 addresses, dropping container/VM virtual bridges, link-local
 * addresses, and the 198.18.0.0/15 proxy TUN range. Public IPv4 addresses come before private LAN addresses so remote
 * peers reach servers directly on their first attempt.
 */
export function filterInterfaceAddresses(interfaces: ReturnType<typeof networkInterfaces>): string[] {
  const usable = (address: string): boolean => !address.startsWith("169.254.") && !/^198\.1[89]\./.test(address);
  const seen = new Set<string>();
  const all: string[] = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    if (IGNORED_INTERFACE.test(name) || !entries) continue;
    for (const item of entries) {
      if (item && item.family === "IPv4" && !item.internal && usable(item.address) && !seen.has(item.address)) {
        seen.add(item.address);
        all.push(item.address);
      }
    }
  }
  const isPrivate = (address: string): boolean => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(address);
  return [...all.filter((address) => !isPrivate(address)), ...all.filter(isPrivate)].slice(0, MAX_INTERFACE_ADDRESSES);
}

function interfaceAddresses(): string[] {
  return filterInterfaceAddresses(networkInterfaces());
}

/**
 * The host:port addresses peers try to reach this node at directly: its configured address; else the concrete address it
 * binds; else, binding every interface, its tailnet address and its own network addresses. Inside a container those are
 * the container's, which nothing outside reaches, so only the tailnet address counts there. Peers that reach none of them
 * go through the relay.
 */
export async function advertisedAddresses(node: Pick<MeshNode, "listen" | "advertise">): Promise<string[]> {
  const { host, port } = parseListen(node.listen);
  const found = new Set<string>(node.advertise ? [hostPort(node.advertise)] : []);
  // Port 0 binds whatever port is free, which only the node knows once it runs: nothing to offer.
  if (!port) return [...found];
  if (host !== "0.0.0.0" && host !== "::" && host !== "tailnet") found.add(joinHost(host, port));
  else {
    const tailnet = await tailnetAddress();
    if (tailnet) found.add(joinHost(tailnet, port));
    if (host !== "tailnet" && !existsSync("/.dockerenv")) for (const address of interfaceAddresses()) found.add(joinHost(address, port));
  }
  return [...found];
}

export async function detectAbilities(): Promise<string[]> {
  const os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform;
  const abilities = [os];
  if (existsSync("/.dockerenv")) abilities.push("docker");
  const gpu = await exec("nvidia-smi", ["-L"], { timeout: 5000 }).then((result) => /GPU \d+:/.test(result.stdout), () => false);
  if (gpu) abilities.push("gpu");
  return abilities;
}

/** What this Swarm is: its mesh protocol, its version and, in a clone, its commit. */
export function thisSwarm(): { protocol: number; version: string; commit?: string } {
  const commit = swarmCommit();
  return { protocol: MESH_PROTOCOL, version: loadSwarmVersion(), ...(commit ? { commit } : {}) };
}

/**
 * How a peer's Swarm differs from this one, as one note naming what to do: a different mesh protocol first (they may
 * not work together), else a different version, else a different commit. Undefined when they are alike, or when a
 * commit is unknown on either side.
 */
export function versionMismatch(card: Pick<NodeCard, "protocol" | "version" | "commit">, own = thisSwarm()): string | undefined {
  const protocol = card.protocol ?? 1;
  if (protocol !== own.protocol) return `speaks mesh protocol ${protocol}, this device ${own.protocol}: they may not work together; update one of them with swarm update`;
  if (card.version !== own.version) return `runs Swarm ${card.version}, this device ${own.version}: update one of them with swarm update`;
  const differ = card.commit && own.commit && !card.commit.startsWith(own.commit) && !own.commit.startsWith(card.commit);
  return differ ? `runs Swarm at ${card.commit}, this device at ${own.commit}: update one of them with swarm update` : undefined;
}

/** How another node's membership sees things, or undefined when it agrees or cannot say: informational, no link blocks on it. */
export function membersMismatch(card: Pick<NodeCard, "members">, own: MembersSummary): string | undefined {
  if (!card.members || card.members.digest === own.digest) return undefined;
  return `sees ${card.members.removed} removed and ${card.members.peers} peers, this device ${own.removed} and ${own.peers}: they differ, and the next pass brings them together`;
}

export async function nodeCard(node: MeshNode, extra: { repository?: string; load?: NodeLoad; abilities?: string[]; members?: MembersSummary; takesWork?: false;
  harnessProblems?: Record<string, string> } = {}): Promise<NodeCard> {
  return {
    id: node.id, name: node.name, addresses: await advertisedAddresses(node),
    ...(relayOf(node) ? { relay: relayOf(node), ...(relaysOf(node).length > 1 ? { relays: relaysOf(node) } : {}) } : {}),
    relayName: relayName(node.keys.publicKey), ...thisSwarm(),
    os: process.platform, arch: process.arch, abilities: extra.abilities ?? await detectAbilities(),
    ...(extra.repository ? { repository: extra.repository } : {}),
    ...(extra.load ? { load: extra.load } : {}),
    ...(Object.keys(node.lend).length ? { lend: node.lend } : {}),
    ...(node.pull.enabled ? { pull: { repositories: node.pull.repositories } } : {}),
    ...(extra.members ? { members: extra.members } : {}),
    ...(extra.takesWork === false ? { takesWork: false as const } : {}),
    ...(extra.harnessProblems && Object.keys(extra.harnessProblems).length ? { harnessProblems: extra.harnessProblems } : {}),
    at: new Date().toISOString()
  };
}
