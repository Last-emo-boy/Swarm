import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { McpServerSettings, ModelListProtocol, ProviderProtocol, SwarmPaths, SwarmSettings } from "./types.js";

export const STALE_ATOMIC_TEMP_FILE_AGE_MS = 5 * 60_000;

export function getSwarmPaths(): SwarmPaths {
  const home = resolve(process.env.SWARM_HOME ?? join(homedir(), ".swarm"));
  return {
    home,
    settingsPath: join(home, "settings.json"),
    configPath: join(home, "config.json"),
    stateDir: join(home, "state"),
    sessionsDir: join(home, "sessions"),
    artifactsDir: join(home, "artifacts"),
    logsDir: join(home, "logs"),
    cacheDir: join(home, "cache"),
    agentsDir: join(home, "agents"),
    commandsDir: join(home, "commands"),
    skillsDir: join(home, "skills"),
    pluginsDir: join(home, "plugins"),
    projectsDir: join(home, "projects")
  };
}

export function readTextIfExists(path: string): string | undefined {
  if (!existsSync(path)) {
    return undefined;
  }
  return readFileSync(path, "utf8");
}

export function isRetryableAtomicWriteError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return false;
  }
  const code = String((error as { code?: unknown }).code ?? "");
  return code === "EPERM" || code === "EACCES" || code === "EBUSY";
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeMcpToolRiskOverrides(value: unknown): McpServerSettings["toolRiskOverrides"] {
  if (!isObject(value)) {
    return undefined;
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, risk]) => risk === "r0" || risk === "r1" || risk === "r2" || risk === "r3" || risk === "r4")
  ) as McpServerSettings["toolRiskOverrides"];
}

export function positiveInteger(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

export function nullablePositiveInteger(value: unknown, upperLimit: number): number | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return null;
  }
  return Math.min(Math.floor(parsed), upperLimit);
}

export function normalizeModelRef(model: string, defaultProvider: string): string {
  const trimmed = model?.trim() ?? "";
  if (!trimmed || trimmed.includes("/") || !defaultProvider.trim()) {
    return trimmed;
  }
  return `${defaultProvider}/${trimmed}`;
}

export function normalizeProviderId(id: string): string {
  return id.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
}

export function expandPath(path: string): string {
  const expanded = expandEnv(path);
  if (expanded === "~") {
    return homedir();
  }
  if (expanded.startsWith("~/") || expanded.startsWith("~\\")) {
    return resolve(homedir(), expanded.slice(2));
  }
  return resolve(expanded);
}

export function resolvePathLike(path: string): string {
  return resolve(expandPath(path));
}

export function resolveExistingDirectory(path: string, label: string): string {
  const trimmed = path.trim();
  if (!trimmed) {
    throw new Error(`${label} path is required.`);
  }
  const resolved = resolvePathLike(trimmed);
  const info = statSync(resolved);
  if (!info.isDirectory()) {
    throw new Error(`${label} must be an existing directory: ${path}`);
  }
  return resolved;
}

export function expandEnv(value: string): string {
  return value.replace(/\$\{?([A-Z0-9_]+)\}?/gi, (_, name: string) => process.env[name] ?? "");
}

export function defaultModelListProtocol(protocol: ProviderProtocol): ModelListProtocol {
  if (protocol === "anthropic-messages") {
    return "anthropic";
  }
  if (protocol === "google-gemini") {
    return "none";
  }
  return "openai";
}

export function deriveModelListURL(protocol: ProviderProtocol, baseURL: string): string | undefined {
  const normalized = baseURL.trim().replace(/\/$/, "");
  if (protocol === "anthropic-messages") {
    return normalized.endsWith("/messages") ? normalized.slice(0, -"/messages".length) + "/models" : `${normalized}/models`;
  }
  if (protocol === "google-gemini") {
    return undefined;
  }
  return `${normalized}/models`;
}

export function normalizeClaudeMessagesURL(baseURL: string): string {
  const normalized = baseURL.trim().replace(/\/$/, "");
  return normalized.endsWith("/messages") ? normalized : `${normalized}/messages`;
}

export function positiveIntegerOrUndefined(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined;
}

/** Whether coding-loop turns may reason first: `SWARM_CODING_LOOP_THINKING` (1, true or on) when set, else the runtime setting. */
export function codingLoopThinking(settings: Pick<SwarmSettings, "runtime">): boolean {
  const env = process.env.SWARM_CODING_LOOP_THINKING?.trim().toLowerCase();
  return env ? env === "1" || env === "true" || env === "on" : settings.runtime.codingLoopThinking === true;
}

/** The shell auto-background threshold: `SWARM_SHELL_AUTO_BACKGROUND_MS` when set, else the runtime setting. */
export function shellAutoBackgroundMs(settings: Pick<SwarmSettings, "runtime">): number | undefined {
  return positiveIntegerOrUndefined(process.env.SWARM_SHELL_AUTO_BACKGROUND_MS) ?? settings.runtime.shellAutoBackgroundMs;
}
