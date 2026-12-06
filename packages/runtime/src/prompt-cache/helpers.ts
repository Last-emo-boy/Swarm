import { createHash } from "node:crypto";
import type { CacheFact, CacheMissReason, CacheRoiPrice, CacheRoiTrendLike, PromptCacheRuntimeStatus, PromptCacheSloEvaluation, PromptCacheTrend, ResultCardPromptCacheStatus, SwarmCacheContextKind, SwarmCacheImpactDimension, SwarmContextCacheBlock, SwarmContextCacheImpactSegment } from "./types.js";

export function promptCacheTrendOutcome(status: ResultCardPromptCacheStatus): NonNullable<PromptCacheRuntimeStatus["outcome"]> {
  if (status.outcome) {
    return status.outcome;
  }
  if (status.status === "new_scope") {
    return "warming";
  }
  if (status.status === "changed" || status.status === "cache_miss" || status.changed?.length) {
    return "miss";
  }
  if (status.status === "expected_empty_cache" || status.cacheMode === "off" || status.cacheMode === "disabled") {
    return "bypass";
  }
  if (
    (typeof status.hitRate === "number" && status.hitRate > 0)
    || (typeof status.cachedInputTokens === "number" && status.cachedInputTokens > 0)
    || status.status === "stable"
    || status.status === "cache_hit"
  ) {
    return "hit";
  }
  return "unknown";
}

export function normalizeCacheMissReason(
  status: ResultCardPromptCacheStatus,
  outcome: PromptCacheRuntimeStatus["outcome"] | "unknown"
): CacheMissReason | undefined {
  const raw = status.missReason ?? status.status;
  if (outcome === "hit") {
    return undefined;
  }
  if (status.status === "new_scope" || raw === "first_call") {
    return "cold_start";
  }
  if (status.changed?.length || status.changedSections?.length || /^changed_/i.test(raw ?? "")) {
    return "prefix_drift";
  }
  if (
    typeof status.cacheablePrefixTokensEstimate === "number" &&
    typeof status.minimumCacheableTokens === "number" &&
    status.cacheablePrefixTokensEstimate < status.minimumCacheableTokens
  ) {
    return "context_overflow";
  }
  if (status.cacheMode === "off" || status.cacheMode === "disabled" || status.cacheMode === "none" || status.status === "expected_empty_cache") {
    return "provider_unsupported";
  }
  if (raw === "provider_no_cache" || status.status === "cache_miss") {
    return "provider_omitted_usage";
  }
  if (outcome === "miss") {
    return "unknown";
  }
  return undefined;
}

export function promptCachePrefixIdentity(status: ResultCardPromptCacheStatus): string | undefined {
  const source = [
    status.providerId,
    status.model,
    status.purpose,
    status.cacheMode,
    status.promptCacheScope,
    status.promptCacheKey
  ].filter((item): item is string => typeof item === "string" && item.trim().length > 0).join("\u0000");
  if (!source) {
    return undefined;
  }
  return `pcx:${createHash("sha256").update(source).digest("hex").slice(0, 12)}`;
}

export function cacheImpactSegment(
  block: SwarmContextCacheBlock,
  phase: SwarmContextCacheImpactSegment["phase"],
  index: number
): SwarmContextCacheImpactSegment {
  const id = safeCacheIdentifier(block.id, `segment_${index}`);
  const hashSource = block.hash ?? block.content ?? block.id;
  const tokens = positiveTokenCount(block.tokens) || estimateCacheImpactTokens(block.content ?? block.hash ?? block.id);
  return {
    segment_id: id,
    kind: block.kind,
    phase,
    content_hash: cacheImpactHash("sch", hashSource),
    tokens,
    retained: true,
    protected: block.protected === true || block.kind === "user_objective" || block.kind === "active_task",
    changed: block.changed === true,
    actor_id: safeCacheText(block.actorId),
    reason: safeCacheText(block.reason)
  };
}

