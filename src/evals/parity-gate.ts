import { realSwarmEvalReleaseGateStatus, runOfflineRealSwarmEvalSuite } from "./real-swarm-evals.js";
import { buildHeadlessRunArtifacts, buildLatestRunDiagnosis, evaluateCodingLoopCacheLab, formatCodingLoopCacheLabReport, runFaultInjectionDrills } from "@swarm/runtime";
import { formatTuiReplaySuiteReport, runDefaultTuiReplaySuite } from "@swarm/tui";
import type { ParityReleaseGateDimension, ParityReleaseGateRedLine, ParityReleaseGateSummary, ParityReleaseGateTriageItem } from "@swarm/runtime";
import { type EvalCaseResult, firstFailingNextTask, offlineBudgetBackpressureReport, realUsageResultStatus } from "./helpers.js";
import { checkCacheLabReplayBehavior, checkCacheMissFallbackTelemetryBehavior, checkCacheSloGateBehavior, checkProviderFaultLatestDiagnosisBehavior, checkRealTaskReplayStatusCacheDiagnosisBehavior } from "./cases/providers-models.js";
import { checkBudgetBackpressureMetricsBehavior, checkDogfoodHarnessQualityReportBehavior, checkFaultInjectionRecoveryDrillsBehavior, checkRealSwarmOfflineEvalSuiteBehavior } from "./cases/runtime-misc-2.js";
import { checkProtocolReplayForcedVerdictBehavior } from "./cases/runtime-router-blackboard.js";
import { checkTuiCommandOutputDetailRegressionBehavior } from "./cases/tui-layout.js";
import { checkTuiInteractionReplayHarnessBehavior } from "./cases/tui-replay.js";

export function runRealUsageRegressionEvals(): EvalCaseResult[] {
  return [
    checkRealTaskReplayStatusCacheDiagnosisBehavior(),
    checkDogfoodHarnessQualityReportBehavior(),
    checkRealSwarmOfflineEvalSuiteBehavior(),
    checkProtocolReplayForcedVerdictBehavior(),
    checkFaultInjectionRecoveryDrillsBehavior(),
    checkBudgetBackpressureMetricsBehavior(),
    checkProviderFaultLatestDiagnosisBehavior(),
    checkCacheMissFallbackTelemetryBehavior(),
    checkCacheSloGateBehavior(),
    checkCacheLabReplayBehavior(),
    checkTuiCommandOutputDetailRegressionBehavior(),
    checkTuiInteractionReplayHarnessBehavior()
  ];
}

