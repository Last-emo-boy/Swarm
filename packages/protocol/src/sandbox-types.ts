export type SandboxWritePolicy = "read_only" | "scoped_write" | "workspace_write";

export type SandboxDecision = {
  decision: "allow" | "deny";
  policy: SandboxWritePolicy;
  subject: "tool_action" | "capability";
  reason: string;
  action?: string;
  capability_id?: string;
  targets?: string[];
  file_scope?: string[];
};

export class SandboxPolicyError extends Error {
  readonly name = "SandboxPolicyError";

  constructor(readonly decision: SandboxDecision) {
    super(decision.reason);
  }
}

export type PromptCacheRecoveryInput = {
  status: string;
  outcome?: "hit" | "miss" | "warming" | "bypass" | "unknown";
  reason?: string;
  recommendation?: string;
  missReason?: string;
  diagnostics?: string;
  changed?: string[];
  changedSections?: string[];
};
