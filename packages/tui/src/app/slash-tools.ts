import type { ParsedSlashCommand } from "@swarm/tooling/extensions";
import type { SwarmAppContext } from "./context.js";
import type { SlashCommandResult } from "./types.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { addPermissionAdditionalDirectory, removePermissionAdditionalDirectory, setPermissionMode } from "@swarm/config";
import { loadTuiEvalsModule } from "../evals-hook.js";
import { getSymphonyStatus } from "@swarm/symphony";
import { applySandboxModeCommand, buildSandboxReport } from "../sandbox-control.js";
import { formatExecutionResultDisplay } from "../result-display.js";
import { resolveTuiDensity, type TuiDensity } from "../conversation-layout.js";
import { appendDetailShortcut } from "../shortcuts.js";
import { TUI_DENSITIES } from "./types.js";
import { findPluginSlashCommand, isOptionValue, isPermissionMode, normalizeRunMode, parseLineRange, parseWebCommandArgs, slashRawRemainderOrSingleQuotedArg } from "./helpers.js";
import { formatDoctorReport, formatKernelStatusView } from "./formatters.js";

export async function runSlashTools(
  ctx: SwarmAppContext,
  command: string,
  args: string[],
  parsed?: ParsedSlashCommand
): Promise<SlashCommandResult> {
  const { buildPermissionsCommandResult, busy, events, executeSlashTool, handoffs, lastRoute, lastSessionId, lspStatusReport, mainPane, recordAiDetail, refreshSettingsSurface, refreshTickets, runCustomSlashCommand, runMode, runPluginSlashCommand, runSandboxMode, runtime, screenDensity, setBusy, setLastSessionId, setRunMode, setRunSandboxMode, setTuiDensity, settingsSnapshot, symphonyDaemons, taskCompleted, taskStates, taskTotal, terminalColumns, ticketsController, toolResults, tuiDensity, workers } = ctx;

if (command === "self-review") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const review = await runtime.selfReview();
      const detail = [
        review.summary,
        "",
        "Findings",
        ...review.findings.map((item) => `- ${item}`),
        "",
        "Recommendations",
        ...review.recommendations.map((item) => `- ${item}`)
      ].join("\n");
      return { brief: review.summary, detail, detailSource: "ai" };
    }

if (command === "improve-self") {
      if (!runtime) throw new Error("Runtime is not ready.");
      setBusy(true);
      try {
        const result = await runtime.improveSelf();
        const display = formatExecutionResultDisplay(result, runtime);
        recordAiDetail(display.detail);
        setLastSessionId(result.session_id);
        return { brief: display.brief, detail: display.detail, detailSource: "ai" };
      } finally {
        setBusy(false);
      }
    }

