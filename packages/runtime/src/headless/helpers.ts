import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { RuntimeEvent } from "../events.js";
import type { ExecutionResult } from "../orchestrator.js";
import { redactSensitive } from "@swarm/protocol";
import { loadSwarmVersion } from "@swarm/config";
import type { CapturedRuntimeEvent, HeadlessArtifactIndex, HeadlessArtifactKind } from "./types.js";

export const SWARM_VERSION = loadSwarmVersion();

export function artifactEntry(kind: HeadlessArtifactKind, path: string | undefined): HeadlessArtifactIndex["artifacts"][number] | undefined {
  if (!path) {
    return undefined;
  }
  return {
    kind,
    path: normalizeArtifactPath(path)
  };
}

export function uniqueArtifactEntries(
  entries: Array<HeadlessArtifactIndex["artifacts"][number] | undefined>
): HeadlessArtifactIndex["artifacts"] {
  const seen = new Set<string>();
  const output: HeadlessArtifactIndex["artifacts"] = [];
  for (const entry of entries) {
    if (!entry?.path) {
      continue;
    }
    const key = `${entry.kind}\u0000${entry.path}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    output.push(entry);
  }
  return output;
}

export function normalizeArtifactPath(path: string): string {
  return redactSensitive(path).replace(/\\/g, "/");
}

export function resolveHeadlessSessionId(input: {
  capturedEvents: CapturedRuntimeEvent[];
  result?: ExecutionResult;
}): string | undefined {
  return input.result?.session_id ?? extractSessionId(input.capturedEvents);
}

export function buildHeadlessResumeHint(sessionId: string | undefined): string | undefined {
  return sessionId
    ? `Resume in the TUI with: swarm, then run /resume ${sessionId}`
    : undefined;
}

export function writeJsonArtifact(path: string, value: unknown): string {
  const absolute = resolve(path);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, `${JSON.stringify(stripUndefined(value), null, 2)}\n`, "utf8");
  return absolute;
}

export function buildToolCallId(event: Extract<RuntimeEvent, { type: "tool_result" }>): string {
  return sanitizePart([
    event.task_id,
    event.attempt ?? 0,
    event.action
  ].join(":"));
}

export function extractSessionId(capturedEvents: CapturedRuntimeEvent[]): string | undefined {
  for (const captured of capturedEvents) {
    const event = captured.event;
    if (event.type === "session") {
      return event.session_id;
    }
    if (event.type === "final") {
      return event.session_id;
    }
    if (event.type === "tool_result" && event.session_id) {
      return event.session_id;
    }
    if (event.type === "agent_spawn_decision") {
      return event.parent_session_id;
    }
    if (event.type === "provider_usage" && event.usage.sessionId) {
      return event.usage.sessionId;
    }
  }
  return undefined;
}

export function findFirstModelName(capturedEvents: CapturedRuntimeEvent[]): string | undefined {
  for (const captured of capturedEvents) {
    if (captured.event.type === "provider_usage") {
      return captured.event.usage.model;
    }
  }
  return undefined;
}

export function truncateText(value: string | undefined, maxBytes: number): string {
  const text = value ?? "";
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes <= maxBytes) {
    return text;
  }
  const head = Math.floor(maxBytes * 0.7);
  const tail = Math.max(0, maxBytes - head);
  const buffer = Buffer.from(text, "utf8");
  return [
    buffer.subarray(0, head).toString("utf8").trimEnd(),
    "",
    `[... ${bytes - maxBytes} bytes omitted ...]`,
    "",
    buffer.subarray(Math.max(head, buffer.length - tail)).toString("utf8").trimStart()
  ].join("\n");
}

export function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

export function sanitizePart(value: string): string {
  return value.replace(/[^a-zA-Z0-9_.-]+/g, "_");
}

export function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as T;
  }
  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (item === undefined) {
        continue;
      }
      output[key] = stripUndefined(item);
    }
    return output as T;
  }
  return value;
}