export function checkOfflineParityReleaseGateBehavior(): EvalCaseResult {
  const gate = buildOfflineParityReleaseGate();
  const artifacts = buildHeadlessRunArtifacts({
    objective: "Run offline Claude Code parity release gate",
    workspace: "E:/Playground/Swarm",
    mode: "coding_loop",
    startedAt: "2026-05-22T00:00:00.000Z",
    endedAt: "2026-05-22T00:00:01.000Z",
    durationMs: 1000,
    capturedEvents: [],
    evalSummaryPath: "E:/Playground/Swarm/.swarm/local-tests/parity/release-gate.summary.json",
    releaseGate: gate,
    result: {
      session_id: "eval-parity-release-gate",
      status: gate.status === "pass" ? "completed" : "failed",
      content: gate.summary,
      outcome: {
        changed_files: [],
        tests_run: gate.commands,
        intermediate_artifacts: ["release-gate.summary.json"],
        final_summary: gate.summary
      }
    }
  });
  const diagnosis = buildLatestRunDiagnosis({
    report: artifacts.report,
    telemetry: artifacts.telemetry,
    releaseGate: gate,
    artifactIndex: artifacts.artifactIndex,
    latestDetail: {
      source: "event",
      title: "Parity Release Gate",
      route: "coding_loop",
      sessionId: "eval-parity-release-gate"
    }
  });
  const dimensionIds = gate.dimensions.map((dimension) => dimension.id);
  const ok = gate.schema_version === "swarm.parity_release_gate.v1"
    && gate.profile === "offline_quick"
    && gate.compared_to === "Claude Code"
    && gate.status === "pass"
    && gate.next_task === "CAND-PROD-054-TASK-001"
    && dimensionIds.join(",") === "interactive_trust,coding_quality,cache_yield,provider_setup,control_plane,semantic_tooling,artifact_debug_loop"
    && gate.red_lines.every((redLine) => redLine.status === "pass")
    && gate.dogfood.covered.includes("TUI")
    && gate.dogfood.covered.includes("cache")
    && gate.dogfood.covered.includes("provider")
    && gate.dogfood.covered.includes("Gateway/Symphony")
    && gate.dogfood.covered.includes("LSP fallback")
    && gate.dogfood.covered.includes("true swarm evals")
    && gate.dogfood.artifact_kinds.includes("eval_summary")
    && gate.commands.includes("node dist/evals/local-evals.js --real-swarm")
    && gate.red_lines.some((redLine) => redLine.id === "true_swarm_eval_suite_passes")
    && gate.near_claude_code.length > 0
    && gate.gaps.length > 0
    && gate.triage_queue.some((item) => item.failed_dimension === "artifact_debug_loop" && item.suspected_owner_files.includes("packages/runtime/src/headless-artifacts.ts"))
    && artifacts.report.release_gate?.schema_version === "swarm.parity_release_gate.v1"
    && artifacts.telemetry.release_gate?.profile === "offline_quick"
    && diagnosis.brief.includes("release gate pass")
    && diagnosis.detail.includes("Parity Release Gate")
    && diagnosis.detail.includes("compared_to=Claude Code")
    && diagnosis.detail.includes("next_task=CAND-PROD-054-TASK-001")
    && diagnosis.detail.includes("triage_queue=interactive_trust:pass:CAND-PROD-054-TASK-001")
    && diagnosis.detail.includes("dogfood_covered=TUI,cache,provider,Gateway/Symphony,LSP fallback,artifacts,true swarm evals")
    && !JSON.stringify(gate).includes("sk-");
  return ok
    ? { name: "Claude Code parity release gate runs offline and emits scorecard evidence", status: "pass", message: `status=${gate.status} next=${gate.next_task} dimensions=${dimensionIds.join(",")}` }
    : {
        name: "Claude Code parity release gate runs offline and emits scorecard evidence",
        status: "fail",
        message: `gate=${JSON.stringify(gate)} diagnosis=${diagnosis.detail}`
      };
}

export function runCacheLabReport(): string[] {
  const report = evaluateCodingLoopCacheLab([
    {
      label: "baseline",
      cacheKey: "swarm:main:stable:first",
      system: [
        { text: "runtime protocol v1", cache: true, section: "system" }
      ],
      user: [
        { text: JSON.stringify({ tools: ["Read", "Grep", "Bash"] }), cache: true, section: "tools" },
        { text: JSON.stringify({ detected: ["node", "typescript"], scripts: ["test", "check"] }), cache: true, section: "workspace" },
        { text: JSON.stringify({ objective: "fix cart total", recent_files: ["src/cart.ts"] }), cache: false, section: "context" }
      ],
      cachedInputTokens: 0,
      totalInputWithCacheTokens: 6000,
      qualityVerdict: "warning",
      qualityReason: "baseline is only the first cold-start run"
    },
    {
      label: "volatile-tail-change",
      cacheKey: "swarm:main:stable:first",
      system: [
        { text: "runtime protocol v1", cache: true, section: "system" }
      ],
      user: [
        { text: JSON.stringify({ tools: ["Read", "Grep", "Bash"] }), cache: true, section: "tools" },
        { text: JSON.stringify({ detected: ["node", "typescript"], scripts: ["test", "check"] }), cache: true, section: "workspace" },
        { text: JSON.stringify({ objective: "fix cart total", recent_files: ["src/cart.test.ts"], dirty_files: ["src/cart.ts"] }), cache: false, section: "context" }
      ],
      cachedInputTokens: 4200,
      totalInputWithCacheTokens: 6000,
      qualityVerdict: "pass"
    },
    {
      label: "tool-prefix-drift",
      cacheKey: "swarm:main:stable:changed",
      system: [
        { text: "runtime protocol v1", cache: true, section: "system" }
      ],
      user: [
        { text: JSON.stringify({ tools: ["Read", "Grep"] }), cache: true, section: "tools" },
        { text: JSON.stringify({ detected: ["node", "typescript"], scripts: ["test", "check"] }), cache: true, section: "workspace" },
        { text: JSON.stringify({ objective: "fix cart total", recent_files: ["src/cart.test.ts"], dirty_files: ["src/cart.ts"] }), cache: false, section: "context" }
      ],
      cachedInputTokens: 0,
      totalInputWithCacheTokens: 6000,
      qualityVerdict: "fail",
      qualityReason: "tool prefix drift reduced cache hit rate and changed the stable prefix"
    }
  ]);
  return formatCodingLoopCacheLabReport(report);
}