if (command === "evals") {
      // Lazy-loaded: the eval harness is large and only needed when `/evals` runs,
      // so it is kept out of the default TUI startup import graph.
      const { buildOfflineParityReleaseGate, runCacheLabReport, runLocalEvals, runTuiReplayReport } =
        await loadTuiEvalsModule();
      if (args.includes("--cache-lab")) {
        const detail = runCacheLabReport().join("\n");
        runtime?.events.emitEvent({
          type: "eval_result",
          name: "Cache lab report",
          status: "pass",
          message: "Offline cache lab report generated."
        });
        return {
          brief: appendDetailShortcut("Cache lab report ready"),
          detail,
          detailSource: "event"
        };
      }
      if (args.includes("--tui-replay")) {
        const detail = runTuiReplayReport().join("\n");
        const failed = /status=fail/.test(detail);
        runtime?.events.emitEvent({
          type: "eval_result",
          name: "TUI replay report",
          status: failed ? "fail" : "pass",
          message: failed ? "Offline TUI replay reported failures." : "Offline TUI replay passed."
        });
        return {
          brief: appendDetailShortcut(`TUI replay ${failed ? "failed" : "passed"}`),
          detail,
          detailSource: "event"
        };
      }
      if (args.includes("--release-gate")) {
        const gate = buildOfflineParityReleaseGate();
        const detail = [
          `status=${gate.status}`,
          `profile=${gate.profile}`,
          `compared_to=${gate.compared_to}`,
          `next_task=${gate.next_task ?? "-"}`,
          "",
          "Dimensions",
          ...gate.dimensions.map((dimension) => `- ${dimension.id}: ${dimension.status} score=${dimension.score} next=${dimension.next_task ?? "-"}`),
          "",
          "Red Lines",
          ...gate.red_lines.map((redLine) => `- ${redLine.id}: ${redLine.status} next=${redLine.next_task ?? "-"}`),
          "",
          "Near Claude Code",
          ...gate.near_claude_code.map((item) => `- ${item}`),
          "",
          "Gaps",
          ...gate.gaps.map((item) => `- ${item}`)
        ].join("\n");
        runtime?.events.emitEvent({
          type: "eval_result",
          name: "Claude Code parity release gate",
          status: gate.status,
          message: gate.summary
        });
        return {
          brief: appendDetailShortcut(`Release gate ${gate.status}. Next: ${gate.next_task ?? "none"}`),
          detail,
          detailSource: "event"
        };
      }
      const results = runLocalEvals();
      if (runtime) {
        for (const result of results) {
          runtime.events.emitEvent({ type: "eval_result", ...result });
        }
      }
      const failed = results.filter((result) => result.status === "fail");
      const detail = results.map((result) => `${result.status === "pass" ? "OK" : "!!"} ${result.name}: ${result.message}`).join("\n");
      return { brief: `${results.length - failed.length}/${results.length} evals passed.`, detail };
    }

if (command === "prd") {
      const path = resolve(process.cwd(), "docs/PRD.md");
      const detail = readFileSync(path, "utf8");
      return { brief: "Swarm PRD loaded.", detail };
    }

if (command === "doctor") {
      const detail = await formatDoctorReport(runtime, args[0]);
      const failed = detail.split(/\r?\n/).filter((line) => line.startsWith("FAIL ")).length;
      const warnings = detail.split(/\r?\n/).filter((line) => line.startsWith("WARN ")).length;
      return {
        brief: `Doctor: ${failed} failed, ${warnings} warnings.`,
        detail
      };
    }

if (command === "kernel" || command === "status") {
      const workflowPath = args.find((arg, index) => !arg.startsWith("--") && !isOptionValue(args, index));
      const status = runtime
        ? getSymphonyStatus({ runtime, workflowPath, limit: 20 })
        : undefined;
      const activeDaemons = symphonyDaemons.filter((daemon) => daemon.status === "running" || daemon.status === "stopping").length;
      const detail = formatKernelStatusView({
        runtime,
        busy,
        runMode,
        lastRoute,
        lastSessionId,
        taskCompleted,
        taskTotal,
        taskStates,
        toolResults,
        workers,
        handoffs,
        symphonyStatus: status,
        symphonyDaemons,
        lspStatusReport,
        cacheStatus: runtime?.getPromptCacheStatus(),
        events
      });
      const sessionCount = runtime?.listRecentSessionsForWorkspace(100).length ?? 0;
      return {
        brief: `Kernel: ${busy ? "running" : "idle"}, sessions=${sessionCount}, workers=${workers.size}, symphony=${activeDaemons}.`,
        detail
      };
    }

if (command === "interrupt") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const message = parsed?.rawArgs || args.join(" ").trim() || "User requested an interrupt. Reassess before continuing.";
      const target = runtime.requestInterrupt(message);
      setLastSessionId(target.session_id);
      const detail = [
        "Interrupt Request",
        `Session: ${target.session_id}`,
        `Route: ${target.route}`,
        `Message: ${message}`
      ].join("\n");
      return {
        brief: appendDetailShortcut(`Interrupt requested for ${target.session_id} (${target.route})`),
        detail
      };
    }

if (command === "reply") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const message = parsed?.rawArgs || args.join(" ").trim();
      if (!message) throw new Error("Usage: /reply <message>");
      const target = await runtime.sendUserMessage(message);
      setLastSessionId(target.session_id);
      const detail = [
        "Live Reply",
        `Session: ${target.session_id}`,
        `Route: ${target.route}`,
        `Message: ${message}`
      ].join("\n");
      return {
        brief: appendDetailShortcut(`Live reply sent to ${target.session_id} (${target.route})`),
        detail
      };
    }

