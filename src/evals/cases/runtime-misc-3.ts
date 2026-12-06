import { existsSync } from "node:fs";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { ensureSwarmHome } from "@swarm/config";
import { delegatedToolStatus, workerStatusFromExecutionStatus } from "@swarm/runtime";
import { renderHostEnvironmentPrompt } from "@swarm/runtime";
import type { EvalCaseResult } from "../helpers.js";

export function checkSwarmHomeTempCleanupBehavior(): EvalCaseResult {
  const previousHome = process.env.SWARM_HOME;
  const home = mkdtempSync(resolve(tmpdir(), "swarm-settings-temp-cleanup-home-"));
  try {
    process.env.SWARM_HOME = home;
    const { paths } = ensureSwarmHome();
    const staleSettingsTemp = `${paths.settingsPath}.111.1111111111111.stale.tmp`;
    const staleConfigTemp = `${paths.configPath}.222.1111111111111.stale.tmp`;
    const freshSettingsTemp = `${paths.settingsPath}.333.${Date.now()}.fresh.tmp`;
    writeFileSync(staleSettingsTemp, "stale-settings\n", "utf8");
    writeFileSync(staleConfigTemp, "stale-config\n", "utf8");
    writeFileSync(freshSettingsTemp, "fresh-settings\n", "utf8");
    const oldTime = new Date(Date.now() - 10 * 60_000);
    utimesSync(staleSettingsTemp, oldTime, oldTime);
    utimesSync(staleConfigTemp, oldTime, oldTime);

    ensureSwarmHome();

    const ok = !existsSync(staleSettingsTemp)
      && !existsSync(staleConfigTemp)
      && existsSync(freshSettingsTemp);
    return ok
      ? { name: "Swarm home startup cleans stale atomic settings temp files", status: "pass", message: "ensureSwarmHome removes old settings/config temp siblings without touching fresh temp files" }
      : {
          name: "Swarm home startup cleans stale atomic settings temp files",
          status: "fail",
          message: `staleSettings=${existsSync(staleSettingsTemp)} staleConfig=${existsSync(staleConfigTemp)} freshSettings=${existsSync(freshSettingsTemp)}`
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

export function checkDelegatedWorkerStatusBehavior(): EvalCaseResult {
  const ok = workerStatusFromExecutionStatus("completed", false) === "completed"
    && workerStatusFromExecutionStatus("failed", false) === "failed"
    && workerStatusFromExecutionStatus("completed", true) === "stopped"
    && workerStatusFromExecutionStatus("stopped", false) === "stopped"
    && delegatedToolStatus("completed") === "success"
    && delegatedToolStatus("failed") === "failed"
    && delegatedToolStatus("stopped") === "partial";
  return ok
    ? { name: "delegated worker failures propagate to tool results", status: "pass", message: "failed worker loops produce failed agent.delegate results while stopped workers stay partial" }
    : {
        name: "delegated worker failures propagate to tool results",
        status: "fail",
        message: `worker=${workerStatusFromExecutionStatus("completed", false)}/${workerStatusFromExecutionStatus("failed", false)}/${workerStatusFromExecutionStatus("completed", true)} tool=${delegatedToolStatus("completed")}/${delegatedToolStatus("failed")}/${delegatedToolStatus("stopped")}`
      };
}

export function checkHostEnvironmentPromptBehavior(): EvalCaseResult {
  const workspace = process.platform === "win32" ? "E:\\Playground\\Swarm" : "/tmp/swarm-workspace";
  const prompt = renderHostEnvironmentPrompt(workspace);
  const baseOk = prompt.includes("Host environment for local tools")
    && prompt.includes("platform:")
    && prompt.includes(`workspace: ${workspace}`)
    && prompt.includes("shell invocation:");
  const platformOk = process.platform === "win32"
    ? prompt.includes("PowerShell") && prompt.includes("POSIX-only") && prompt.includes("powershell.exe -NoProfile -Command")
    : prompt.includes("POSIX-compatible shell") && prompt.includes("-lc <command>");
  const ok = baseOk && platformOk;
  return ok
    ? { name: "host environment prompt includes local shell facts", status: "pass", message: "prompt exposes workspace, platform, shell invocation, and platform-specific command guidance" }
    : { name: "host environment prompt includes local shell facts", status: "fail", message: prompt };
}
