/**
 * Cleanroom multi-harness failover queue and handoff brief builder.
 * Orders pluggable agent harnesses (e.g. claude -> codex -> kimi -> opencode), tracks cooldown windows
 * after quota/auth/outage/refusal failures, and generates continuation prompts for seamless handoff.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type FailoverReason =
  | "quota_exceeded"
  | "auth_expired"
  | "provider_outage"
  | "model_refusal"
  | "budget_reached"
  | "tools_down"
  | "setup_unavailable";

export interface HarnessHealthState {
  harnessId: string;
  degradedUntil?: string;
  reason?: FailoverReason;
  detail?: string;
  failures: number;
  updatedAt: string;
}

export interface FailoverSnapshot {
  priority: string[];
  states: HarnessHealthState[];
}

export const DEFAULT_COOLDOWN_MS: Record<FailoverReason, number> = {
  quota_exceeded: 15 * 60_000,
  auth_expired: 60 * 60_000,
  provider_outage: 5 * 60_000,
  model_refusal: 2 * 60_000,
  budget_reached: 30 * 60_000,
  tools_down: 5 * 60_000,
  setup_unavailable: 10 * 60_000
};

/** Classifies an error or failure message into a failover trigger reason, or undefined if non-failover. */
export function classifyFailover(input: {
  error?: unknown;
  text?: string;
  toolsDown?: boolean;
  isBudgetReached?: boolean;
  isSetupError?: boolean;
}): FailoverReason | undefined {
  if (input.isBudgetReached) return "budget_reached";
  if (input.toolsDown) return "tools_down";
  const errName = input.error instanceof Error ? input.error.name : "";
  if (errName === "BudgetReached") return "budget_reached";
  const raw = [
    input.error instanceof Error ? input.error.message : input.error ? String(input.error) : "",
    input.text ?? ""
  ].join(" ");
  if (!raw.trim()) return input.isSetupError ? "setup_unavailable" : undefined;

  if (/(?:rate[ _-]?limit|quota|too many requests|\b429\b|insufficient[_ ]quota|credit|usage limit|exhausted)/i.test(raw)) {
    return "quota_exceeded";
  }
  if (/(?:not signed in|sign ?in|logged out|token expired|auth(?:entication)? (?:failed|expired|required)|\b401\b|\b403\b|invalid api key|subscription|billing)/i.test(raw)) {
    return "auth_expired";
  }
  if (/(?:overloaded|\b502\b|\b503\b|\b504\b|service unavailable|bad gateway|upstream|timed ?out|econnreset|econnrefused|network error)/i.test(raw)) {
    return "provider_outage";
  }
  if (/(?:content policy|safety refusal|cannot assist with that|refused to|policy violation|flagged by safety)/i.test(raw)) {
    return "model_refusal";
  }
  if (input.isSetupError || errName === "HarnessSetupError") {
    return "setup_unavailable";
  }
  return undefined;
}

export interface HandoffPromptInput {
  fromHarness: string;
  toHarness: string;
  reason: FailoverReason;
  originalPrompt: string;
  lastWords?: string;
  gitSummary?: string;
}

/** Builds a concise continuation prompt so the replacement harness resumes seamlessly with existing worktree state. */
export function buildHandoffPrompt(input: HandoffPromptInput): string {
  const sections = [
    `[Harness Failover Handoff]`,
    `Previous harness "${input.fromHarness}" could not continue (${input.reason}). You ("${input.toHarness}") are taking over this task in the same workspace.`,
    `Inspect existing files and git history before making changes so you continue cleanly without duplicating work.`
  ];
  if (input.gitSummary?.trim()) {
    sections.push("", "Current worktree status:", input.gitSummary.trim().slice(0, 1200));
  }
  if (input.lastWords?.trim()) {
    sections.push("", `Last output from ${input.fromHarness}:`, input.lastWords.trim().slice(0, 1500));
  }
  sections.push("", "Original assignment / pending prompt:", input.originalPrompt);
  return sections.join("\n");
}

