import type { CacheRoi, PromptCacheRuntimeStatus, PromptCacheTrend, ResultCardPromptCacheStatus, SwarmContextCacheImpact } from "./types.js";
import { formatCacheImpactMap, formatCacheImpactSegments, formatCost, formatNormalizedMissReasons, safeCacheDiagnosticText } from "./helpers.js";
import { cacheFactFromStatus, promptCacheTrendFromResultCardCache, resultCardCacheStatus } from "./status.js";
import { buildPromptCacheRoi, swarmCacheImpactFromPromptCacheStatus } from "./impact-slo.js";

export function formatPromptCacheRoiInline(roi: CacheRoi | undefined): string | undefined {
  if (!roi) {
    return undefined;
  }
  const missReasons = formatNormalizedMissReasons(roi.miss_reasons);
  return [
    `saved ${roi.saved_tokens}t`,
    `miss ${roi.miss_tokens}t`,
    typeof roi.stable_prefix_ratio === "number" ? `stable ${Math.round(roi.stable_prefix_ratio * 100)}%` : undefined,
    roi.estimated_saved_cost !== undefined ? `cost ${roi.estimated_saved_cost_currency ?? "USD"} ${formatCost(roi.estimated_saved_cost)}` : undefined,
    missReasons ? `miss_reasons ${missReasons}` : undefined,
    roi.policy_recommendations.length ? `rec ${roi.policy_recommendations.length}` : undefined
  ].filter(Boolean).join(" ");
}

export function formatSwarmContextCacheImpact(impact: SwarmContextCacheImpact | undefined): string | undefined {
  if (!impact) {
    return undefined;
  }
  return [
    "Swarm Cache Impact",
    impact.stable_prefix_hash ? `stable_prefix_hash=${impact.stable_prefix_hash}` : undefined,
    `stable_prefix_tokens=${impact.stable_prefix_tokens}`,
    impact.dynamic_hash ? `dynamic_hash=${impact.dynamic_hash}` : undefined,
    `dynamic_tokens=${impact.dynamic_tokens}`,
    impact.tool_schema_hash ? `tool_schema_hash=${impact.tool_schema_hash}` : undefined,
    impact.mailbox_hash ? `mailbox_hash=${impact.mailbox_hash}` : undefined,
    Object.keys(impact.actor_hashes).length ? `actor_hashes=${formatCacheImpactMap(impact.actor_hashes)}` : undefined,
    Object.keys(impact.context_hashes).length ? `context_hashes=${formatCacheImpactMap(impact.context_hashes)}` : undefined,
    impact.changed_dimensions.length ? `changed_dimensions=${impact.changed_dimensions.join(", ")}` : undefined,
    impact.reasons.length ? `reasons=${impact.reasons.join(" | ")}` : undefined,
    impact.recommendations.length ? `recommendations=${impact.recommendations.join(" | ")}` : undefined,
    impact.protected_context_retained.length ? `protected_context_retained=${impact.protected_context_retained.join(", ")}` : undefined,
    impact.dropped_context.length ? `dropped_context=${impact.dropped_context.join(", ")}` : undefined,
    impact.stable_segments.length ? `stable_segments=${formatCacheImpactSegments(impact.stable_segments)}` : undefined,
    impact.dynamic_segments.length ? `dynamic_segments=${formatCacheImpactSegments(impact.dynamic_segments)}` : undefined
  ].filter((line): line is string => Boolean(line)).join("\n");
}

export function formatPromptCacheBrief(status: PromptCacheRuntimeStatus | undefined): string {
  if (!status) {
    return "No prompt cache status yet.";
  }
  const rates = formatPromptCacheRates(status);
  const provider = [status.providerId, status.model].filter(Boolean).join("/");
  return [
    `Prompt cache: ${status.status}${rates ? ` (${rates})` : ""}.`,
    provider ? `${provider}.` : undefined,
    "Ctrl+O for details."
  ].filter(Boolean).join(" ");
}

