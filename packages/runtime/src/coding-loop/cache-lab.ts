import { createHash } from "node:crypto";
import type { PromptBlock } from "@swarm/providers";
import type { CodingLoopCacheLabQualityVerdict, CodingLoopCacheLabReplay, CodingLoopCacheLabReport, CodingLoopCacheLabResult } from "./types.js";
import { estimateTokenCount } from "./helpers.js";

export function evaluateCodingLoopCacheLab(replays: CodingLoopCacheLabReplay[]): CodingLoopCacheLabReport {
  const baseline = replays[0] ? codingLoopCacheLabResult(replays[0], undefined, true) : undefined;
  return {
    baseline,
    replays: replays.map((replay, index) => codingLoopCacheLabResult(replay, baseline, index === 0)),
    stablePrefixSections: ["system", "tools", "workspace"],
    volatileTailSections: ["task", "context", "volatile_footer"]
  };
}

export function selectBestCodingLoopCacheLabResult(report: CodingLoopCacheLabReport): CodingLoopCacheLabResult | undefined {
  return [...report.replays].sort(compareCacheLabResultsByQualityGuard)[0];
}

export function selectTopHitCodingLoopCacheLabResult(report: CodingLoopCacheLabReport): CodingLoopCacheLabResult | undefined {
  return [...report.replays].sort(compareCacheLabResultsByTopHit)[0];
}

export function formatCodingLoopCacheLabReport(report: CodingLoopCacheLabReport): string[] {
  const baseline = report.baseline;
  const best = selectBestCodingLoopCacheLabResult(report);
  const topHit = selectTopHitCodingLoopCacheLabResult(report);
  const guardNote = best && topHit && best.label !== topHit.label
    ? `top hit ${topHit.label} is excluded by the quality guard because quality=${topHit.qualityVerdict}`
    : "top hit is also the quality-safe best profile.";
  const failureReasons = cacheLabFailureReasons(report);
  return [
    "Cache Lab",
    `baseline=${baseline ? cacheLabResultSummary(baseline) : "(none)"}`,
    `best_profile=${best ? cacheLabResultSummary(best) : "(none)"}`,
    `top_hit_profile=${topHit ? cacheLabResultSummary(topHit) : "(none)"}`,
    `quality_guard=${guardNote}`,
    `profiles=${report.replays.length}`,
    `stable_prefix_sections=${report.stablePrefixSections.join(",")}`,
    `volatile_tail_sections=${report.volatileTailSections.join(",")}`,
    "",
    "Profiles",
    ...report.replays.map((replay) => `- ${cacheLabResultSummary(replay)}${replay.qualityReason ? ` reason=${replay.qualityReason}` : ""}`),
    "",
    "Failure Reasons",
    ...(failureReasons.length ? failureReasons.map((reason) => `- ${reason}`) : ["- none"]),
    "",
    "Recommendation",
    ...cacheLabRecommendations(report, best, topHit)
  ];
}

function codingLoopCacheLabResult(
  replay: CodingLoopCacheLabReplay,
  baseline?: CodingLoopCacheLabResult,
  isBaseline = false
): CodingLoopCacheLabResult {
  const blocks = [...replay.system, ...replay.user];
  const stableBlocks = blocks.filter((block) => block.cache === true);
  const stablePrefix = stableBlocks.map((block) => block.text).join("\n\n");
  const dynamicTail = blocks.filter((block) => block.cache !== true).map((block) => block.text).join("\n\n");
  const stablePrefixIdentity = stablePrefix ? stablePrefixIdentityFromText(stablePrefix) : undefined;
  const stableSectionHashes = promptBlockSectionHashes(stableBlocks);
  const prefixDrift = Boolean(baseline?.stablePrefixIdentity && stablePrefixIdentity && baseline.stablePrefixIdentity !== stablePrefixIdentity);
  const hitRate = typeof replay.cachedInputTokens === "number" && typeof replay.totalInputWithCacheTokens === "number" && replay.totalInputWithCacheTokens > 0
    ? replay.cachedInputTokens / replay.totalInputWithCacheTokens
    : undefined;
  const changedSections = baseline?.stablePrefixIdentity
    ? changedCacheSections(baseline, replay)
    : [];
  return {
    label: replay.label,
    cacheKey: replay.cacheKey,
    stablePrefixIdentity,
    stableSectionHashes,
    stablePrefixTokensEstimate: estimateTokenCount(stablePrefix),
    volatileTailTokensEstimate: estimateTokenCount(dynamicTail),
    hitRate,
    cachedInputTokens: replay.cachedInputTokens,
    totalInputWithCacheTokens: replay.totalInputWithCacheTokens,
    prefixDrift,
    changedSections,
    missReason: prefixDrift
      ? "prefix_drift"
      : isBaseline
        ? "cold_start"
        : hitRate === 0
          ? "provider_omitted_usage"
          : undefined,
    qualityVerdict: replay.qualityVerdict ?? "pass",
    qualityReason: replay.qualityReason
  };
}

function changedCacheSections(baseline: CodingLoopCacheLabResult, replay: CodingLoopCacheLabReplay): string[] {
  if (!baseline.stablePrefixIdentity) {
    return [];
  }
  const sectionHashes = promptBlockSectionHashes([...replay.system, ...replay.user].filter((block) => block.cache === true));
  const sections = new Set([...Object.keys(baseline.stableSectionHashes), ...Object.keys(sectionHashes)]);
  return [...sections]
    .filter((section) => baseline.stableSectionHashes[section] !== sectionHashes[section])
    .sort((left, right) => left.localeCompare(right));
}