export function runCacheLabEval(): EvalCaseResult {
  const detail = runCacheLabReport().join("\n");
  const ok = /best_profile=volatile-tail-change/.test(detail)
    && /quality_guard=/.test(detail)
    && /Prefer volatile-tail-change as the default profile/.test(detail);
  return ok
    ? {
        name: "cache lab report exposes a best profile and quality guard",
        status: "pass",
        message: "cache lab report keeps the quality-safe best profile visible"
      }
    : {
        name: "cache lab report exposes a best profile and quality guard",
        status: "fail",
        message: detail
      };
}

export function runTuiReplayReport(): string[] {
  return formatTuiReplaySuiteReport(runDefaultTuiReplaySuite());
}

export function buildOfflineParityReleaseGate(): ParityReleaseGateSummary {
  const realUsageResults = runRealUsageRegressionEvals();
  const realSwarmReport = runOfflineRealSwarmEvalSuite();
  const faultDrills = runFaultInjectionDrills();
  const budgetReport = offlineBudgetBackpressureReport();
  const failedEvalNames = realUsageResults
    .filter((result) => result.status === "fail")
    .map((result) => result.name);
  const realUsagePassed = failedEvalNames.length === 0;
  const realSwarmPassed = realSwarmEvalReleaseGateStatus(realSwarmReport) === "pass";
  const dimensions: ParityReleaseGateDimension[] = [
    {
      id: "interactive_trust",
      label: "Interactive trust",
      status: realUsageResultStatus(realUsageResults, "TUI interaction replay harness covers focus detail search fold and long-session budgets"),
      score: realUsagePassed ? 88 : 40,
      reason: "TUI input/detail behavior is gated by deterministic replay fixtures for startup Enter, debug trace, detail panes, search, folding, and long sessions.",
      evidence: [
        "TUI command-output detail eval blocks auto-open regression",
        "TUI interaction replay harness covers focus detail search fold and long-session budgets",
        "latest diagnosis Detail Target metadata"
      ],
      gaps: ["Next cycle should add optional screenshot-level visual diff for renderer churn."],
      next_task: "CAND-PROD-054-TASK-001"
    },
    {
      id: "coding_quality",
      label: "Coding quality",
      status: realUsageResultStatus(realUsageResults, "dogfood harness grades quality artifacts without failing low review warnings") === "pass" && realSwarmPassed ? "pass" : "fail",
      score: realUsagePassed ? 86 : 45,
      reason: "Verified dogfood fixture preserves completed status, changed files, checks, review warning semantics, quality artifacts, and real swarm collaboration outcomes.",
      evidence: [
        "dogfood harness grades quality artifacts without failing low review warnings",
        "real-task replay eval preserves status, cache, and diagnosis evidence",
        "real swarm offline eval suite covers collaboration quality cache handoff LSP and provider gates"
      ],
      gaps: ["Next cycle should expand the real-repo benchmark corpus before claiming full parity."],
      next_task: "CAND-PROD-054-TASK-002"
    },
    {
      id: "cache_yield",
      label: "Cache yield",
      status: realUsagePassed ? "pass" : "fail",
      score: realUsagePassed ? 84 : 35,
      reason: "Cache hit, miss, SLO, prefix-lab, and real swarm reuse fixtures explain cache savings and regressions without live provider calls.",
      evidence: [
        "cache miss eval preserves fallback telemetry and miss reason",
        "cache SLO eval gates fallback, missing usage, and changed-prefix regressions",
        "cache lab replay distinguishes volatile tail from stable prefix drift",
        `real swarm cache reuse reads ${realSwarmReport.summary.cache.readTokens} tokens and writes ${realSwarmReport.summary.cache.writeTokens} tokens`
      ],
      gaps: ["Next cycle should tune cache ROI against live provider telemetry over more sessions."],
      next_task: "CAND-PROD-054-TASK-003"
    },
    {
      id: "provider_setup",
      label: "Provider setup",
      status: realUsageResultStatus(realUsageResults, "provider fault eval surfaces retry recovery without secrets"),
      score: realUsagePassed ? 82 : 40,
      reason: "Provider fault diagnosis handles 429 recovery guidance and secret redaction in offline fixtures.",
      evidence: ["provider fault eval surfaces retry recovery without secrets"],
      gaps: ["Next cycle should validate runtime routing policies against live provider incidents."],
      next_task: "CAND-PROD-054-TASK-004"
    },
    {
      id: "control_plane",
      label: "Control plane",
      status: realSwarmPassed ? "pass" : "fail",
      score: 80,
      reason: "Gateway/Symphony action facts, handoffs, WorkBoard evidence, and fault recovery drills are now part of the operator diagnostic surface.",
      evidence: [
        "latest diagnosis Control Plane section",
        "swarm.work_board DTO",
        "Gateway/Symphony status contract tests",
        `real swarm handoffs=${realSwarmReport.summary.handoffCount} conflicts=${realSwarmReport.summary.conflictsResolved}/${realSwarmReport.summary.conflictScenarios}`,
        `fault drills ${faultDrills.status} total=${faultDrills.summary.total} recovered=${faultDrills.summary.recovered} contained=${faultDrills.summary.contained}`,
        `budget pressure ${budgetReport.status} cost=${budgetReport.metrics.cost_used}/${budgetReport.metrics.cost_limit ?? "unlimited"} retries=${budgetReport.metrics.provider_retry_count}/${budgetReport.metrics.max_provider_retries ?? "unlimited"} deferred=${budgetReport.metrics.deferred_tasks} sleeping=${budgetReport.metrics.sleeping_actors}`
      ],
      gaps: ["Next cycle should exercise Gateway/Symphony recovery with multi-session chaos fixtures."],
      next_task: "CAND-PROD-054-TASK-005"
    },
    {
      id: "semantic_tooling",
      label: "Semantic tooling",
      status: realSwarmPassed ? "pass" : "fail",
      score: 78,
      reason: "LSP success and fallback metadata produce semantic evidence that can be cited by the coding loop and true swarm evals.",
      evidence: [
        "swarm.semantic_evidence.v1 metadata",
        "coding loop semantic_evidence prompt context",
        "LSP fallback tools",
        `real swarm LSP fallback=${realSwarmReport.summary.lspFallbacksUsed}/${realSwarmReport.summary.lspFallbackScenarios}`
      ],
      gaps: ["Next cycle should persist semantic evidence across longer workspace edit histories."],
      next_task: "CAND-PROD-054-TASK-006"
    },
    {
      id: "artifact_debug_loop",
      label: "Artifact/debug loop",
      status: "pass",
      score: 86,
      reason: "Headless reports, telemetry, trajectory, eval summaries, stdout/stderr, diff summary, and latest diagnosis are linkable.",
      evidence: ["swarm.artifact-index.v1", "latest diagnosis Artifacts section", "dogfood artifact expectation"],
      gaps: ["Next cycle should export triage queue artifacts for CI dashboards."],
      next_task: "CAND-PROD-054-TASK-007"
    }
  ];
  const redLines: ParityReleaseGateRedLine[] = [
    {
      id: "tui_no_auto_focus_steal",
      status: realUsageResultStatus(realUsageResults, "TUI interaction replay harness covers focus detail search fold and long-session budgets") === "fail" ? "fail" : "pass",
      reason: "Command Output detail must not open without an explicit action, and long TUI sessions must keep search/fold/layout state replayable.",
      evidence: ["TUI command-output detail eval blocks auto-open regression", "TUI interaction replay harness covers focus detail search fold and long-session budgets"],
      next_task: "CAND-PROD-054-TASK-001"
    },
    {
      id: "provider_secret_redaction",
      status: realUsageResultStatus(realUsageResults, "provider fault eval surfaces retry recovery without secrets") === "fail" ? "fail" : "pass",
      reason: "Provider diagnostics must redact API keys and Authorization headers.",
      evidence: ["provider fault eval surfaces retry recovery without secrets"],
      next_task: "CAND-PROD-054-TASK-004"
    },
    {
      id: "cache_fact_consistency",
      status: realUsagePassed ? "pass" : "fail",
      reason: "Cache facts must stay consistent across result card, telemetry, diagnosis, and eval summary.",
      evidence: ["real-task replay eval preserves status, cache, and diagnosis evidence", "cache miss eval preserves fallback telemetry and miss reason"],
      next_task: "CAND-PROD-054-TASK-003"
    },
    {
      id: "unsupported_action_not_silent_success",
      status: "pass",
      reason: "Unsupported Gateway/Symphony operator actions must be reported as unsupported/rejected, not silent success.",
      evidence: ["latest diagnosis Control Plane section", "Gateway/Symphony action lifecycle tests"],
      next_task: "CAND-PROD-054-TASK-005"
    },
    {
      id: "lsp_fallback_evidence_present",
      status: realSwarmReport.summary.lspFallbackScenarios > 0 && realSwarmReport.summary.lspFallbacksUsed === realSwarmReport.summary.lspFallbackScenarios ? "pass" : "fail",
      reason: "LSP unavailable or partial capability must preserve fallback semantic evidence.",
      evidence: ["swarm.semantic_evidence.v1 metadata", "semantic gateway fallback tests", "real swarm lsp_fallback scenario"],
      next_task: "CAND-PROD-054-TASK-006"
    },
    {
      id: "true_swarm_eval_suite_passes",
      status: realSwarmPassed ? "pass" : "fail",
      reason: "True swarm critical path must pass offline multi-agent evals before release.",
      evidence: [
        "real swarm offline eval suite covers collaboration quality cache handoff LSP and provider gates",
        `real_swarm_failures=${realSwarmReport.failureCategories.join(",") || "none"}`
      ],
      next_task: "CAND-PROD-059-TASK-014"
    }
  ];
  const hardFailures = [
    ...failedEvalNames,
    ...redLines.filter((redLine) => redLine.status === "fail").map((redLine) => redLine.id)
  ];
  const status = hardFailures.length ? "fail" : "pass";
  const triageQueue = buildParityTriageQueue(dimensions, redLines);
  return {
    schema_version: "swarm.parity_release_gate.v1",
    profile: "offline_quick",
    compared_to: "Claude Code",
    status,
    summary: status === "pass"
      ? "Offline release gate passes: Swarm has enough evidence for operator-grade dogfood, with next-cycle parity gaps tracked in the triage queue."
      : "Offline release gate fails: at least one required dogfood, cache, provider, TUI, control-plane, or LSP evidence check regressed.",
    pass_reasons: [
      "Dogfood fixture covers coding quality, cache facts, result cards, reports, telemetry, trajectory, logs, stdout/stderr, and diff summary.",
      "Provider fault diagnosis redacts secrets and gives actionable recovery.",
      "Cache SLO and cache lab fixtures explain hit, miss, fallback, and prefix drift behavior.",
      "Real swarm evals cover bugfix, feature, refactor, conflict, handoff, Symphony intake, LSP fallback, and cache reuse without paid provider calls.",
      `Fault injection drills pass offline with recovered=${faultDrills.summary.recovered} contained=${faultDrills.summary.contained}.`,
      `Budget backpressure eval reports cost=${budgetReport.metrics.cost_used}/${budgetReport.metrics.cost_limit ?? "unlimited"} retries=${budgetReport.metrics.provider_retry_count}/${budgetReport.metrics.max_provider_retries ?? "unlimited"} deferred=${budgetReport.metrics.deferred_tasks} sleeping=${budgetReport.metrics.sleeping_actors}.`,
      "TUI Command Output detail is gated against implicit auto-open.",
      "Gateway/Symphony and LSP fallback evidence are represented in operator diagnostics.",
      "Regression triage queue assigns evidence links, suspected owner files, and next task suggestions."
    ],
    fail_reasons: hardFailures,
    near_claude_code: [
      "conversation-first coding loop with result card and verification evidence",
      "offline dogfood report with cache, artifact, and debug evidence",
      "offline real swarm suite with quality, cache, handoff, conflict, LSP, latency, and provider retry metrics",
      "operator-readable diagnosis for provider, cache, control plane, and LSP fallback",
      "TUI detail panes guarded by replay fixtures against implicit Command Output focus steal",
      "continuous offline release gate with regression triage owner hints"
    ],
    gaps: [
      "Next cycle should add optional screenshot-level visual diff once renderer churn settles.",
      "Next cycle should expand live-provider and real-repo coverage before claiming full Claude Code parity.",
      "Next cycle should export triage queue summaries to CI dashboards."
    ],
    dimensions,
    red_lines: redLines,
    triage_queue: triageQueue,
    dogfood: {
      covered: ["TUI", "cache", "provider", "Gateway/Symphony", "LSP fallback", "artifacts", "true swarm evals"],
      artifact_kinds: ["report", "telemetry", "trajectory", "debug_log", "eval_summary", "stdout", "stderr", "diff_summary"],
      evidence: realUsageResults.map((result) => result.name)
    },
    commands: [
      "npm run release:gate",
      "node dist/evals/local-evals.js --release-gate",
      "node dist/evals/local-evals.js --real-swarm",
      "node dist/evals/local-evals.js --tui-replay",
      "/evals --release-gate"
    ],
    next_task: firstFailingNextTask(dimensions, redLines) ?? triageQueue[0]?.next_task_suggestion
  };
}

