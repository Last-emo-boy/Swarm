import { randomUUID } from "node:crypto";
import { attachApprovalGovernance } from "@swarm/protocol";
import type { ToolAction, ToolApprovalRequest } from "@swarm/protocol";
import type { RiskClass } from "@swarm/protocol";
import type { ToolPermissionDecision } from "../permissions.js";
import { isDestructiveShellAction, isShellLikeAction, isWriteLikeAction, riskClassForAction } from "./command-risk.js";
import { permissionRuleContentForAction } from "./rules.js";

export function createToolApprovalRequest(action: ToolAction, decision?: ToolPermissionDecision): ToolApprovalRequest {
  const id = `approval_${randomUUID()}`;
  const risk = riskForAction(action);
  const riskClass = riskClassForAction(action);
  const target = approvalTarget(action);
  const summaryDiff = approvalPreviewForAction(action);
  const attentionNote = approvalAttentionNote(action);
  const base = {
    id,
    action: action.type,
    risk,
    risk_class: riskClass,
    target,
    why_now: `Swarm needs to run ${action.type} to continue the current task.`,
    predicted_impact: predictedImpact(action, riskClass),
    rollback_plan: rollbackPlan(action, riskClass),
    ...(decision
      ? {
          permission_decision: decision.decision,
          permission_reason: decision.reason,
          permission_mode: decision.mode,
          permission_name: decision.permission_name,
          ...(decision.matched_rule ? { permission_rule: decision.matched_rule } : {})
        }
      : {}),
    ...(attentionNote ? { attention_note: attentionNote } : {}),
    ...(summaryDiff ? { summary_diff: summaryDiff } : {})
  };
  if (action.type === "process.stop") {
    return attachApprovalGovernance({
      ...base,
      summary: `Stop background process: ${action.processId}`,
      detail: [`Process ID: ${action.processId}`, `Session ID: ${action.sessionId ?? "(current)"}`].join("\n")
    }, {
      status: decision?.decision === "allow" ? "evidence" : "requested",
      decision_source: decision ? "tool.permission" : "tool.approval.request",
      actor_id: "main_swarm"
    });
  }
  if (action.type === "shell.exec" || action.type === "exec" || action.type === "code.test" || action.type === "code.build" || action.type === "process.start") {
    return attachApprovalGovernance({
      ...base,
      summary: approvalSummary(action),
      detail: commandApprovalDetail(action)
    }, {
      status: decision?.decision === "allow" ? "evidence" : "requested",
      decision_source: decision ? "tool.permission" : "tool.approval.request",
      actor_id: "main_swarm"
    });
  }

  return attachApprovalGovernance({
    ...base,
    summary: approvalSummary(action),
    detail: renderActionDetail(action)
  }, {
    status: decision?.decision === "allow" ? "evidence" : "requested",
    decision_source: decision ? "tool.permission" : "tool.approval.request",
    actor_id: "main_swarm"
  });
}

function renderActionDetail(action: ToolAction): string {
  if (action.type === "file.write") {
    return [`Path: ${action.path}`, `Bytes: ${Buffer.byteLength(action.content, "utf8")}`].join("\n");
  }
  if (action.type === "file.edit") {
    return [`Path: ${action.path}`, `Operation: ${action.operation}`].join("\n");
  }
  if (action.type === "notebook.edit") {
    return [`Path: ${action.notebookPath}`, `Mode: ${action.editMode ?? "replace"}`].join("\n");
  }
  return JSON.stringify(action, null, 2);
}

