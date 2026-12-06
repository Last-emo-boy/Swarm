import type { ProviderUsageReport } from "@swarm/providers";
import type { CacheFact, PromptCacheRuntimeStatus, PromptCacheTrend, ResultCardPromptCacheStatus } from "./types.js";
import { analyzePromptCacheUsage, emptyNormalizedMissReasonCounts, normalizeCacheMissReason, positiveTokenCount, promptCachePrefixIdentity, promptCacheTrendOutcome, safeCacheList, safeCacheText } from "./helpers.js";
import { swarmCacheImpactFromUsage } from "./impact-slo.js";

export function promptCacheStatusFromUsage(usage: ProviderUsageReport): PromptCacheRuntimeStatus {
  const hitRate = usage.cacheHitRate ?? (
    usage.totalInputWithCacheTokens && typeof usage.cachedInputTokens === "number"
      ? usage.cachedInputTokens / Math.max(1, usage.totalInputWithCacheTokens)
      : undefined
  );
  const changed = usage.promptCacheDiagnostics?.changed ?? [];
  const changedSections = usage.promptCacheDiagnostics?.changedSections ?? [];
  const missReason = usage.promptCacheDiagnostics?.missReason;
  const analysis = analyzePromptCacheUsage({
    status: usage.promptCacheDiagnostics?.status ?? "unknown",
    changed,
    changedSections,
    missReason,
    hitRate,
    cacheMode: usage.cacheMode,
    cacheablePrefixTokensEstimate: usage.cacheablePrefixTokensEstimate,
    minimumCacheableTokens: usage.promptCacheDiagnostics?.minimumCacheableTokens,
    cachedInputTokens: usage.cachedInputTokens,
    totalInputWithCacheTokens: usage.totalInputWithCacheTokens
  });
  return {
    status: usage.promptCacheDiagnostics?.status ?? "unknown",
    cacheMode: usage.cacheMode,
    providerId: usage.providerId,
    model: usage.model,
    purpose: usage.purpose,
    promptCacheKey: usage.promptCacheKey,
    promptCacheScope: usage.promptCacheScope,
    hitRate,
    writeRate: usage.cacheWriteRate,
    cachedInputTokens: usage.cachedInputTokens,
    totalInputWithCacheTokens: usage.totalInputWithCacheTokens,
    cacheCreationInputTokens: usage.cacheCreationInputTokens,
    cacheablePrefixTokensEstimate: usage.cacheablePrefixTokensEstimate,
    diagnostics: changedSections.length ? `sections:${changedSections.join(",")}` : changed.length ? changed.join(", ") : missReason ?? usage.promptCacheDiagnostics?.status,
    changed,
    changedSections,
    missReason,
    minimumCacheableTokens: usage.promptCacheDiagnostics?.minimumCacheableTokens,
    cacheImpact: swarmCacheImpactFromUsage([usage]),
    ...analysis
  };
}

export function promptCacheTrendFromUsage(usages: ProviderUsageReport[]): PromptCacheTrend {
  return promptCacheTrendFromStatuses(usages.map(promptCacheStatusFromUsage), "provider_usage");
}

export function promptCacheTrendFromResultCardCache(status: ResultCardPromptCacheStatus | undefined): PromptCacheTrend {
  return promptCacheTrendFromStatuses(status ? [status] : [], status ? "result_card_fallback" : "none");
}

export function promptCacheTrendFromStatuses(
  statuses: ResultCardPromptCacheStatus[],
  source: PromptCacheTrend["source"] = "provider_usage"
): PromptCacheTrend {
  return promptCacheTrendFromCacheFacts(
    cacheFactsFromStatuses(statuses),
    statuses.length ? source : "none",
    statuses.at(-1)
  );
}

export function cacheFactsFromStatuses(statuses: ResultCardPromptCacheStatus[]): CacheFact[] {
  return statuses.map(cacheFactFromStatus);
}

export function cacheFactFromStatus(status: ResultCardPromptCacheStatus): CacheFact {
  const outcome = promptCacheTrendOutcome(status);
  const hitTokens = positiveTokenCount(status.cachedInputTokens);
  const writeTokens = positiveTokenCount(status.cacheCreationInputTokens);
  const cacheableTokens = positiveTokenCount(status.totalInputWithCacheTokens);
  const missTokens = cacheableTokens > 0 ? Math.max(0, cacheableTokens - hitTokens) : 0;
  const cacheablePrefixTokensEstimate = positiveTokenCount(status.cacheablePrefixTokensEstimate);
  const hitRate = typeof status.hitRate === "number"
    ? status.hitRate
    : cacheableTokens > 0
      ? hitTokens / cacheableTokens
      : undefined;
  const writeRate = typeof status.writeRate === "number"
    ? status.writeRate
    : cacheableTokens > 0
      ? writeTokens / cacheableTokens
      : undefined;
  const normalizedMissReason = normalizeCacheMissReason(status, outcome);
  return {
    providerId: safeCacheText(status.providerId),
    model: safeCacheText(status.model),
    purpose: safeCacheText(status.purpose),
    cacheMode: safeCacheText(status.cacheMode),
    status: safeCacheText(status.status) || "unknown",
    outcome,
    hitTokens,
    missTokens,
    writeTokens,
    cacheableTokens,
    cacheablePrefixTokensEstimate,
    minimumCacheableTokens: status.minimumCacheableTokens,
    hitRate,
    writeRate,
    estimatedSavingsTokens: hitTokens,
    prefixIdentity: promptCachePrefixIdentity(status),
    missReason: safeCacheText(status.missReason),
    normalizedMissReason,
    changed: safeCacheList(status.changed),
    changedSections: safeCacheList(status.changedSections),
    reason: safeCacheText(status.reason),
    recommendation: safeCacheText(status.recommendation)
  };
}