if (command === "permissions") {
      return buildPermissionsCommandResult();
    }

if (command === "add-dir") {
      if (!args[0]) {
        throw new Error("Usage: /add-dir <directory>");
      }
      const directory = addPermissionAdditionalDirectory(args[0]);
      const settings = refreshSettingsSurface();
      const report = buildPermissionsCommandResult(settings);
      return {
        brief: appendDetailShortcut(`Additional read directory added: ${directory}`),
        detail: report.detail
      };
    }

if (command === "remove-dir") {
      if (!args[0]) {
        throw new Error("Usage: /remove-dir <directory>");
      }
      const removed = removePermissionAdditionalDirectory(args[0]);
      const settings = refreshSettingsSurface();
      const report = buildPermissionsCommandResult(settings);
      return {
        brief: removed
          ? appendDetailShortcut(`Additional read directory removed: ${args[0]}`)
          : appendDetailShortcut(`Additional read directory not found: ${args[0]}`),
        detail: report.detail
      };
    }

if (command === "permission-mode") {
      const mode = args[0];
      if (!mode) {
        return buildPermissionsCommandResult();
      }
      if (!isPermissionMode(mode)) {
        throw new Error("Usage: /permission-mode ask|auto-edit|full-auto|yolo");
      }
      setPermissionMode(mode);
      const settings = refreshSettingsSurface();
      const report = buildPermissionsCommandResult(settings);
      return {
        brief: appendDetailShortcut(`Permission mode set to ${mode}`),
        detail: report.detail
      };
    }

if (command === "sandbox") {
      const next = applySandboxModeCommand(runSandboxMode, args[0]);
      if (next.changed) {
        setRunSandboxMode(next.mode);
      }
      const report = buildSandboxReport({
        mode: next.mode,
        permissionMode: settingsSnapshot.permissions.defaultMode,
        workspace: runtime?.workspaceRoot() ?? process.cwd(),
        additionalDirectories: settingsSnapshot.permissions.additionalDirectories
      });
      return {
        brief: next.changed ? appendDetailShortcut(next.brief) : appendDetailShortcut(report.brief),
        detail: report.detail
      };
    }

if (command === "mode") {
      const mode = args[0];
      if (!mode) {
        return { brief: `Execution mode: ${runMode}. Auto prefers the local coding loop; swarm is experimental.` };
      }
      const normalized = normalizeRunMode(mode);
      setRunMode(normalized);
      return {
        brief: normalized === "full_swarm"
          ? "Execution mode set to full_swarm. This path is experimental; use it for explicit multi-agent tasks."
          : `Execution mode set to ${normalized}.`
      };
    }

if (command === "density") {
      const value = args[0]?.toLowerCase();
      if (!value) {
        return {
          brief: `TUI density: ${tuiDensity === "auto" ? `auto (${screenDensity})` : tuiDensity}.`,
          detail: [
            "compact - smallest chrome, terse summaries, best for narrow terminals",
            "default - balanced hierarchy",
            "comfortable - full operator labels and wider detail panes",
            "auto - choose from pane and terminal width"
          ].join("\n")
        };
      }
      if (value === "auto" || TUI_DENSITIES.includes(value as TuiDensity)) {
        setTuiDensity(value as TuiDensity | "auto");
        return {
          brief: value === "auto"
            ? `TUI density set to auto (${resolveTuiDensity({ density: "auto", pane: mainPane, columns: terminalColumns })}).`
            : `TUI density set to ${value}.`
        };
      }
      throw new Error("Usage: /density [auto|compact|default|comfortable]");
    }

