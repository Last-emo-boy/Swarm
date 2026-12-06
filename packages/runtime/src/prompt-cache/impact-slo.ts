import type { ProviderUsageReport } from "@swarm/providers";
import type { BuildSwarmContextCacheImpactInput, CacheRoi, CacheRoiPrice, CacheRoiTrendLike, PromptCacheSloEvaluation, PromptCacheSloThresholds, PromptCacheTrend, ResultCardPromptCacheStatus, SwarmContextCacheBlock, SwarmContextCacheImpact } from "./types.js";
import { applyContextBudget, cacheImpactChangedDimensions, cacheImpactReasons, cacheImpactRecommendations, cacheImpactSegment, cachePolicyRecommendations, clampRatio, estimateSavedCost, formatPromptCacheSloSummary, formatRateForSlo, groupedSegmentHashes, hashSegments, minPositive, promptCacheSloState, roiMissReasons, shouldForceDynamic, trendCacheablePrefixTokensEstimate, trendCachedInputTokens, trendEstimatedSavingsTokens, trendTotalInputWithCacheTokens, trendUncachedInputTokens } from "./helpers.js";

export function evaluatePromptCacheSlo(
  trend: PromptCacheTrend,
  thresholds: PromptCacheSloThresholds = {}
): PromptCacheSloEvaluation {
  const fallbackCalls = trend.source === "result_card_fallback" ? trend.calls : 0;
  const providerUsageMissingCalls = trend.source === "result_card_fallback"
    ? trend.calls
    : trend.source === "none" && thresholds.requireTrend
      ? 1
      : 0;
  const changedPrefixMisses = trend.normalizedMissReasons.prefix_drift;
  const unexplainedMisses = trend.normalizedMissReasons.unknown;
  const unexplainedMissRate = trend.missCalls > 0 ? unexplainedMisses / trend.missCalls : undefined;
  const minCacheablePrefixTokens = minPositive(trend.facts.map((fact) => fact.cacheablePrefixTokensEstimate));
  const metrics: PromptCacheSloEvaluation["metrics"] = {
    calls: trend.calls,
    hitTokens: trend.cachedInputTokens,
    cacheableTokens: trend.totalInputWithCacheTokens,
    writeTokens: trend.cacheCreationInputTokens,
    hitRate: trend.hitRate,
    changedPrefixMisses,
    fallbackCalls,
    providerUsageMissingCalls,
    estimatedSavingsTokens: trend.estimatedSavingsTokens,
    unexplainedMisses,
    unexplainedMissRate,
    minCacheablePrefixTokens,
    prefixIdentities: trend.prefixIdentities,
    normalizedMissReasons: { ...trend.normalizedMissReasons },
    missReasons: { ...trend.missReasons }
  };
  const failures = [
    thresholds.requireTrend && trend.source === "none" ? "cache trend is missing" : undefined,
    typeof thresholds.minCalls === "number" && trend.calls < thresholds.minCalls
      ? `calls ${trend.calls} below minimum ${thresholds.minCalls}`
      : undefined,
    typeof thresholds.minHitRate === "number" && (trend.hitRate ?? 0) < thresholds.minHitRate
      ? `hit rate ${formatRateForSlo(trend.hitRate)} below minimum ${formatRateForSlo(thresholds.minHitRate)}`
      : undefined,
    typeof thresholds.maxChangedPrefixMisses === "number" && changedPrefixMisses > thresholds.maxChangedPrefixMisses
      ? `changed-prefix misses ${changedPrefixMisses} exceed ${thresholds.maxChangedPrefixMisses}`
      : undefined,
    typeof thresholds.maxFallbackCalls === "number" && fallbackCalls > thresholds.maxFallbackCalls
      ? `fallback cache calls ${fallbackCalls} exceed ${thresholds.maxFallbackCalls}`
      : undefined,
    typeof thresholds.maxProviderUsageMissingCalls === "number" && providerUsageMissingCalls > thresholds.maxProviderUsageMissingCalls
      ? `provider-usage missing calls ${providerUsageMissingCalls} exceed ${thresholds.maxProviderUsageMissingCalls}`
      : undefined,
    typeof thresholds.maxUnexplainedMissRate === "number" && (unexplainedMissRate ?? 0) > thresholds.maxUnexplainedMissRate
      ? `unexplained miss rate ${formatRateForSlo(unexplainedMissRate)} exceeds ${formatRateForSlo(thresholds.maxUnexplainedMissRate)}`
      : undefined,
    typeof thresholds.minCacheablePrefixTokens === "number" && (minCacheablePrefixTokens ?? 0) < thresholds.minCacheablePrefixTokens
      ? `cacheable prefix ${minCacheablePrefixTokens ?? 0} below minimum ${thresholds.minCacheablePrefixTokens}`
      : undefined
  ].filter((failure): failure is string => Boolean(failure));
  const status: PromptCacheSloEvaluation["status"] = failures.length ? "fail" : "pass";
  const state = promptCacheSloState(trend, status);
  return {
    status,
    state,
    source: trend.source,
    summary: formatPromptCacheSloSummary({
      status,
      state,
      source: trend.source,
      failures,
      metrics
    }),
    failures,
    metrics
  };
}