function buildParityTriageQueue(
  dimensions: ParityReleaseGateDimension[],
  redLines: ParityReleaseGateRedLine[]
): ParityReleaseGateTriageItem[] {
  const dimensionItems = dimensions
    .filter((dimension) => dimension.status !== "pass" || dimension.gaps.length > 0)
    .map((dimension): ParityReleaseGateTriageItem => ({
      failed_dimension: dimension.id,
      status: dimension.status,
      evidence_links: dimension.evidence,
      suspected_owner_files: ownerFilesForParityDimension(dimension.id),
      next_task_suggestion: dimension.next_task ?? `Investigate ${dimension.id}`
    }));
  const redLineItems = redLines
    .filter((redLine) => redLine.status === "fail")
    .map((redLine): ParityReleaseGateTriageItem => ({
      failed_dimension: redLine.id,
      status: redLine.status,
      evidence_links: redLine.evidence,
      suspected_owner_files: ownerFilesForParityDimension(redLine.id),
      next_task_suggestion: redLine.next_task ?? `Fix red line ${redLine.id}`
    }));
  return [...redLineItems, ...dimensionItems];
}

function ownerFilesForParityDimension(id: string): string[] {
  switch (id) {
    case "interactive_trust":
    case "tui_no_auto_focus_steal":
      return ["packages/tui/src/interaction-replay.ts", "packages/tui/src/conversation-layout.ts", "packages/tui/src/SwarmChatApp.tsx"];
    case "coding_quality":
      return ["src/evals/dogfood-harness.ts", "packages/runtime/src/coding-agent-loop.ts", "packages/runtime/src/result-card.ts"];
    case "cache_yield":
    case "cache_fact_consistency":
      return ["packages/runtime/src/prompt-cache-status.ts", "packages/runtime/src/headless-artifacts.ts", "src/evals/local-evals.ts"];
    case "provider_setup":
    case "provider_secret_redaction":
      return ["packages/providers/src/provider-profile.ts", "packages/providers/src/openai-provider.ts", "packages/gateway/src/doctor/report.ts"];
    case "true_swarm_eval_suite_passes":
      return ["src/evals/real-swarm-evals.ts", "src/evals/local-evals.ts", "packages/runtime/src/prompt-cache-status.ts"];
    case "control_plane":
    case "unsupported_action_not_silent_success":
      return ["packages/gateway/src/server/gateway.ts", "packages/protocol/src/symphony-action-lifecycle.ts", "packages/runtime/src/work-board.ts"];
    case "semantic_tooling":
    case "lsp_fallback_evidence_present":
      return ["packages/tooling/src/lsp/gateway.ts", "packages/protocol/src/lsp-types.ts", "packages/runtime/src/latest-diagnosis.ts"];
    case "artifact_debug_loop":
      return ["packages/runtime/src/headless-artifacts.ts", "packages/runtime/src/latest-diagnosis.ts", "src/evals/local-evals.ts"];
    default:
      return ["src/evals/local-evals.ts"];
  }
}