function approvalPreviewForAction(action: ToolAction): string | undefined {
  if (action.type === "file.write") {
    if (isSensitiveApprovalTarget(action.path)) {
      return redactedApprovalPreview(action.path);
    }
    return renderApprovalPreview(action.path, "file.write", [], action.content.split(/\r?\n/));
  }
  if (action.type === "file.edit") {
    if (isSensitiveApprovalTarget(action.path)) {
      return redactedApprovalPreview(action.path);
    }
    if (action.operation === "insert") {
      const content = action.content ?? action.newText ?? "";
      return renderApprovalPreview(
        action.path,
        `file.edit insert${action.line !== undefined ? ` line ${action.line}` : ""}`,
        [],
        content.split(/\r?\n/)
      );
    }
    return renderApprovalPreview(
      action.path,
      "file.edit str_replace",
      (action.oldText ?? "").split(/\r?\n/),
      (action.newText ?? "").split(/\r?\n/)
    );
  }
  if (action.type === "file.patch") {
    if (isSensitiveApprovalTarget(action.path)) {
      return redactedApprovalPreview(action.path);
    }
    const lines: string[] = [`--- ${action.path}`, `+++ ${action.path}`];
    for (const [index, hunk] of action.hunks.entries()) {
      lines.push(`@@ hunk ${index + 1} @@`);
      lines.push(...previewLines("-", hunk.oldText.split(/\r?\n/)));
      lines.push(...previewLines("+", hunk.newText.split(/\r?\n/)));
    }
    return truncateApprovalPreview(lines);
  }
  if (action.type === "json.edit") {
    if (isSensitiveApprovalTarget(action.path) || isSensitiveApprovalTarget(action.pointer)) {
      return redactedApprovalPreview(`${action.path} ${action.pointer}`);
    }
    return truncateApprovalPreview([
      `--- ${action.path}`,
      `+++ ${action.path}`,
      `@@ json.edit ${action.operation} ${action.pointer} @@`,
      action.operation === "delete" ? `- ${action.pointer}` : `+ ${JSON.stringify(action.value)}`
    ]);
  }
  if (action.type === "notebook.edit") {
    if (isSensitiveApprovalTarget(action.notebookPath)) {
      return redactedApprovalPreview(action.notebookPath);
    }
    return renderApprovalPreview(
      action.notebookPath,
      `notebook.edit ${action.editMode ?? "replace"}`,
      [],
      (action.newSource ?? "").split(/\r?\n/)
    );
  }
  return undefined;
}

function redactedApprovalPreview(target: string): string {
  return [
    `--- ${target}`,
    `+++ ${target}`,
    "@@ preview redacted @@",
    "[redacted: sensitive target]"
  ].join("\n");
}

function isSensitiveApprovalTarget(value: string): boolean {
  return /(^|[\\/])\.env(?:\.|$)|secret|credential|password|token|api[_-]?key|private[_-]?key|\.pem$|\.key$/i.test(value);
}

function renderApprovalPreview(path: string, label: string, removed: string[], added: string[]): string | undefined {
  return truncateApprovalPreview([
    `--- ${path}`,
    `+++ ${path}`,
    `@@ ${label} @@`,
    ...previewLines("-", removed),
    ...previewLines("+", added)
  ]);
}

function previewLines(prefix: "+" | "-", lines: string[]): string[] {
  const meaningful = lines.length === 1 && lines[0] === "" ? [] : lines;
  return meaningful.length ? meaningful.map((line) => `${prefix}${line}`) : [];
}

function truncateApprovalPreview(lines: string[]): string | undefined {
  const filtered = lines.filter((line, index) => index < 3 || line.length > 0);
  if (filtered.length <= 3) {
    return undefined;
  }
  const maxLines = 40;
  const selected = filtered.slice(0, maxLines);
  if (filtered.length > maxLines) {
    selected.push(`... ${filtered.length - maxLines} preview lines omitted`);
  }
  const maxBytes = 12_000;
  const content = selected.join("\n");
  const buffer = Buffer.from(content, "utf8");
  if (buffer.length <= maxBytes) {
    return content;
  }
  return `${buffer.subarray(0, maxBytes).toString("utf8").trimEnd()}\n... preview truncated`;
}

