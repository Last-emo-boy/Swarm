import type { RunMode, RunSandboxMode } from "../execution-router.js";
import type { ExecutionResult } from "../orchestrator.js";
import type { ProviderUsageReport } from "@swarm/providers";
import { buildPromptCacheRoi, swarmCacheImpactFromUsage, evaluatePromptCacheSlo, promptCacheTrendFromResultCardCache, promptCacheTrendFromUsage, type CacheFact, type CacheRoi, type SwarmContextCacheImpact, type SwarmContextCacheImpactSegment, type PromptCacheSloEvaluation, type PromptCacheTrend } from "../prompt-cache-status.js";
import type { ProtocolReplayDiff } from "../protocol-replay.js";
import type { CapturedRuntimeEvent, HeadlessMcpConfig, HeadlessOperation, HeadlessPermissionMode, HeadlessPromptCacheFact, HeadlessPromptCacheImpact, HeadlessPromptCacheImpactSegment, HeadlessPromptCacheRoi, HeadlessPromptCacheSlo, HeadlessPromptCacheTrend, HeadlessPromptCustomization, HeadlessRunBudget, HeadlessTelemetry, HeadlessToolPolicy, ParityReleaseGateSummary } from "./types.js";
import { byteLength, extractSessionId, SWARM_VERSION } from "./helpers.js";

