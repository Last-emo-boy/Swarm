import { spawnSync } from "node:child_process";
import { evaluateDogfoodReplay, formatDogfoodQualityReport } from "../dogfood-harness.js";
import { formatRealSwarmEvalSuite, realSwarmEvalReleaseGateStatus, runOfflineRealSwarmEvalSuite } from "../real-swarm-evals.js";
import { buildHeadlessRunArtifacts } from "@swarm/runtime";
import { runFaultInjectionDrills } from "@swarm/runtime";
import { formatBudgetPressure } from "@swarm/runtime";
import { buildResultCard, formatResultCardText } from "@swarm/runtime";
import { postChangeExecutionStatus } from "@swarm/runtime";
import { type EvalCaseResult, offlineBudgetBackpressureReport } from "../helpers.js";

export function checkResultCardRisksFailedChecksBehavior(): EvalCaseResult {
  const card = buildResultCard({
    result: {
      session_id: "eval",
      status: "completed",
      content: "done",
      outcome: {
        changed_files: ["index.html"],
        tests_run: ["tests passed", "Verifier Agent failed: lint command exited 1"],
        intermediate_artifacts: [],
        final_summary: "done"
      }
    },
    route: "work"
  });
  const ok = card.checks.some((check) => check.status === "failed")
    && card.risks.some((risk) => risk.level === "high" && risk.message.includes("verification check failed"));
  return ok
    ? { name: "result card surfaces failed verification checks as high risk", status: "pass", message: "completed runs with failed checks no longer look risk-free" }
    : { name: "result card surfaces failed verification checks as high risk", status: "fail", message: `checks=${JSON.stringify(card.checks)} risks=${JSON.stringify(card.risks)}` };
}

export function checkResultCardSurfacesContractsBehavior(): EvalCaseResult {
  const card = buildResultCard({
    result: {
      session_id: "eval_contracts",
      status: "completed",
      content: "done",
      outcome: { changed_files: ["src/app.ts"], tests_run: ["npm run check"], intermediate_artifacts: [], final_summary: "done" }
    },
    route: "coding_loop",
    snapshot: {
      session: {
        session_id: "eval_contracts",
        swarm_id: "swarm_eval_contracts",
        objective: "Patch app",
        status: "completed",
        created_at: "2026-05-10T00:00:00.000Z",
        updated_at: "2026-05-10T00:00:00.000Z"
      },
      attempts: [],
      workers: [],
      graph: { tasks: [], edges: [] },
      blackboard_counts: {},
      changed_files: ["src/app.ts"],
      checks: ["npm run check"],
      usage_summary: {},
      task_contracts: {
        summary: {
          total: 2,
          pending: 1,
          running: 1,
          blocked: 0,
          completed: 0,
          failed: 0,
          read_only: 1,
          scoped_write: 1,
          workspace_write: 0,
          scoped_targets: ["src/app.ts"]
        },
        tasks: []
      },
      work_contracts: {
        summary: {
          active_workers: 2,
          running_workers: 1,
          pending_workers: 1,
          resumable_workers: 1,
          active_handoffs: 1,
          read_only: 1,
          scoped_write: 1,
          workspace_write: 1,
          scoped_targets: ["src/app.ts", "src/lib.ts"]
        },
        active_workers: [
          {
            worker_id: "worker_scoped",
            display_name: "Scoped worker",
            status: "running",
            capability: "call_subagent",
            objective: "Patch scoped file",
            agent_spec_id: "coder",
            invocation_mode: "parallel",
            write_policy: "scoped_write",
            file_scope: ["src/app.ts"],
            updated_at: "2026-05-10T00:00:00.000Z"
          },
          {
            worker_id: "worker_pending",
            display_name: "Pending worker",
            status: "pending",
            capability: "call_subagent",
            objective: "Wait for slot",
            agent_spec_id: "reviewer",
            invocation_mode: "parallel",
            write_policy: "read_only",
            file_scope: [],
            blocked_reason: "Waiting for worker slot",
            updated_at: "2026-05-10T00:00:01.000Z"
          }
        ],
        resumable_workers: [
          {
            worker_id: "worker_done",
            display_name: "Done worker",
            status: "completed",
            capability: "call_subagent",
            objective: "Finished",
            agent_spec_id: "builder",
            invocation_mode: "handoff",
            write_policy: "workspace_write",
            file_scope: ["src/lib.ts"],
            updated_at: "2026-05-10T00:00:02.000Z"
          }
        ],
        active_handoffs: [
          {
            handoff_id: "handoff_scoped",
            worker_id: "worker_scoped",
            source_agent: "main_swarm",
            target_agent_spec_id: "coder",
            reason: "Deep implementation",
            status: "active",
            write_policy: "scoped_write",
            file_scope: ["src/app.ts"],
            scope: ["src/app.ts"],
            updated_at: "2026-05-10T00:00:03.000Z"
          }
        ]
      }
    }
  });
  const text = formatResultCardText(card);
  const ok = card.contracts?.tasks.scopedWrite === 1
    && card.contracts.work.pendingWorkers === 1
    && text.includes("Contracts")
    && text.includes("tasks total=2 pending=1 running=1")
    && text.includes("work active=2 running=1 pending=1 resumable=1 handoffs=1")
    && text.includes("worker_scoped [running] coder/parallel policy=scoped_write scope=src/app.ts")
    && text.includes("worker_pending [pending] reviewer/parallel policy=read_only blocked=Waiting for worker slot")
    && text.includes("handoff_scoped [active] worker=worker_scoped -> coder policy=scoped_write scope=src/app.ts");
  return ok
    ? { name: "result card surfaces task and worker contracts", status: "pass", message: "result cards include write policies, scoped targets, pending workers, and handoffs" }
    : { name: "result card surfaces task and worker contracts", status: "fail", message: text };
}

