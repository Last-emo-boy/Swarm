export type PromptCacheRuntimeStatus = {
  status: string;
  cacheMode?: string;
  providerId?: string;
  model?: string;
  purpose?: string;
  promptCacheKey?: string;
  promptCacheScope?: string;
  hitRate?: number;
  writeRate?: number;
  cachedInputTokens?: number;
  totalInputWithCacheTokens?: number;
  cacheCreationInputTokens?: number;
  cacheablePrefixTokensEstimate?: number;
  diagnostics?: string;
  changed?: string[];
  changedSections?: string[];
  missReason?: string;
  minimumCacheableTokens?: number;
  outcome?: "hit" | "miss" | "warming" | "bypass" | "unknown";
  reason?: string;
  recommendation?: string;
  cacheImpact?: SwarmContextCacheImpact;
};

export type ResultCardPromptCacheStatus = Pick<PromptCacheRuntimeStatus,
  | "status"
  | "cacheMode"
  | "providerId"
  | "model"
  | "purpose"
  | "promptCacheKey"
  | "promptCacheScope"
  | "hitRate"
  | "writeRate"
  | "cachedInputTokens"
  | "totalInputWithCacheTokens"
  | "cacheCreationInputTokens"
  | "cacheablePrefixTokensEstimate"
  | "diagnostics"
  | "changed"
  | "changedSections"
  | "missReason"
  | "minimumCacheableTokens"
  | "outcome"
  | "reason"
  | "recommendation"
  | "cacheImpact"
>;

export type PromptCacheTrend = {
  source: "provider_usage" | "result_card_fallback" | "none";
  calls: number;
  cacheableCalls: number;
  hitCalls: number;
  missCalls: number;
  warmingCalls: number;
  bypassCalls: number;
  unknownCalls: number;
  cachedInputTokens: number;
  totalInputWithCacheTokens: number;
  cacheCreationInputTokens: number;
  uncachedInputTokens: number;
  cacheablePrefixTokensEstimate: number;
  hitRate?: number;
  writeRate?: number;
  diagnostics: Record<string, number>;
  changed: string[];
  changedSections: string[];
  missReasons: Record<string, number>;
  normalizedMissReasons: Record<CacheMissReason, number>;
  prefixIdentities: string[];
  estimatedSavingsTokens: number;
  facts: CacheFact[];
  latest?: ResultCardPromptCacheStatus;
};

export type PromptCacheSloThresholds = {
  minCalls?: number;
  minHitRate?: number;
  maxChangedPrefixMisses?: number;
  maxFallbackCalls?: number;
  maxProviderUsageMissingCalls?: number;
  maxUnexplainedMissRate?: number;
  minCacheablePrefixTokens?: number;
  requireTrend?: boolean;
};

export type PromptCacheSloEvaluation = {
  status: "pass" | "fail";
  state: "stable" | "warming" | "bypassed" | "degraded" | "unknown";
  source: PromptCacheTrend["source"];
  summary: string;
  failures: string[];
  metrics: {
    calls: number;
    hitTokens: number;
    cacheableTokens: number;
    writeTokens: number;
    hitRate?: number;
    changedPrefixMisses: number;
    fallbackCalls: number;
    providerUsageMissingCalls: number;
    estimatedSavingsTokens: number;
    unexplainedMisses: number;
    unexplainedMissRate?: number;
    minCacheablePrefixTokens?: number;
    prefixIdentities: string[];
    normalizedMissReasons: Record<CacheMissReason, number>;
    missReasons: Record<string, number>;
  };
};

export type CacheRoiPrice = {
  currency?: string;
  input_per_mtok: number;
  cached_input_per_mtok?: number;
  source?: string;
};

export type CacheRoi = {
  schema_version: "swarm.cache_roi.v1";
  source: PromptCacheTrend["source"];
  hit_tokens: number;
  miss_tokens: number;
  saved_tokens: number;
  estimated_saved_cost?: number;
  estimated_saved_cost_currency?: string;
  cost_source: "priced" | "unpriced";
  stable_prefix_ratio?: number;
  miss_reasons: Record<CacheMissReason, number>;
  policy_recommendations: string[];
};