export function buildHeadlessTelemetry(input: {
  objective: string;
  workspace: string;
  mode: RunMode;
  permissionMode?: HeadlessPermissionMode;
  sandboxMode?: RunSandboxMode;
  operation?: HeadlessOperation;
  resumeSessionId?: string;
  budget?: HeadlessRunBudget;
  toolPolicy?: HeadlessToolPolicy;
  additionalReadDirectories?: string[];
  promptCustomization?: HeadlessPromptCustomization;
  mcpConfig?: HeadlessMcpConfig;
  activatedSkills?: string[];
  startedAt: string;
  endedAt: string;
  durationMs: number;
  capturedEvents: CapturedRuntimeEvent[];
  result?: ExecutionResult;
  error?: Error;
  protocolReplayDiff?: ProtocolReplayDiff;
  releaseGate?: ParityReleaseGateSummary;
}): HeadlessTelemetry {
  const eventCounts: Record<string, number> = {};
  const providerModels = new Set<string>();
  const providerIds = new Set<string>();
  const purposes = new Set<string>();
  const promptCacheDiagnostics: Record<string, number> = {};
  const providerUsages: ProviderUsageReport[] = [];
  const usageTotals = {
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationInputTokens: 0,
    uncachedInputTokens: 0,
    totalInputWithCacheTokens: 0,
    cacheablePrefixEstimate: 0
  };
  const toolResults = { total: 0, success: 0, partial: 0, failed: 0 };
  const approvals = { total: 0, pending: 0, approved: 0, denied: 0 };
  const workers = { spawned: 0, completed: 0, failed: 0, stopped: 0 };

  for (const captured of input.capturedEvents) {
    eventCounts[captured.event.type] = (eventCounts[captured.event.type] ?? 0) + 1;
    if (captured.event.type === "agent_spawn_decision") {
      workers.spawned += 1;
    } else if (captured.event.type === "agent_run_completed") {
      workers.completed += 1;
    } else if (captured.event.type === "worker") {
      if (captured.event.status === "failed") {
        workers.failed += 1;
      } else if (captured.event.status === "stopped") {
        workers.stopped += 1;
      }
    } else if (captured.event.type === "approval") {
      approvals.total += 1;
      approvals[captured.event.status] += 1;
    } else if (captured.event.type === "tool_result") {
      toolResults.total += 1;
      toolResults[captured.event.status ?? "success"] += 1;
    } else if (captured.event.type === "provider_usage") {
      const usage = captured.event.usage;
      providerUsages.push(usage);
      usageTotals.calls += 1;
      if (usage.providerId) {
        providerIds.add(usage.providerId);
      }
      if (usage.model) {
        providerModels.add(usage.model);
      }
      if (usage.purpose) {
        purposes.add(usage.purpose);
      }
      usageTotals.inputTokens += usage.inputTokens ?? 0;
      usageTotals.outputTokens += usage.outputTokens ?? 0;
      usageTotals.cachedInputTokens += usage.cachedInputTokens ?? 0;
      usageTotals.cacheCreationInputTokens += usage.cacheCreationInputTokens ?? 0;
      usageTotals.uncachedInputTokens += usage.uncachedInputTokens ?? 0;
      usageTotals.totalInputWithCacheTokens += usage.totalInputWithCacheTokens ?? 0;
      usageTotals.cacheablePrefixEstimate += usage.cacheablePrefixTokensEstimate ?? 0;
      if (usage.promptCacheDiagnostics) {
        const status = usage.promptCacheDiagnostics.status;
        promptCacheDiagnostics[status] = (promptCacheDiagnostics[status] ?? 0) + 1;
      }
    }
  }
  if (usageTotals.calls === 0) {
    const cache = input.result?.result_card?.cache;
    if (cache && (cache.providerId || cache.model || typeof cache.totalInputWithCacheTokens === "number" || typeof cache.cachedInputTokens === "number")) {
      usageTotals.calls = 1;
      if (cache.providerId) {
        providerIds.add(cache.providerId);
      }
      if (cache.model) {
        providerModels.add(cache.model);
      }
      if (cache.purpose) {
        purposes.add(cache.purpose);
      }
      usageTotals.cachedInputTokens += cache.cachedInputTokens ?? 0;
      usageTotals.cacheCreationInputTokens += cache.cacheCreationInputTokens ?? 0;
      usageTotals.totalInputWithCacheTokens += cache.totalInputWithCacheTokens ?? 0;
      usageTotals.inputTokens += cache.totalInputWithCacheTokens ?? 0;
      usageTotals.uncachedInputTokens += typeof cache.totalInputWithCacheTokens === "number" && typeof cache.cachedInputTokens === "number"
        ? Math.max(0, cache.totalInputWithCacheTokens - cache.cachedInputTokens)
        : 0;
      usageTotals.cacheablePrefixEstimate += cache.cacheablePrefixTokensEstimate ?? 0;
      if (cache.status) {
        promptCacheDiagnostics[cache.status] = (promptCacheDiagnostics[cache.status] ?? 0) + 1;
      }
    }
  }
  const cacheTrend = providerUsages.length > 0
    ? promptCacheTrendFromUsage(providerUsages)
    : promptCacheTrendFromResultCardCache(input.result?.result_card?.cache);
  const cacheSlo = evaluatePromptCacheSlo(cacheTrend);
  const cacheRoi = buildPromptCacheRoi(cacheTrend);
  const cacheImpact = swarmCacheImpactFromUsage(providerUsages, input.result?.result_card?.cache);

  const outcome = input.result?.outcome;
  const final = input.result ? {
    content_bytes: byteLength(input.result.content),
    content_lines: input.result.content.split(/\r?\n/).length,
    changed_files: outcome?.changed_files ?? [],
    tests_run: outcome?.tests_run ?? [],
    intermediate_artifacts: outcome?.intermediate_artifacts ?? [],
    final_summary: outcome?.final_summary,
    artifact_path: input.result.artifact_path
  } : undefined;

  return {
    schema_version: "swarm.telemetry.v1",
    swarm_version: SWARM_VERSION,
    objective: input.objective,
    workspace: input.workspace,
    mode: input.mode,
    permission_mode: input.permissionMode,
    sandbox_mode: input.sandboxMode,
    operation: input.operation,
    resume_session_id: input.resumeSessionId,
    budget: input.budget,
    tool_policy: input.toolPolicy,
    additional_read_directories: input.additionalReadDirectories,
    prompt_customization: input.promptCustomization,
    mcp_config: input.mcpConfig,
    activated_skills: input.activatedSkills,
    started_at: input.startedAt,
    ended_at: input.endedAt,
    duration_ms: input.durationMs,
    status: input.result?.status ?? (input.error ? "failed" : "completed"),
    session_id: input.result?.session_id ?? extractSessionId(input.capturedEvents),
    event_counts: eventCounts,
    tool_results: toolResults,
    approvals,
    workers,
    llm: {
      calls: usageTotals.calls,
      providers: [...providerIds].sort(),
      models: [...providerModels].sort(),
      purposes: [...purposes].sort(),
      input_tokens: usageTotals.inputTokens,
      output_tokens: usageTotals.outputTokens,
      cached_input_tokens: usageTotals.cachedInputTokens,
      cache_creation_input_tokens: usageTotals.cacheCreationInputTokens,
      uncached_input_tokens: usageTotals.uncachedInputTokens,
      total_input_with_cache_tokens: usageTotals.totalInputWithCacheTokens,
      cache_hit_rate: usageTotals.totalInputWithCacheTokens > 0
        ? usageTotals.cachedInputTokens / usageTotals.totalInputWithCacheTokens
        : undefined,
      cache_write_rate: usageTotals.totalInputWithCacheTokens > 0
        ? usageTotals.cacheCreationInputTokens / usageTotals.totalInputWithCacheTokens
        : undefined,
      cacheable_prefix_estimate: usageTotals.cacheablePrefixEstimate,
      prompt_cache_diagnostics: promptCacheDiagnostics,
      cache_roi: headlessPromptCacheRoi(cacheRoi),
      cache_impact: headlessPromptCacheImpact(cacheImpact),
      cache_trend: headlessPromptCacheTrend(cacheTrend),
      cache_slo: headlessPromptCacheSlo(cacheSlo)
    },
    outcome: input.result?.outcome,
    final,
    protocol_replay_diff: input.protocolReplayDiff,
    release_gate: input.releaseGate,
    error: input.error ? { message: input.error.message } : undefined
  };
}

