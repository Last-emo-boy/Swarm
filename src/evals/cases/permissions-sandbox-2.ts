import { readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { addPermissionAdditionalDirectory, defaultSwarmSettings, loadSwarmSettings, removePermissionAdditionalDirectory } from "@swarm/config";
import { assertToolAllowedByPermissions, createToolApprovalRequest, decideToolPermission, resolveReadablePath, resolveWritablePath, riskClassForAction, toolRequiresApproval } from "@swarm/tooling/tools";
import { catchesMessage, type EvalCaseResult, throws } from "../helpers.js";

export function checkAdditionalReadDirectoriesPermissionBehavior(): EvalCaseResult {
  const workspace = mkdtempSync(resolve(tmpdir(), "swarm-workspace-read-root-"));
  const extra = mkdtempSync(resolve(tmpdir(), "swarm-extra-read-root-"));
  try {
    const settings = defaultSwarmSettings();
    const target = resolve(extra, "external.txt");
    const deniedWithoutExtra = catchesMessage(
      () => resolveReadablePath(target, { workspace, settings }),
      "Read denied outside startup workspace and configured additionalDirectories"
    );
    settings.permissions.additionalDirectories = [extra];
    const readable = resolveReadablePath(target, { workspace, settings }) === target;
    const writeStillDenied = catchesMessage(
      () => resolveWritablePath(resolve(extra, "write.txt"), { workspace, settings }),
      "Write denied outside startup workspace"
    );
    const ok = deniedWithoutExtra && readable && writeStillDenied;
    return ok
      ? { name: "additional read directories expand reads without expanding writes", status: "pass", message: "--add-dir/read roots allow external reads while writes remain workspace-bound" }
      : { name: "additional read directories expand reads without expanding writes", status: "fail", message: `deniedWithoutExtra=${deniedWithoutExtra} readable=${readable} writeStillDenied=${writeStillDenied}` };
  } finally {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(extra, { recursive: true, force: true });
  }
}

export function checkPersistentAdditionalDirectorySettingsBehavior(): EvalCaseResult {
  const previousHome = process.env.SWARM_HOME;
  const home = mkdtempSync(resolve(tmpdir(), "swarm-settings-add-dir-home-"));
  const extra = mkdtempSync(resolve(tmpdir(), "swarm-settings-add-dir-extra-"));
  try {
    process.env.SWARM_HOME = home;
    const added = addPermissionAdditionalDirectory(extra);
    const afterAdd = loadSwarmSettings();
    const addPersisted = afterAdd.permissions.additionalDirectories.includes(added);
    const removed = removePermissionAdditionalDirectory(extra);
    const afterRemove = loadSwarmSettings();
    const removePersisted = !afterRemove.permissions.additionalDirectories.includes(added);
    const ok = addPersisted && removed && removePersisted;
    return ok
      ? { name: "persistent additional read directory settings update cleanly", status: "pass", message: "/add-dir style helpers persist and remove permissions.additionalDirectories entries in an isolated SWARM_HOME" }
      : { name: "persistent additional read directory settings update cleanly", status: "fail", message: `added=${added} addPersisted=${addPersisted} removed=${removed} removePersisted=${removePersisted}` };
  } finally {
    if (previousHome === undefined) {
      delete process.env.SWARM_HOME;
    } else {
      process.env.SWARM_HOME = previousHome;
    }
    rmSync(home, { recursive: true, force: true });
    rmSync(extra, { recursive: true, force: true });
  }
}

export function checkLocalShellToolHostValidationCoverage(root: string): EvalCaseResult {
  const content = readFileSync(resolve(root, "src/tools/local-tools.ts"), "utf8");
  const hasSharedValidator = content.includes("function validateShellCommandForHost");
  const shellUsesValidator = /async function executeShell[\s\S]*?validateShellCommandForHost\(action\.command\)/.test(content);
  const testUsesValidator = /async function executeCodeTest[\s\S]*?validateShellCommandForHost\(action\.command\)/.test(content);
  const buildUsesValidator = /async function executeCodeBuild[\s\S]*?validateShellCommandForHost\(action\.command\)/.test(content);
  const catchesLogPatterns = content.includes("\\bmkdir\\s+-p\\b")
    && content.includes("<<\\s*['\"]?EOF")
    && content.includes("\\bcd\\s+\\$\\(pwd\\)");
  const ok = hasSharedValidator && shellUsesValidator && testUsesValidator && buildUsesValidator && catchesLogPatterns;
  return ok
    ? { name: "local shell tools reject host-incompatible command syntax", status: "pass", message: "shell.exec, code.test, and code.build share Windows POSIX-only command validation before spawning PowerShell" }
    : {
        name: "local shell tools reject host-incompatible command syntax",
        status: "fail",
        message: `shared=${hasSharedValidator} shell=${shellUsesValidator} test=${testUsesValidator} build=${buildUsesValidator} patterns=${catchesLogPatterns}`
      };
}

export function checkPermissionDenyPrecedenceBehavior(): EvalCaseResult {
  const settings = defaultSwarmSettings();
  settings.permissions.defaultMode = "yolo";
  settings.permissions.allow = ["Bash(*)", "Write(**)", "WebFetch(*)"];
  settings.permissions.ask = [];
  settings.permissions.deny = [
    "Bash(npm publish*)",
    "Write(secrets/**)",
    "Edit(secrets/**)",
    "WebFetch(https://example.com/secrets*)",
    "Read(private/**)",
    "Read(**/*.pem)"
  ];
  const workspace = resolve("eval-workspace");

  const deniedShell = { type: "shell.exec" as const, command: "npm publish --dry-run" };
  const deniedWrite = { type: "file.write" as const, path: "secrets/token.txt", content: "secret" };
  const absoluteDeniedWrite = { type: "file.write" as const, path: resolve(workspace, "secrets/token.txt"), content: "secret" };
  const absoluteDeniedEdit = { type: "file.edit" as const, path: resolve(workspace, "secrets/token.txt"), operation: "str_replace" as const, oldText: "a", newText: "b" };
  const deniedWeb = { type: "web.fetch" as const, url: "https://example.com/secrets?id=1" };
  const deniedMultiRead = { type: "file.read" as const, paths: ["src/index.ts", resolve(workspace, "private/token.txt")] };
  const allowedShell = { type: "shell.exec" as const, command: "npm test" };
  const readContext = { workspace, settings };

  const shellDenied = throws(() => toolRequiresApproval(deniedShell, settings, { workspace }));
  const writeDenied = throws(() => assertToolAllowedByPermissions(deniedWrite, settings, { workspace }));
  const absoluteWriteDenied = throws(() => assertToolAllowedByPermissions(absoluteDeniedWrite, settings, { workspace }));
  const absoluteEditDenied = throws(() => assertToolAllowedByPermissions(absoluteDeniedEdit, settings, { workspace }));
  const resolvedAbsoluteWriteDenied = throws(() => resolveWritablePath(absoluteDeniedWrite.path, readContext));
  const multiReadDenied = throws(() => assertToolAllowedByPermissions(deniedMultiRead, settings, { workspace }));
  const webDenied = throws(() => toolRequiresApproval(deniedWeb, settings, { workspace }));
  const privateReadDenied = throws(() => resolveReadablePath("private/token.txt", readContext));
  const pemReadDenied = throws(() => resolveReadablePath("certs/service.pem", readContext));
  const readAllowed = resolveReadablePath("src/index.ts", readContext).endsWith(resolve(workspace, "src/index.ts"));
  const allowed = !toolRequiresApproval(allowedShell, settings, { workspace });
  const ok = shellDenied
    && writeDenied
    && absoluteWriteDenied
    && absoluteEditDenied
    && resolvedAbsoluteWriteDenied
    && multiReadDenied
    && webDenied
    && privateReadDenied
    && pemReadDenied
    && readAllowed
    && allowed;
  return ok
    ? { name: "permission deny rules override allow and yolo modes", status: "pass", message: "deny rules, including path globs and absolute workspace paths, are enforced before approval bypasses" }
    : { name: "permission deny rules override allow and yolo modes", status: "fail", message: `shellDenied=${shellDenied} writeDenied=${writeDenied} absoluteWriteDenied=${absoluteWriteDenied} absoluteEditDenied=${absoluteEditDenied} resolvedAbsoluteWriteDenied=${resolvedAbsoluteWriteDenied} multiReadDenied=${multiReadDenied} webDenied=${webDenied} privateReadDenied=${privateReadDenied} pemReadDenied=${pemReadDenied} readAllowed=${readAllowed} allowed=${allowed}` };
}

export function checkWrappedDestructiveShellRiskBehavior(): EvalCaseResult {
  const wrappedDel = { type: "shell.exec" as const, command: "cmd /c del /s /q dist" };
  const wrappedRemoveItem = { type: "exec" as const, command: "powershell -NoProfile -Command \"Remove-Item -Recurse -Force dist\"" };
  const wrappedRm = { type: "code.build" as const, command: "bash -lc \"rm -rf dist\"" };
  const wrappedGitReset = { type: "process.start" as const, command: "wsl bash -lc \"git reset --hard HEAD~1\"" };
  const nestedWrappedDelete = { type: "shell.exec" as const, command: "cmd /c powershell -Command \"Remove-Item -Recurse -Force dist\"" };
  const safeFormat = { type: "shell.exec" as const, command: "npm run format" };
  const approval = createToolApprovalRequest(wrappedDel);
  const ok = riskClassForAction(wrappedDel) === "r4"
    && riskClassForAction(wrappedRemoveItem) === "r4"
    && riskClassForAction(wrappedRm) === "r4"
    && riskClassForAction(wrappedGitReset) === "r4"
    && riskClassForAction(nestedWrappedDelete) === "r4"
    && riskClassForAction(safeFormat) === "r2"
    && approval.risk_class === "r4"
    && approval.rollback_plan.includes("No automatic rollback");
  return ok
    ? { name: "wrapped destructive shell commands are classified as r4", status: "pass", message: "cmd, PowerShell, bash, and WSL wrappers still surface destructive commands as high-risk without flagging npm run format" }
    : {
        name: "wrapped destructive shell commands are classified as r4",
        status: "fail",
        message: [
          `wrappedDel=${riskClassForAction(wrappedDel)}`,
          `wrappedRemoveItem=${riskClassForAction(wrappedRemoveItem)}`,
          `wrappedRm=${riskClassForAction(wrappedRm)}`,
          `wrappedGitReset=${riskClassForAction(wrappedGitReset)}`,
          `nestedWrappedDelete=${riskClassForAction(nestedWrappedDelete)}`,
          `safeFormat=${riskClassForAction(safeFormat)}`,
          `approval=${JSON.stringify(approval)}`
        ].join(" ")
      };
}

export function checkHighRiskShellApprovalModeBehavior(): EvalCaseResult {
  const workspace = resolve("eval-workspace");
  const destructiveShell = { type: "shell.exec" as const, command: "cmd /c del /s /q dist" };
  const destructiveBuild = { type: "code.build" as const, command: "bash -lc \"rm -rf dist\"" };
  const normalShell = { type: "shell.exec" as const, command: "npm test" };

  const yoloSettings = defaultSwarmSettings();
  yoloSettings.permissions.defaultMode = "yolo";
  yoloSettings.permissions.allow = [];
  yoloSettings.permissions.ask = [];
  yoloSettings.permissions.deny = [];

  const fullAutoSettings = defaultSwarmSettings();
  fullAutoSettings.permissions.defaultMode = "full-auto";
  fullAutoSettings.permissions.allow = [];
  fullAutoSettings.permissions.ask = [];
  fullAutoSettings.permissions.deny = [];

  const explicitAllowSettings = defaultSwarmSettings();
  explicitAllowSettings.permissions.defaultMode = "yolo";
  explicitAllowSettings.permissions.allow = ["Bash(cmd /c del /s /q dist)"];
  explicitAllowSettings.permissions.ask = [];
  explicitAllowSettings.permissions.deny = [];

  const yoloDecision = decideToolPermission(destructiveShell, yoloSettings, { workspace });
  const fullAutoDecision = decideToolPermission(destructiveBuild, fullAutoSettings, { workspace });
  const normalAllowed = !toolRequiresApproval(normalShell, yoloSettings, { workspace });
  const yoloRequiresApproval = toolRequiresApproval(destructiveShell, yoloSettings, { workspace });
  const fullAutoRequiresApproval = toolRequiresApproval(destructiveBuild, fullAutoSettings, { workspace });
  const explicitAllowBypassesPrompt = !toolRequiresApproval(destructiveShell, explicitAllowSettings, { workspace });
  const ok = yoloDecision.decision === "ask"
    && yoloDecision.reason.includes("destructive command requires approval")
    && yoloDecision.reason.includes("yolo")
    && fullAutoDecision.decision === "ask"
    && fullAutoDecision.reason.includes("full-auto")
    && yoloRequiresApproval
    && fullAutoRequiresApproval
    && normalAllowed
    && explicitAllowBypassesPrompt;
  return ok
    ? { name: "high-risk destructive shell commands still require approval in bypass modes", status: "pass", message: "yolo/full-auto keep fast paths for normal commands but still pause on r4 destructive shell actions unless explicitly allowed" }
    : {
        name: "high-risk destructive shell commands still require approval in bypass modes",
        status: "fail",
        message: [
          `yoloDecision=${JSON.stringify(yoloDecision)}`,
          `fullAutoDecision=${JSON.stringify(fullAutoDecision)}`,
          `yoloRequiresApproval=${yoloRequiresApproval}`,
          `fullAutoRequiresApproval=${fullAutoRequiresApproval}`,
          `normalAllowed=${normalAllowed}`,
          `explicitAllowBypassesPrompt=${explicitAllowBypassesPrompt}`
        ].join(" ")
      };
}

export function checkWorkerPermissionSnapshotBehavior(root: string): EvalCaseResult {
  const script = `
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { SwarmRuntime } from "@swarm/runtime";

const dir = mkdtempSync(resolve(tmpdir(), "swarm-worker-permission-snapshot-eval-"));
const workspace = resolve(dir, "workspace");
mkdirSync(workspace, { recursive: true });
let approvals = 0;
const runtime = new SwarmRuntime({ swarmTools: false,
  databasePath: resolve(dir, "swarm.db"),
  workspace,
  approvalHandler: async () => {
    approvals += 1;
    return true;
  }
});
runtime.ensureTuiChatSession("worker_permission_snapshot_eval");
runtime.settings.permissions.defaultMode = "yolo";
let calls = 0;
runtime.provider.generateText = async () => {
  calls += 1;
  if (calls === 1) {
    runtime.settings.permissions.defaultMode = "ask";
    return JSON.stringify({
      status: "continue",
      summary: "run shell",
      message: "run shell",
      files_touched: [],
      next_actions: [],
      tool_calls: [
        {
          id: "shell_snapshot",
          action: "Bash",
          inputs: {
            command: "node -e \\"console.log('worker-snapshot')\\"",
            description: "print snapshot marker"
          }
        }
      ]
    });
  }
  return JSON.stringify({
    status: "completed",
    summary: "done",
    message: "done",
    files_touched: [],
    next_actions: [],
    tool_calls: []
  });
};

try {
  const result = await runtime.invokeAgent({
    parent_session_id: "worker_permission_snapshot_eval",
    requested_by: "main_swarm",
    capability: "code.edit",
    task: "Use a code worker to inspect the runtime permission snapshot behavior and run a trivial shell command so we can verify the worker keeps the permission mode it was spawned with instead of inheriting later settings drift.",
    preferred_agent_spec_id: "coder",
    preferred_mode: "call_subagent",
    file_scope: ["README.md", "package.json"]
  });
  const worker = runtime.workerStateStore.listByParent("worker_permission_snapshot_eval")[0];
  console.log(JSON.stringify({
    approvals,
    calls,
    resultStatus: result.status,
    workerStatus: worker?.status,
    permissionMode: worker?.task_packet?.permission_context?.default_mode,
    runtimeModeAfterMutation: runtime.settings.permissions.defaultMode
  }));
} finally {
  runtime.dispose();
  rmSync(dir, { recursive: true, force: true });
}
`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    encoding: "utf8",
    timeout: 20_000
  });
  const output = result.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? "";
  let parsed: {
    approvals?: number;
    calls?: number;
    resultStatus?: string;
    workerStatus?: string;
    permissionMode?: string;
    runtimeModeAfterMutation?: string;
  } = {};
  try {
    parsed = JSON.parse(output) as typeof parsed;
  } catch {
    // Preserve raw output in failure mode.
  }
  const ok = result.status === 0
    && parsed.approvals === 0
    && parsed.calls === 2
    && parsed.resultStatus === "success"
    && parsed.workerStatus === "completed"
    && parsed.permissionMode === "yolo"
    && parsed.runtimeModeAfterMutation === "ask";
  return ok
    ? { name: "worker delegation snapshots permission context before settings drift", status: "pass", message: "worker loops keep their spawned permission mode and rules even if the parent runtime settings change mid-run" }
    : {
        name: "worker delegation snapshots permission context before settings drift",
        status: "fail",
        message: `exit=${result.status} signal=${result.signal ?? "-"} stdout=${result.stdout.trim()} stderr=${result.stderr.trim()} parsed=${JSON.stringify(parsed)}`
      };
}

