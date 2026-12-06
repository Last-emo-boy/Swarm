import type { RunMode, RunSandboxMode } from "../execution-router.js";
import type { RuntimeEvent, SessionOutcome } from "../events.js";
import type { ResultCard } from "../result-card.js";
import type { CacheFact, CacheMissReason, CacheRoi, SwarmCacheContextKind, SwarmCacheImpactDimension, SwarmContextCacheImpact, SwarmContextCacheImpactSegment, PromptCacheSloEvaluation, PromptCacheTrend } from "../prompt-cache-status.js";
import type { WorkProtocolRecord } from "../work-protocol.js";
import type { ProtocolTimelineSummary } from "../protocol-debug-timeline.js";
import type { ProtocolReplayDiff } from "../protocol-replay.js";

export type HeadlessPermissionMode = "ask" | "auto-edit" | "full-auto" | "yolo";

export type HeadlessOperation = "run" | "resume" | "continue";

export type HeadlessRunBudget = {
  max_turns?: number;
  max_tool_calls?: number;
};

export type HeadlessToolPolicy = {
  allowed_tools?: string[];
  disallowed_tools?: string[];
};

export type HeadlessPromptCustomization = {
  system_prompt?: {
    source: "inline" | "file";
    bytes: number;
  };
  append_system_prompt?: {
    source: "inline" | "file";
    bytes: number;
  };
};

export type HeadlessMcpConfig = {
  strict?: boolean;
  sources: Array<{
    source: "file" | "json";
    path?: string;
    bytes: number;
    server_ids: string[];
  }>;
};

export type HeadlessResumePreflight = {
  command: "resume" | "continue";
  route: "stored_plan" | "coding_loop";
  instruction: string;
  detail: string;
};

export type CapturedRuntimeEvent = {
  at: string;
  event: RuntimeEvent;
};

export type HeadlessRunArtifacts = {
  report: HeadlessRunReport;
  telemetry: HeadlessTelemetry;
  trajectory: HeadlessTrajectory;
  artifactIndex: HeadlessArtifactIndex;
};

export type HeadlessArtifactKind =
  | "report"
  | "telemetry"
  | "trajectory"
  | "result"
  | "debug_log"
  | "eval_summary"
  | "stdout"
  | "stderr"
  | "diff_summary";

export type HeadlessArtifactIndex = {
  schema_version: "swarm.artifact-index.v1";
  session_id?: string;
  workspace: string;
  artifacts: Array<{
    kind: HeadlessArtifactKind;
    path: string;
  }>;
};

export type ParityReleaseGateDimensionId =
  | "interactive_trust"
  | "coding_quality"
  | "cache_yield"
  | "provider_setup"
  | "control_plane"
  | "semantic_tooling"
  | "artifact_debug_loop";

export type ParityReleaseGateStatus = "pass" | "fail";

export type ParityReleaseGateDimensionStatus = "pass" | "warning" | "fail";

export type ParityReleaseGateDimension = {
  id: ParityReleaseGateDimensionId;
  label: string;
  status: ParityReleaseGateDimensionStatus;
  score: number;
  reason: string;
  evidence: string[];
  gaps: string[];
  next_task?: string;
};

export type ParityReleaseGateRedLine = {
  id: string;
  status: ParityReleaseGateStatus;
  reason: string;
  evidence: string[];
  next_task?: string;
};

export type ParityReleaseGateTriageItem = {
  failed_dimension: ParityReleaseGateDimensionId | string;
  status: ParityReleaseGateDimensionStatus | ParityReleaseGateStatus;
  evidence_links: string[];
  suspected_owner_files: string[];
  next_task_suggestion: string;
};

export type ParityReleaseGateSummary = {
  schema_version: "swarm.parity_release_gate.v1";
  profile: "offline_quick" | "live_provider";
  compared_to: "Claude Code";
  status: ParityReleaseGateStatus;
  summary: string;
  pass_reasons: string[];
  fail_reasons: string[];
  near_claude_code: string[];
  gaps: string[];
  dimensions: ParityReleaseGateDimension[];
  red_lines: ParityReleaseGateRedLine[];
  triage_queue: ParityReleaseGateTriageItem[];
  dogfood: {
    covered: string[];
    artifact_kinds: string[];
    evidence: string[];
  };
  commands: string[];
  next_task?: string;
};

