import { resolve } from "node:path";
import { loadSwarmConfig, loadSwarmSettings, saveSwarmConfig, saveSwarmSettings } from "./settings/io.js";
import type { PermissionMode, ProviderDefinition, ProviderModelInfo, SwarmSettings } from "./settings/types.js";
import { expandSettings, normalizeSwarmSettings } from "./settings/normalize.js";
import { assertSupportedModelSelection } from "./settings/model-selection.js";
import { deriveModelListURL, normalizeClaudeMessagesURL, normalizeModelRef, normalizeProviderId, resolveExistingDirectory, resolvePathLike } from "./settings/helpers.js";

export { MODEL_MAX_OUTPUT_TOKENS_DEFAULT, MODEL_MAX_OUTPUT_TOKENS_UPPER_LIMIT, type ExtensionSettings, type McpServerSettings, type SwarmSettings, type ModelPrice, type BudgetCap, type UsageSettings, type PermissionMode, type ProviderProtocol, type ModelListProtocol, type ProviderModelInfo, type ProviderDefinition, type SwarmConfig, type ProviderReadiness, type SwarmPaths } from "./settings/types.js";
export { defaultProviderRegistry } from "./settings/providers-catalog.js";
export { resolveModelRef, getProviderModels, providerKnowsModel, formatUnknownModelReason, formatModelReadinessProblems, getProviderApiKey, getModelReadiness, getSelectedModelReadiness } from "./settings/model-selection.js";
export { codingLoopThinking, shellAutoBackgroundMs } from "./settings/helpers.js";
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