export function checkPermissionDecisionObjectBehavior(): EvalCaseResult {
  const settings = defaultSwarmSettings();
  const workspace = resolve("eval-workspace");
  settings.permissions.defaultMode = "ask";
  settings.permissions.allow = ["Bash(npm test*)"];
  settings.permissions.ask = ["WebFetch(https://example.com/*)"];
  settings.permissions.deny = ["Bash(npm publish*)"];

  const deniedShell = { type: "shell.exec" as const, command: "npm publish --dry-run" };
  const allowedShell = { type: "shell.exec" as const, command: "npm test -- --runInBand" };
  const askedFetch = { type: "web.fetch" as const, url: "https://example.com/docs" };
  const writeAction = { type: "file.write" as const, path: "src/out.txt", content: "ok" };
  const readAction = { type: "file.read" as const, path: "src/index.ts" };

  const denied = decideToolPermission(deniedShell, settings, { workspace });
  const allowed = decideToolPermission(allowedShell, settings, { workspace });
  const asked = decideToolPermission(askedFetch, settings, { workspace });
  const write = decideToolPermission(writeAction, settings, { workspace });
  const read = decideToolPermission(readAction, settings, { workspace });
  const booleanCompatibility = throws(() => toolRequiresApproval(deniedShell, settings, { workspace }))
    && !toolRequiresApproval(allowedShell, settings, { workspace })
    && toolRequiresApproval(askedFetch, settings, { workspace })
    && toolRequiresApproval(writeAction, settings, { workspace })
    && !toolRequiresApproval(readAction, settings, { workspace });
  const ok = denied.decision === "deny"
    && denied.matched_rule === "Bash(npm publish*)"
    && allowed.decision === "allow"
    && allowed.matched_rule === "Bash(npm test*)"
    && asked.decision === "ask"
    && asked.matched_rule === "WebFetch(https://example.com/*)"
    && write.decision === "ask"
    && read.decision === "allow"
    && denied.permission_name === "Bash"
    && asked.permission_name === "WebFetch"
    && booleanCompatibility;
  return ok
    ? { name: "permission decisions use a central auditable decision object", status: "pass", message: "deny/allow/ask/default decisions carry matched rules and remain compatible with existing boolean/throw APIs" }
    : { name: "permission decisions use a central auditable decision object", status: "fail", message: `denied=${JSON.stringify(denied)} allowed=${JSON.stringify(allowed)} asked=${JSON.stringify(asked)} write=${JSON.stringify(write)} read=${JSON.stringify(read)} booleanCompatibility=${booleanCompatibility}` };
}