export type HeadlessStreamRecord =
  | {
      schema_version: "swarm.headless.stream.v1";
      type: "run_start";
      at: string;
      objective: string;
      workspace: string;
      mode: RunMode;
      permission_mode?: HeadlessPermissionMode;
      sandbox_mode?: RunSandboxMode;
      operation?: HeadlessOperation;
      resume_session_id?: string;
      resume_preflight?: HeadlessResumePreflight;
      budget?: HeadlessRunBudget;
      tool_policy?: HeadlessToolPolicy;
      additional_read_directories?: string[];
      prompt_customization?: HeadlessPromptCustomization;
      mcp_config?: HeadlessMcpConfig;
      activated_skills?: string[];
      work: WorkProtocolRecord;
    }
  | {
      schema_version: "swarm.headless.stream.v1";
      type: "runtime_event";
      at: string;
      event: RuntimeEvent;
      work: WorkProtocolRecord;
    }
  | {
      schema_version: "swarm.headless.stream.v1";
      type: "run_signal";
      at: string;
      signal: NodeJS.Signals;
      message: string;
      session_id?: string;
      resume_hint?: string;
      work: WorkProtocolRecord;
    }
  | {
      schema_version: "swarm.headless.stream.v1";
      type: "run_end";
      at: string;
      status: "completed" | "failed" | "stopped";
      session_id?: string;
      duration_ms: number;
      report: HeadlessRunReport;
      resume_hint?: string;
      work: WorkProtocolRecord;
    };

export type HeadlessRunReport = {
  schema_version: "swarm.headless.v1";
  swarm_version: string;
  objective: string;
  workspace: string;
  mode: RunMode;
  permission_mode?: HeadlessPermissionMode;
  sandbox_mode?: RunSandboxMode;
  operation?: HeadlessOperation;
  resume_session_id?: string;
  resume_preflight?: HeadlessResumePreflight;
  budget?: HeadlessRunBudget;
  tool_policy?: HeadlessToolPolicy;
  additional_read_directories?: string[];
  prompt_customization?: HeadlessPromptCustomization;
  mcp_config?: HeadlessMcpConfig;
  activated_skills?: string[];
  started_at: string;
  ended_at: string;
  duration_ms: number;
  status: "completed" | "failed" | "stopped";
  session_id?: string;
  result?: {
    content: string;
    artifact_path?: string;
    outcome?: SessionOutcome;
    result_card?: ResultCard;
  };
  telemetry: HeadlessTelemetry;
  protocol_timeline?: ProtocolTimelineSummary;
  protocol_replay_diff?: ProtocolReplayDiff;
  artifacts: {
    report_path?: string;
    telemetry_path?: string;
    trajectory_path?: string;
    stdout_path?: string;
    stderr_path?: string;
    diff_summary_path?: string;
  };
  artifact_index?: HeadlessArtifactIndex;
  release_gate?: ParityReleaseGateSummary;
  error?: {
    message: string;
  };
};

export type HeadlessTelemetry = {
  schema_version: "swarm.telemetry.v1";
  swarm_version: string;
  objective: string;
  workspace: string;
  mode: RunMode;
  permission_mode?: HeadlessPermissionMode;
  sandbox_mode?: RunSandboxMode;
  operation?: HeadlessOperation;
  resume_session_id?: string;
  budget?: HeadlessRunBudget;
  tool_policy?: HeadlessToolPolicy;
  additional_read_directories?: string[];
  prompt_customization?: HeadlessPromptCustomization;
  mcp_config?: HeadlessMcpConfig;
  activated_skills?: string[];
  started_at: string;
  ended_at: string;
  duration_ms: number;
  status: "completed" | "failed" | "stopped";
  session_id?: string;
  event_counts: Record<string, number>;
  tool_results: {
    total: number;
    success: number;
    partial: number;
    failed: number;
  };
  approvals: {
    total: number;
    pending: number;
    approved: number;
    denied: number;
  };
  workers: {
    spawned: number;
    completed: number;
    failed: number;
    stopped: number;
  };
  llm: {
    calls: number;
    providers: string[];
    models: string[];
    purposes: string[];
    input_tokens: number;
    output_tokens: number;
    cached_input_tokens: number;
    cache_creation_input_tokens: number;
    uncached_input_tokens: number;
    total_input_with_cache_tokens: number;
    cache_hit_rate?: number;
    cache_write_rate?: number;
    cacheable_prefix_estimate: number;
    prompt_cache_diagnostics: Record<string, number>;
    cache_roi?: HeadlessPromptCacheRoi;
    cache_impact?: HeadlessPromptCacheImpact;
    cache_trend: HeadlessPromptCacheTrend;
    cache_slo: HeadlessPromptCacheSlo;
  };
  outcome?: SessionOutcome;
  final?: {
    content_bytes: number;
    content_lines: number;
    changed_files: string[];
    tests_run: string[];
    intermediate_artifacts: string[];
    final_summary?: string;
    artifact_path?: string;
  };
  protocol_replay_diff?: ProtocolReplayDiff;
  release_gate?: ParityReleaseGateSummary;
  error?: {
    message: string;
  };
};