function headlessPromptCacheTrend(trend: PromptCacheTrend): HeadlessPromptCacheTrend {
  return {
    source: trend.source,
    calls: trend.calls,
    cacheable_calls: trend.cacheableCalls,
    hit_calls: trend.hitCalls,
    miss_calls: trend.missCalls,
    warming_calls: trend.warmingCalls,
    bypass_calls: trend.bypassCalls,
    unknown_calls: trend.unknownCalls,
    hit_rate: trend.hitRate,
    write_rate: trend.writeRate,
    cached_input_tokens: trend.cachedInputTokens,
    total_input_with_cache_tokens: trend.totalInputWithCacheTokens,
    cache_creation_input_tokens: trend.cacheCreationInputTokens,
    uncached_input_tokens: trend.uncachedInputTokens,
    cacheable_prefix_tokens_estimate: trend.cacheablePrefixTokensEstimate,
    estimated_savings_tokens: trend.estimatedSavingsTokens,
    prefix_identities: trend.prefixIdentities,
    changed: trend.changed,
    changed_sections: trend.changedSections,
    miss_reasons: trend.missReasons,
    normalized_miss_reasons: trend.normalizedMissReasons,
    facts: trend.facts.map(headlessPromptCacheFact)
  };
}

function headlessPromptCacheRoi(roi: CacheRoi): HeadlessPromptCacheRoi {
  return {
    schema_version: roi.schema_version,
    source: roi.source,
    hit_tokens: roi.hit_tokens,
    miss_tokens: roi.miss_tokens,
    saved_tokens: roi.saved_tokens,
    estimated_saved_cost: roi.estimated_saved_cost,
    estimated_saved_cost_currency: roi.estimated_saved_cost_currency,
    cost_source: roi.cost_source,
    stable_prefix_ratio: roi.stable_prefix_ratio,
    miss_reasons: roi.miss_reasons,
    policy_recommendations: roi.policy_recommendations
  };
}