export function buildPromptCacheRoi(
  trend: PromptCacheTrend | CacheRoiTrendLike,
  options: { price?: CacheRoiPrice } = {}
): CacheRoi {
  const missReasons = roiMissReasons(trend);
  const stablePrefixRatio = trendTotalInputWithCacheTokens(trend) > 0
    ? clampRatio(trendCacheablePrefixTokensEstimate(trend) / trendTotalInputWithCacheTokens(trend))
    : undefined;
  const estimatedSavedCost = estimateSavedCost(trendEstimatedSavingsTokens(trend), options.price);
  return {
    schema_version: "swarm.cache_roi.v1",
    source: trend.source,
    hit_tokens: trendCachedInputTokens(trend),
    miss_tokens: trendUncachedInputTokens(trend),
    saved_tokens: trendEstimatedSavingsTokens(trend),
    estimated_saved_cost: estimatedSavedCost,
    estimated_saved_cost_currency: estimatedSavedCost === undefined ? undefined : options.price?.currency ?? "USD",
    cost_source: estimatedSavedCost === undefined ? "unpriced" : "priced",
    stable_prefix_ratio: stablePrefixRatio,
    miss_reasons: missReasons,
    policy_recommendations: cachePolicyRecommendations(trend, missReasons, stablePrefixRatio)
  };
}

export function buildSwarmContextCacheImpact(input: BuildSwarmContextCacheImpactInput): SwarmContextCacheImpact {
  const stableInput = input.stablePrefix ?? [];
  const dynamicInput = input.dynamicContext ?? [];
  const stableCandidates = stableInput.map((block, index) => cacheImpactSegment(block, "stable_prefix", index));
  const dynamicCandidates = [
    ...stableCandidates.filter((segment) => shouldForceDynamic(segment.kind)).map((segment) => ({ ...segment, phase: "dynamic_suffix" as const })),
    ...dynamicInput.map((block, index) => cacheImpactSegment(block, "dynamic_suffix", stableInput.length + index))
  ];
  const stableSegments = stableCandidates
    .filter((segment) => !shouldForceDynamic(segment.kind))
    .map((segment) => ({ ...segment, retained: true }));
  const dynamicSegments = applyContextBudget(dynamicCandidates, input.contextBudgetTokens, stableSegments);
  const retainedStable = stableSegments.filter((segment) => segment.retained);
  const retainedDynamic = dynamicSegments.filter((segment) => segment.retained);
  const changedDimensions = cacheImpactChangedDimensions({
    segments: [...stableSegments, ...dynamicSegments],
    changedSections: input.changedSections ?? [],
    missReasons: input.missReasons ?? []
  });
  return {
    schema_version: "swarm.cache_impact.v1",
    stable_prefix_hash: hashSegments("scp", retainedStable),
    stable_prefix_tokens: retainedStable.reduce((sum, segment) => sum + segment.tokens, 0),
    dynamic_hash: hashSegments("scd", retainedDynamic),
    dynamic_tokens: retainedDynamic.reduce((sum, segment) => sum + segment.tokens, 0),
    tool_schema_hash: hashSegments("sct", retainedStable.filter((segment) => segment.kind === "tool_schema")),
    mailbox_hash: hashSegments("scm", retainedDynamic.filter((segment) => segment.kind === "mailbox")),
    actor_hashes: groupedSegmentHashes("sca", retainedDynamic.filter((segment) => segment.actor_id), (segment) => segment.actor_id ?? "unknown"),
    context_hashes: groupedSegmentHashes("scc", [...retainedStable, ...retainedDynamic], (segment) => segment.kind),
    changed_dimensions: changedDimensions,
    reasons: cacheImpactReasons(changedDimensions, [...stableSegments, ...dynamicSegments], input.missReasons ?? []),
    recommendations: cacheImpactRecommendations(changedDimensions, dynamicSegments),
    retained_context: [...retainedStable, ...retainedDynamic].map((segment) => segment.segment_id).sort(),
    dropped_context: [...stableSegments, ...dynamicSegments].filter((segment) => !segment.retained).map((segment) => segment.segment_id).sort(),
    protected_context_retained: [...retainedStable, ...retainedDynamic]
      .filter((segment) => segment.protected)
      .map((segment) => segment.segment_id)
      .sort(),
    stable_segments: stableSegments,
    dynamic_segments: dynamicSegments
  };
}