export function applyContextBudget(
  dynamicSegments: SwarmContextCacheImpactSegment[],
  contextBudgetTokens: number | undefined,
  stableSegments: SwarmContextCacheImpactSegment[]
): SwarmContextCacheImpactSegment[] {
  if (typeof contextBudgetTokens !== "number" || !Number.isFinite(contextBudgetTokens) || contextBudgetTokens <= 0) {
    return dynamicSegments.map((segment) => ({ ...segment, retained: true }));
  }
  const stableTokens = stableSegments.reduce((sum, segment) => sum + segment.tokens, 0);
  let remaining = Math.max(0, Math.floor(contextBudgetTokens) - stableTokens);
  const retainedIds = new Set<string>();
  const protectedSegments = dynamicSegments.filter((segment) => segment.protected);
  for (const segment of protectedSegments) {
    retainedIds.add(segment.segment_id);
    remaining -= segment.tokens;
  }
  if (remaining > 0) {
    for (const segment of [...dynamicSegments].reverse()) {
      if (retainedIds.has(segment.segment_id)) {
        continue;
      }
      if (segment.tokens <= remaining) {
        retainedIds.add(segment.segment_id);
        remaining -= segment.tokens;
      }
    }
  }
  return dynamicSegments.map((segment) => ({ ...segment, retained: retainedIds.has(segment.segment_id) }));
}

export function shouldForceDynamic(kind: SwarmCacheContextKind): boolean {
  return kind === "actor_state" || kind === "mailbox" || kind === "task_local";
}

export function cacheImpactChangedDimensions(input: {
  segments: SwarmContextCacheImpactSegment[];
  changedSections: string[];
  missReasons: string[];
}): SwarmCacheImpactDimension[] {
  const dimensions = new Set<SwarmCacheImpactDimension>();
  for (const segment of input.segments) {
    if (!segment.changed) {
      continue;
    }
    dimensions.add(cacheImpactDimensionForKind(segment.kind));
  }
  for (const section of input.changedSections) {
    dimensions.add(cacheImpactDimensionForChangedToken(section));
  }
  for (const reason of input.missReasons) {
    dimensions.add(cacheImpactDimensionForChangedToken(reason));
  }
  dimensions.delete("unknown");
  if (dimensions.size === 0 && (input.changedSections.length > 0 || input.missReasons.length > 0)) {
    dimensions.add("unknown");
  }
  return [...dimensions].sort();
}

function cacheImpactDimensionForKind(kind: SwarmCacheContextKind): SwarmCacheImpactDimension {
  if (kind === "actor_context" || kind === "actor_state") {
    return "actor";
  }
  if (kind === "mailbox") {
    return "mailbox";
  }
  if (kind === "tool_schema") {
    return "schema";
  }
  if (kind === "system" || kind === "provider_prefix") {
    return "stable_prefix";
  }
  if (kind === "shared_context" || kind === "artifact_summary" || kind === "user_objective" || kind === "active_task" || kind === "task_local") {
    return "context";
  }
  return "unknown";
}

function cacheImpactDimensionForChangedToken(value: string): SwarmCacheImpactDimension {
  const normalized = value.toLowerCase();
  if (normalized.includes("tool") || normalized.includes("schema")) {
    return "schema";
  }
  if (normalized.includes("mailbox")) {
    return "mailbox";
  }
  if (normalized.includes("actor") || normalized.includes("volatile")) {
    return "actor";
  }
  if (normalized.includes("workspace") || normalized.includes("context") || normalized.includes("task") || normalized.includes("objective")) {
    return "context";
  }
  if (normalized.includes("system") || normalized.includes("prefix") || normalized.includes("cacheable")) {
    return "stable_prefix";
  }
  return "unknown";
}