export function checkReviewSummarySkipsAgentHeadingBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { SwarmRuntime } from "@swarm/runtime";

const dir = mkdtempSync(resolve(tmpdir(), "swarm-review-summary-eval-"));
const workspace = resolve(dir, "workspace");
mkdirSync(workspace, { recursive: true });
const runtime = new SwarmRuntime({ swarmTools: false, databasePath: resolve(dir, "swarm.db"), workspace });
runtime.provider.generateText = async () => { throw new Error("force fallback"); };
runtime.invokeAgent = async (request) => {
  if (request.capability === "code.review") {
    return {
      action: "agent.delegate",
      status: "success",
      summary: "Review Agent completed: ### Verdict",
      content: "### Verdict\\nACCEPT with minor issues.\\n\\n### Findings\\nMedium: saveTasks lacks try/catch.",
      data: { worker_id: "review_worker" }
    };
  }
  return {
    action: "agent.delegate",
    status: "success",
    summary: "Verifier Agent completed: checks passed",
    content: "checks passed",
    data: { worker_id: "verify_worker" }
  };
};
try {
  const result = await runtime.runPostChangeChecks("sess_eval", "objective", {
    changed_files: ["index.html"],
    tests_run: [],
    intermediate_artifacts: [],
    final_summary: "done"
  });
  console.log(JSON.stringify({ summary: result.review.summary, score: result.review.score }));
} finally {
  runtime.dispose();
  rmSync(dir, { recursive: true, force: true });
}
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: { summary?: string; score?: number } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.summary === "ACCEPT with minor issues."
    && parsed.score === 70;
  return ok
    ? { name: "review summary skips agent-completed markdown headings", status: "pass", message: "post-change reports ignore wrappers like 'Review Agent completed: ### Verdict' and fall back to meaningful content" }
    : {
        name: "review summary skips agent-completed markdown headings",
        status: "fail",
        message: `exit=${result.status} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkPostChangeChecksHydrateOutputRefsBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { SwarmRuntime } from "@swarm/runtime";

const dir = mkdtempSync(resolve(tmpdir(), "swarm-report-hydrate-eval-"));
const workspace = resolve(dir, "workspace");
mkdirSync(workspace, { recursive: true });
const reviewRef = resolve(dir, "review.output");
const verifyRef = resolve(dir, "verify.output");
writeFileSync(reviewRef, [
  "## Findings",
  "",
  "### Medium Severity",
  "1. parseAmount accepts trailing non-numeric characters, for example 12.34abc.",
  "2. remove command misidentifies id when --file precedes it.",
  "",
  "### Test Gaps",
  "- No test for parseAmount trailing junk."
].join("\\n"));
writeFileSync(verifyRef, [
  "Verified workspace changes work as tested. Edge-case bugs detected but not covered by current tests.",
  "",
  "Medium Severity: remove --file data.json id misidentifies the id.",
  "Test Gaps: missing corrupted data file coverage."
].join("\\n"));
const runtime = new SwarmRuntime({ swarmTools: false, databasePath: resolve(dir, "swarm.db"), workspace });
runtime.provider.generateText = async () => { throw new Error("force fallback"); };
let calls = 0;
runtime.invokeAgent = async (request) => {
  calls += 1;
  if (request.capability === "code.review") {
    return {
      action: "agent.delegate",
      status: "success",
      summary: "Review Agent completed: ## Findings",
      content: "Worker worker_review (reviewer) completed: ## Findings\\nFull worker result: " + reviewRef,
      outputRef: reviewRef,
      data: { worker_id: "review_worker", result_ref: reviewRef }
    };
  }
  return {
    action: "agent.delegate",
    status: "success",
    summary: "Verifier Agent completed: ## Verification Results",
    content: "Worker worker_verify (verifier) completed: ## Verification Results\\nFull worker result: " + verifyRef,
    outputRef: verifyRef,
    data: { worker_id: "verify_worker", result_ref: verifyRef }
  };
};
try {
  const result = await runtime.runPostChangeChecks("sess_eval", "objective", {
    changed_files: ["src/ledger.js"],
    tests_run: ["npm test passed"],
    intermediate_artifacts: [],
    final_summary: "done"
  });
  console.log(JSON.stringify({
    calls,
    reviewVerdict: result.review.verdict,
    reviewScore: result.review.score,
    reviewIssues: result.review.issues?.length ?? 0,
    reviewSummary: result.review.summary,
    verificationStatus: result.verification.status,
    verificationSummary: result.verification.summary
  }));
} finally {
  runtime.dispose();
  rmSync(dir, { recursive: true, force: true });
}
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    calls?: number;
    reviewVerdict?: string;
    reviewScore?: number;
    reviewIssues?: number;
    reviewSummary?: string;
    verificationStatus?: string;
    verificationSummary?: string;
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const ok = result.status === 0
    && parsed.calls === 2
    && parsed.reviewVerdict === "needs_revision"
    && typeof parsed.reviewScore === "number"
    && parsed.reviewScore <= 85
    && typeof parsed.reviewIssues === "number"
    && parsed.reviewIssues > 0
    && parsed.reviewSummary?.includes("parseAmount accepts trailing")
    && parsed.verificationStatus === "partial"
    && parsed.verificationSummary?.includes("Edge-case bugs detected");
  return ok
    ? { name: "post-change checks hydrate worker output refs before reporting", status: "pass", message: "review and verifier findings stored behind outputRef now affect final review and verification status" }
    : {
        name: "post-change checks hydrate worker output refs before reporting",
        status: "fail",
        message: `exit=${result.status} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkPostChangeStatusMappingPreservesVerifiedWorkBehavior(): EvalCaseResult {
  const baseReview = {
    target_task_id: "coding_loop",
    reviewer: { agent_id: "reviewer", role: "reviewer" },
    verdict: "approve" as const,
    score: 95,
    issues: [],
    summary: "approved"
  };
  const success = postChangeExecutionStatus({
    review: baseReview,
    verification: { status: "success", summary: "verified" }
  });
  const partial = postChangeExecutionStatus({
    review: baseReview,
    verification: { status: "partial", summary: "tests passed with non-blocking coverage notes" }
  });
  const rejected = postChangeExecutionStatus({
    review: { ...baseReview, verdict: "reject" as const },
    verification: { status: "success", summary: "verified" }
  });
  const operationalRejected = postChangeExecutionStatus({
    review: {
      ...baseReview,
      verdict: "reject" as const,
      score: 0,
      issues: [{ severity: "high" as const, message: "Review Agent failed: budget exhausted after spawn powershell.exe ENOENT." }],
      summary: "Review Agent failed: Budget exhausted before completion."
    },
    verification: { status: "success", summary: "npm test passed" }
  });
  const ok = success === "completed" && partial === "completed" && rejected === "failed" && operationalRejected === "completed";
  return ok
    ? { name: "post-change verification status mapping preserves verified work", status: "pass", message: "partial verification warnings and operational review failures no longer fail a verified run" }
    : { name: "post-change verification status mapping preserves verified work", status: "fail", message: `success=${success} partial=${partial} rejected=${rejected} operationalRejected=${operationalRejected}` };
}

export function checkFaultInjectionRecoveryDrillsBehavior(): EvalCaseResult {
  const report = runFaultInjectionDrills({ generatedAt: "2026-05-24T00:02:00.000Z" });
  const kinds = report.drills.map((drill) => drill.kind).sort();
  const ok = report.status === "pass"
    && report.summary.total >= 6
    && report.summary.failed === 0
    && report.summary.stuck_actors === 0
    && report.summary.stuck_envelopes === 0
    && report.summary.stale_leases === 0
    && report.drills.every((drill) => drill.replay_proof.replay_verdict.forced)
    && kinds.includes("actor_crash")
    && kinds.includes("provider_timeout")
    && kinds.includes("duplicate_delivery")
    && kinds.includes("mailbox_backlog")
    && kinds.includes("ownership_expiry")
    && kinds.includes("blackboard_conflict");
  return ok
    ? {
        name: "fault injection drills recover through replay proof",
        status: "pass",
        message: `fault drills pass total=${report.summary.total} recovered=${report.summary.recovered} contained=${report.summary.contained}`
      }
    : {
        name: "fault injection drills recover through replay proof",
        status: "fail",
        message: JSON.stringify(report.summary)
      };
}

export function checkBudgetBackpressureMetricsBehavior(): EvalCaseResult {
  const report = offlineBudgetBackpressureReport();
  const formatted = formatBudgetPressure(report).join("\n");
  const ok = report.status === "exhausted"
    && report.metrics.tokens_used === 10_000
    && report.metrics.cost_used === 9.5
    && report.metrics.provider_retry_count === 2
    && report.metrics.deferred_tasks >= 1
    && report.metrics.sleeping_actors >= 1
    && report.metrics.accepted_tasks_preserved >= 1
    && formatted.includes("budget status=exhausted")
    && formatted.includes("deferred=1")
    && formatted.includes("sleeping=1")
    && formatted.includes("retries=2/3");
  return ok
    ? {
        name: "budget backpressure eval reports cost retry and pressure metrics",
        status: "pass",
        message: `budget status=${report.status} deferred=${report.metrics.deferred_tasks} sleeping=${report.metrics.sleeping_actors} retries=${report.metrics.provider_retry_count}/${report.metrics.max_provider_retries ?? "unlimited"} cost=${report.metrics.cost_used}/${report.metrics.cost_limit ?? "unlimited"}`
      }
    : {
        name: "budget backpressure eval reports cost retry and pressure metrics",
        status: "fail",
        message: formatted
      };
}

export function checkDogfoodHarnessQualityReportBehavior(): EvalCaseResult {
  const verification = { status: "success" as const, summary: "npm test passed for cart totals." };
  const review = {
    target_task_id: "coding_loop",
    reviewer: { agent_id: "reviewer", role: "reviewer" },
    verdict: "needs_revision" as const,
    score: 82,
    issues: [{ severity: "low" as const, message: "Add a zero-discount edge-case assertion." }],
    summary: "Review found a low-priority edge-case coverage warning."
  };
  const status = postChangeExecutionStatus({ review, verification });
  const cache = {
    status: "stable",
    cacheMode: "prefix-structured",
    providerId: "deepseek",
    model: "deepseek-v4-flash",
    purpose: "worker_coding_loop",
    cachedInputTokens: 6400,
    totalInputWithCacheTokens: 10000,
    cacheablePrefixTokensEstimate: 4096,
    hitRate: 0.64,
    diagnostics: "stable",
    outcome: "hit" as const
  };
  const card = buildResultCard({
    result: {
      session_id: "eval-dogfood-cart-fix",
      status,
      content: "Cart fix completed.",
      outcome: {
        changed_files: ["src/cart.ts", "src/cart.test.ts"],
        tests_run: [verification.summary],
        intermediate_artifacts: ["reports/cart-fix-summary.json"],
        final_summary: "Cart total bug fixed and tests passed."
      },
      artifact_path: "reports/cart-fix-result.json"
    },
    route: "work",
    snapshot: {
      session: {
        session_id: "eval-dogfood-cart-fix",
        swarm_id: "swarm_eval_dogfood",
        objective: "Fix cart total calculation",
        status: "completed",
        created_at: "2026-05-22T00:00:00.000Z",
        updated_at: "2026-05-22T00:00:01.000Z"
      },
      attempts: [],
      workers: [],
      graph: { tasks: [], edges: [] },
      blackboard_counts: {},
      changed_files: ["src/cart.ts", "src/cart.test.ts"],
      checks: [verification.summary],
      review,
      verification: {
        status: "success",
        summary: verification.summary,
        worker_id: "worker_cart_verify"
      },
      final_outcome: {
        changed_files: ["src/cart.ts", "src/cart.test.ts"],
        tests_run: [verification.summary],
        intermediate_artifacts: ["reports/cart-fix-summary.json"],
        final_summary: "Cart total bug fixed and tests passed."
      },
      usage_summary: {},
      task_contracts: { summary: { total: 0, pending: 0, running: 0, blocked: 0, completed: 0, failed: 0, read_only: 0, scoped_write: 0, workspace_write: 0, scoped_targets: [] }, tasks: [] },
      work_contracts: { summary: { active_workers: 0, running_workers: 0, pending_workers: 0, resumable_workers: 0, active_handoffs: 0, read_only: 0, scoped_write: 0, workspace_write: 0, scoped_targets: [] }, active_workers: [], resumable_workers: [], active_handoffs: [] }
    },
    cache
  });
  const artifacts = buildHeadlessRunArtifacts({
    objective: "Replay cart-fix dogfood fixture",
    workspace: "E:/Playground/Swarm",
    mode: "coding_loop",
    startedAt: "2026-05-22T00:00:00.000Z",
    endedAt: "2026-05-22T00:00:01.000Z",
    durationMs: 1000,
    capturedEvents: [],
    reportPath: "E:/Playground/Swarm/.swarm/local-tests/cart-fix/reports/run.report.json",
    telemetryPath: "E:/Playground/Swarm/.swarm/local-tests/cart-fix/reports/run.telemetry.json",
    trajectoryPath: "E:/Playground/Swarm/.swarm/local-tests/cart-fix/reports/run.trajectory.json",
    debugLogPath: "C:/Users/dev/.swarm/logs/cart-fix.log",
    stdoutPath: "E:/Playground/Swarm/.swarm/local-tests/cart-fix/stdout.log",
    stderrPath: "E:/Playground/Swarm/.swarm/local-tests/cart-fix/stderr.log",
    diffSummaryPath: "E:/Playground/Swarm/.swarm/local-tests/cart-fix/diff-summary.json",
    result: {
      session_id: "eval-dogfood-cart-fix",
      status,
      content: "Cart fix completed.",
      outcome: {
        changed_files: ["src/cart.ts", "src/cart.test.ts"],
        tests_run: [verification.summary],
        intermediate_artifacts: ["reports/cart-fix-summary.json"],
        final_summary: "Cart total bug fixed and tests passed."
      },
      artifact_path: "reports/cart-fix-result.json",
      result_card: card
    }
  });
  const quality = evaluateDogfoodReplay({
    id: "cart-fix-low-review-warning",
    objective: "Fix cart total calculation",
    workspaceSeed: { kind: "fixture", path: ".swarm/local-tests/cart-fix/seed" },
    expectedStatus: "completed",
    expectedChangedFiles: ["src/cart.ts", "src/cart.test.ts"],
    expectedTests: ["npm test"],
    enforceMinimalDiff: true,
    allowReviewWarningWhenVerified: true,
    cacheExpectation: {
      requireCacheFacts: true,
      minHitRate: 0.5,
      expectedOutcome: "hit"
    },
    artifactExpectation: {
      requireReport: true,
      requireTelemetry: true,
      requireTrajectory: true,
      requireDebugLog: true,
      requireStdout: true,
      requireStderr: true,
      requireDiffSummary: true
    }
  }, {
    resultCard: card,
    report: artifacts.report,
    telemetry: artifacts.telemetry,
    trajectory: artifacts.trajectory,
    artifactIndex: artifacts.artifactIndex,
    stdout: "npm test passed for cart totals.",
    stderr: "",
    diffSummary: "src/cart.ts and src/cart.test.ts changed."
  });
  const formatted = formatDogfoodQualityReport(quality).join("\n");
  const ok = quality.status === "pass"
    && quality.finalStatus === "completed"
    && quality.reviewStatus === "warning"
    && quality.reviewSeverity === "low"
    && quality.verificationStatus === "passed"
    && quality.cacheHitRate === 0.64
    && quality.cacheRoi?.schema_version === "swarm.cache_roi.v1"
    && quality.cacheRoi?.saved_tokens === 6400
    && quality.artifactKinds.includes("trajectory")
    && quality.artifactKinds.includes("stdout")
    && quality.artifactKinds.includes("stderr")
    && quality.artifactKinds.includes("diff_summary")
    && quality.findings.some((finding) => finding.severity === "warning" && finding.category === "quality")
    && !quality.failureCategories.length
    && formatted.includes("cache_hit_rate=64%")
    && formatted.includes("cache_roi=saved 6400t")
    && formatted.includes("trajectory=E:/Playground/Swarm/.swarm/local-tests/cart-fix/reports/run.trajectory.json");
  return ok
    ? { name: "dogfood harness grades quality artifacts without failing low review warnings", status: "pass", message: "offline dogfood fixture records report, telemetry, trajectory, logs, diff summary, cache facts, and verified low review warning" }
    : { name: "dogfood harness grades quality artifacts without failing low review warnings", status: "fail", message: formatted };
}

export function checkRealSwarmOfflineEvalSuiteBehavior(): EvalCaseResult {
  const suite = runOfflineRealSwarmEvalSuite();
  const formatted = formatRealSwarmEvalSuite(suite).join("\n");
  const kinds = suite.scenarios.map((scenario) => scenario.kind);
  const cacheReuse = suite.scenarios.find((scenario) => scenario.kind === "cache_reuse");
  const conflict = suite.scenarios.find((scenario) => scenario.kind === "conflict");
  const lspFallback = suite.scenarios.find((scenario) => scenario.kind === "lsp_fallback");
  const symphonyIntake = suite.scenarios.find((scenario) => scenario.kind === "symphony_intake");
  const ok = suite.schema_version === "swarm.real_swarm_eval_suite.v1"
    && suite.providerMode === "fake-provider"
    && suite.status === "pass"
    && realSwarmEvalReleaseGateStatus(suite) === "pass"
    && kinds.join(",") === "bugfix,feature,refactor,conflict,handoff,symphony_intake,lsp_fallback,cache_reuse"
    && suite.scenarios.every((scenario) => scenario.failureCategories.length === 0)
    && suite.scenarios.every((scenario) => scenario.tests.length > 0 && scenario.tests.every((item) => item.status === "pass"))
    && suite.summary.cache.hitCalls > 0
    && suite.summary.cache.readTokens > 0
    && suite.summary.cache.writeTokens > 0
    && (cacheReuse?.cache.hitCalls ?? 0) > 0
    && (cacheReuse?.cache.writeTokens ?? 0) > 0
    && (conflict?.handoffCount ?? 0) > 0
    && conflict?.conflictResolution.resolved === true
    && lspFallback?.lspFallback.used === true
    && symphonyIntake?.symphonyIntake.accepted === true
    && (symphonyIntake?.symphonyIntake.workItems ?? 0) > 0
    && suite.summary.latencyMs.max > 0
    && suite.summary.providerRetries > 0
    && suite.optionalRealProviderDogfood.defaultEnabled === false
    && suite.optionalRealProviderDogfood.command.includes("--real-swarm")
    && formatted.includes("release_gate=pass blocking=none")
    && formatted.includes("provider_retries=");
  return ok
    ? {
        name: "real swarm offline eval suite covers collaboration quality cache handoff LSP and provider gates",
        status: "pass",
        message: `offline fake-provider suite covers ${kinds.length} scenarios with cache_read=${suite.summary.cache.readTokens} handoffs=${suite.summary.handoffCount}`
      }
    : {
        name: "real swarm offline eval suite covers collaboration quality cache handoff LSP and provider gates",
        status: "fail",
        message: formatted
      };
}

export function checkWorkerAdmissionQueueBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { SwarmRuntime } from "@swarm/runtime";
import { CodingAgentLoop } from "@swarm/runtime";
import { buildWorkRecordFromRuntimeEvent } from "./dist/runtime/work-protocol.js";
import { formatRuntimeEventBrief } from "./dist/runtime/event-formatters.js";

const dir = mkdtempSync(resolve(tmpdir(), "swarm-worker-queue-eval-"));
const workspace = resolve(dir, "workspace");
mkdirSync(workspace, { recursive: true });
const runtime = new SwarmRuntime({ swarmTools: false, databasePath: resolve(dir, "swarm.db"), workspace });
const runtimeAny = runtime;
runtime.settings.permissions.defaultMode = "yolo";
runtime.settings.runtime.maxAgents = 2;
runtime.settings.runtime.maxParallelTasks = 1;
runtimeAny.ensureLoopSession("worker_queue_parent", "Parent eval session");
runtimeAny.decideAgentSpawn = async (request) => ({
  agent_spec_id: "researcher",
  invocation_mode: "call_subagent",
  reason: "eval admission control",
  confidence: 1,
  display_name: request.task.includes("second") ? "Byron" : "Ada",
  role_title: "Researcher",
  persona_brief: "Stay concise."
});

let running = 0;
let maxRunning = 0;
let runCalls = 0;
let releaseFirst;
const firstGate = new Promise((resolve) => {
  releaseFirst = resolve;
});
const workerEvents = [];
const queueEvents = [];
const originalRun = CodingAgentLoop.prototype.run;
CodingAgentLoop.prototype.run = async function() {
  runCalls += 1;
  running += 1;
  maxRunning = Math.max(maxRunning, running);
  const workerId = this.options?.workerId ?? \`worker_\${runCalls}\`;
  if (runCalls === 1) {
    await firstGate;
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  running -= 1;
  return {
    session_id: \`worker_loop_\${workerId}\`,
    content: \`done \${workerId}\`,
    status: "completed",
    outcome: {
      changed_files: [],
      tests_run: [],
      intermediate_artifacts: [],
      final_summary: \`done \${workerId}\`
    }
  };
};

const waitFor = async (predicate, label) => {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(\`timeout waiting for \${label}\`);
};

runtime.events.onEvent((event) => {
  if (event.type === "worker") {
    workerEvents.push({
      objective: event.worker.objective,
      status: event.status,
      blocked_reason: event.worker.blocked_reason
    });
  } else if (event.type === "queue") {
    queueEvents.push(event);
  }
});

const requestFor = (name) => ({
  parent_session_id: "worker_queue_parent",
  requested_by: "main_swarm",
  capability: "research.repo",
  task: \`\${name} delegated research task with enough scope to justify worker coordination and return concrete evidence from the current workspace.\`,
  context: "Inspect current runtime behavior and summarize findings."
});

try {
  const firstPromise = runtimeAny.invokeAgent(requestFor("first"));
  await waitFor(() => running === 1, "first worker to start");
  const secondPromise = runtimeAny.invokeAgent(requestFor("second"));
  await waitFor(
    () => runtime.workerStateStore.listByParent("worker_queue_parent").some((worker) =>
      worker.objective.includes("second delegated") && worker.status === "pending"
    ),
    "second worker pending"
  );
  const snapshotDuringQueue = runtime.getWorkSnapshot("worker_queue_parent");
  const secondQueuedActive = snapshotDuringQueue.work_contracts.active_workers.find((worker) =>
    worker.objective.includes("second delegated")
  );
  const secondQueuedResumable = snapshotDuringQueue.work_contracts.resumable_workers.find((worker) =>
    worker.objective.includes("second delegated")
  );
  const secondPendingEvent = workerEvents.find((event) =>
    event.objective?.includes("second delegated") && event.status === "pending"
  );
  const workerQueueEnqueue = queueEvents.find((event) => event.queue === "worker_slots" && event.operation === "enqueue");
  const enqueueWork = workerQueueEnqueue ? buildWorkRecordFromRuntimeEvent(workerQueueEnqueue, new Date(0).toISOString()) : undefined;
  const enqueueBrief = workerQueueEnqueue ? formatRuntimeEventBrief(workerQueueEnqueue) : undefined;
  releaseFirst();
  const results = await Promise.all([firstPromise, secondPromise]);
  await waitFor(
    () => workerEvents.some((event) => event.objective?.includes("second delegated") && event.status === "running"),
    "second worker running"
  );
  const secondRunningEvent = workerEvents.find((event) =>
    event.objective?.includes("second delegated") && event.status === "running"
  );
  const workerQueueDequeue = queueEvents.find((event) => event.queue === "worker_slots" && event.operation === "dequeue");
  const secondFinal = runtime.workerStateStore.listByParent("worker_queue_parent").find((worker) =>
    worker.objective.includes("second delegated")
  );
  const ok = maxRunning === 1
    && secondPendingEvent?.blocked_reason?.includes("Waiting for a worker slot")
    && workerQueueEnqueue?.session_id === "worker_queue_parent"
    && workerQueueEnqueue?.id === secondFinal?.worker_id
    && workerQueueEnqueue?.message?.includes("Waiting for a worker slot")
    && enqueueWork?.kind === "queue"
    && enqueueWork?.session_id === "worker_queue_parent"
    && enqueueWork?.worker_id === secondFinal?.worker_id
    && enqueueBrief?.includes("queue:worker_slots")
    && workerQueueDequeue?.session_id === "worker_queue_parent"
    && workerQueueDequeue?.id === secondFinal?.worker_id
    && workerQueueDequeue?.message?.includes("Worker slot granted")
    && snapshotDuringQueue.work_contracts.summary.active_workers === 2
    && snapshotDuringQueue.work_contracts.summary.running_workers === 1
    && snapshotDuringQueue.work_contracts.summary.pending_workers === 1
    && secondQueuedActive?.status === "pending"
    && !secondQueuedResumable
    && secondRunningEvent?.status === "running"
    && secondFinal?.status === "completed"
    && results[1]?.status === "success";
  console.log(JSON.stringify({
    ok,
    maxRunning,
    queueOperations: queueEvents.map((event) => ({ queue: event.queue, operation: event.operation, session_id: event.session_id, id: event.id, message: event.message })),
    secondPendingEvent,
    enqueueWork,
    enqueueBrief,
    secondQueuedActiveStatus: secondQueuedActive?.status,
    secondQueuedResumableStatus: secondQueuedResumable?.status,
    secondRunningEvent,
    secondFinalStatus: secondFinal?.status,
    secondResultStatus: results[1]?.status
  }));
} finally {
  CodingAgentLoop.prototype.run = originalRun;
  runtime.dispose();
  rmSync(dir, { recursive: true, force: true });
}
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 15_000
  });
  const output = result.stdout.trim().split(/\\r?\\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    ok?: boolean;
    maxRunning?: number;
    queueOperations?: Array<{ queue?: string; operation?: string; session_id?: string; id?: string; message?: string }>;
    secondPendingEvent?: { status?: string; blocked_reason?: string };
    enqueueWork?: { kind?: string; session_id?: string; worker_id?: string };
    enqueueBrief?: string;
    secondQueuedActiveStatus?: string;
    secondQueuedResumableStatus?: string;
    secondRunningEvent?: { status?: string };
    secondFinalStatus?: string;
    secondResultStatus?: string;
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in the failure message below.
  }
  return result.status === 0 && parsed.ok
    ? { name: "worker admission queues delegates behind runtime parallel slots", status: "pass", message: "second invokeAgent call is persisted as pending, exposed in work contracts, and only starts after the first worker releases the sole slot" }
    : {
        name: "worker admission queues delegates behind runtime parallel slots",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}
