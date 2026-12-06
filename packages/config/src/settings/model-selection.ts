import { join } from "node:path";
import { loadSwarmConfig, loadSwarmSettings } from "./io.js";
import type { ProviderDefinition, ProviderReadiness, SwarmSettings } from "./types.js";
import { positiveIntegerOrUndefined } from "../settings.js";

export function resolveModelRef(
  modelRef: string,
  settings = loadSwarmSettings()
): { providerId: string; model: string; provider?: ProviderDefinition } {
  const trimmed = modelRef.trim();
  if (!trimmed) {
    return { providerId: "", model: "", provider: undefined };
  }
  const [providerId, ...modelParts] = trimmed.includes("/")
    ? trimmed.split("/")
    : [settings.models.defaultProvider.trim(), trimmed];
  const model = modelParts.join("/");
  return {
    providerId,
    model,
    provider: settings.providers[providerId]
  };
}

export function getProviderModels(provider: ProviderDefinition): string[] {
  return [...new Set([...Object.keys(provider.models), ...Object.keys(provider.discoveredModels ?? {})])].sort();
}

export function providerKnowsModel(provider: ProviderDefinition, model: string): boolean {
  const knownModels = getProviderModels(provider);
  return knownModels.length === 0 || knownModels.includes(model);
}

export function formatUnknownModelReason(provider: ProviderDefinition, model: string): string {
  const knownModels = getProviderModels(provider);
  const preview = knownModels.slice(0, 8).join(", ");
  const more = knownModels.length > 8 ? `, ... (${knownModels.length} total)` : "";
  const refreshHint = provider.modelListProtocol && provider.modelListProtocol !== "none"
    ? ` Run "swarm providers refresh ${provider.id}" if the provider has newer models.`
    : "";
  return `Unknown model "${model}" for provider "${provider.id}". Known models: ${preview}${more}.${refreshHint}`;
}

export function formatModelReadinessProblems(readiness: ProviderReadiness[]): string[] {
  return readiness
    .filter((item) => !item.configured)
    .map((item) => `${item.role ?? item.modelRef}: ${item.reason ?? "Not configured"}`);
}

export function getProviderApiKey(provider: ProviderDefinition, config = loadSwarmConfig()): string {
  return config.providerApiKeys[provider.id] || process.env[provider.apiKeyEnv] || "";
}

export function getModelReadiness(
  modelRef: string,
  settings = loadSwarmSettings(),
  config = loadSwarmConfig()
): ProviderReadiness {
  if (!modelRef.trim()) {
    return {
      providerId: "",
      modelRef: "",
      configured: false,
      reason: "No model selected"
    };
  }

  const resolved = resolveModelRef(modelRef, settings);
  if (!resolved.providerId) {
    return {
      providerId: "",
      modelRef,
      configured: false,
      reason: `No provider selected for model "${resolved.model}"`
    };
  }

  if (!resolved.provider) {
    return {
      providerId: resolved.providerId,
      modelRef,
      configured: false,
      reason: `Unknown provider "${resolved.providerId}"`
    };
  }

  const knownModels = getProviderModels(resolved.provider);
  if (!providerKnowsModel(resolved.provider, resolved.model)) {
    return {
      providerId: resolved.providerId,
      modelRef,
      configured: false,
      reason: formatUnknownModelReason(resolved.provider, resolved.model),
      knownModels
    };
  }

  if (!resolved.provider.apiKeyRequired) {
    return {
      providerId: resolved.providerId,
      modelRef,
      configured: true,
      knownModels
    };
  }

  const apiKey = getProviderApiKey(resolved.provider, config);
  return {
    providerId: resolved.providerId,
    modelRef,
    configured: Boolean(apiKey),
    reason: apiKey ? undefined : `Missing API key for provider "${resolved.providerId}"`,
    knownModels
  };
}

export function getSelectedModelReadiness(
  settings = loadSwarmSettings(),
  config = loadSwarmConfig()
): ProviderReadiness[] {
  const entries = [
    ["planner", settings.models.planner],
    ["worker", settings.models.worker],
    ["aggregator", settings.models.aggregator]
  ] as const;

  return entries.map(([role, modelRef]) => {
    if (!modelRef.trim()) {
      return {
        role,
        providerId: "",
        modelRef: role,
        configured: false,
        reason: `${role[0].toUpperCase()}${role.slice(1)} model not set`
      };
    }
    return {
      ...getModelReadiness(modelRef, settings, config),
      role
    };
  });
}

export function assertSupportedModelSelection(settings: SwarmSettings): void {
  const defaultProvider = settings.models.defaultProvider.trim();
  if (defaultProvider && !settings.providers[defaultProvider]) {
    throw new Error(`Unknown provider: ${defaultProvider}`);
  }
  const selections = [
    ["planner", settings.models.planner],
    ["worker", settings.models.worker],
    ["aggregator", settings.models.aggregator]
  ] as const;
  for (const [role, modelRef] of selections) {
    const trimmed = modelRef.trim();
    if (!trimmed) {
      continue;
    }
    const resolved = resolveModelRef(trimmed, settings);
    if (!resolved.providerId) {
      throw new Error(`${role} model "${trimmed}" has no provider and no default provider is selected.`);
    }
    if (!resolved.model) {
      throw new Error(`${role} model "${trimmed}" is missing a model name.`);
    }
    if (!resolved.provider) {
      throw new Error(`${role} model "${trimmed}" references unknown provider "${resolved.providerId}".`);
    }
    if (!providerKnowsModel(resolved.provider, resolved.model)) {
      throw new Error(`${role} model "${resolved.providerId}/${resolved.model}" is invalid. ${formatUnknownModelReason(resolved.provider, resolved.model)}`);
    }
  }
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