export function cacheImpactReasons(
  dimensions: SwarmCacheImpactDimension[],
  segments: SwarmContextCacheImpactSegment[],
  missReasons: string[]
): string[] {
  const droppedProtected = segments.filter((segment) => segment.protected && !segment.retained).map((segment) => segment.segment_id);
  return uniqueStrings([
    ...missReasons.map((reason) => `miss_reason=${safeCacheText(reason) ?? "unknown"}`),
    dimensions.includes("schema") ? "tool schema changed before the cache boundary" : undefined,
    dimensions.includes("context") ? "shared or task context changed across repeated calls" : undefined,
    dimensions.includes("actor") ? "actor runtime state should stay behind the cache boundary" : undefined,
    dimensions.includes("mailbox") ? "mailbox payload should remain dynamic and uncached" : undefined,
    dimensions.includes("stable_prefix") ? "stable prefix identity changed" : undefined,
    droppedProtected.length ? `protected context dropped: ${droppedProtected.join(", ")}` : undefined
  ]);
}

export function cacheImpactRecommendations(
  dimensions: SwarmCacheImpactDimension[],
  dynamicSegments: SwarmContextCacheImpactSegment[]
): string[] {
  const hasDroppedProtected = dynamicSegments.some((segment) => segment.protected && !segment.retained);
  return uniqueStrings([
    dimensions.includes("schema")
      ? "Keep tool schemas and ordering deterministic for the same route."
      : undefined,
    dimensions.includes("context")
      ? "Keep reusable shared summaries stable and move task-local retrieval behind the cache boundary."
      : undefined,
    dimensions.includes("actor")
      ? "Exclude actor heartbeat, status, and turn counters from the stable prefix."
      : undefined,
    dimensions.includes("mailbox")
      ? "Keep mailbox payloads in the dynamic suffix so delivery changes do not churn the prefix."
      : undefined,
    hasDroppedProtected
      ? "Increase context budget or reduce volatile tail size so user objective and active task remain available."
      : undefined
  ]);
}

export function hashSegments(prefix: string, segments: SwarmContextCacheImpactSegment[]): string | undefined {
  const retained = segments.filter((segment) => segment.retained);
  if (retained.length === 0) {
    return undefined;
  }
  const source = retained
    .map((segment) => `${segment.segment_id}\u0000${segment.kind}\u0000${segment.content_hash}`)
    .join("\u0001");
  return cacheImpactHash(prefix, source);
}

export function groupedSegmentHashes(
  prefix: string,
  segments: SwarmContextCacheImpactSegment[],
  groupBy: (segment: SwarmContextCacheImpactSegment) => string
): Record<string, string> {
  const groups = new Map<string, SwarmContextCacheImpactSegment[]>();
  for (const segment of segments.filter((item) => item.retained)) {
    const group = safeCacheIdentifier(groupBy(segment), "unknown");
    groups.set(group, [...(groups.get(group) ?? []), segment]);
  }
  return Object.fromEntries([...groups.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([group, groupSegments]) => [group, hashSegments(prefix, groupSegments) ?? cacheImpactHash(prefix, group)]));
}

export function formatCacheImpactMap(value: Record<string, string>): string {
  return Object.entries(value)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, hash]) => `${key}:${hash}`)
    .join(", ");
}

export function formatCacheImpactSegments(segments: SwarmContextCacheImpactSegment[]): string {
  return segments.map((segment) => [
    segment.segment_id,
    segment.kind,
    segment.retained ? "kept" : "dropped",
    segment.protected ? "protected" : undefined,
    segment.changed ? "changed" : undefined
  ].filter(Boolean).join(":")).join(", ");
}

function cacheImpactHash(prefix: string, value: string): string {
  return `${prefix}:${createHash("sha256").update(value).digest("hex").slice(0, 12)}`;
}

function safeCacheIdentifier(value: string | undefined, fallback: string): string {
  const text = safeCacheText(value)?.replace(/[^A-Za-z0-9_.:-]+/g, "_").replace(/^_+|_+$/g, "");
  return text ? text.slice(0, 80) : fallback;
}

function estimateCacheImpactTokens(value: string | undefined): number {
  return value ? Math.max(1, Math.ceil(Buffer.byteLength(value, "utf8") / 4)) : 0;
}