export function promptCacheTrendFromCacheFacts(
  facts: CacheFact[],
  source: PromptCacheTrend["source"] = "provider_usage",
  latest?: ResultCardPromptCacheStatus
): PromptCacheTrend {
  const trend: PromptCacheTrend = {
    source: facts.length ? source : "none",
    calls: facts.length,
    cacheableCalls: 0,
    hitCalls: 0,
    missCalls: 0,
    warmingCalls: 0,
    bypassCalls: 0,
    unknownCalls: 0,
    cachedInputTokens: 0,
    totalInputWithCacheTokens: 0,
    cacheCreationInputTokens: 0,
    uncachedInputTokens: 0,
    cacheablePrefixTokensEstimate: 0,
    diagnostics: {},
    changed: [],
    changedSections: [],
    missReasons: {},
    normalizedMissReasons: emptyNormalizedMissReasonCounts(),
    prefixIdentities: [],
    estimatedSavingsTokens: 0,
    facts,
    latest
  };
  const changed = new Set<string>();
  const changedSections = new Set<string>();
  const prefixIdentities = new Set<string>();
  for (const fact of facts) {
    if (fact.outcome === "hit") trend.hitCalls += 1;
    else if (fact.outcome === "miss") trend.missCalls += 1;
    else if (fact.outcome === "warming") trend.warmingCalls += 1;
    else if (fact.outcome === "bypass") trend.bypassCalls += 1;
    else trend.unknownCalls += 1;

    if (fact.cacheableTokens > 0) {
      trend.cacheableCalls += 1;
      trend.totalInputWithCacheTokens += fact.cacheableTokens;
    }
    trend.cachedInputTokens += fact.hitTokens;
    trend.cacheCreationInputTokens += fact.writeTokens;
    trend.cacheablePrefixTokensEstimate += fact.cacheablePrefixTokensEstimate;
    trend.uncachedInputTokens += fact.missTokens;
    trend.estimatedSavingsTokens += fact.estimatedSavingsTokens;
    if (fact.status) {
      trend.diagnostics[fact.status] = (trend.diagnostics[fact.status] ?? 0) + 1;
    }
    for (const item of fact.changed) {
      changed.add(item);
    }
    for (const section of fact.changedSections) {
      changedSections.add(section);
    }
    if (fact.missReason) {
      trend.missReasons[fact.missReason] = (trend.missReasons[fact.missReason] ?? 0) + 1;
    }
    if (fact.normalizedMissReason) {
      trend.normalizedMissReasons[fact.normalizedMissReason] += 1;
    }
    if (fact.prefixIdentity) {
      prefixIdentities.add(fact.prefixIdentity);
    }
  }
  trend.changed = [...changed].sort();
  trend.changedSections = [...changedSections].sort();
  trend.prefixIdentities = [...prefixIdentities].sort();
  if (trend.totalInputWithCacheTokens > 0) {
    trend.hitRate = trend.cachedInputTokens / trend.totalInputWithCacheTokens;
    trend.writeRate = trend.cacheCreationInputTokens / trend.totalInputWithCacheTokens;
  }
  return trend;
}

export function resultCardCacheStatus(status: PromptCacheRuntimeStatus | undefined): ResultCardPromptCacheStatus | undefined {
  if (!status) {
    return undefined;
  }
  return {
    status: status.status,
    cacheMode: status.cacheMode,
    providerId: status.providerId,
    model: status.model,
    purpose: status.purpose,
    promptCacheKey: status.promptCacheKey,
    promptCacheScope: status.promptCacheScope,
    hitRate: status.hitRate,
    writeRate: status.writeRate,
    cachedInputTokens: status.cachedInputTokens,
    totalInputWithCacheTokens: status.totalInputWithCacheTokens,
    cacheCreationInputTokens: status.cacheCreationInputTokens,
    cacheablePrefixTokensEstimate: status.cacheablePrefixTokensEstimate,
    diagnostics: status.diagnostics,
    changed: status.changed,
    changedSections: status.changedSections,
    missReason: status.missReason,
    minimumCacheableTokens: status.minimumCacheableTokens,
    outcome: status.outcome,
    reason: status.reason,
    recommendation: status.recommendation,
    cacheImpact: status.cacheImpact
  };
}