export type HeadlessPromptCacheTrend = {
  source: PromptCacheTrend["source"];
  calls: number;
  cacheable_calls: number;
  hit_calls: number;
  miss_calls: number;
  warming_calls: number;
  bypass_calls: number;
  unknown_calls: number;
  hit_rate?: number;
  write_rate?: number;
  cached_input_tokens: number;
  total_input_with_cache_tokens: number;
  cache_creation_input_tokens: number;
  uncached_input_tokens: number;
  cacheable_prefix_tokens_estimate: number;
  estimated_savings_tokens: number;
  prefix_identities: string[];
  changed: string[];
  changed_sections: string[];
  miss_reasons: Record<string, number>;
  normalized_miss_reasons: Record<CacheMissReason, number>;
  facts: HeadlessPromptCacheFact[];
};

export type HeadlessPromptCacheRoi = {
  schema_version: CacheRoi["schema_version"];
  source: CacheRoi["source"];
  hit_tokens: number;
  miss_tokens: number;
  saved_tokens: number;
  estimated_saved_cost?: number;
  estimated_saved_cost_currency?: string;
  cost_source: CacheRoi["cost_source"];
  stable_prefix_ratio?: number;
  miss_reasons: Record<CacheMissReason, number>;
  policy_recommendations: string[];
};

export type HeadlessPromptCacheImpact = {
  schema_version: SwarmContextCacheImpact["schema_version"];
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
  stable_segments: HeadlessPromptCacheImpactSegment[];
  dynamic_segments: HeadlessPromptCacheImpactSegment[];
};

export type HeadlessPromptCacheImpactSegment = {
  segment_id: string;
  kind: SwarmCacheContextKind;
  phase: SwarmContextCacheImpactSegment["phase"];
  content_hash: string;
  tokens: number;
  retained: boolean;
  protected: boolean;
  changed: boolean;
  actor_id?: string;
  reason?: string;
};

export type HeadlessPromptCacheFact = {
  provider_id?: string;
  model?: string;
  purpose?: string;
  cache_mode?: string;
  status: string;
  outcome: CacheFact["outcome"];
  hit_tokens: number;
  miss_tokens: number;
  write_tokens: number;
  cacheable_tokens: number;
  cacheable_prefix_tokens_estimate: number;
  minimum_cacheable_tokens?: number;
  hit_rate?: number;
  write_rate?: number;
  estimated_savings_tokens: number;
  prefix_identity?: string;
  miss_reason?: string;
  normalized_miss_reason?: CacheMissReason;
  changed: string[];
  changed_sections: string[];
  reason?: string;
  recommendation?: string;
};

export type HeadlessPromptCacheSlo = {
  status: PromptCacheSloEvaluation["status"];
  state: PromptCacheSloEvaluation["state"];
  source: PromptCacheSloEvaluation["source"];
  summary: string;
  failures: string[];
  metrics: {
    calls: number;
    hit_tokens: number;
    cacheable_tokens: number;
    write_tokens: number;
    hit_rate?: number;
    changed_prefix_misses: number;
    fallback_calls: number;
    provider_usage_missing_calls: number;
    estimated_savings_tokens: number;
    unexplained_misses: number;
    unexplained_miss_rate?: number;
    min_cacheable_prefix_tokens?: number;
    prefix_identities: string[];
    normalized_miss_reasons: Record<CacheMissReason, number>;
    miss_reasons: Record<string, number>;
  };
};

export type HeadlessTrajectory = {
  schema_version: "ATIF-v1.7";
  session_id?: string;
  trajectory_id: string;
  agent: {
    name: string;
    version: string;
    model_name?: string;
    extra?: Record<string, unknown>;
  };
  steps: HeadlessTrajectoryStep[];
  notes?: string;
  final_metrics?: {
    total_prompt_tokens?: number;
    total_completion_tokens?: number;
    total_cached_tokens?: number;
    total_cost_usd?: number;
    total_steps?: number;
    extra?: Record<string, unknown>;
  };
  extra?: Record<string, unknown>;
};

export type HeadlessTrajectoryStep = {
  step_id: number;
  timestamp?: string;
  source: "system" | "user" | "agent";
  model_name?: string;
  reasoning_effort?: string | number;
  message: string;
  reasoning_content?: string;
  tool_calls?: Array<{
    tool_call_id: string;
    function_name: string;
    arguments: Record<string, unknown>;
    extra?: Record<string, unknown>;
  }>;
  observation?: {
    results: Array<{
      source_call_id?: string;
      content?: string;
      extra?: Record<string, unknown>;
    }>;
  };
  metrics?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    cached_tokens?: number;
    cost_usd?: number;
    extra?: Record<string, unknown>;
  };
  llm_call_count?: number;
  extra?: Record<string, unknown>;
};