export function approvalSummary(action: ToolAction): string {
  if (action.type.startsWith("lsp.")) {
    return `${action.type}: ${permissionRuleContentForAction(action) ?? "workspace"}`;
  }
  if (action.type === "shell.exec") {
    return `${isDestructiveShellAction(action) ? "Run destructive shell command" : "Run shell command"}: ${action.command}`;
  }
  if (action.type === "file.write") {
    return `Write file: ${action.path}`;
  }
  if (action.type === "file.edit") {
    return `Edit file: ${action.path}`;
  }
  if (action.type === "notebook.edit") {
    return `Edit notebook: ${action.notebookPath}`;
  }
  if (action.type === "file.mkdir") {
    return `Create directory: ${action.path}`;
  }
  if (action.type === "file.move") {
    return `Move path: ${action.source} -> ${action.destination}`;
  }
  if (action.type === "file.copy") {
    return `Copy path: ${action.source} -> ${action.destination}`;
  }
  if (action.type === "file.delete") {
    return `Delete path: ${action.path}`;
  }
  if (action.type === "file.patch") {
    return `Patch file: ${action.path}`;
  }
  if (action.type === "json.edit") {
    return `Edit JSON: ${action.path} ${action.operation} ${action.pointer}`;
  }
  if (action.type === "web.fetch") {
    return `Fetch URL: ${action.url}`;
  }
  if (action.type === "web.search") {
    return `Search web: ${action.query}`;
  }
  if (action.type === "code.lint") {
    return `Run linter in ${action.root ?? "."}`;
  }
  if (action.type === "git.branch") {
    return `Git branch ${action.action ?? "list"}${action.name ? `: ${action.name}` : ""}`;
  }
  if (action.type === "package.install") {
    return `Install packages: ${action.command}`;
  }
  if (action.type === "exec") {
    return `${isDestructiveShellAction(action) ? "Run destructive command" : "Run exec command"}: ${action.command}`;
  }
  if (action.type === "code.test") {
    return `Run test command: ${action.command}`;
  }
  if (action.type === "code.build") {
    return `${isDestructiveShellAction(action) ? "Run destructive build command" : "Run build command"}: ${action.command}`;
  }
  if (action.type === "process.start") {
    return `${isDestructiveShellAction(action) ? "Start destructive background command" : "Start background process"}: ${action.command}`;
  }
  if (action.type === "process.stop") {
    return `Stop background process: ${action.processId}`;
  }
  if (action.type === "process.status" || action.type === "process.tail" || action.type === "process.grep") {
    return `${action.type}: ${action.processId}`;
  }
  if (action.type === "process.list") {
    return "List background processes";
  }
  if (action.type === "agent.delegate") {
    return `Launch agent for ${action.capability}: ${action.task}`;
  }
  if (action.type === "agent.list") {
    return `List agents${action.parent_session_id ? ` for ${action.parent_session_id}` : ""}`;
  }
  if (action.type === "agent.status") {
    return `Inspect agent: ${action.worker_id}`;
  }
  if (action.type === "agent.stop") {
    return `Stop agent: ${action.worker_id}`;
  }
  if (action.type === "agent.continue") {
    return `Continue agent: ${action.worker_id}`;
  }
  if (action.type === "blackboard.write") {
    return `Write blackboard entry: ${action.key}`;
  }
  if (action.type === "blackboard.read") {
    return `Read blackboard entry: ${action.entryId ?? action.key}`;
  }
  if (action.type === "blackboard.search") {
    return `Search blackboard: ${action.query ?? action.keyPrefix ?? action.tag ?? "entries"}`;
  }
  if (action.type === "blackboard.list") {
    return "List blackboard entries";
  }
  if (action.type === "swarm.dispatch") {
    return `Dispatch work${action.on ? ` on ${action.on}` : ""}${action.harness ? ` via ${action.harness}` : ""}: ${action.text}`;
  }
  return `${action.type}: ${permissionRuleContentForAction(action) ?? ""}`.trim();
}

function approvalTarget(action: ToolAction): string {
  if ("path" in action && typeof action.path === "string") {
    return action.path;
  }
  if ("cwd" in action && typeof action.cwd === "string") {
    return action.cwd;
  }
  if ("root" in action && typeof action.root === "string") {
    return action.root;
  }
  if (action.type === "web.fetch") {
    return action.url;
  }
  if (action.type === "web.search") {
    return action.query;
  }
  if (action.type === "git.branch") {
    return [action.action ?? "list", action.name].filter(Boolean).join(" ");
  }
  if (action.type === "file.move" || action.type === "file.copy") {
    return `${action.source} -> ${action.destination}`;
  }
  if (action.type === "package.install") {
    return action.command;
  }
  if (action.type === "process.start") {
    return action.command;
  }
  if (action.type === "process.status" || action.type === "process.tail" || action.type === "process.grep" || action.type === "process.stop") {
    return action.processId ?? "background process";
  }
  if (action.type === "process.list") {
    return action.sessionId ?? "background processes";
  }
  if (action.type === "agent.delegate") {
    return action.capability;
  }
  if (action.type === "agent.list") {
    return action.parent_session_id ?? action.status ?? "agents";
  }
  if (action.type === "agent.status" || action.type === "agent.stop" || action.type === "agent.continue") {
    return action.worker_id;
  }
  if (action.type === "blackboard.write") {
    return action.key;
  }
  if (action.type === "blackboard.read") {
    return action.entryId ?? action.key ?? "blackboard";
  }
  if (action.type === "blackboard.search") {
    return action.query ?? action.keyPrefix ?? action.tag ?? "blackboard";
  }
  if (action.type === "blackboard.list") {
    return action.keyPrefix ?? action.tag ?? "blackboard";
  }
  if (action.type === "swarm.dispatch") {
    return action.on ?? "here";
  }
  return permissionRuleContentForAction(action) ?? action.type;
}

