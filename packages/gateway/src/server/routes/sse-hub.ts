import type { GatewayHost } from "./types.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import type { RuntimeEvent } from "@swarm/runtime";
import { buildWorkRecordFromRuntimeEvent } from "@swarm/runtime";
import { optionalHeader, writeSse } from "../gateway-http.js";
import { EVENT_BUFFER_LIMIT, GATEWAY_STREAM_SCHEMA_VERSION, type GatewayEventBufferEntry, type GatewayReplayMissedEventsHint, type SseClient } from "./types.js";
import { writeGatewayEvent } from "./http-helpers.js";

  export function recordAndBroadcastImpl(host: GatewayHost, event: RuntimeEvent): void {
    const id = host.nextEventId++;
    const at = new Date().toISOString();
    const work = buildWorkRecordFromRuntimeEvent(event, at);
    host.eventBuffer.push({ id, at, event, work });
    if (host.eventBuffer.length > EVENT_BUFFER_LIMIT) {
      host.eventBuffer.shift();
    }
    for (const client of host.clients.values()) {
      if (!host.eventMatchesSession(event, client.sessionId)) {
        continue;
      }
      client.replayWindow = host.eventBuffer.length;
      writeGatewayEvent(client, id, { at, event, work }, host.eventBuffer.length);
    }
  }

  export function openEventStreamImpl(host: GatewayHost, request: IncomingMessage, response: ServerResponse, sessionId?: string, protocol: "runtime" | "work" = "runtime"): void {
    const requestedLastEventId = host.parseLastEventId(optionalHeader(request.headers["last-event-id"]));
    const replayState = host.computeReplayState(requestedLastEventId);
    const client: SseClient = {
      id: `sse_${randomUUID()}`,
      sessionId,
      protocol,
      lastEventId: replayState.lastEventId,
      replayWindow: replayState.replayWindow,
      missedEventsHint: replayState.missedEventsHint,
      response
    };
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no"
    });
    writeSse(response, 0, "ready", {
      schema_version: GATEWAY_STREAM_SCHEMA_VERSION,
      session_id: sessionId,
      protocol,
      message: "Swarm Gateway event stream connected.",
      last_event_id: replayState.lastEventId,
      replay_window: replayState.replayWindow,
      missed_events_hint: replayState.missedEventsHint
    });
    for (const item of replayState.replayedEvents) {
      if (!host.eventMatchesSession(item.event, sessionId)) {
        continue;
      }
      writeGatewayEvent(client, item.id, item, replayState.replayWindow, replayState.missedEventsHint);
    }
    host.clients.set(client.id, client);
    response.on("close", () => {
      host.clients.delete(client.id);
    });
  }

  export function parseLastEventIdImpl(host: GatewayHost, value: string | undefined): number | undefined {
    if (!value) {
      return undefined;
    }
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : undefined;
  }

  export function computeReplayStateImpl(host: GatewayHost, requestedLastEventId?: number): {
    lastEventId?: number;
    replayWindow: number;
    missedEventsHint?: GatewayReplayMissedEventsHint;
    replayedEvents: GatewayEventBufferEntry[];
  } {
    const replayWindow = host.eventBuffer.length ? host.eventBuffer[host.eventBuffer.length - 1]!.id - host.eventBuffer[0]!.id + 1 : 0;
    if (requestedLastEventId === undefined || !host.eventBuffer.length) {
      return {
        lastEventId: host.eventBuffer.at(-1)?.id,
        replayWindow,
        replayedEvents: host.eventBuffer
      };
    }
    const oldestId = host.eventBuffer[0]!.id;
    const newestId = host.eventBuffer.at(-1)!.id;
    const missed = requestedLastEventId < oldestId - 1;
    const replayedEvents = host.eventBuffer.filter((item) => item.id > requestedLastEventId);
    return {
      lastEventId: newestId,
      replayWindow,
      missedEventsHint: missed
        ? {
            requested_last_event_id: requestedLastEventId,
            oldest_replayable_event_id: oldestId,
            replay_window: replayWindow,
            missed: true
          }
        : undefined,
      replayedEvents
    };
  }
