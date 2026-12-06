import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { defaultSwarmSettings, getModelReadiness, getProviderModels, loadSwarmSettings, setModelSelection, type SwarmConfig } from "@swarm/config";
import { OpenAIProvider } from "@swarm/providers";
import { evaluateCodingLoopCacheLab } from "@swarm/runtime";
import { CustomCommandProvider, renderCustomCommandObjective } from "@swarm/tooling/extensions";
import { buildHeadlessRunArtifacts } from "@swarm/runtime";
import { buildLatestRunDiagnosis } from "@swarm/runtime";
import { evaluatePromptCacheSlo, promptCacheTrendFromStatuses } from "@swarm/runtime";
import { buildResultCard } from "@swarm/runtime";
import { postChangeExecutionStatus } from "@swarm/runtime";
import type { EvalCaseResult } from "../helpers.js";

export function checkModelReadinessRejectsUnknownProviderModels(root: string): EvalCaseResult {
  const settings = defaultSwarmSettings();
  settings.models.defaultProvider = "deepseek";
  settings.models.planner = "deepseek/deepseek-v4-pro";
  settings.models.worker = "deepseek/deepseek-chat";
  settings.models.aggregator = "deepseek/deepseek-chat";
  const config: SwarmConfig = {
    version: 1,
    created_at: "2026-05-09T00:00:00.000Z",
    primaryProvider: "",
    primaryApiKey: "",
    providerApiKeys: {},
    modelProviderApiKeys: { openai: "" },
    note: "eval"
  };
  const deepseekModels = getProviderModels(settings.providers.deepseek);
  const readiness = getModelReadiness(settings.models.planner, settings, config);

  const customSettings = defaultSwarmSettings();
  customSettings.providers.freeform = {
    id: "freeform",
    name: "Freeform",
    protocol: "openai-chat-completions",
    baseURL: "https://example.test/v1",
    modelListProtocol: "none",
    apiKeyEnv: "FREEFORM_API_KEY",
    apiKeyRequired: false,
    auth: "none",
    custom: true,
    models: {}
  };
  const customReadiness = getModelReadiness("freeform/anything-goes", customSettings, config);

  const script = `
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const home = join(tmpdir(), "swarm-provider-model-eval-" + Date.now().toString(36));
process.env.SWARM_HOME = home;
mkdirSync(home, { recursive: true });

const { defaultSwarmSettings } = await import("@swarm/config");
const { OpenAIProvider } = await import("@swarm/providers");

const settings = defaultSwarmSettings();
settings.models.defaultProvider = "deepseek";
settings.models.planner = "deepseek/deepseek-v4-pro";
settings.models.worker = "deepseek/deepseek-chat";
settings.models.aggregator = "deepseek/deepseek-chat";
writeFileSync(join(home, "settings.json"), JSON.stringify(settings, null, 2), "utf8");
writeFileSync(join(home, "config.json"), JSON.stringify({
  version: 1,
  created_at: "2026-05-09T00:00:00.000Z",
  primaryProvider: "",
  primaryApiKey: "",
  providerApiKeys: {},
  modelProviderApiKeys: { openai: "" },
  note: "eval"
}, null, 2), "utf8");

try {
  const provider = new OpenAIProvider();
  await provider.generateText({ system: "test", user: "test" });
  console.log(JSON.stringify({ ok: false, message: "" }));
} catch (error) {
  console.log(JSON.stringify({
    ok: true,
    message: error instanceof Error ? error.message : String(error)
  }));
} finally {
  rmSync(home, { recursive: true, force: true });
}
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 10_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: { ok?: boolean; message?: string } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }

  const ok = deepseekModels.includes("deepseek-chat")
    && deepseekModels.includes("deepseek-reasoner")
    && readiness.configured === false
    && readiness.reason?.includes('Unknown model "deepseek-v4-pro" for provider "deepseek"')
    && readiness.reason.includes("deepseek-chat")
    && readiness.reason.includes("deepseek-reasoner")
    && customReadiness.configured === true
    && parsed.ok === true
    && parsed.message?.includes('Unknown model "deepseek-v4-pro" for provider "deepseek"')
    && parsed.message.includes("swarm providers refresh deepseek");
  return ok
    ? { name: "model readiness rejects unknown provider models before runtime calls", status: "pass", message: "unknown provider/model pairs fail in readiness checks and provider resolution while model-less custom providers remain flexible" }
    : {
        name: "model readiness rejects unknown provider models before runtime calls",
        status: "fail",
        message: `deepseekModels=${JSON.stringify(deepseekModels)} readiness=${JSON.stringify(readiness)} customReadiness=${JSON.stringify(customReadiness)} exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkSetModelSelectionRejectsUnknownProviderModels(): EvalCaseResult {
  const previousHome = process.env.SWARM_HOME;
  const home = mkdtempSync(resolve(tmpdir(), "swarm-model-selection-home-"));
  try {
    process.env.SWARM_HOME = home;
    let rejected = "";
    try {
      setModelSelection({
        defaultProvider: "deepseek",
        planner: "deepseek-v4-pro"
      });
    } catch (error) {
      rejected = error instanceof Error ? error.message : String(error);
    }
    const afterReject = loadSwarmSettings();
    setModelSelection({
      defaultProvider: "deepseek",
      planner: "deepseek-chat",
      worker: "deepseek-chat",
      aggregator: "deepseek-chat"
    });
    const accepted = loadSwarmSettings();
    const ok = rejected.includes('planner model "deepseek/deepseek-v4-pro" is invalid')
      && rejected.includes('Unknown model "deepseek-v4-pro" for provider "deepseek"')
      && afterReject.models.planner === ""
      && accepted.models.defaultProvider === "deepseek"
      && accepted.models.planner === "deepseek/deepseek-chat"
      && accepted.models.worker === "deepseek/deepseek-chat"
      && accepted.models.aggregator === "deepseek/deepseek-chat";
    return ok
      ? { name: "model selection rejects unknown provider models before persisting settings", status: "pass", message: "setModelSelection fails fast on known-bad provider/model pairs and preserves existing settings" }
      : {
          name: "model selection rejects unknown provider models before persisting settings",
          status: "fail",
          message: `rejected=${rejected} afterReject=${JSON.stringify(afterReject.models)} accepted=${JSON.stringify(accepted.models)}`
        };
  } finally {
    if (previousHome === undefined) {
      delete process.env.SWARM_HOME;
    } else {
      process.env.SWARM_HOME = previousHome;
    }
    rmSync(home, { recursive: true, force: true });
  }
}

export function checkOpenAIProviderReloadBehavior(): EvalCaseResult {
  const previousHome = process.env.SWARM_HOME;
  const home = mkdtempSync(resolve(tmpdir(), "swarm-provider-reload-home-"));
  try {
    process.env.SWARM_HOME = home;
    const openAIModels = getProviderModels(loadSwarmSettings().providers.openai);
    const first = openAIModels[0];
    const second = openAIModels.find((model) => model !== first);
    if (!first || !second) {
      return {
        name: "OpenAI provider reload picks up updated model settings",
        status: "fail",
        message: `openaiModels=${JSON.stringify(openAIModels)}`
      };
    }
    const firstModelRef = `openai/${first}`;
    const secondModelRef = `openai/${second}`;
    setModelSelection({
      defaultProvider: "openai",
      planner: firstModelRef,
      worker: firstModelRef,
      aggregator: firstModelRef
    });
    const provider = new OpenAIProvider();
    setModelSelection({
      defaultProvider: "openai",
      planner: secondModelRef,
      worker: secondModelRef,
      aggregator: secondModelRef
    });
    provider.reload();
    const ok = provider.model === secondModelRef
      && provider.workerModel === secondModelRef
      && provider.aggregatorModel === secondModelRef
      && provider.readiness().every((item) => item.modelRef === secondModelRef);
    return ok
      ? { name: "OpenAI provider reload picks up updated model settings", status: "pass", message: "provider.reload refreshes planner, worker, and aggregator model selections from settings" }
      : {
          name: "OpenAI provider reload picks up updated model settings",
          status: "fail",
          message: `planner=${provider.model} worker=${provider.workerModel} aggregator=${provider.aggregatorModel} readiness=${JSON.stringify(provider.readiness())}`
        };
  } finally {
    if (previousHome === undefined) {
      delete process.env.SWARM_HOME;
    } else {
      process.env.SWARM_HOME = previousHome;
    }
    rmSync(home, { recursive: true, force: true });
  }
}

export function checkHeadlessRunModelReadinessPreflight(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const home = join(tmpdir(), "swarm-headless-readiness-eval-" + Date.now().toString(36));
mkdirSync(home, { recursive: true });
writeFileSync(join(home, "settings.json"), JSON.stringify({
  version: 1,
  models: {
    defaultProvider: "deepseek",
    planner: "deepseek/deepseek-v4-pro",
    worker: "deepseek/deepseek-chat",
    aggregator: "deepseek/deepseek-chat",
    apiKeyEnv: "",
    maxOutputTokens: null
  },
  providers: {
    deepseek: {
      id: "deepseek",
      name: "DeepSeek",
      protocol: "openai-chat-completions",
      baseURL: "https://api.deepseek.com",
      modelListProtocol: "openai",
      modelListURL: "https://api.deepseek.com/models",
      apiKeyEnv: "DEEPSEEK_API_KEY",
      apiKeyRequired: true,
      auth: "bearer",
      models: {
        "deepseek-chat": { name: "DeepSeek Chat", default: true },
        "deepseek-reasoner": { name: "DeepSeek Reasoner" }
      },
      discoveredModels: {}
    }
  },
  enabledProviders: [],
  disabledProviders: [],
  runtime: {
    maxAgents: 8,
    maxParallelTasks: 3,
    taskTimeoutMs: 120000,
    databasePath: ".swarm/state/swarm.db",
    projectArtifactDir: ".swarm/artifacts"
  },
  tools: { webSearch: true, directWrite: true },
  permissions: { defaultMode: "ask", allow: [], ask: [], deny: [], additionalDirectories: [] },
  ui: { theme: "default" },
  telemetry: { enabled: false },
  extensions: {
    capabilities: { disabled: [], hiddenFromModel: [] },
    skills: { enabled: true, loadProjectSkills: "trustedWorkspaces", roots: [], maxSkills: 100 },
    commands: { enabled: true, loadProjectCommands: "trustedWorkspaces", roots: [], maxCommands: 100 },
    mcp: { enabled: false, exposeGatewayServer: false, servers: {} },
    plugins: { enabled: true, loadProjectPlugins: "trustedWorkspaces", roots: [], disabled: [], maxPlugins: 100 }
  }
}, null, 2), "utf8");
writeFileSync(join(home, "config.json"), JSON.stringify({
  version: 1,
  created_at: "2026-05-09T00:00:00.000Z",
  primaryProvider: "deepseek",
  primaryApiKey: "",
  providerApiKeys: { deepseek: "token" },
  modelProviderApiKeys: { openai: "" },
  note: "eval"
}, null, 2), "utf8");

const child = await import("node:child_process");
const result = child.spawnSync(process.execPath, ["./dist/index.js", "run", "test headless preflight"], {
  cwd: process.cwd(),
  env: { ...process.env, SWARM_HOME: home },
  encoding: "utf8",
  timeout: 10000
});
console.log(JSON.stringify({
  status: result.status,
  stdout: result.stdout.trim(),
  stderr: result.stderr.trim()
}));
rmSync(home, { recursive: true, force: true });
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 15_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: { status?: number | null; stdout?: string; stderr?: string } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Keep raw output in failure below.
  }
  const stderr = parsed.stderr ?? "";
  const ok = result.status === 0
    && parsed.status === 1
    && stderr.includes("No usable model provider is configured.")
    && stderr.includes('planner: Unknown model "deepseek-v4-pro" for provider "deepseek"')
    && stderr.includes('Run "swarm onboard" or fix ~/.swarm/settings.json and ~/.swarm/config.json.')
    && !stderr.includes("Missing API key for provider");
  return ok
    ? { name: "headless run reports model readiness failures before runtime startup", status: "pass", message: "swarm run fails early with concrete provider/model diagnostics instead of a later provider error" }
    : {
        name: "headless run reports model readiness failures before runtime startup",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkRealTaskReplayStatusCacheDiagnosisBehavior(): EvalCaseResult {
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
      session_id: "eval-real-task-cart-fix",
      status,
      content: "Cart fix completed.",
      outcome: {
        changed_files: ["src/cart.ts", "src/cart.test.ts"],
        tests_run: [verification.summary],
        intermediate_artifacts: ["reports/cart-fix-summary.json"],
        final_summary: "Cart total bug fixed and tests passed."
      }
    },
    route: "work",
    snapshot: {
      session: {
        session_id: "eval-real-task-cart-fix",
        swarm_id: "swarm_eval_real_task",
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
    objective: "Replay cart-fix eval fixture",
    workspace: "E:/Playground/Swarm",
    mode: "coding_loop",
    startedAt: "2026-05-22T00:00:00.000Z",
    endedAt: "2026-05-22T00:00:01.000Z",
    durationMs: 1000,
    capturedEvents: [],
    result: {
      session_id: "eval-real-task-cart-fix",
      status,
      content: "Cart fix completed.",
      result_card: card
    }
  });
  const diagnosis = buildLatestRunDiagnosis({
    report: artifacts.report,
    telemetry: artifacts.telemetry,
    resultCard: card,
    promptCache: cache,
    promptCacheTrend: promptCacheTrendFromStatuses([cache]),
    latestDetail: { source: "ai", title: "Assistant Detail", route: "coding_loop", sessionId: "eval-real-task-cart-fix" }
  });
  const ok = status === "completed"
    && card.status === "completed"
    && card.review.status === "warning"
    && card.changedFiles.includes("src/cart.ts")
    && card.checks.some((check) => check.status === "passed")
    && artifacts.telemetry.llm.cache_trend.source === "result_card_fallback"
    && artifacts.telemetry.llm.cache_trend.hit_rate === 0.64
    && artifacts.telemetry.llm.cache_slo.status === "pass"
    && artifacts.telemetry.llm.cache_slo.metrics.hit_tokens === 6400
    && diagnosis.detail.includes("route=work (raw=coding_loop)")
    && diagnosis.detail.includes("hit_rate=64%");
  return ok
    ? { name: "real-task replay eval preserves status, cache, and diagnosis evidence", status: "pass", message: "verified cart-fix style fixture stays completed with review warning and cache diagnosis evidence" }
    : {
        name: "real-task replay eval preserves status, cache, and diagnosis evidence",
        status: "fail",
    message: `status=${status} card=${JSON.stringify({ status: card.status, review: card.review, checks: card.checks, changedFiles: card.changedFiles })} cacheTrend=${JSON.stringify(artifacts.telemetry.llm.cache_trend)} diagnosis=${diagnosis.detail}`
      };
}

export function checkProviderFaultLatestDiagnosisBehavior(): EvalCaseResult {
  const diagnosis = buildLatestRunDiagnosis({
    events: [{
      type: "error",
      message: "HTTP 429 rate limit for Authorization: Bearer abcdefghijklmnop and apiKey=sk-testabcdef"
    }],
    latestDetail: { source: "event", title: "Event Detail", route: "coding_loop", sessionId: "eval-provider-fault" }
  });
  const ok = diagnosis.detail.includes("provider_rate_limit")
    && diagnosis.detail.includes("Model provider rate limit or quota was hit")
    && diagnosis.detail.includes("Bearer REDACTED")
    && diagnosis.detail.includes("apiKey=REDACTED")
    && !diagnosis.detail.includes("abcdefghijklmnop")
    && !diagnosis.detail.includes("sk-testabcdef");
  return ok
    ? { name: "provider fault eval surfaces retry recovery without secrets", status: "pass", message: "rate-limit diagnosis stays actionable and redacted" }
    : { name: "provider fault eval surfaces retry recovery without secrets", status: "fail", message: diagnosis.detail };
}

export function checkCacheMissFallbackTelemetryBehavior(): EvalCaseResult {
  const cache = {
    status: "changed",
    cacheMode: "prefix-structured",
    providerId: "deepseek",
    model: "deepseek-v4-flash",
    purpose: "worker_coding_loop",
    cachedInputTokens: 0,
    totalInputWithCacheTokens: 4096,
    cacheablePrefixTokensEstimate: 4096,
    hitRate: 0,
    diagnostics: "requestPrefixHash4096",
    changed: ["requestPrefixHash4096"],
    changedSections: ["tools"],
    missReason: "changed_tools",
    outcome: "miss" as const,
    reason: "cacheable prompt prefix changed",
    recommendation: "Keep stable system text and tool schemas unchanged across turns."
  };
  const artifacts = buildHeadlessRunArtifacts({
    objective: "Replay cache-miss fixture",
    workspace: "E:/Playground/Swarm",
    mode: "coding_loop",
    startedAt: "2026-05-22T00:00:00.000Z",
    endedAt: "2026-05-22T00:00:01.000Z",
    durationMs: 1000,
    capturedEvents: [],
    result: {
      session_id: "eval-cache-miss",
      status: "completed",
      content: "Done",
      result_card: {
        sessionId: "eval-cache-miss",
        status: "completed",
        route: "work",
        summary: "Done",
        changedFiles: [],
        checks: [],
        review: { status: "skipped", summary: "not recorded" },
        risks: [],
        recovery: [],
        artifacts: [],
        next: [],
        cache
      }
    }
  });
  const diagnosis = buildLatestRunDiagnosis({
    telemetry: artifacts.telemetry,
    resultCard: artifacts.report.result?.result_card,
    promptCache: cache,
    promptCacheTrend: promptCacheTrendFromStatuses([cache], "result_card_fallback"),
    latestDetail: { source: "ai", title: "Assistant Detail", route: "coding_loop", sessionId: "eval-cache-miss" }
  });
  const trend = artifacts.telemetry.llm.cache_trend;
  const ok = trend.source === "result_card_fallback"
    && trend.miss_calls === 1
    && trend.hit_calls === 0
    && trend.changed_sections.includes("tools")
    && trend.miss_reasons.changed_tools === 1
    && artifacts.telemetry.llm.cache_impact?.schema_version === "swarm.cache_impact.v1"
    && artifacts.telemetry.llm.cache_impact.changed_dimensions.includes("schema")
    && artifacts.telemetry.llm.cache_impact.reasons.some((reason) => reason.includes("miss_reason=changed_tools"))
    && artifacts.telemetry.llm.cache_slo.metrics.changed_prefix_misses === 1
    && artifacts.telemetry.llm.prompt_cache_diagnostics.changed === 1
    && diagnosis.detail.includes("cache_trend_source=result_card_fallback")
    && diagnosis.detail.includes("miss_reason=changed_tools")
    && diagnosis.detail.includes("changed_sections=tools")
    && diagnosis.detail.includes("changed=requestPrefixHash4096")
    && diagnosis.detail.includes("cacheable prompt prefix changed");
  return ok
    ? { name: "cache miss eval preserves fallback telemetry and miss reason", status: "pass", message: "changed-prefix cache misses fail if fallback trend, impact reason, or diagnosis disappears" }
    : { name: "cache miss eval preserves fallback telemetry and miss reason", status: "fail", message: `trend=${JSON.stringify(trend)} impact=${JSON.stringify(artifacts.telemetry.llm.cache_impact)} diagnostics=${JSON.stringify(artifacts.telemetry.llm.prompt_cache_diagnostics)} diagnosis=${diagnosis.detail}` };
}

export function checkCacheSloGateBehavior(): EvalCaseResult {
  const stableGate = evaluatePromptCacheSlo(promptCacheTrendFromStatuses([
    {
      status: "stable",
      outcome: "hit",
      cachedInputTokens: 6400,
      totalInputWithCacheTokens: 10000,
      cacheCreationInputTokens: 250
    }
  ], "provider_usage"), {
    requireTrend: true,
    minCalls: 1,
    minHitRate: 0.5,
    maxChangedPrefixMisses: 0,
    maxFallbackCalls: 0,
    maxProviderUsageMissingCalls: 0
  });
  const changedGate = evaluatePromptCacheSlo(promptCacheTrendFromStatuses([
    {
      status: "changed",
      outcome: "miss",
      changed: ["requestPrefixHash4096"],
      changedSections: ["tools"],
      missReason: "changed_tools",
      cachedInputTokens: 0,
      totalInputWithCacheTokens: 4096
    }
  ], "provider_usage"), {
    minHitRate: 0.5,
    maxChangedPrefixMisses: 0
  });
  const fallbackGate = evaluatePromptCacheSlo(promptCacheTrendFromStatuses([
    {
      status: "stable",
      outcome: "hit",
      cachedInputTokens: 1200,
      totalInputWithCacheTokens: 2000
    }
  ], "result_card_fallback"), {
    maxFallbackCalls: 0,
    maxProviderUsageMissingCalls: 0
  });
  const missingGate = evaluatePromptCacheSlo(promptCacheTrendFromStatuses([]), {
    requireTrend: true
  });

  const ok = stableGate.status === "pass"
    && stableGate.state === "stable"
    && changedGate.status === "fail"
    && changedGate.metrics.changedPrefixMisses === 1
    && changedGate.metrics.missReasons.changed_tools === 1
    && changedGate.failures.some((failure) => failure.includes("changed-prefix misses"))
    && fallbackGate.status === "fail"
    && fallbackGate.metrics.fallbackCalls === 1
    && fallbackGate.metrics.providerUsageMissingCalls === 1
    && missingGate.status === "fail"
    && missingGate.failures.some((failure) => failure.includes("cache trend is missing"));
  return ok
    ? { name: "cache SLO eval gates fallback, missing usage, and changed-prefix regressions", status: "pass", message: `stable=${stableGate.summary} changed=${changedGate.summary} fallback=${fallbackGate.summary}` }
    : { name: "cache SLO eval gates fallback, missing usage, and changed-prefix regressions", status: "fail", message: `stable=${JSON.stringify(stableGate)} changed=${JSON.stringify(changedGate)} fallback=${JSON.stringify(fallbackGate)} missing=${JSON.stringify(missingGate)}` };
}

export function checkCacheLabReplayBehavior(): EvalCaseResult {
  const stableSystem = { text: "runtime protocol v1", cache: true, section: "system" as const };
  const stableTools = { text: JSON.stringify({ tools: ["Read", "Grep", "Bash"] }), cache: true, section: "tools" as const };
  const stableWorkspace = { text: JSON.stringify({ detected: ["node", "typescript"], scripts: ["test", "check"] }), cache: true, section: "workspace" as const };
  const firstTail = { text: JSON.stringify({ objective: "fix cart total", recent_files: ["src/cart.ts"] }), cache: false, section: "context" as const };
  const secondTail = { text: JSON.stringify({ objective: "fix cart total", recent_files: ["src/cart.test.ts"], dirty_files: ["src/cart.ts"] }), cache: false, section: "context" as const };
  const driftTools = { text: JSON.stringify({ tools: ["Read", "Grep"] }), cache: true, section: "tools" as const };

  const lab = evaluateCodingLoopCacheLab([
    {
      label: "first",
      cacheKey: "swarm:main:stable:first",
      system: [stableSystem],
      user: [stableTools, stableWorkspace, firstTail],
      cachedInputTokens: 0,
      totalInputWithCacheTokens: 6000
    },
    {
      label: "volatile-tail-change",
      cacheKey: "swarm:main:stable:first",
      system: [stableSystem],
      user: [stableTools, stableWorkspace, secondTail],
      cachedInputTokens: 4200,
      totalInputWithCacheTokens: 6000
    },
    {
      label: "tool-prefix-drift",
      cacheKey: "swarm:main:stable:changed",
      system: [stableSystem],
      user: [driftTools, stableWorkspace, secondTail],
      cachedInputTokens: 0,
      totalInputWithCacheTokens: 6000
    }
  ]);
  const volatileReplay = lab.replays[1];
  const driftReplay = lab.replays[2];
  const ok = lab.replays[0]?.missReason === "cold_start"
    && volatileReplay?.prefixDrift === false
    && volatileReplay.hitRate === 0.7
    && volatileReplay.changedSections.length === 0
    && volatileReplay.stablePrefixIdentity === lab.baseline?.stablePrefixIdentity
    && volatileReplay.volatileTailTokensEstimate !== lab.replays[0]?.volatileTailTokensEstimate
    && driftReplay?.prefixDrift === true
    && driftReplay.missReason === "prefix_drift"
    && driftReplay.changedSections.includes("tools");
  return ok
    ? { name: "cache lab replay distinguishes volatile tail from stable prefix drift", status: "pass", message: `volatile_hit=${volatileReplay?.hitRate} drift_sections=${driftReplay?.changedSections.join(",")}` }
    : { name: "cache lab replay distinguishes volatile tail from stable prefix drift", status: "fail", message: JSON.stringify(lab) };
}

export function checkCustomCommandProviderBehavior(): EvalCaseResult {
  const previousHome = process.env.SWARM_HOME;
  const previousTrustedRoot = process.env.SWARM_TRUSTED_WORKSPACE_ROOT;
  const home = mkdtempSync(resolve(tmpdir(), "swarm-custom-commands-home-"));
  const workspace = mkdtempSync(resolve(tmpdir(), "swarm-custom-commands-workspace-"));
  try {
    process.env.SWARM_HOME = home;
    process.env.SWARM_TRUSTED_WORKSPACE_ROOT = workspace;
    const userCommands = resolve(home, "commands");
    const projectCommands = resolve(workspace, ".swarm", "commands");
    mkdirSync(userCommands, { recursive: true });
    mkdirSync(projectCommands, { recursive: true });
    writeFileSync(resolve(userCommands, "summarize.md"), [
      "---",
      "description: Summarize the requested target.",
      "argument-hint: <target>",
      "---",
      "Summarize $ARGUMENTS in three bullets."
    ].join("\n"), "utf8");
    writeFileSync(resolve(projectCommands, "review.md"), [
      "---",
      "name: review-change",
      "description: Review the current change.",
      "---",
      "Review $ARGUMENTS and focus on regressions."
    ].join("\n"), "utf8");
    const settings = defaultSwarmSettings();
    const provider = new CustomCommandProvider({ settings, workspace });
    const commands = provider.listCommands();
    const summarize = provider.getCommand("summarize");
    const review = provider.getCommand("review-change");
    const objective = summarize ? renderCustomCommandObjective(summarize, "src/index.ts") : "";
    const capabilities = provider.listCapabilities();
    const ok = commands.length === 2
      && summarize?.argumentHint === "<target>"
      && summarize.trust === "trusted"
      && review?.scope === "project"
      && review.trust === "trusted"
      && objective.includes("Summarize src/index.ts in three bullets.")
      && capabilities.some((capability) => capability.id === "custom-command.summarize" && capability.kind === "slash_command");
    return ok
      ? { name: "custom Markdown slash commands are discovered and render prompts", status: "pass", message: "user/project commands scan from commands roots, expose slash capabilities, and expand $ARGUMENTS" }
      : { name: "custom Markdown slash commands are discovered and render prompts", status: "fail", message: `commands=${commands.map((command) => `${command.name}:${command.scope}:${command.trust}`).join(",")} objective=${objective}` };
  } finally {
    if (previousHome === undefined) {
      delete process.env.SWARM_HOME;
    } else {
      process.env.SWARM_HOME = previousHome;
    }
    if (previousTrustedRoot === undefined) {
      delete process.env.SWARM_TRUSTED_WORKSPACE_ROOT;
    } else {
      process.env.SWARM_TRUSTED_WORKSPACE_ROOT = previousTrustedRoot;
    }
    rmSync(home, { recursive: true, force: true });
    rmSync(workspace, { recursive: true, force: true });
  }
}