export class HarnessFailoverManager {
  private priority: string[];
  private readonly states = new Map<string, HarnessHealthState>();
  private readonly storePath?: string;

  constructor(options: { priority?: readonly string[]; storePath?: string } = {}) {
    this.storePath = options.storePath;
    this.priority = [...(options.priority ?? ["claude", "codex", "kimi", "opencode"])];
    if (this.storePath && existsSync(this.storePath)) {
      const saved = JSON.parse(readFileSync(this.storePath, "utf8")) as Partial<FailoverSnapshot>;
      if (Array.isArray(saved.priority) && saved.priority.length > 0) {
        this.priority = saved.priority.map(String);
      }
      for (const state of saved.states ?? []) {
        if (state && typeof state.harnessId === "string") {
          this.states.set(state.harnessId, state);
        }
      }
    }
  }

  private persist(): void {
    if (!this.storePath) return;
    mkdirSync(dirname(this.storePath), { recursive: true, mode: 0o700 });
    const temp = `${this.storePath}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(this.snapshot(), null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, this.storePath);
  }

  getPriority(): string[] {
    return [...this.priority];
  }

  setPriority(order: readonly string[]): string[] {
    const deduped = [...new Set(order.map((s) => s.trim()).filter(Boolean))];
    if (deduped.length === 0) throw new Error("Harness priority order must contain at least one harness");
    this.priority = deduped;
    this.persist();
    return this.getPriority();
  }

  markDegraded(harnessId: string, reason: FailoverReason, detail?: string, cooldownMs = DEFAULT_COOLDOWN_MS[reason], nowMs = Date.now()): HarnessHealthState {
    const prev = this.states.get(harnessId);
    const next: HarnessHealthState = {
      harnessId,
      degradedUntil: new Date(nowMs + Math.max(1000, cooldownMs)).toISOString(),
      reason,
      ...(detail ? { detail: detail.slice(0, 300) } : {}),
      failures: (prev?.failures ?? 0) + 1,
      updatedAt: new Date(nowMs).toISOString()
    };
    this.states.set(harnessId, next);
    this.persist();
    return { ...next };
  }

  markHealthy(harnessId: string, nowMs = Date.now()): void {
    this.states.set(harnessId, {
      harnessId,
      failures: 0,
      updatedAt: new Date(nowMs).toISOString()
    });
    this.persist();
  }

  isDegraded(harnessId: string, nowMs = Date.now()): boolean {
    const state = this.states.get(harnessId);
    if (!state?.degradedUntil) return false;
    return Date.parse(state.degradedUntil) > nowMs;
  }

  /**
   * Computes ordered candidates starting from `primary` + `fallbacks` (or configured priority):
   * healthy harnesses come first, followed by cooled-down harnesses ordered by earliest recovery time.
   */
  selectOrder(primary: string, fallbacks: readonly string[] = [], nowMs = Date.now()): string[] {
    const all = [...new Set([primary, ...fallbacks].filter(Boolean))];
    const healthy: string[] = [];
    const degraded: string[] = [];
    for (const id of all) {
      if (this.isDegraded(id, nowMs)) degraded.push(id);
      else healthy.push(id);
    }
    degraded.sort((a, b) => {
      const ta = Date.parse(this.states.get(a)?.degradedUntil ?? "") || 0;
      const tb = Date.parse(this.states.get(b)?.degradedUntil ?? "") || 0;
      return ta - tb;
    });
    return [...healthy, ...degraded];
  }

  snapshot(nowMs = Date.now()): FailoverSnapshot {
    const ids = [...new Set([...this.priority, ...this.states.keys()])];
    const states = ids.map((id) => {
      const state = this.states.get(id);
      if (!state) return { harnessId: id, failures: 0, updatedAt: new Date(nowMs).toISOString() };
      const stillDegraded = state.degradedUntil && Date.parse(state.degradedUntil) > nowMs;
      return stillDegraded
        ? { ...state }
        : { harnessId: id, failures: state.failures, updatedAt: state.updatedAt };
    });
    return { priority: [...this.priority], states };
  }
}
