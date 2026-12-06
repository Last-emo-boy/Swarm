import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { defaultSwarmSettings, loadSwarmConfig, loadSwarmSettings, readJsonIfExists, saveSwarmConfig, saveSwarmSettings } from "./settings/io.js";
import type { McpServerSettings, ModelListProtocol, PermissionMode, ProviderDefinition, ProviderModelInfo, ProviderProtocol, SwarmPaths, SwarmSettings } from "./settings/types.js";
import { deepMerge, expandSettings, normalizeSwarmSettings } from "./settings/normalize.js";
import { assertSupportedModelSelection } from "./settings/model-selection.js";

export { MODEL_MAX_OUTPUT_TOKENS_DEFAULT, MODEL_MAX_OUTPUT_TOKENS_UPPER_LIMIT, type ExtensionSettings, type McpServerSettings, type SwarmSettings, type ModelPrice, type BudgetCap, type UsageSettings, type PermissionMode, type ProviderProtocol, type ModelListProtocol, type ProviderModelInfo, type ProviderDefinition, type SwarmConfig, type ProviderReadiness, type SwarmPaths } from "./settings/types.js";
export { defaultProviderRegistry } from "./settings/providers-catalog.js";
export { resolveModelRef, getProviderModels, providerKnowsModel, formatUnknownModelReason, formatModelReadinessProblems, getProviderApiKey, getModelReadiness, getSelectedModelReadiness, codingLoopThinking, shellAutoBackgroundMs } from "./settings/model-selection.js";
export { getSwarmPaths, defaultSwarmSettings, ensureSwarmHome, defaultSwarmConfig, loadSwarmConfig, saveSwarmConfig, saveSwarmSettings, loadSwarmSettings } from "./settings/io.js";

export function setPrimaryApiKey(apiKey: string): void {
  const config = loadSwarmConfig();
  const provider = config.primaryProvider;
  if (!provider) {
    throw new Error("No primary provider selected. Pass a provider id explicitly.");
  }
  saveSwarmConfig({
    ...config,
    primaryApiKey: apiKey,
    providerApiKeys: {
      ...config.providerApiKeys,
      [provider]: apiKey
    },
    modelProviderApiKeys: {
      ...config.modelProviderApiKeys,
      openai: provider === "openai" ? apiKey : config.modelProviderApiKeys.openai
    }
  });
}

export function setProviderApiKey(provider: string, apiKey: string): void {
  const config = loadSwarmConfig();
  saveSwarmConfig({
    ...config,
    primaryProvider: provider,
    primaryApiKey: apiKey,
    providerApiKeys: {
      ...config.providerApiKeys,
      [provider]: apiKey
    },
    modelProviderApiKeys: {
      ...config.modelProviderApiKeys,
      openai: provider === "openai" ? apiKey : config.modelProviderApiKeys.openai
    }
  });
}

export function addCustomProvider(input: {
  id: string;
  name: string;
  baseURL: string;
  model?: string;
  apiKey?: string;
  apiKeyRequired?: boolean;
  protocol?: "openai-chat-completions" | "anthropic-messages";
  auth?: "bearer" | "x-api-key" | "none";
  modelListURL?: string;
}): void {
  const providerId = normalizeProviderId(input.id);
  if (!providerId) {
    throw new Error("Provider id is required");
  }

  const settings = loadSwarmSettings();
  const protocol = input.protocol ?? "openai-chat-completions";
  const baseURL =
    protocol === "anthropic-messages"
      ? normalizeClaudeMessagesURL(input.baseURL)
      : input.baseURL.trim().replace(/\/$/, "");
  const model = input.model?.trim();
  const provider: ProviderDefinition = {
    id: providerId,
    name: input.name.trim() || providerId,
    protocol,
    baseURL,
    modelListProtocol: protocol === "anthropic-messages" ? "anthropic" : "openai",
    modelListURL: input.modelListURL?.trim() || deriveModelListURL(protocol, baseURL),
    apiKeyEnv: `${providerId.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_KEY`,
    apiKeyRequired: input.apiKeyRequired ?? Boolean(input.apiKey?.trim()),
    auth: input.auth ?? (protocol === "anthropic-messages" ? "x-api-key" : input.apiKey?.trim() ? "bearer" : "none"),
    custom: true,
    models: model ? { [model]: { name: model, default: true } } : {},
    discoveredModels: {}
  };

  saveSwarmSettings({
    ...settings,
    providers: {
      ...settings.providers,
      [providerId]: provider
    }
  });

  if (input.apiKey?.trim()) {
    setProviderApiKey(providerId, input.apiKey.trim());
  }
}

export function updateProviderModels(input: {
  providerId: string;
  models: string[];
  discovered?: boolean;
  error?: string;
}): void {
  const settings = loadSwarmSettings();
  const provider = settings.providers[input.providerId];
  if (!provider) {
    throw new Error(`Unknown provider: ${input.providerId}`);
  }

  const modelMap = Object.fromEntries(
    input.models.map((model) => [
      model,
      {
        name: model,
        discovered: input.discovered ?? true
      } satisfies ProviderModelInfo
    ])
  );

  saveSwarmSettings({
    ...settings,
    providers: {
      ...settings.providers,
      [input.providerId]: {
        ...provider,
        models: {
          ...provider.models,
          ...modelMap
        },
        discoveredModels: {
          ...(provider.discoveredModels ?? {}),
          ...modelMap
        },
        lastModelDiscoveryAt: new Date().toISOString(),
        lastModelDiscoveryError: input.error
      }
    }
  });
}

