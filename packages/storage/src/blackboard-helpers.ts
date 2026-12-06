import type {
  AgentAddress,
  BlackboardCollaborationKind,
  BlackboardCollaborationMetadata,
  BlackboardEntry,
  BlackboardEventRecord,
  BlackboardSubscriptionFilter,
  BlackboardSubscriptionRecord
} from "@swarm/protocol";

export type BlackboardCausality = {
  source_envelope_id?: string;
  correlation_id?: string;
  reply_to?: string;
  metadata?: Record<string, unknown>;
};

export type BlackboardRow = {
  entry_id: string;
  session_id: string;
  swarm_id: string;
  task_id?: string | null;
  key: string;
  type: BlackboardEntry["type"];
  value_json: string;
  created_by_json: string;
  visibility: BlackboardEntry["visibility"];
  version: number;
  tags_json?: string | null;
  metadata_json?: string | null;
  created_at: string;
  updated_at?: string | null;
};

export type BlackboardEventRow = {
  event_id: string;
  swarm_id: string;
  session_id: string;
  task_id?: string | null;
  key: string;
  kind: BlackboardCollaborationKind;
  actor_json: string;
  source_envelope_id?: string | null;
  correlation_id?: string | null;
  metadata_json: string;
  created_at: string;
};

export type BlackboardSubscriptionRow = {
  subscription_id: string;
  session_id: string;
  subscriber_json: string;
  filter_json: string;
  source_envelope_id?: string | null;
  correlation_id?: string | null;
  created_at: string;
  expires_at?: string | null;
};

export function fromRow(row: BlackboardRow): BlackboardEntry {
  return {
    entry_id: row.entry_id,
    session_id: row.session_id,
    swarm_id: row.swarm_id,
    task_id: row.task_id ?? undefined,
    key: row.key,
    type: row.type,
    value: parseJsonField(row.value_json, undefined),
    created_by: parseJsonField<AgentAddress>(row.created_by_json, {}),
    visibility: row.visibility,
    version: row.version,
    tags: parseJsonField<string[]>(row.tags_json, []),
    metadata: parseJsonField<BlackboardCollaborationMetadata | undefined>(row.metadata_json, undefined),
    created_at: row.created_at,
    updated_at: row.updated_at ?? undefined
  };
}

export function fromEventRow(row: BlackboardEventRow): BlackboardEventRecord {
  return {
    event_id: row.event_id,
    swarm_id: row.swarm_id,
    session_id: row.session_id,
    task_id: row.task_id ?? undefined,
    key: row.key,
    kind: row.kind,
    actor: parseJsonField<AgentAddress>(row.actor_json, {}),
    source_envelope_id: row.source_envelope_id ?? undefined,
    correlation_id: row.correlation_id ?? undefined,
    metadata: parseJsonField<Record<string, unknown>>(row.metadata_json, {}),
    created_at: row.created_at
  };
}

export function fromSubscriptionRow(row: BlackboardSubscriptionRow): BlackboardSubscriptionRecord {
  return {
    subscription_id: row.subscription_id,
    session_id: row.session_id,
    subscriber: parseJsonField<AgentAddress>(row.subscriber_json, {}),
    filter: parseJsonField<BlackboardSubscriptionFilter>(row.filter_json, {}),
    source_envelope_id: row.source_envelope_id ?? undefined,
    correlation_id: row.correlation_id ?? undefined,
    created_at: row.created_at,
    expires_at: row.expires_at ?? undefined
  };
}

export function normalizeMetadata(
  metadata: BlackboardCollaborationMetadata | undefined,
  fallbackKind: BlackboardCollaborationKind,
  actor: AgentAddress
): BlackboardCollaborationMetadata {
  const next: BlackboardCollaborationMetadata = {
    kind: fallbackKind,
    ...metadata
  };
  next.kind = next.kind ?? fallbackKind;
  next.source_agent_id = next.source_agent_id ?? actor.agent_id;
  if (next.source_envelope_id) {
    next.source_envelope_ids = uniqueStrings([...(next.source_envelope_ids ?? []), next.source_envelope_id]);
  }
  return next;
}

export function mergeMetadata(
  existing: BlackboardCollaborationMetadata | undefined,
  incoming: BlackboardCollaborationMetadata | undefined,
  fallbackKind: BlackboardCollaborationKind,
  actor: AgentAddress
): BlackboardCollaborationMetadata {
  const next = normalizeMetadata({
    ...(existing ?? {}),
    ...(incoming ?? {}),
    source_envelope_ids: uniqueStrings([
      ...(existing?.source_envelope_ids ?? []),
      ...(incoming?.source_envelope_ids ?? []),
      ...(existing?.source_envelope_id ? [existing.source_envelope_id] : []),
      ...(incoming?.source_envelope_id ? [incoming.source_envelope_id] : [])
    ])
  }, fallbackKind, actor);
  next.kind = incoming?.kind ?? fallbackKind;
  return next;
}

export function causalityOnly(metadata: BlackboardCollaborationMetadata | undefined): BlackboardCausality {
  return {
    source_envelope_id: metadata?.source_envelope_id,
    correlation_id: metadata?.correlation_id,
    reply_to: metadata?.reply_to
  };
}

export function isExpiredIso(expiresAt: string | undefined, now: string): boolean {
  if (!expiresAt) {
    return false;
  }
  const expiresMs = Date.parse(expiresAt);
  const nowMs = Date.parse(now);
  return Number.isFinite(expiresMs) && Number.isFinite(nowMs) && expiresMs <= nowMs;
}

export function parseJsonField<T>(value: string | null | undefined, fallback: T): T {
  if (!value) {
    return fallback;
  }
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function uniqueStrings(values: Array<string | undefined>): string[] {
  return [...new Set(values.map((item) => item?.trim()).filter((item): item is string => Boolean(item)))];
}