export function positiveTokenCount(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export function safeCacheText(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  const redacted = value
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "sk-REDACTED")
    .replace(/\b(api[_-]?key|apikey|token|secret|password)\s*[:=]\s*["']?[^"'\s,;]+/gi, "$1=REDACTED")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi, "Bearer REDACTED")
    .replace(/(authorization\s*[:=]\s*)["']?Bearer\s+[^"'\s,;]+/gi, "$1Bearer REDACTED")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!redacted) {
    return undefined;
  }
  return redacted.length > 240 ? `${redacted.slice(0, 237)}...` : redacted;
}

export function safeCacheDiagnosticText(value: string | undefined): string | undefined {
  const redacted = safeCacheText(value);
  if (!redacted || redacted.length > 120 || /raw prompt|system prompt|user prompt/i.test(redacted)) {
    return undefined;
  }
  return redacted;
}

export function safeCacheList(values: string[] | undefined): string[] {
  return [...new Set((values ?? []).map(safeCacheText).filter((item): item is string => Boolean(item)))].sort();
}

export function emptyNormalizedMissReasonCounts(): Record<CacheMissReason, number> {
  return {
    cold_start: 0,
    prefix_drift: 0,
    context_overflow: 0,
    provider_unsupported: 0,
    provider_omitted_usage: 0,
    unknown: 0
  };
}

export function minPositive(values: number[]): number | undefined {
  const positives = values.filter((value) => Number.isFinite(value) && value > 0);
  return positives.length ? Math.min(...positives) : undefined;
}

export function clampRatio(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(1, value));
}

export function estimateSavedCost(savedTokens: number, price: CacheRoiPrice | undefined): number | undefined {
  if (!price || !Number.isFinite(price.input_per_mtok) || price.input_per_mtok <= 0) {
    return undefined;
  }
  const cachedInputPerMTok = Number.isFinite(price.cached_input_per_mtok)
    ? Math.max(0, price.cached_input_per_mtok ?? 0)
    : 0;
  const savedPerMTok = Math.max(0, price.input_per_mtok - cachedInputPerMTok);
  return Number(((savedTokens / 1_000_000) * savedPerMTok).toFixed(6));
}

export function roiMissReasons(trend: CacheRoiTrendLike): Record<CacheMissReason, number> {
  const reasons = { ...trendNormalizedMissReasons(trend) };
  if (trendFacts(trend).length === 0 && trendCacheableCalls(trend) > 0 && Object.values(reasons).every((count) => count === 0)) {
    reasons.unknown = trendCacheableCalls(trend);
  }
  return reasons;
}

export function cachePolicyRecommendations(
  trend: CacheRoiTrendLike,
  missReasons: Record<CacheMissReason, number>,
  stablePrefixRatio: number | undefined
): string[] {
  return uniqueStrings([
    trend.source === "none"
      ? "Capture provider usage before tuning cache ROI."
      : undefined,
    trend.source === "result_card_fallback"
      ? "Prefer provider usage telemetry over result-card fallback when comparing cache ROI."
      : undefined,
    missReasons.cold_start > 0
      ? "Repeat the same route, model, cache key, and stable prefix to separate cold-start warming from real misses."
      : undefined,
    missReasons.prefix_drift > 0
      ? "Keep system text, tool schemas, model, cache key, and stable workspace context deterministic before the cache boundary."
      : undefined,
    missReasons.context_overflow > 0
      ? "Move durable system, tool, and workspace blocks ahead of the cache boundary and keep volatile retrieval later."
      : undefined,
    missReasons.provider_unsupported > 0
      ? "Use a cache-capable provider/model or disable cache ROI expectations for this route."
      : undefined,
    missReasons.provider_omitted_usage > 0
      ? "Inspect provider cache support, response usage fields, model compatibility, and TTL before trusting hit-rate metrics."
      : undefined,
    missReasons.unknown > 0
      ? "Add provider-normalized cache diagnostics so every miss has an enum reason."
      : undefined,
    typeof trendHitRate(trend) === "number" && trendCacheableCalls(trend) >= 2 && trendHitRate(trend)! < 0.3
      ? "Reduce volatile prompt segments before the cache boundary; current repeated-call hit rate is low."
      : undefined,
    typeof stablePrefixRatio === "number" && stablePrefixRatio < 0.35 && trendTotalInputWithCacheTokens(trend) > 0
      ? "Increase the stable-prefix share of total input so cacheable context contributes meaningful savings."
      : undefined
  ].filter((item): item is string => Boolean(item)));
}

export function promptCacheSloState(
  trend: PromptCacheTrend,
  status: PromptCacheSloEvaluation["status"]
): PromptCacheSloEvaluation["state"] {
  if (status === "fail") {
    return "degraded";
  }
  if (trend.source === "none" || trend.calls === 0) {
    return "unknown";
  }
  if (trend.bypassCalls > 0 && trend.hitCalls === 0 && trend.missCalls === 0) {
    return "bypassed";
  }
  if (trend.warmingCalls > 0 && trend.hitCalls === 0 && trend.missCalls === 0) {
    return "warming";
  }
  if (trend.hitCalls > 0 && trend.missCalls === 0) {
    return "stable";
  }
  if (trend.hitCalls > 0 && typeof trend.hitRate === "number" && trend.hitRate > 0) {
    return "stable";
  }
  return "unknown";
}

export function formatPromptCacheSloSummary(input: Pick<PromptCacheSloEvaluation, "status" | "state" | "source" | "failures" | "metrics">): string {
  const missReasons = Object.entries(input.metrics.missReasons)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}:${value}`)
    .join(",");
  const normalizedMissReasons = formatNormalizedMissReasons(input.metrics.normalizedMissReasons);
  const prefixIdentities = input.metrics.prefixIdentities.slice(0, 4).join(",");
  const base = [
    `cache_slo=${input.status}`,
    `state=${input.state}`,
    `source=${input.source}`,
    `calls=${input.metrics.calls}`,
    `hit_tokens=${input.metrics.hitTokens}`,
    `cacheable_tokens=${input.metrics.cacheableTokens}`,
    `write_tokens=${input.metrics.writeTokens}`,
    `hit_rate=${formatRateForSlo(input.metrics.hitRate)}`,
    `estimated_savings_tokens=${input.metrics.estimatedSavingsTokens}`,
    `changed_prefix_misses=${input.metrics.changedPrefixMisses}`,
    `unexplained_miss_rate=${formatRateForSlo(input.metrics.unexplainedMissRate)}`,
    `fallback_calls=${input.metrics.fallbackCalls}`,
    `provider_usage_missing=${input.metrics.providerUsageMissingCalls}`,
    typeof input.metrics.minCacheablePrefixTokens === "number" ? `min_cacheable_prefix_tokens=${input.metrics.minCacheablePrefixTokens}` : undefined,
    normalizedMissReasons ? `normalized_miss_reasons=${normalizedMissReasons}` : undefined,
    prefixIdentities ? `prefix_identities=${prefixIdentities}` : undefined,
    missReasons ? `miss_reasons=${missReasons}` : undefined
  ].filter(Boolean).join(" ");
  return input.failures.length ? `${base} failures=${input.failures.join("; ")}` : base;
}

export function formatNormalizedMissReasons(reasons: Record<CacheMissReason, number>): string {
  return Object.entries(reasons)
    .filter((entry): entry is [CacheMissReason, number] => entry[1] > 0)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}:${value}`)
    .join(", ");
}

