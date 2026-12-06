/**
 * The TUI's mesh commands: `/mesh` shows this device's swarm and how each member is reached, `/mesh invite` opens a pairing
 * code that other devices join with while the TUI runs, and `/mesh join <code>` joins another device's swarm.
 */
import type { GrantPreset, Invitation } from "@swarm/mesh";

export interface MeshCommandResult { brief: string; detail?: string }

const USAGE = [
  "/mesh                      This device's swarm: each member and how it is reached",
  "/mesh invite [--multi] [--grant viewer|member|operator]",
  "                           Open a single-use pairing code (--multi allows multiple devices)",
  "/mesh invite stop|cancel   Close the open code",
  "/mesh join <code>          Join the swarm of the device that showed the code",
  "/mesh rekey <peer>         Rotate the shared pair key with a paired device"
].join("\n");

export class TuiMesh {
  private invitation?: Invitation;

  /** `notify` puts a line in the transcript when a device joins, or the open code ends, after the command returned. */
  constructor(private readonly options: { meshHome?: string; notify: (brief: string) => void }) {}

  async run(args: string[]): Promise<MeshCommandResult> {
    const [first, ...rest] = args;
    if (!first) return this.status();
    if (first === "help") return { brief: "Mesh commands.", detail: USAGE };
    if (first === "invite") return rest[0] === "stop" || rest[0] === "cancel" ? this.stopInvite() : this.invite(rest);
    if (first === "join") {
      const code = rest.join(" ").trim();
      if (!code) throw new Error("Usage: /mesh join <code>");
      return this.join(code);
    }
    if (first === "rekey") {
      const handle = rest[0]?.trim();
      if (!handle) throw new Error("Usage: /mesh rekey <peer>");
      return this.rekey(handle);
    }
    throw new Error(`Unknown mesh command "${first}".\n${USAGE}`);
  }

  close(): void {
    this.invitation?.close();
    this.invitation = undefined;
  }

  private async status(): Promise<MeshCommandResult> {
    const { meshPeers, readMesh, relayOf } = await import("@swarm/mesh");
    if (!meshPeers(this.options.meshHome).length) return { brief: "This device is in no swarm yet. /mesh invite shows a code other devices join with; /mesh join <code> joins one.", detail: USAGE };
    const { peerHealth } = await import("@swarm/mesh");
    const { thisSwarm, versionMismatch } = await import("@swarm/mesh");
    const health = await peerHealth(this.options.meshHome, 5000);
    const { node } = readMesh(this.options.meshHome);
    const reached = health.filter((item) => item.reachable).length;
    const own = thisSwarm();
    const differs = new Map(health.flatMap((item) => {
      const mismatch = item.card && versionMismatch(item.card, own);
      return mismatch ? [[item.peer.id, mismatch] as const] : [];
    }));
    const odd = health.filter((item) => differs.has(item.peer.id)).map((item) => item.peer.name);
    return {
      brief: `${node.name}'s swarm: ${health.length} other ${health.length === 1 ? "device" : "devices"}, ${reached} reachable now.${odd.length ? ` ${odd.join(", ")} ${odd.length === 1 ? "runs" : "run"} a different Swarm: swarm update on one side.` : ""}`,
      detail: [...health.flatMap((item) => [`${item.peer.name.padEnd(16)} ${item.reachable ? `${item.path}, ${item.ms} ms` : `unreachable: ${item.error}`}`,
        ...(differs.has(item.peer.id) ? [`${"".padEnd(16)} ! ${differs.get(item.peer.id)}`] : [])]),
        "", `This device: swarm ${own.version}${own.commit ? ` ${own.commit}` : ""}, mesh protocol ${own.protocol}`, `Relay: ${relayOf(node) ?? "off"}`].join("\n")
    };
  }

  private async invite(args: string[] = []): Promise<MeshCommandResult> {
    if (this.invitation) return { brief: `Pairing code ${this.invitation.code} is open until ${this.invitation.expiresAt.toLocaleTimeString()}. /mesh invite stop closes it.` };
    const multi = args.includes("--multi");
    const grantIndex = args.indexOf("--grant");
    const grantArg = grantIndex >= 0 ? args[grantIndex + 1] : undefined;
    const { GRANT_PRESETS, inviteWithCode } = await import("@swarm/mesh");
    if (grantArg && !(GRANT_PRESETS as readonly string[]).includes(grantArg)) {
      throw new Error(`Unknown grant "${grantArg}": choose ${GRANT_PRESETS.join(", ")}`);
    }
    const grant = grantArg as GrantPreset | undefined;
    const invitation = await inviteWithCode({
      ...(this.options.meshHome ? { home: this.options.meshHome } : {}),
      multi,
      ...(grant ? { grant } : {}),
      onJoin: (peer) => this.options.notify(`${peer.name} joined your swarm${grant ? ` (grant: ${grant})` : ""}.`),
      onRefused: (left) => this.options.notify(`Someone tried a wrong pairing code; ${left} more wrong ${left === 1 ? "try closes" : "tries close"} it.`)
    });
    this.invitation = invitation;
    void invitation.ended.then((reason) => {
      if (this.invitation !== invitation) return;
      this.invitation = undefined;
      this.options.notify(`Pairing code ${invitation.code} closed: ${reason}.`);
    });
    return {
      brief: `Pairing code: ${invitation.code}. (${multi ? "multi-use" : "single-use"}, grant: ${grant ?? "member"}) On the device to add, run swarm mesh join ${invitation.code} or /mesh join ${invitation.code}.`,
      detail: `The code stays open for 15 minutes while this TUI runs (${multi ? "for multiple devices" : "closes automatically after 1 device joins"}).\n/mesh invite stop closes it sooner.`
    };
  }

  private async rekey(handle: string): Promise<MeshCommandResult> {
    const { findPeer, readMesh, rekeyPeer } = await import("@swarm/mesh");
    const peer = findPeer(readMesh(this.options.meshHome), handle);
    const { rotatedAt } = await rekeyPeer(peer, this.options.meshHome);
    return { brief: `Rotated pair key with ${peer.name} (${rotatedAt}).` };
  }

  private stopInvite(): MeshCommandResult {
    const invitation = this.invitation;
    if (!invitation) return { brief: "No pairing code is open." };
    this.invitation = undefined;
    invitation.close();
    return { brief: `Closed pairing code ${invitation.code}.` };
  }

  private async join(code: string): Promise<MeshCommandResult> {
    const { joinWithCode } = await import("@swarm/mesh");
    const { peerHealth } = await import("@swarm/mesh");
    const { inviter, members } = await joinWithCode(code, this.options.meshHome);
    const health = await peerHealth(this.options.meshHome, 10_000);
    return {
      brief: `Joined ${inviter.name}'s swarm${members.length ? `, with ${members.map((member) => member.name).join(", ")}` : ""}. Their tickets now show beside yours.`,
      detail: health.map((item) => `${item.peer.name.padEnd(16)} ${item.reachable ? item.path : `not reachable now; it links up once both are online (${item.error})`}`).join("\n")
    };
  }
}
