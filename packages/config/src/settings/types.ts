import { codingLoopThinking, shellAutoBackgroundMs } from "./model-selection.js";

export const MODEL_MAX_OUTPUT_TOKENS_DEFAULT = 32_000;

export const MODEL_MAX_OUTPUT_TOKENS_UPPER_LIMIT = 128_000;

export type ExtensionSettings = {
  capabilities: {
    disabled: string[];
    hiddenFromModel: string[];
  };
  skills: {
    enabled: boolean;
    loadProjectSkills: "never" | "trustedWorkspaces" | "always";
    roots: string[];
    maxSkills: number;
  };
  commands: {
    enabled: boolean;
    loadProjectCommands: "never" | "trustedWorkspaces" | "always";
    roots: string[];
    maxCommands: number;
  };
  mcp: {
    enabled: boolean;
    exposeGatewayServer: boolean;
    servers: Record<string, McpServerSettings>;
    runtimeConfig?: {
      strict?: boolean;
      paths?: string[];
    };
  };
  plugins: {
    enabled: boolean;
    loadProjectPlugins: "never" | "trustedWorkspaces" | "always";
    roots: string[];
    disabled: string[];
    maxPlugins: number;
  };
};

export type McpServerSettings = {
  disabled?: boolean;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  trust: "user" | "project" | "workspace";
  exposeTools?: boolean;
  /** Load this server's tools into every turn instead of deferring them behind tool search. */
  alwaysLoad?: boolean;
  exposeResources?: boolean;
  exposePrompts?: boolean;
  toolRiskOverrides?: Record<string, "r0" | "r1" | "r2" | "r3" | "r4">;
  timeoutMs?: number;
};

export type SwarmSettings = {
  version: 1;
  models: {
    defaultProvider: string;
    planner: string;
    worker: string;
    aggregator: string;
    // Legacy fields are still read during migration.
    provider?: string;
    apiKeyEnv: string;
    openaiBaseUrl?: string;
    maxOutputTokens: number | null;
  };
  providers: Record<string, ProviderDefinition>;
  enabledProviders: string[];
  disabledProviders: string[];
  runtime: {
    maxAgents: number;
    maxParallelTasks: number;
    taskTimeoutMs: number;
    databasePath: string;
    projectArtifactDir: string;
    /**
     * When set, a foreground shell command still running after this many milliseconds keeps running as a background
     * process instead of blocking the turn until its timeout; unset keeps the foreground behaviour.
     */
    shellAutoBackgroundMs?: number;
    /**
     * When true, the coding loop lets the model reason before each reply where its provider can turn reasoning off
     * (DeepSeek's thinking). Unset, it asks for no reasoning: on deepseek-flash, thinking in the loop's JSON mode left a
     * third of replies empty, as its own tool-call markup or cut off, and the same ticket cost more than twice as much.
     */
    codingLoopThinking?: boolean;
  };
  tools: {
    webSearch: boolean;
    directWrite: boolean;
  };
  permissions: {
    defaultMode: PermissionMode | "planThenExecute" | "auto";
    allow: string[];
    ask: string[];
    deny: string[];
    additionalDirectories: string[];
  };
  ui: {
    theme: "default";
  };
  telemetry: {
    enabled: boolean;
  };
  extensions: ExtensionSettings;
  /** Prices and budgets for model calls and harness turns (src/usage/). */
  usage: UsageSettings;
};

/**
 * A model's price per million tokens. Input tokens read from the provider's prompt cache cost `cachedInput`, tokens written
 * to it `cacheWrite`, and the rest `input`; both default to `input`.
 */
export type ModelPrice = {
  input: number;
  output: number;
  cachedInput?: number;
  cacheWrite?: number;
  currency: string;
  /** Rates for a call whose prompt, cached tokens included, is longer than `above` tokens. */
  long?: { above: number; input: number; output: number; cachedInput?: number; cacheWrite?: number };
  /** Hours (UTC, Monday to Friday, `[start, end)`) that cost `factor` times the rates above, such as DeepSeek's peak hours. */
  peak?: { hoursUtc: [number, number][]; factor: number };
};

/**
 * A provider's or harness's caps: `daily` and `monthly` in money (`currency`, USD by default) for priced calls, or
 * `dailyTokens` and `monthlyTokens` in tokens. A day starts at local midnight, a month on the 1st.
 */
export type BudgetCap = {
  daily?: number;
  monthly?: number;
  currency?: string;
  dailyTokens?: number;
  monthlyTokens?: number;
};

export type UsageSettings = {
  /** Prices by `<provider>/<model>` (or `<provider>/*`); they replace or add to the defaults in src/usage/prices.ts. */
  prices: Record<string, ModelPrice>;
  budgets: {
    providers: Record<string, BudgetCap>;
    harnesses: Record<string, BudgetCap>;
  };
};

export type PermissionMode = "ask" | "auto-edit" | "full-auto" | "yolo";

export type ProviderProtocol =
  | "openai-responses"
  | "openai-chat-completions"
  | "anthropic-messages"
  | "google-gemini";

export type ModelListProtocol = "openai" | "anthropic" | "none";

export type ProviderModelInfo = {
  name: string;
  default?: boolean;
  small?: boolean;
  discovered?: boolean;
};

export type ProviderDefinition = {
  id: string;
  name: string;
  protocol: ProviderProtocol;
  baseURL: string;
  modelListProtocol?: ModelListProtocol;
  modelListURL?: string;
  apiKeyEnv: string;
  apiKeyRequired: boolean;
  auth: "bearer" | "x-api-key" | "query-key" | "none";
  headers?: Record<string, string>;
  custom?: boolean;
  models: Record<string, ProviderModelInfo>;
  discoveredModels?: Record<string, ProviderModelInfo>;
  lastModelDiscoveryError?: string;
  lastModelDiscoveryAt?: string;
};

export type SwarmConfig = {
  version: 1;
  created_at: string;
  primaryProvider: string;
  primaryApiKey: string;
  providerApiKeys: Record<string, string>;
  modelProviderApiKeys: {
    openai: string;
  };
  note: string;
};

export type ProviderReadiness = {
  role?: "planner" | "worker" | "aggregator";
  providerId: string;
  modelRef: string;
  configured: boolean;
  reason?: string;
  knownModels?: string[];
};

export type SwarmPaths = {
  home: string;
  settingsPath: string;
  configPath: string;
  stateDir: string;
  sessionsDir: string;
  artifactsDir: string;
  logsDir: string;
  cacheDir: string;
  agentsDir: string;
  commandsDir: string;
  skillsDir: string;
  pluginsDir: string;
  projectsDir: string;
};