export type CacheRoiTrendLike = {
  source: PromptCacheTrend["source"];
  facts?: readonly unknown[];
  normalizedMissReasons?: Record<CacheMissReason, number>;
  normalized_miss_reasons?: Record<CacheMissReason, number>;
  hitRate?: number;
  hit_rate?: number;
  cacheableCalls?: number;
  cacheable_calls?: number;
  cachedInputTokens?: number;
  cached_input_tokens?: number;
  totalInputWithCacheTokens?: number;
  total_input_with_cache_tokens?: number;
  cacheCreationInputTokens?: number;
  cache_creation_input_tokens?: number;
  uncachedInputTokens?: number;
  uncached_input_tokens?: number;
  cacheablePrefixTokensEstimate?: number;
  cacheable_prefix_tokens_estimate?: number;
  estimatedSavingsTokens?: number;
  estimated_savings_tokens?: number;
};

export type CacheMissReason =
  | "cold_start"
  | "prefix_drift"
  | "context_overflow"
  | "provider_unsupported"
  | "provider_omitted_usage"
  | "unknown";

export type CacheFact = {
  providerId?: string;
  model?: string;
  purpose?: string;
  cacheMode?: string;
  status: string;
  outcome: NonNullable<PromptCacheRuntimeStatus["outcome"]> | "unknown";
  hitTokens: number;
  missTokens: number;
  writeTokens: number;
  cacheableTokens: number;
  cacheablePrefixTokensEstimate: number;
  minimumCacheableTokens?: number;
  hitRate?: number;
  writeRate?: number;
  estimatedSavingsTokens: number;
  prefixIdentity?: string;
  missReason?: string;
  normalizedMissReason?: CacheMissReason;
  changed: string[];
  changedSections: string[];
  reason?: string;
  recommendation?: string;
};

export type SwarmCacheContextKind =
  | "system"
  | "tool_schema"
  | "shared_context"
  | "artifact_summary"
  | "user_objective"
  | "active_task"
  | "actor_context"
  | "actor_state"
  | "mailbox"
  | "task_local"
  | "provider_prefix"
  | "other";

export type SwarmCacheImpactDimension =
  | "actor"
  | "context"
  | "schema"
  | "mailbox"
  | "stable_prefix"
  | "unknown";

export type SwarmContextCacheBlock = {
  id: string;
  kind: SwarmCacheContextKind;
  content?: string;
  hash?: string;
  tokens?: number;
  actorId?: string;
  protected?: boolean;
  changed?: boolean;
  reason?: string;
};

export type SwarmContextCacheImpactSegment = {
  segment_id: string;
  kind: SwarmCacheContextKind;
  phase: "stable_prefix" | "dynamic_suffix";
  content_hash: string;
  tokens: number;
  retained: boolean;
  protected: boolean;
  changed: boolean;
  actor_id?: string;
  reason?: string;
};

export type SwarmContextCacheImpact = {
  schema_version: "swarm.cache_impact.v1";
  stable_prefix_hash?: string;
  stable_prefix_tokens: number;
  dynamic_hash?: string;
  dynamic_tokens: number;
  tool_schema_hash?: string;
  mailbox_hash?: string;
  actor_hashes: Record<string, string>;
  context_hashes: Record<string, string>;
  changed_dimensions: SwarmCacheImpactDimension[];
  reasons: string[];
  recommendations: string[];
  retained_context: string[];
  dropped_context: string[];
  protected_context_retained: string[];
  stable_segments: SwarmContextCacheImpactSegment[];
  dynamic_segments: SwarmContextCacheImpactSegment[];
};

export type BuildSwarmContextCacheImpactInput = {
  stablePrefix: SwarmContextCacheBlock[];
  dynamicContext?: SwarmContextCacheBlock[];
  contextBudgetTokens?: number;
  changedSections?: string[];
  missReasons?: string[];
};