if (command === "checkpoint") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const subcommand = args[0]?.toLowerCase() ?? "list";
      if (subcommand === "list") {
        const checkpoints = await runtime.listCheckpoints(20);
        const detail = checkpoints.length
          ? checkpoints.map((checkpoint) => `${checkpoint.id} [${checkpoint.status}/${checkpoint.mode}] ${checkpoint.name}${checkpoint.revertAvailable ? " revert:yes" : " revert:no"}`).join("\n")
          : "No checkpoints recorded.";
        return { brief: `${checkpoints.length} checkpoint(s).`, detail };
      }
      if (subcommand === "create") {
        const name = args.slice(1).join(" ").trim() || `manual-${new Date().toISOString()}`;
        const checkpoint = await runtime.createCheckpoint(name, "manual TUI checkpoint");
        return { brief: `Checkpoint created: ${checkpoint.name} (${checkpoint.id}).` };
      }
      if (subcommand === "revert") {
        const id = args[1] && args[1] !== "last" ? args[1] : undefined;
        const checkpoint = await runtime.revertCheckpoint(id);
        if (!checkpoint) throw new Error("No checkpoint found to revert.");
        return { brief: `Reverted checkpoint: ${checkpoint.name} (${checkpoint.id}).` };
      }
      throw new Error("Usage: /checkpoint list|create <name>|revert [checkpoint_id|last]");
    }

if (command === "revert") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const id = args[0] && args[0] !== "last" ? args[0] : undefined;
      const checkpoint = await runtime.revertCheckpoint(id);
      if (!checkpoint) throw new Error("No checkpoint found to revert.");
      return { brief: `Reverted checkpoint: ${checkpoint.name} (${checkpoint.id}).` };
    }

if (command === "read") {
      const path = args[0];
      if (!path) {
        throw new Error("Usage: /read <path> [start:end]");
      }
      const range = parseLineRange(args[1]);
      return executeSlashTool({
        action: "file.read",
        path,
        startLine: range.startLine,
        endLine: range.endLine
      });
    }

if (command === "grep") {
      const pattern = args[0];
      if (!pattern) {
        throw new Error("Usage: /grep <pattern> [root]");
      }
      return executeSlashTool({
        action: "file.grep",
        pattern,
        root: args[1] ?? ".",
        maxMatches: 100,
        contextLines: 0
      });
    }

if (command === "glob") {
      const pattern = args[0];
      if (!pattern) {
        throw new Error("Usage: /glob <pattern> [root]");
      }
      return executeSlashTool({
        action: "file.glob",
        pattern,
        root: args[1] ?? ".",
        maxResults: 200
      });
    }

if (command === "shell") {
      const shellCommand = slashRawRemainderOrSingleQuotedArg(parsed, args, 0);
      if (!shellCommand) {
        throw new Error("Usage: /shell <command>");
      }
      return executeSlashTool({
        action: "shell.exec",
        command: shellCommand,
        timeoutMs: 120_000,
        maxOutputBytes: 200_000
      });
    }

if (command === "web") {
      const parsed = parseWebCommandArgs(args);
      if (!parsed.query) {
        throw new Error("Usage: /web <query> [allow:domain] [block:domain]");
      }
      return executeSlashTool({
        action: "web.search",
        query: parsed.query,
        allowed_domains: parsed.allowed_domains,
        blocked_domains: parsed.blocked_domains
      });
    }

const customSlash = runtime?.getCustomCommand(command);

if (customSlash) {
      return runCustomSlashCommand(customSlash, parsed?.rawArgs ?? args.join(" "));
    }

const pluginSlash = runtime ? findPluginSlashCommand(runtime.listPlugins(), command) : undefined;

if (pluginSlash) {
      return runPluginSlashCommand(pluginSlash, parsed?.rawArgs ?? args.join(" "));
    }

// A bot command the TUI has none of its own for: the terminal is a chat, so the host's own implementation answers it
    // here. Names the TUI already defines (help, memory, ...) keep their TUI meaning; /chat with the same text reaches the bot.
    const { FORWARDED } = await import("@swarm/protocol");

if ((FORWARDED as readonly string[]).includes(command)) {
      const { started } = await ticketsController().chat(`/${command}${args.length ? ` ${args.join(" ")}` : ""}`);
      refreshTickets();
      return { brief: started ? "Sent as chat; a host started here answers it." : "Sent as chat." };
    }

throw new Error(`Unknown command: /${command}. Try /help.`);
}