export function setModelSelection(input: {
  defaultProvider?: string;
  planner?: string;
  worker?: string;
  aggregator?: string;
}): void {
  const settings = loadSwarmSettings();
  const inferredProvider = input.planner?.includes("/") ? input.planner.split("/")[0] : undefined;
  const defaultProvider = input.defaultProvider ?? inferredProvider ?? settings.models.defaultProvider;
  const nextSettings = normalizeSwarmSettings(expandSettings({
    ...settings,
    models: {
      ...settings.models,
      defaultProvider,
      planner: input.planner ? normalizeModelRef(input.planner, defaultProvider) : settings.models.planner,
      worker: input.worker ? normalizeModelRef(input.worker, defaultProvider) : settings.models.worker,
      aggregator: input.aggregator ? normalizeModelRef(input.aggregator, defaultProvider) : settings.models.aggregator
    }
  }));
  assertSupportedModelSelection(nextSettings);
  saveSwarmSettings(nextSettings);
}

export function setPermissionMode(mode: PermissionMode): void {
  const settings = loadSwarmSettings();
  saveSwarmSettings({
    ...settings,
    permissions: {
      ...settings.permissions,
      defaultMode: mode
    }
  });
}

export function addPermissionAdditionalDirectory(path: string): string {
  const settings = loadSwarmSettings();
  const directory = resolveExistingDirectory(path, "Additional read directory");
  const directories = new Set(settings.permissions.additionalDirectories.map((item) => resolvePathLike(item)));
  directories.add(directory);
  saveSwarmSettings({
    ...settings,
    permissions: {
      ...settings.permissions,
      additionalDirectories: [...directories].sort()
    }
  });
  return directory;
}

export function removePermissionAdditionalDirectory(path: string): boolean {
  const settings = loadSwarmSettings();
  const trimmed = path.trim();
  if (!trimmed) {
    throw new Error("Additional read directory path is required.");
  }
  const target = resolvePathLike(trimmed);
  let removed = false;
  const additionalDirectories = settings.permissions.additionalDirectories.filter((item) => {
    const keep = resolvePathLike(item) !== target;
    if (!keep) {
      removed = true;
    }
    return keep;
  });
  saveSwarmSettings({
    ...settings,
    permissions: {
      ...settings.permissions,
      additionalDirectories
    }
  });
  return removed;
}

export function setPluginEnabled(pluginId: string, enabled: boolean): void {
  const settings = loadSwarmSettings();
  const normalized = pluginId.trim().toLowerCase();
  if (!normalized) {
    throw new Error("Plugin id is required.");
  }
  const disabled = new Set(settings.extensions.plugins.disabled);
  if (enabled) {
    disabled.delete(normalized);
  } else {
    disabled.add(normalized);
  }
  saveSwarmSettings({
    ...settings,
    extensions: {
      ...settings.extensions,
      plugins: {
        ...settings.extensions.plugins,
        disabled: [...disabled].sort()
      }
    }
  });
}

export function installPluginRoot(path: string): void {
  const settings = loadSwarmSettings();
  const trimmed = path.trim();
  if (!trimmed) {
    throw new Error("Plugin root path is required.");
  }
  const root = resolve(trimmed);
  const roots = new Set(settings.extensions.plugins.roots.map((item) => resolve(item)));
  roots.add(root);
  saveSwarmSettings({
    ...settings,
    extensions: {
      ...settings.extensions,
      plugins: {
        ...settings.extensions.plugins,
        roots: [...roots].sort()
      }
    }
  });
}

export function removePluginRoot(path: string): void {
  const settings = loadSwarmSettings();
  const trimmed = path.trim();
  if (!trimmed) {
    throw new Error("Plugin root path is required.");
  }
  const root = resolve(trimmed);
  const roots = settings.extensions.plugins.roots
    .map((item) => resolve(item))
    .filter((item) => item !== root);
  saveSwarmSettings({
    ...settings,
    extensions: {
      ...settings.extensions,
      plugins: {
        ...settings.extensions.plugins,
        roots
      }
    }
  });
}

export function setCapabilityEnabled(capabilityId: string, enabled: boolean): void {
  updateCapabilityListSetting(capabilityId, "disabled", !enabled);
}

export function setCapabilityModelVisible(capabilityId: string, visible: boolean): void {
  updateCapabilityListSetting(capabilityId, "hiddenFromModel", !visible);
}

function loadUserSwarmSettings(paths: SwarmPaths): SwarmSettings {
  const defaults = defaultSwarmSettings(paths);
  const userSettings = readJsonIfExists(paths.settingsPath);
  return normalizeSwarmSettings(expandSettings(deepMerge(defaults, userSettings) as SwarmSettings));
}

function updateCapabilityListSetting(
  capabilityId: string,
  key: keyof SwarmSettings["extensions"]["capabilities"],
  listed: boolean
): void {
  const settings = loadSwarmSettings();
  const normalized = capabilityId.trim();
  if (!normalized) {
    throw new Error("Capability id is required.");
  }
  const values = new Set(settings.extensions.capabilities[key]);
  if (listed) {
    values.add(normalized);
  } else {
    values.delete(normalized);
  }
  saveSwarmSettings({
    ...settings,
    extensions: {
      ...settings.extensions,
      capabilities: {
        ...settings.extensions.capabilities,
        [key]: [...values].sort()
      }
    }
  });
}

export const STALE_ATOMIC_TEMP_FILE_AGE_MS = 5 * 60_000;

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

function normalizeProviderId(id: string): string {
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

function resolvePathLike(path: string): string {
  return resolve(expandPath(path));
}

function resolveExistingDirectory(path: string, label: string): string {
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

function normalizeClaudeMessagesURL(baseURL: string): string {
  const normalized = baseURL.trim().replace(/\/$/, "");
  return normalized.endsWith("/messages") ? normalized : `${normalized}/messages`;
}

export function positiveIntegerOrUndefined(value: unknown): number | undefined {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined;
}