export function formatPromptCacheDetail(status: PromptCacheRuntimeStatus | undefined): string {
  return formatPromptCacheDetailWithTrend(status);
}

export function formatPromptCacheDetailWithTrend(
  status: PromptCacheRuntimeStatus | undefined,
  trend?: PromptCacheTrend
): string {
  if (!status) {
    return "No prompt cache usage has been recorded yet.";
  }
  const fact = cacheFactFromStatus(resultCardCacheStatus(status) ?? status);
  const roi = buildPromptCacheRoi(trend ?? promptCacheTrendFromResultCardCache(resultCardCacheStatus(status)));
  const cacheImpact = status.cacheImpact ?? swarmCacheImpactFromPromptCacheStatus(resultCardCacheStatus(status));
  const trendJson = trend ? {
    source: trend.source,
    calls: trend.calls,
    cacheableCalls: trend.cacheableCalls,
    hitCalls: trend.hitCalls,
    missCalls: trend.missCalls,
    warmingCalls: trend.warmingCalls,
    bypassCalls: trend.bypassCalls,
    unknownCalls: trend.unknownCalls,
    cachedInputTokens: trend.cachedInputTokens,
    totalInputWithCacheTokens: trend.totalInputWithCacheTokens,
    cacheCreationInputTokens: trend.cacheCreationInputTokens,
    uncachedInputTokens: trend.uncachedInputTokens,
    estimatedSavingsTokens: trend.estimatedSavingsTokens,
    hitRate: trend.hitRate,
    writeRate: trend.writeRate,
    changed: trend.changed,
    changedSections: trend.changedSections,
    missReasons: trend.missReasons,
    normalizedMissReasons: trend.normalizedMissReasons,
    prefixIdentities: trend.prefixIdentities,
    facts: trend.facts
  } : undefined;
  const lines = [
    `status=${fact.status}`,
    fact.cacheMode ? `mode=${fact.cacheMode}` : undefined,
    fact.providerId ? `provider=${fact.providerId}` : undefined,
    fact.model ? `model=${fact.model}` : undefined,
    fact.purpose ? `purpose=${fact.purpose}` : undefined,
    fact.prefixIdentity ? `prefix_identity=${fact.prefixIdentity}` : undefined,
    formatPromptCacheRates({ hitRate: fact.hitRate, writeRate: fact.writeRate }),
    `hit_tokens=${fact.hitTokens}`,
    `miss_tokens=${fact.missTokens}`,
    `write_tokens=${fact.writeTokens}`,
    `cacheable_tokens=${fact.cacheableTokens}`,
    `estimated_savings_tokens=${fact.estimatedSavingsTokens}`,
    `cacheable_prefix_tokens_estimate=${fact.cacheablePrefixTokensEstimate}`,
    typeof fact.minimumCacheableTokens === "number" ? `minimum_cacheable_tokens=${fact.minimumCacheableTokens}` : undefined,
    roi ? `roi_saved_tokens=${roi.saved_tokens}` : undefined,
    roi ? `roi_miss_tokens=${roi.miss_tokens}` : undefined,
    roi && typeof roi.stable_prefix_ratio === "number" ? `stable_prefix_ratio=${Math.round(roi.stable_prefix_ratio * 100)}%` : undefined,
    roi?.policy_recommendations.length ? `policy_recommendations=${roi.policy_recommendations.join(" | ")}` : undefined,
    `outcome=${fact.outcome}`,
    fact.missReason ? `miss_reason=${fact.missReason}` : undefined,
    fact.normalizedMissReason ? `normalized_miss_reason=${fact.normalizedMissReason}` : undefined,
    fact.reason ? `reason=${fact.reason}` : undefined,
    fact.recommendation ? `recommendation=${fact.recommendation}` : undefined,
    fact.changedSections.length ? `changed_sections=${fact.changedSections.join(", ")}` : undefined,
    fact.changed.length ? `changed=${fact.changed.join(", ")}` : undefined,
    safeCacheDiagnosticText(status.diagnostics) ? `diagnostics=${safeCacheDiagnosticText(status.diagnostics)}` : undefined,
    ...(trend && trend.calls > 0 ? [
      "",
      "Trend",
      `source=${trend.source}`,
      `calls=${trend.calls} cacheable=${trend.cacheableCalls} hit=${trend.hitCalls} miss=${trend.missCalls} warming=${trend.warmingCalls} bypass=${trend.bypassCalls} unknown=${trend.unknownCalls}`,
      formatPromptCacheRates({ hitRate: trend.hitRate, writeRate: trend.writeRate }),
      `cached_input_tokens=${trend.cachedInputTokens}`,
      `total_input_with_cache_tokens=${trend.totalInputWithCacheTokens}`,
      `cache_creation_input_tokens=${trend.cacheCreationInputTokens}`,
      `uncached_input_tokens=${trend.uncachedInputTokens}`,
      `estimated_savings_tokens=${trend.estimatedSavingsTokens}`,
      `cacheable_prefix_tokens_estimate=${trend.cacheablePrefixTokensEstimate}`,
      trend.prefixIdentities.length ? `prefix_identities=${trend.prefixIdentities.join(", ")}` : undefined,
      trend.changedSections.length ? `changed_sections=${trend.changedSections.join(", ")}` : undefined,
      trend.changed.length ? `changed=${trend.changed.join(", ")}` : undefined,
      Object.keys(trend.missReasons).length ? `miss_reasons=${Object.entries(trend.missReasons).sort(([left], [right]) => left.localeCompare(right)).map(([key, value]) => `${key}:${value}`).join(", ")}` : undefined,
      `normalized_miss_reasons=${formatNormalizedMissReasons(trend.normalizedMissReasons)}`,
      Object.keys(trend.diagnostics).length ? `diagnostics=${Object.entries(trend.diagnostics).sort(([left], [right]) => left.localeCompare(right)).map(([key, value]) => `${key}:${value}`).join(", ")}` : undefined
    ] : []),
    ...(cacheImpact ? [
      "",
      formatSwarmContextCacheImpact(cacheImpact)
    ] : []),
    "",
    "JSON",
    JSON.stringify({ fact, roi, trend: trendJson, cacheImpact }, null, 2)
  ].filter((line): line is string => line !== undefined);
  return lines.join("\n");
}

