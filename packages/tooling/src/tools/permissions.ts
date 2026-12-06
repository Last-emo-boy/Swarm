import type { PermissionMode, SwarmSettings } from "@swarm/config";
import type { ToolAction } from "@swarm/protocol";
import { findMatchingAskRule, findMatchingPermissionRule, normalizePermissionMode, type PermissionMatchContext, permissionNameForAction, requiresExplicitApprovalForRisk, skipsApproval } from "./permissions/rules.js";
import { isShellLikeAction, isWriteLikeAction, personOnlyCommand } from "./permissions/command-risk.js";
import { approvalSummary } from "./permissions/approval-request.js";

export { createToolApprovalRequest } from "./permissions/approval-request.js";
export { riskClassForAction } from "./permissions/command-risk.js";
export {
  assertReadableByDenyRules,
  assertWritableByDenyRules,
  displayPath,
  formatReadRootDenial,
  getReadRoots,
  isDeniedReadPath,
  resolveReadablePath,
  resolveShellCwd,
  resolveToolPath,
  resolveWritablePath
} from "@swarm/protocol";

export type { PermissionMatchContext };

export type ToolPermissionDecision = {
  decision: "allow" | "ask" | "deny";
  reason: string;
  mode: PermissionMode;
  permission_name: string;
  matched_rule?: string;
};

export function decideToolPermission(action: ToolAction, settings: SwarmSettings, context?: PermissionMatchContext): ToolPermissionDecision {
  const mode = normalizePermissionMode(settings.permissions.defaultMode);
  const permissionName = permissionNameForAction(action);
  // Dispatch starts a worker that runs shell commands as the owner, so a deny of every shell command denies it too.
  const denyRule = findMatchingPermissionRule(action, settings.permissions.deny, context)
    ?? (action.type === "swarm.dispatch" ? findMatchingPermissionRule({ type: "shell.exec", command: "" }, settings.permissions.deny, context) : undefined);
  if (denyRule) {
    return {
      decision: "deny",
      reason: `Denied by ~/.swarm/settings.json permissions: ${denyRule}`,
      mode,
      permission_name: permissionName,
      matched_rule: denyRule
    };
  }

  // Pairing, grants, lending, placement, pausing, settings and keys stay with people: no mode or allow rule lets an agent run them.
  const personOnly = personOnlyCommand(action);
  if (personOnly) {
    return {
      decision: "deny",
      reason: `\`${personOnly.how}\` is for a person to run, never an agent: name it to the person instead (${personOnly.about}).`,
      mode,
      permission_name: permissionName
    };
  }

  const allowRule = findMatchingPermissionRule(action, settings.permissions.allow, context);
  if (allowRule) {
    return {
      decision: "allow",
      reason: `Allowed by ~/.swarm/settings.json permissions: ${allowRule}`,
      mode,
      permission_name: permissionName,
      matched_rule: allowRule
    };
  }

  const askRule = findMatchingAskRule(action, settings.permissions.ask, mode, context);
  if (askRule) {
    return {
      decision: "ask",
      reason: `Approval required by ~/.swarm/settings.json permissions: ${askRule}`,
      mode,
      permission_name: permissionName,
      matched_rule: askRule
    };
  }

  if (requiresExplicitApprovalForRisk(action, mode)) {
    return {
      decision: "ask",
      reason: `High-risk destructive command requires approval even in ${mode} permission mode.`,
      mode,
      permission_name: permissionName
    };
  }

  if (mode === "yolo") {
    return {
      decision: "allow",
      reason: "Allowed by yolo permission mode.",
      mode,
      permission_name: permissionName
    };
  }

  // Placing work on the swarm asks as a shell command does: it starts a worker, possibly on another node.
  if (isShellLikeAction(action) || action.type === "package.install" || action.type === "exec" || action.type === "swarm.dispatch") {
    return skipsApproval(mode)
      ? {
          decision: "allow",
          reason: `Allowed by ${mode} permission mode.`,
          mode,
          permission_name: permissionName
        }
      : {
          decision: "ask",
          reason: `${action.type} requires approval in ${mode} permission mode.`,
          mode,
          permission_name: permissionName
        };
  }
  if (isWriteLikeAction(action) || action.type === "notebook.edit" || action.type === "json.edit") {
    return mode === "ask"
      ? {
          decision: "ask",
          reason: `${action.type} modifies files and requires approval in ask mode.`,
          mode,
          permission_name: permissionName
        }
      : {
          decision: "allow",
          reason: `Allowed by ${mode} permission mode.`,
          mode,
          permission_name: permissionName
        };
  }
  if (action.type === "agent.delegate" || action.type === "agent.stop" || action.type === "agent.continue") {
    return skipsApproval(mode)
      ? {
          decision: "allow",
          reason: `Allowed by ${mode} permission mode.`,
          mode,
          permission_name: permissionName
        }
      : {
          decision: "ask",
          reason: `${action.type} requires approval unless permission mode skips approvals.`,
          mode,
          permission_name: permissionName
        };
  }
  if (action.type === "blackboard.write") {
    return mode === "ask"
      ? {
          decision: "ask",
          reason: "blackboard.write requires approval in ask mode.",
          mode,
          permission_name: permissionName
        }
      : {
          decision: "allow",
          reason: `Allowed by ${mode} permission mode.`,
          mode,
          permission_name: permissionName
        };
  }
  if (action.type === "git.branch" && action.action !== "list") {
    return skipsApproval(mode)
      ? {
          decision: "allow",
          reason: `Allowed by ${mode} permission mode.`,
          mode,
          permission_name: permissionName
        }
      : {
          decision: "ask",
          reason: "git branch changes require approval unless permission mode skips approvals.",
          mode,
          permission_name: permissionName
        };
  }
  if (action.type === "web.fetch") {
    return mode === "ask"
      ? {
          decision: "ask",
          reason: "web.fetch requires approval in ask mode.",
          mode,
          permission_name: permissionName
        }
      : {
          decision: "allow",
          reason: `Allowed by ${mode} permission mode.`,
          mode,
          permission_name: permissionName
        };
  }
  return {
    decision: "allow",
    reason: "Read-only or low-risk tool action does not require approval.",
    mode,
    permission_name: permissionName
  };
}

export function toolRequiresApproval(action: ToolAction, settings: SwarmSettings, context?: PermissionMatchContext): boolean {
  const decision = decideToolPermission(action, settings, context);
  if (decision.decision === "deny") {
    throw new Error(`Tool action denied by ~/.swarm/settings.json permissions: ${approvalSummary(action)}`);
  }
  return decision.decision === "ask";
}

export function assertToolAllowedByPermissions(action: ToolAction, settings: SwarmSettings, context?: PermissionMatchContext): void {
  if (decideToolPermission(action, settings, context).decision === "deny") {
    throw new Error(`Tool action denied by ~/.swarm/settings.json permissions: ${approvalSummary(action)}`);
  }
}