export function swarmCacheImpactFromUsage(
  usages: ProviderUsageReport[],
  fallback?: ResultCardPromptCacheStatus
): SwarmContextCacheImpact | undefined {
  const latest = usages.at(-1);
  if (!latest) {
    return swarmCacheImpactFromPromptCacheStatus(fallback);
  }
  const current = latest.promptCacheDiagnostics?.current;
  const cacheableSections = current?.cacheableSectionHashes ?? {};
  const allSections = current?.sectionHashes ?? {};
  const stablePrefix: SwarmContextCacheBlock[] = [];
  stablePrefix.push(current
    ? {
        id: "provider_prefix",
        kind: "provider_prefix",
        hash: current.cacheablePrefixHash,
        tokens: latest.cacheablePrefixTokensEstimate
      }
    : {
        id: "provider_prefix",
        kind: "provider_prefix",
        hash: [latest.providerId, latest.model, latest.purpose, latest.cacheMode, latest.promptCacheKey].join("\u0000"),
        tokens: latest.cacheablePrefixTokensEstimate
      });
  if (current?.cacheableSystemHash) {
    stablePrefix.push({ id: "system", kind: "system", hash: current.cacheableSystemHash });
  }
  if (current?.toolSchemaHash) {
    stablePrefix.push({ id: "tool_schema", kind: "tool_schema", hash: current.toolSchemaHash });
  }
  if (cacheableSections.workspace) {
    stablePrefix.push({ id: "shared_context", kind: "shared_context", hash: cacheableSections.workspace });
  }
  if (cacheableSections.context) {
    stablePrefix.push({ id: "context_cacheable", kind: "shared_context", hash: cacheableSections.context });
  }
  const dynamicContext: SwarmContextCacheBlock[] = [];
  if (allSections.task) {
    dynamicContext.push({ id: "active_task", kind: "active_task", hash: allSections.task, protected: true });
  }
  if (allSections.context) {
    dynamicContext.push({ id: "task_local_context", kind: "task_local", hash: allSections.context });
  }
  if (allSections.volatile_footer) {
    dynamicContext.push({ id: "actor_runtime_state", kind: "actor_state", hash: allSections.volatile_footer });
  }
  return buildSwarmContextCacheImpact({
    stablePrefix,
    dynamicContext,
    changedSections: latest.promptCacheDiagnostics?.changedSections ?? [],
    missReasons: latest.promptCacheDiagnostics?.missReason ? [latest.promptCacheDiagnostics.missReason] : undefined
  });
}

export function swarmCacheImpactFromPromptCacheStatus(
  status: ResultCardPromptCacheStatus | undefined
): SwarmContextCacheImpact | undefined {
  if (!status) {
    return undefined;
  }
  return buildSwarmContextCacheImpact({
    stablePrefix: [{
      id: "provider_prefix",
      kind: "provider_prefix",
      hash: [
        status.providerId,
        status.model,
        status.purpose,
        status.cacheMode,
        status.promptCacheKey,
        status.promptCacheScope
      ].filter(Boolean).join("\u0000") || status.status,
      tokens: status.cacheablePrefixTokensEstimate
    }],
    changedSections: status.changedSections ?? [],
    missReasons: status.missReason ? [status.missReason] : undefined
  });
}