export function formatPromptCacheInline(status: ResultCardPromptCacheStatus | undefined): string | undefined {
  if (!status) {
    return undefined;
  }
  const fact = cacheFactFromStatus(status);
  const roi = buildPromptCacheRoi(promptCacheTrendFromResultCardCache(status));
  const rates = formatPromptCacheRates({ hitRate: fact.hitRate, writeRate: fact.writeRate });
  const changedSections = fact.changedSections.length ? ` sections ${fact.changedSections.join(",")}` : "";
  const visibleReason = fact.missReason ?? fact.normalizedMissReason;
  const missReason = visibleReason ? ` reason ${visibleReason}` : "";
  const normalized = fact.normalizedMissReason && fact.normalizedMissReason !== visibleReason
    ? ` normalized ${fact.normalizedMissReason}`
    : "";
  const prefix = fact.prefixIdentity ? ` prefix ${fact.prefixIdentity}` : "";
  const diagnostics = safeCacheDiagnosticText(status.diagnostics);
  const roiInline = formatPromptCacheRoiInline(roi);
  return `cache:${fact.status}${rates ? ` ${rates}` : ""} ${fact.outcome}${missReason}${normalized}${changedSections}${prefix}${roiInline ? ` ${roiInline}` : ""}${diagnostics ? ` ${diagnostics}` : ""}`;
}

function formatPromptCacheRates(status: Pick<PromptCacheRuntimeStatus, "hitRate" | "writeRate">): string {
  return [
    typeof status.hitRate === "number" ? `hit ${Math.round(status.hitRate * 100)}%` : undefined,
    typeof status.writeRate === "number" ? `write ${Math.round(status.writeRate * 100)}%` : undefined
  ].filter(Boolean).join(", ");
}