function promptBlockSectionHashes(blocks: PromptBlock[]): Record<string, string> {
  const bySection = new Map<string, string[]>();
  for (const block of blocks) {
    const section = block.section ?? "task";
    bySection.set(section, [...(bySection.get(section) ?? []), block.text]);
  }
  return Object.fromEntries([...bySection.entries()].map(([section, texts]) => [
    section,
    createHash("sha256").update(texts.join("\n\n")).digest("hex").slice(0, 16)
  ]));
}

export function stablePrefixIdentityFromText(text: string): string {
  return `pcx:${createHash("sha256").update(text).digest("hex").slice(0, 12)}`;
}

function compareCacheLabResultsByQualityGuard(left: CodingLoopCacheLabResult, right: CodingLoopCacheLabResult): number {
  const qualityRank = cacheLabQualityRank(left.qualityVerdict) - cacheLabQualityRank(right.qualityVerdict);
  if (qualityRank !== 0) {
    return qualityRank;
  }
  const hitRank = compareHitRate(right.hitRate, left.hitRate);
  if (hitRank !== 0) {
    return hitRank;
  }
  const driftRank = Number(left.prefixDrift) - Number(right.prefixDrift);
  if (driftRank !== 0) {
    return driftRank;
  }
  const tailRank = left.volatileTailTokensEstimate - right.volatileTailTokensEstimate;
  if (tailRank !== 0) {
    return tailRank;
  }
  return left.label.localeCompare(right.label);
}

function compareCacheLabResultsByTopHit(left: CodingLoopCacheLabResult, right: CodingLoopCacheLabResult): number {
  const hitRank = compareHitRate(left.hitRate, right.hitRate);
  if (hitRank !== 0) {
    return hitRank;
  }
  const qualityRank = cacheLabQualityRank(left.qualityVerdict) - cacheLabQualityRank(right.qualityVerdict);
  if (qualityRank !== 0) {
    return qualityRank;
  }
  const driftRank = Number(left.prefixDrift) - Number(right.prefixDrift);
  if (driftRank !== 0) {
    return driftRank;
  }
  const tailRank = left.volatileTailTokensEstimate - right.volatileTailTokensEstimate;
  if (tailRank !== 0) {
    return tailRank;
  }
  return left.label.localeCompare(right.label);
}

function compareHitRate(left: number | undefined, right: number | undefined): number {
  if (left === right) {
    return 0;
  }
  if (left === undefined) {
    return 1;
  }
  if (right === undefined) {
    return -1;
  }
  return right - left;
}

function cacheLabQualityRank(verdict: CodingLoopCacheLabQualityVerdict): number {
  if (verdict === "pass") {
    return 0;
  }
  if (verdict === "warning") {
    return 1;
  }
  return 2;
}

function cacheLabFailureReasons(report: CodingLoopCacheLabReport): string[] {
  return report.replays.flatMap((replay) => {
    const reasons: string[] = [];
    if (replay.qualityVerdict === "warning") {
      reasons.push(`${replay.label}: quality warning${replay.qualityReason ? ` - ${replay.qualityReason}` : ""}`);
    }
    if (replay.qualityVerdict === "fail") {
      reasons.push(`${replay.label}: quality failure${replay.qualityReason ? ` - ${replay.qualityReason}` : ""}`);
    }
    if (replay.prefixDrift) {
      reasons.push(`${replay.label}: prefix drift in ${replay.changedSections.join(", ") || "stable prefix"}`);
    }
    if (replay.missReason && replay.missReason !== "cold_start") {
      reasons.push(`${replay.label}: miss reason ${replay.missReason}`);
    }
    return reasons;
  });
}

function cacheLabRecommendations(
  report: CodingLoopCacheLabReport,
  best: CodingLoopCacheLabResult | undefined,
  topHit: CodingLoopCacheLabResult | undefined
): string[] {
  if (!best) {
    return ["- No cache lab profiles were provided."];
  }
  const lines = [
    `- Prefer ${best.label} as the default profile for this lab; it balances cache gain and quality safety.`
  ];
  if (topHit && topHit.label !== best.label) {
    lines.push(`- Keep ${topHit.label} as a high-cache experiment only; its quality verdict is ${topHit.qualityVerdict}.`);
  }
  if (report.baseline && best.label !== report.baseline.label) {
    lines.push(`- Compare ${best.label} against baseline ${report.baseline.label} when reviewing tail churn.`);
  }
  return lines;
}

function cacheLabResultSummary(result: CodingLoopCacheLabResult): string {
  const hitRate = result.hitRate === undefined ? "unknown" : `${Math.round(result.hitRate * 100)}%`;
  const drift = result.prefixDrift ? "drift=yes" : "drift=no";
  const quality = result.qualityVerdict;
  const miss = result.missReason ? ` miss=${result.missReason}` : "";
  const changed = result.changedSections.length ? ` changed=${result.changedSections.join(",")}` : "";
  return `${result.label} quality=${quality} hit=${hitRate} ${drift}${miss}${changed}`.trim();
}
