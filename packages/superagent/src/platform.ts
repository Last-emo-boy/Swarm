/**
 * Shared per-node Broker & Knowledge platform services attached to `SuperagentClient`.
 * Persists Spaces, Vault, Approvals, Idempotency, Taint, and lazy Knowledge Library under one directory so
 * `SuperagentHost`, `swarm superagent mcp` workers, and `swarm serve` Gateway stay live-synced across processes.
 */
import { join } from "node:path";
import { getSwarmPaths } from "@swarm/config";
import {
  ActionApprovalBroker,
  CredentialVault,
  IdempotencyLedger,
  SpaceRegistry,
  TaintTracker,
  createDefaultCapabilityTable,
  type BrokerActorRole,
  type BrokerTaskContext,
  type CapabilityTable,
  type SpaceConfig
} from "@swarm/broker";
import { KnowledgeDistiller, KnowledgeLibrary } from "@swarm/knowledge";
import type { ChannelRef, Ticket, Trigger } from "./core/index.js";
import { listedSender, roleOf } from "./policy.js";
import type { Settings } from "./settings.js";
import type { CardActionResult } from "./sources/adapter-contract.js";
import { handleFeishuCardAction, parseFeishuCardTriggerEvent } from "./sources/feishu-cards.js";
import { SOURCE as FEISHU, feishuUserChannel } from "./sources/feishu-trigger.js";
import { SOURCE as LOCAL } from "./sources/local.js";
import type { SourceRegistry } from "./sources/registry.js";

/**
 * Resolves the platform state directory for a `SuperagentClient`:
 * - Explicit `stateDir` or `SWARM_SUPERAGENT_HOME` -> isolated `<stateDir>/platform`.
 * - Default user home -> `<swarmStateDir>/platform`, matching `swarm serve` Gateway's default platform root.
 */
export function defaultPlatformDir(stateDir: string, explicitStateDir: boolean): string {
  if (explicitStateDir || Boolean(process.env.SWARM_SUPERAGENT_HOME)) {
    return join(stateDir, "platform");
  }
  return join(getSwarmPaths().stateDir, "platform");
}

export interface SuperagentPlatformOptions {
  rootDir: string;
  approvalPollIntervalMs?: number;
}

export class SuperagentPlatform {
  readonly rootDir: string;
  readonly spaces: SpaceRegistry;
  readonly vault: CredentialVault;
  readonly capabilities: CapabilityTable;
  readonly approvals: ActionApprovalBroker;
  readonly idempotency: IdempotencyLedger;
  readonly taintTracker: TaintTracker;
  private _knowledge?: KnowledgeLibrary;
  private _distiller?: KnowledgeDistiller;

  constructor(options: SuperagentPlatformOptions) {
    this.rootDir = options.rootDir;
    this.spaces = new SpaceRegistry({ storePath: join(this.rootDir, "spaces.json") });
    this.vault = new CredentialVault({
      dataDir: join(this.rootDir, "vault"),
      masterKeyPath: join(this.rootDir, "keys", "master.key")
    });
    this.capabilities = createDefaultCapabilityTable();
    this.approvals = new ActionApprovalBroker({
      storePath: join(this.rootDir, "approvals.json"),
      ...(options.approvalPollIntervalMs !== undefined ? { pollIntervalMs: options.approvalPollIntervalMs } : {})
    });
    this.idempotency = new IdempotencyLedger({ storePath: join(this.rootDir, "idempotency.json") });
    this.taintTracker = new TaintTracker({ storePath: join(this.rootDir, "taint.json") });
  }

  /** Lazily opens the Git-backed Markdown + trigram KnowledgeLibrary on first access. */
  get knowledge(): KnowledgeLibrary {
    if (!this._knowledge) {
      this._knowledge = new KnowledgeLibrary({ rootDir: join(this.rootDir, "knowledge") });
    }
    return this._knowledge;
  }

  /** Lazily creates the KnowledgeDistiller bound to `this.knowledge`. */
  get distiller(): KnowledgeDistiller {
    if (!this._distiller) {
      this._distiller = new KnowledgeDistiller(this.knowledge);
    }
    return this._distiller;
  }

  /** Resolves the configured Owner's direct channel for `source` (never falls back to non-owner users). */
  resolveOwnerChannel(settings: Settings, sources: SourceRegistry, source: string): ChannelRef | undefined {
    const roles = settings.policy.sources[source]?.roles ?? {};
    const ownerEntry = Object.entries(roles).find(([, role]) => role === "owner");
    if (!ownerEntry) return undefined;
    const ownerId = ownerEntry[0];
    const viaKind = sources.chatKind(source)?.user?.(ownerId);
    if (viaKind) return viaKind;
    if (source === FEISHU && ownerId.startsWith("ou_")) {
      return feishuUserChannel(ownerId);
    }
    return undefined;
  }

  /** Computes the broker capability & space context for a ticket and its originating trigger. */
  buildTaskContext(
    ticket: Ticket,
    trigger: Trigger | undefined,
    settings: Settings
  ): { task: BrokerTaskContext; space: SpaceConfig; allCompanySpaceIds: string[] } {
    const actor = trigger?.actor ?? ticket.mandate.actor;
    const source = trigger?.source ?? actor.source;
    const role = roleOf(settings, actor);
    let actorRole: BrokerActorRole;
    if (role === "owner") {
      actorRole = "owner";
    } else if (actor.source === LOCAL && !settings.policy.sources[LOCAL]?.roles && listedSender(settings, actor)) {
      actorRole = "owner";
    } else if (role === "maintainer") {
      actorRole = "maintainer";
    } else {
      actorRole = listedSender(settings, actor) ? "member" : "guest";
    }

    const chatId = typeof trigger?.meta.chatId === "string"
      ? trigger.meta.chatId
      : ticket.channels[0]?.address.chatId;
    const isDirect = trigger?.meta.direct === true
      || ticket.channels[0]?.address.direct === "true"
      || ticket.channels[0]?.address.mode === "user"
      || source === LOCAL;
    const { space } = this.spaces.resolveSpaceForChat(source, chatId, isDirect);

    const task: BrokerTaskContext = {
      taskId: ticket.id,
      spaceId: space.id,
      actorId: actor.id,
      actorRole,
      originKind: source === LOCAL ? "cli" : isDirect ? "direct" : "group",
      authorizedWork: ticket.mandate.capability?.write !== "read-only",
      ownerReleased: actorRole === "owner" && (isDirect || source === LOCAL),
      delegated: source === "peer"
    };

    return {
      task,
      space,
      allCompanySpaceIds: this.spaces.companySpaceIds()
    };
  }

  /** Parses and settles an incoming Feishu `card.action.trigger` event against `this.approvals`. */
  handleFeishuCardEvent(rawPayload: unknown, settings: Settings): CardActionResult {
    const event = parseFeishuCardTriggerEvent(rawPayload);
    if (!event) {
      return { handled: false, authorized: true, toast: "" };
    }
    return handleFeishuCardAction(
      this.approvals,
      event,
      (operatorId) => roleOf(settings, { source: FEISHU, id: operatorId }) === "owner"
    );
  }

  dispose(): void {
    this.approvals.dispose();
    this._knowledge?.close();
    this._knowledge = undefined;
    this._distiller = undefined;
  }
}
