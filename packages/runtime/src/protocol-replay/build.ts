import { type ProtocolReplayHandoff, type ProtocolReplayInput, type ProtocolReplayNegotiation, type ProtocolReplaySnapshot, type ProtocolReplaySquad, type ProtocolReplaySymphonyClaim, type ProtocolReplayWorker, SWARM_PROTOCOL_REPLAY_VERSION } from "./types.js";
import { finalizeSquad, normalizeReplayActors, normalizeReplayBlackboard, normalizeReplayDeliveries, normalizeReplayEnvelopes, summarizeDeliveries } from "./helpers.js";
import { applyActorOwnership, applyEnvelopeToHandoffs, applyEnvelopeToNegotiations, applyEnvelopeToSquads, applyEnvelopeToSymphony, applyEnvelopeToWorkers } from "./apply-envelopes.js";
import { applyBlackboardToSquads, applyBlackboardToSymphony, summarizeBlackboard } from "./apply-blackboard.js";

export function buildProtocolReplay(input: ProtocolReplayInput): ProtocolReplaySnapshot {
  const envelopes = normalizeReplayEnvelopes(input.envelopes ?? [], input.sessionId);
  const deliveries = normalizeReplayDeliveries(input.deliveries ?? [], input.sessionId);
  const actors = normalizeReplayActors(input.actors ?? [], input.sessionId);
  const blackboard = normalizeReplayBlackboard(input.blackboard ?? [], input.sessionId);

  const workers = new Map<string, ProtocolReplayWorker>();
  const handoffs = new Map<string, ProtocolReplayHandoff>();
  const symphony = new Map<string, ProtocolReplaySymphonyClaim>();
  const negotiations = new Map<string, ProtocolReplayNegotiation>();
  const squads = new Map<string, ProtocolReplaySquad>();

  for (const envelope of envelopes) {
    applyEnvelopeToWorkers(workers, envelope);
    applyEnvelopeToHandoffs(handoffs, envelope);
    applyEnvelopeToSymphony(symphony, envelope);
    applyEnvelopeToNegotiations(negotiations, envelope);
    applyEnvelopeToSquads(squads, envelope);
  }
  for (const actor of actors) {
    applyActorOwnership(workers, actor);
  }
  for (const entry of blackboard) {
    applyBlackboardToSymphony(symphony, entry);
    applyBlackboardToSquads(squads, entry);
  }

  return {
    schema_version: SWARM_PROTOCOL_REPLAY_VERSION,
    generated_at: input.generatedAt ?? new Date().toISOString(),
    session_id: input.sessionId,
    workers: [...workers.values()].sort((left, right) => left.worker_id.localeCompare(right.worker_id)),
    handoffs: [...handoffs.values()].sort((left, right) => left.handoff_id.localeCompare(right.handoff_id)),
    symphony: [...symphony.values()].sort((left, right) => left.claim_key.localeCompare(right.claim_key)),
    negotiations: [...negotiations.values()].sort((left, right) => left.negotiation_id.localeCompare(right.negotiation_id)),
    squads: [...squads.values()].map(finalizeSquad).sort((left, right) => left.squad_id.localeCompare(right.squad_id)),
    actors: actors.map((actor) => ({
      actor_id: actor.actor_id,
      kind: actor.kind,
      status: actor.status,
      heartbeat_state: actor.heartbeat_state,
      current_task_id: actor.current_task_id,
      current_worker_id: actor.current_worker_id,
      current_session_id: actor.current_session_id
    })).sort((left, right) => left.actor_id.localeCompare(right.actor_id)),
    blackboard: summarizeBlackboard(blackboard),
    deliveries: summarizeDeliveries(deliveries),
    envelope_count: envelopes.length
  };
}
