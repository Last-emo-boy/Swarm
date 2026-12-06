import type { ProviderDefinition } from "@swarm/config";
import { firstDynamicBlockIndex, promptCacheScope } from "./prompt-cache.js";

export const WEB_SEARCH_MAX_OUTPUT_TOKENS = 4_000;

export const MAX_CACHE_DIAGNOSTIC_SOURCES = 10;

export const promptCachePolicies = new Map<string, PromptCachePolicy>();

export const promptCacheDiagnostics = new Map<string, PromptCacheDiagnosticState>();

export type PromptBlock = {
  text: string;
  cache?: boolean;
  section?: PromptCacheSection;
};

export type PromptInput = string | PromptBlock[];

export type PromptCacheSection =
  | "system"
  | "tools"
  | "workspace"
  | "task"
  | "context"
  | "volatile_footer";

export type PromptCacheOptions = {
  enabled?: boolean;
  key?: string;
  retention?: "in_memory" | "24h";
  ttlSeconds?: number;
};

export type ProviderUsageContext = {
  sessionId?: string;
  taskId?: string;
  purpose?: string;
  /** What the call was about: the chat, the message that triggered it and the ticket, for the usage ledger. */
  chatId?: string;
  triggerId?: string;
  ticketId?: string;
};

export type ProviderUsageReport = {
  providerId: string;
  protocol: ProviderDefinition["protocol"];
  model: string;
  purpose: string;
  sessionId?: string;
  taskId?: string;
  chatId?: string;
  triggerId?: string;
  ticketId?: string;
  cacheMode: string;
  promptCacheKey: string;
  promptCacheScope: string;
  promptCacheDiagnostics?: PromptCacheDiagnostics;
  cacheablePrefixTokensEstimate: number;
  durationMs: number;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cachedInputTokens?: number;
  cacheCreationInputTokens?: number;
  providerReportedMissInputTokens?: number;
  uncachedInputTokens?: number;
  totalInputWithCacheTokens?: number;
  cacheHitRate?: number;
  cacheWriteRate?: number;
};

export type ProviderUsageHandler = (usage: ProviderUsageReport) => void;

export type GenerateTextInput = {
  system: PromptInput;
  user: PromptInput;
  model?: string;
  cache?: PromptCacheOptions;
  responseFormat?: ProviderResponseFormat;
  maxOutputTokens?: number;
  usage?: ProviderUsageContext;
  /**
   * "off" asks the model to answer without reasoning first, where its provider can turn reasoning off (DeepSeek's thinking).
   * DeepSeek's JSON mode then holds: with thinking on, a reply now and then is its own tool-call markup around a script, or
   * runs out of max_tokens while reasoning, and replayed with thinking off the same requests came back as JSON.
   */
  reasoning?: "off";
};

type ProviderResponseFormat = "json_object";

export type PreparedPrompt = {
  systemBlocks: NormalizedPromptBlock[];
  userBlocks: NormalizedPromptBlock[];
  systemText: string;
  userText: string;
  cacheableSystemText: string;
  cacheableUserText: string;
  cacheablePrefixText: string;
  dynamicUserText: string;
  cacheKey: string;
  explicitCacheKey: string;
  diagnostics: PreparedPromptDiagnostics;
};

type PreparedPromptDiagnostics = {
  systemHash: string;
  userHash: string;
  cacheablePrefixHash: string;
  cacheableSystemHash: string;
  cacheableUserHash: string;
  toolSchemaHash: string;
  dynamicUserHash: string;
  requestPrefixHash1024: string;
  requestPrefixHash4096: string;
  firstDynamicBlockIndex: number | null;
  sectionHashes?: Partial<Record<PromptCacheSection, string>>;
  cacheableSectionHashes?: Partial<Record<PromptCacheSection, string>>;
};

export type PromptCachePolicy = {
  key: string;
  retention: "in_memory" | "24h";
  ttlSeconds: number;
  anthropicTtl: "5m" | "1h";
};

export type PromptCacheDiagnostics = {
  scope: string;
  status: "new_scope" | "stable" | "changed" | "expected_empty_cache" | "cache_miss";
  changed: string[];
  changedSections?: PromptCacheSection[];
  missReason?: PromptCacheMissReason;
  current: PreparedPromptDiagnostics & {
    cacheKey: string;
    model: string;
    protocol: ProviderDefinition["protocol"];
    retention: "in_memory" | "24h";
    ttlSeconds: number;
    anthropicTtl: "5m" | "1h";
  };
  previous?: Partial<PromptCacheDiagnostics["current"]>;
  cachedInputTokens?: number;
  cacheCreationInputTokens?: number;
  totalInputWithCacheTokens?: number;
  cacheHitRate?: number;
  cacheWriteRate?: number;
  minimumCacheableTokens: number;
};

export type PromptCacheDiagnosticState = PromptCacheDiagnostics["current"] & {
  seenAt: number;
};

export type NormalizedPromptBlock = {
  text: string;
  cache: boolean;
  section: PromptCacheSection;
};

export type PromptCacheMissReason =
  | "first_call"
  | "changed_system"
  | "changed_tools"
  | "changed_workspace"
  | "changed_task"
  | "changed_context"
  | "provider_no_cache"
  | "unknown";

export const PROMPT_CACHE_SECTIONS: PromptCacheSection[] = [
  "system",
  "tools",
  "workspace",
  "task",
  "context",
  "volatile_footer"
];

export type ProviderUsage = {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cachedInputTokens?: number;
  cacheCreationInputTokens?: number;
  providerReportedMissInputTokens?: number;
};

export type ProviderCacheStats = {
  uncachedInputTokens?: number;
  totalInputWithCacheTokens?: number;
  cacheHitRate?: number;
  cacheWriteRate?: number;
};

export type GeminiExplicitCache = {
  name: string;
  expiresAt: number;
};

export type ResolvedModel = {
  provider: ProviderDefinition;
  providerId: string;
  model: string;
  apiKey: string;
};

export type WebSearchLink = {
  title: string;
  url: string;
};