function predictedImpact(action: ToolAction, riskClass: RiskClass): string {
  if (isDestructiveShellAction(action)) {
    return `Runs a destructive local command in ${"cwd" in action ? action.cwd ?? "." : "."}; it may delete files, reset branches, or cause irreversible workspace changes.`;
  }
  if (action.type === "file.write") {
    return `Creates or replaces workspace file ${action.path}.`;
  }
  if (action.type === "file.edit") {
    return `Edits workspace file ${action.path}.`;
  }
  if (action.type === "notebook.edit") {
    return `Edits notebook file ${action.notebookPath}.`;
  }
  if (action.type === "shell.exec" || action.type === "exec" || action.type === "code.test" || action.type === "code.lint" || action.type === "code.build" || action.type === "process.start") {
    return `Runs a local command in ${"cwd" in action ? action.cwd ?? "." : "."}; effects depend on the command.`;
  }
  if (action.type === "process.stop") {
    return `Stops background process ${action.processId}.`;
  }
  if (action.type === "web.fetch") {
    return `Fetches network content from ${action.url}.`;
  }
  if (action.type === "package.install") {
    return "Installs or changes project dependencies and may contact package registries.";
  }
  if (action.type === "agent.delegate") {
    return "Spawns an internal specialist with its own tool budget.";
  }
  if (action.type === "agent.stop") {
    return "Requests cancellation of an internal worker or background agent.";
  }
  if (action.type === "agent.continue") {
    return "Recalls a prior worker by spawning a continuation with historical context.";
  }
  if (action.type === "blackboard.write") {
    return "Writes shared Swarm session state visible to other agents.";
  }
  if (action.type === "swarm.dispatch") {
    return `Files a new ticket as this terminal's operator; the superagent host runs its worker${action.on ? ` on ${action.on}` : ""}${action.harness ? ` with ${action.harness}` : ""}, which may change files and spends that harness account's budget.`;
  }
  return riskClass === "r0" ? "Read-only or low-risk operation." : "Changes local state or uses an external resource.";
}

function rollbackPlan(action: ToolAction, riskClass: RiskClass): string {
  if (isWriteLikeAction(action) || action.type === "json.edit" || action.type === "notebook.edit") {
    return "Use the recorded diff/audit entry to revert the file manually or with a follow-up edit.";
  }
  if (action.type === "package.install") {
    return "Restore lockfiles/package manifests from git or rerun the package manager with the previous dependency set.";
  }
  if (action.type === "git.branch") {
    return "Switch back to the previous branch or delete the created branch if needed.";
  }
  if (riskClass === "r4") {
    return "No automatic rollback is guaranteed; deny unless explicitly intended.";
  }
  return "No persistent workspace change is expected, or recovery is task-specific.";
}

function riskForAction(action: ToolAction): ToolApprovalRequest["risk"] {
  if (action.type === "web.search" || action.type === "web.fetch") {
    return "web";
  }
  if (action.type === "package.install") {
    return "install";
  }
  if (action.type === "agent.delegate" || action.type === "agent.stop" || action.type === "agent.continue" || action.type === "swarm.dispatch") {
    return "delegate";
  }
  if (isShellLikeAction(action) || action.type === "exec" || action.type === "git.branch") {
    return "shell";
  }
  return "write";
}

function approvalAttentionNote(action: ToolAction): string | undefined {
  if (!isDestructiveShellAction(action)) {
    return undefined;
  }
  return "Destructive shell command detected. Review the command literally before approving.";
}

function commandApprovalDetail(action: Extract<ToolAction, { type: "shell.exec" | "exec" | "code.test" | "code.build" | "process.start" }>): string {
  return [
    approvalAttentionNote(action) ? `Warning: ${approvalAttentionNote(action)}` : undefined,
    `Command: ${action.command}`,
    `CWD: ${action.cwd || "."}`,
    `Timeout: ${action.timeoutMs ?? 120000} ms`
  ].filter(Boolean).join("\n");
}