function headlessPromptCacheImpact(impact: SwarmContextCacheImpact | undefined): HeadlessPromptCacheImpact | undefined {
  if (!impact) {
    return undefined;
  }
  return {
    schema_version: impact.schema_version,
    stable_prefix_hash: impact.stable_prefix_hash,
    stable_prefix_tokens: impact.stable_prefix_tokens,
    dynamic_hash: impact.dynamic_hash,
    dynamic_tokens: impact.dynamic_tokens,
    tool_schema_hash: impact.tool_schema_hash,
    mailbox_hash: impact.mailbox_hash,
    actor_hashes: impact.actor_hashes,
    context_hashes: impact.context_hashes,
    changed_dimensions: impact.changed_dimensions,
    reasons: impact.reasons,
    recommendations: impact.recommendations,
    retained_context: impact.retained_context,
    dropped_context: impact.dropped_context,
    protected_context_retained: impact.protected_context_retained,
    stable_segments: impact.stable_segments.map(headlessPromptCacheImpactSegment),
    dynamic_segments: impact.dynamic_segments.map(headlessPromptCacheImpactSegment)
  };
}

function headlessPromptCacheImpactSegment(segment: SwarmContextCacheImpactSegment): HeadlessPromptCacheImpactSegment {
  return {
    segment_id: segment.segment_id,
    kind: segment.kind,
    phase: segment.phase,
    content_hash: segment.content_hash,
    tokens: segment.tokens,
    retained: segment.retained,
    protected: segment.protected,
    changed: segment.changed,
    actor_id: segment.actor_id,
    reason: segment.reason
  };
}

function headlessPromptCacheFact(fact: CacheFact): HeadlessPromptCacheFact {
  return {
    provider_id: fact.providerId,
    model: fact.model,
    purpose: fact.purpose,
    cache_mode: fact.cacheMode,
    status: fact.status,
    outcome: fact.outcome,
    hit_tokens: fact.hitTokens,
    miss_tokens: fact.missTokens,
    write_tokens: fact.writeTokens,
    cacheable_tokens: fact.cacheableTokens,
    cacheable_prefix_tokens_estimate: fact.cacheablePrefixTokensEstimate,
    minimum_cacheable_tokens: fact.minimumCacheableTokens,
    hit_rate: fact.hitRate,
    write_rate: fact.writeRate,
    estimated_savings_tokens: fact.estimatedSavingsTokens,
    prefix_identity: fact.prefixIdentity,
    miss_reason: fact.missReason,
    normalized_miss_reason: fact.normalizedMissReason,
    changed: fact.changed,
    changed_sections: fact.changedSections,
    reason: fact.reason,
    recommendation: fact.recommendation
  };
}

function headlessPromptCacheSlo(evaluation: PromptCacheSloEvaluation): HeadlessPromptCacheSlo {
  return {
    status: evaluation.status,
    state: evaluation.state,
    source: evaluation.source,
    summary: evaluation.summary,
    failures: evaluation.failures,
    metrics: {
      calls: evaluation.metrics.calls,
      hit_tokens: evaluation.metrics.hitTokens,
      cacheable_tokens: evaluation.metrics.cacheableTokens,
      write_tokens: evaluation.metrics.writeTokens,
      hit_rate: evaluation.metrics.hitRate,
      changed_prefix_misses: evaluation.metrics.changedPrefixMisses,
      fallback_calls: evaluation.metrics.fallbackCalls,
      provider_usage_missing_calls: evaluation.metrics.providerUsageMissingCalls,
      estimated_savings_tokens: evaluation.metrics.estimatedSavingsTokens,
      unexplained_misses: evaluation.metrics.unexplainedMisses,
      unexplained_miss_rate: evaluation.metrics.unexplainedMissRate,
      min_cacheable_prefix_tokens: evaluation.metrics.minCacheablePrefixTokens,
      prefix_identities: evaluation.metrics.prefixIdentities,
      normalized_miss_reasons: evaluation.metrics.normalizedMissReasons,
      miss_reasons: evaluation.metrics.missReasons
    }
  };
}