export function formatRateForSlo(value: number | undefined): string {
  return typeof value === "number" ? `${Math.round(value * 100)}%` : "n/a";
}

function uniqueStrings(values: Array<string | undefined>): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)).map((value) => value.trim()).filter(Boolean))];
}

export function formatCost(value: number): string {
  return value.toFixed(6).replace(/\.?0+$/, "");
}

function trendValue(trend: CacheRoiTrendLike, camelKey: string, snakeKey: string): unknown {
  const record = trend as Record<string, unknown>;
  return record[camelKey] ?? record[snakeKey];
}

function trendNumber(trend: CacheRoiTrendLike, camelKey: string, snakeKey: string): number | undefined {
  const value = trendValue(trend, camelKey, snakeKey);
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function trendRequiredNumber(trend: CacheRoiTrendLike, camelKey: string, snakeKey: string): number {
  return trendNumber(trend, camelKey, snakeKey) ?? 0;
}

function trendFacts(trend: CacheRoiTrendLike): CacheFact[] {
  const value = trendValue(trend, "facts", "facts");
  return Array.isArray(value) ? value.filter((item): item is CacheFact => Boolean(item)) : [];
}

function trendNormalizedMissReasons(trend: CacheRoiTrendLike): Record<CacheMissReason, number> {
  const value = trendValue(trend, "normalizedMissReasons", "normalized_miss_reasons");
  if (!isRecord(value)) {
    return emptyNormalizedMissReasonCounts();
  }
  return {
    cold_start: numberFromRecord(value, "cold_start"),
    prefix_drift: numberFromRecord(value, "prefix_drift"),
    context_overflow: numberFromRecord(value, "context_overflow"),
    provider_unsupported: numberFromRecord(value, "provider_unsupported"),
    provider_omitted_usage: numberFromRecord(value, "provider_omitted_usage"),
    unknown: numberFromRecord(value, "unknown")
  };
}

function trendHitRate(trend: CacheRoiTrendLike): number | undefined {
  return trendNumber(trend, "hitRate", "hit_rate");
}

function trendCacheableCalls(trend: CacheRoiTrendLike): number {
  return trendRequiredNumber(trend, "cacheableCalls", "cacheable_calls");
}

export function trendCachedInputTokens(trend: CacheRoiTrendLike): number {
  return trendRequiredNumber(trend, "cachedInputTokens", "cached_input_tokens");
}

export function trendTotalInputWithCacheTokens(trend: CacheRoiTrendLike): number {
  return trendRequiredNumber(trend, "totalInputWithCacheTokens", "total_input_with_cache_tokens");
}

function trendCacheCreationInputTokens(trend: CacheRoiTrendLike): number {
  return trendRequiredNumber(trend, "cacheCreationInputTokens", "cache_creation_input_tokens");
}

export function trendUncachedInputTokens(trend: CacheRoiTrendLike): number {
  const explicit = trendNumber(trend, "uncachedInputTokens", "uncached_input_tokens");
  if (typeof explicit === "number") {
    return explicit;
  }
  const total = trendTotalInputWithCacheTokens(trend);
  const hit = trendCachedInputTokens(trend);
  return Math.max(0, total - hit);
}

export function trendCacheablePrefixTokensEstimate(trend: CacheRoiTrendLike): number {
  return trendRequiredNumber(trend, "cacheablePrefixTokensEstimate", "cacheable_prefix_tokens_estimate");
}

export function trendEstimatedSavingsTokens(trend: CacheRoiTrendLike): number {
  const explicit = trendNumber(trend, "estimatedSavingsTokens", "estimated_savings_tokens");
  return typeof explicit === "number" ? explicit : trendCachedInputTokens(trend);
}

function numberFromRecord(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function analyzePromptCacheUsage(input: {
  status: string;
  changed: string[];
  changedSections: string[];
  missReason?: string;
  hitRate?: number;
  cacheMode?: string;
  cacheablePrefixTokensEstimate?: number;
  minimumCacheableTokens?: number;
  cachedInputTokens?: number;
  totalInputWithCacheTokens?: number;
}): Pick<PromptCacheRuntimeStatus, "outcome" | "reason" | "recommendation"> {
  if (!input.cacheMode || input.cacheMode === "off" || input.cacheMode === "disabled") {
    return {
      outcome: "bypass",
      reason: "prompt cache is disabled for this request",
      recommendation: "Enable prompt cache or set stable cacheable prompt blocks before tuning hit rate."
    };
  }
  if (
    typeof input.cacheablePrefixTokensEstimate === "number" &&
    typeof input.minimumCacheableTokens === "number" &&
    input.cacheablePrefixTokensEstimate < input.minimumCacheableTokens
  ) {
    return {
      outcome: "bypass",
      reason: `cacheable prefix is below provider threshold (${input.cacheablePrefixTokensEstimate}/${input.minimumCacheableTokens} tokens)`,
      recommendation: "Move stable system, tool, and workspace context into the cacheable prefix or expect no provider-side cache."
    };
  }
  if (input.status === "changed" || input.changed.length > 0) {
    if (input.changedSections.length > 0) {
      return {
        outcome: "miss",
        reason: `stable prefix changed: ${input.changedSections.slice(0, 4).join(", ")}`,
        recommendation: cacheRecommendationForMissReason(input.missReason)
      };
    }
    return {
      outcome: "miss",
      reason: input.missReason ? `miss_reason=${input.missReason}` : `stable prefix changed: ${input.changed.slice(0, 4).join(", ") || "unknown field"}`,
      recommendation: cacheRecommendationForMissReason(input.missReason)
    };
  }
  if (input.status === "new_scope") {
    return {
      outcome: "warming",
      reason: "first request for this cache scope",
      recommendation: "Run the same route/model/cache key again to measure the second-turn hit rate."
    };
  }
  if (input.status === "cache_miss" || (typeof input.cachedInputTokens === "number" && input.cachedInputTokens <= 0)) {
    return {
      outcome: "miss",
      reason: input.missReason ? `miss_reason=${input.missReason}` : "provider reported no cached input tokens for an otherwise cacheable request",
      recommendation: input.missReason
        ? cacheRecommendationForMissReason(input.missReason)
        : "Check provider cache support, model compatibility, TTL, and whether the same prompt prefix was reused."
    };
  }
  if (typeof input.hitRate === "number" && input.hitRate > 0) {
    return {
      outcome: "hit",
      reason: `${Math.round(input.hitRate * 100)}% of input tokens were served from cache`,
      recommendation: input.hitRate < 0.5
        ? "Increase stable-prefix size and reduce per-turn changes before the cache boundary."
        : "Cache is working; keep the stable prefix and cache key unchanged."
    };
  }
  if (input.status === "expected_empty_cache") {
    return {
      outcome: "bypass",
      reason: "request is too small or otherwise expected to skip provider cache",
      recommendation: "Only tune cache for prompts above the provider minimum cacheable token threshold."
    };
  }
  if (typeof input.totalInputWithCacheTokens === "number" && input.totalInputWithCacheTokens > 0) {
    return {
      outcome: "unknown",
      reason: "usage was recorded but provider did not expose cache hit tokens",
      recommendation: "Inspect raw provider usage and cache diagnostics for this model/provider."
    };
  }
  return {
    outcome: "unknown",
    reason: "no provider cache usage has been recorded yet",
    recommendation: "Send a model request, then inspect /debug cache or the result card cache row."
  };
}

function cacheRecommendationForMissReason(missReason: string | undefined): string {
  if (missReason === "changed_tools") {
    return "Keep tool schemas and allowed-tool ordering deterministic across turns.";
  }
  if (missReason === "changed_workspace") {
    return "Keep stable workspace summaries deterministic and move volatile git/recent-file state behind the cache boundary.";
  }
  if (missReason === "changed_system") {
    return "Keep stable system text, model, and cache policy unchanged across turns.";
  }
  if (missReason === "changed_task" || missReason === "changed_context") {
    return "Keep reusable context before the cache boundary and move task-specific or volatile context later in the prompt.";
  }
  if (missReason === "provider_no_cache") {
    return "Check provider cache support, model compatibility, TTL, and whether the same prompt prefix was reused.";
  }
  return "Keep tool schemas, stable system text, model, cache key, and long-lived workspace context unchanged across turns.";
}
