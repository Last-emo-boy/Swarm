import type { ParsedSlashCommand } from "@swarm/tooling/extensions";
import type { SwarmAppContext } from "./context.js";
import type { SlashCommandResult } from "./types.js";
import { getProviderModels, loadSwarmSettings, setModelSelection } from "@swarm/config";
import { refreshProviderModels } from "@swarm/providers";
import { buildSessionWorkBoard, buildWorkspaceWorkBoard, formatWorkBoard, isWorkBoardFilter, type WorkBoardFilter } from "@swarm/runtime";
import { buildLatestRunDiagnosis } from "@swarm/runtime";
import { buildProtocolDebugTimeline, formatProtocolDebugTimeline } from "@swarm/runtime";
import { formatPromptCacheBrief, formatPromptCacheDetailWithTrend } from "@swarm/runtime";
import { getSymphonyStatus } from "@swarm/symphony";
import { cleanupSymphonyWorkspaces } from "@swarm/symphony";
import type { SymphonyDaemonRecord } from "@swarm/symphony";
import { runSymphonyTick } from "@swarm/symphony";
import { loadWorkflow, normalizeWorkflowConfig } from "@swarm/symphony";
import { createWorkSourceFromConfig } from "@swarm/symphony";
import { mainPaneLabels, mainPaneOrder, type MainPaneId } from "../main-panes.js";
import { renderSlashHelp } from "@swarm/tooling/extensions";
import { runTicketCommand } from "../tickets/commands.js";
import { detailTitleForSource, resetConversationViewport } from "../conversation-layout.js";
import { getGlobalLspManager } from "@swarm/tooling/lsp";
import { appendDetailShortcut } from "../shortcuts.js";
import { createOnboardState, currentModelBrief, formatProtocolTimelineFilter, hasAdvancedSurfaceFlag, parseProtocolTimelineFilter, parseSymphonyDaemonStartArgs, parseSymphonyDaemonStopArgs, parseSymphonyTickArgs, stripAdvancedSurfaceFlags } from "./helpers.js";
import { formatSymphonyCleanup, formatSymphonyDaemons, formatSymphonyStatus, formatSymphonyTick, formatWorkItems } from "./formatters.js";

export async function runSlashCore(
  ctx: SwarmAppContext,
  command: string,
  args: string[],
  parsed?: ParsedSlashCommand
): Promise<SlashCommandResult | undefined> {
  const { events, lastRoute, lastSessionId, latestDetailSource, latestResultCard, lspStatusReport, mainPane, meshController, openTranscriptSearch, refreshSettingsSurface, refreshSymphonyDaemonState, refreshTickets, renderLspStatusDetail, requireSymphonyDaemonManager, runSlashCommand, runtime, setConversationViewport, setMainPane, setOnboard, setTicketSelection, ticketsController, updateLspStatusReport } = ctx;

if (command === "mesh") {
      const result = await meshController().run(args);
      refreshTickets();
      return result.detail ? { brief: appendDetailShortcut(result.brief), detail: result.detail } : { brief: result.brief };
    }

if (command === "chat") {
      const text = args.join(" ").trim();
      if (!text) throw new Error("Usage: /chat <text>");
      const { started } = await ticketsController().chat(text);
      refreshTickets();
      return { brief: started ? "Sent as chat; a host started here takes it in." : "Sent as chat." };
    }

if (command === "ticket" || command === "tickets") {
      const result = await runTicketCommand(ticketsController(), command, args);
      if (result.openPane) {
        setTicketSelection(0);
        setMainPane("tickets");
      }
      refreshTickets();
      return result.detail ? { brief: appendDetailShortcut(result.brief), detail: result.detail } : { brief: result.brief };
    }

if (command === "help") {
      const includeAdvanced = hasAdvancedSurfaceFlag(args);
      const namespace = stripAdvancedSurfaceFlags(args)[0]?.toLowerCase();
      const detail = renderSlashHelp({ includeAdvanced, namespace });
      return {
        brief: namespace
          ? `${namespace} slash commands.`
          : includeAdvanced
          ? "All slash commands."
          : "Slash command catalog. Use /help main for the concise main path or /help all for advanced commands.",
        detail
      };
    }

if (command === "work") {
      const subcommand = args[0]?.toLowerCase();
      if (!subcommand) {
        return { brief: appendDetailShortcut("Work commands"), detail: renderSlashHelp({ namespace: "work" }) };
      }
      if (subcommand === "board") {
        if (!runtime) throw new Error("Runtime is not ready.");
        const first = args[1]?.toLowerCase();
        const second = args[2]?.toLowerCase();
        const sessionId = first && first !== "workspace" && !isWorkBoardFilter(first) ? args[1] : undefined;
        const filter: WorkBoardFilter | undefined = isWorkBoardFilter(first) ? first : isWorkBoardFilter(second) ? second : undefined;
        const board = sessionId
          ? buildSessionWorkBoard(runtime, sessionId)
          : buildWorkspaceWorkBoard(runtime, { limit: 8 });
        return {
          brief: appendDetailShortcut(`Work board: sessions=${board.summary.sessions}, workers=${board.summary.workers}, tasks=${board.summary.tasks}, claims=${board.summary.claims}, blocked=${board.summary.blocked}, failed=${board.summary.failed}, resumable=${board.summary.resumable}`),
          detail: formatWorkBoard(board, { filter })
        };
      }
      if (subcommand === "sessions") return runSlashCommand("session", args.slice(1), parsed);
      if (subcommand === "attempts") return runSlashCommand("attempts", args.slice(1), parsed);
      if (subcommand === "output") return runSlashCommand("output", args.slice(1), parsed);
      if (subcommand === "workers") return runSlashCommand("workers", args.slice(1), parsed);
      if (subcommand === "files" || subcommand === "checks") {
        if (!runtime) throw new Error("Runtime is not ready.");
        const sessionId = args[1] ?? lastSessionId;
        if (!sessionId) throw new Error(`Usage: /work ${subcommand} [session_id]`);
        const snapshot = runtime.getWorkSnapshot(sessionId);
        const rows = subcommand === "files" ? snapshot.changed_files : snapshot.checks;
        const label = subcommand === "files" ? "changed files" : "checks";
        return {
          brief: appendDetailShortcut(`${rows.length} ${label} for ${sessionId}`),
          detail: rows.length ? rows.join("\n") : `(no ${label})`
        };
      }
      throw new Error("Usage: /work board|sessions|attempts|output|files|checks|workers");
    }

if (command === "debug") {
      const subcommand = args[0]?.toLowerCase();
      if (!subcommand) {
        return { brief: appendDetailShortcut("Debug commands"), detail: renderSlashHelp({ namespace: "debug" }) };
      }
      if (subcommand === "trace") return runSlashCommand("trace", args.slice(1), parsed);
      if (subcommand === "blackboard") return runSlashCommand("blackboard", args.slice(1), parsed);
      if (subcommand === "audit") return runSlashCommand("audit", args.slice(1), parsed);
      if (subcommand === "usage") return runSlashCommand("usage", args.slice(1), parsed);
      if (subcommand === "latest") {
        const workspace = runtime?.workspaceRoot() ?? process.cwd();
        const lspReport = lspStatusReport ?? await getGlobalLspManager(workspace).status().catch(() => undefined);
        if (lspReport) {
          updateLspStatusReport(lspReport);
        }
        const diagnosis = buildLatestRunDiagnosis({
          events,
          resultCard: latestResultCard,
          latestDetail: {
            source: latestDetailSource,
            title: latestDetailSource === "none" ? undefined : detailTitleForSource(latestDetailSource),
            route: lastRoute?.mode ?? latestResultCard?.route,
            sessionId: lastSessionId
          },
          promptCache: runtime?.getPromptCacheStatus(),
          promptCacheTrend: runtime?.getPromptCacheTrend(),
          lspStatusReport: lspReport,
          artifactPaths: {
            logPath: runtime?.debug?.logPath
          },
          workspace
        });
        return { ...diagnosis, detailSource: "event" };
      }
      if (subcommand === "lsp") {
        return { brief: appendDetailShortcut("Language servers"), detail: await renderLspStatusDetail() };
      }
      if (subcommand === "cache") {
        if (!runtime) throw new Error("Runtime is not ready.");
        const cache = runtime.getPromptCacheStatus();
        return { brief: formatPromptCacheBrief(cache), detail: formatPromptCacheDetailWithTrend(cache, runtime.getPromptCacheTrend()) };
      }
      if (subcommand === "timeline") {
        const filter = parseProtocolTimelineFilter(args.slice(1));
        const capturedEvents = events.map((event, index) => ({
          at: new Date(index).toISOString(),
          event
        }));
        const timeline = buildProtocolDebugTimeline({ capturedEvents, limit: filter.limit ?? 80 });
        const detail = formatProtocolDebugTimeline({
          events: timeline.events,
          filter,
          limit: filter.limit ?? 80,
          title: "Protocol Timeline"
        });
        const filterLabel = formatProtocolTimelineFilter(filter);
        return {
          brief: appendDetailShortcut(`Protocol timeline: events=${timeline.total_events}, correlations=${timeline.correlations.length}${filterLabel ? `, ${filterLabel}` : ""}`),
          detail: [
            `schema=${timeline.schema_version}`,
            `total=${timeline.total_events}`,
            `correlations=${timeline.correlations.length}`,
            filterLabel ? `filter=${filterLabel}` : undefined,
            "",
            detail
          ].filter((line): line is string => typeof line === "string").join("\n"),
          detailSource: "event"
        };
      }
      if (subcommand === "events") {
        const detail = events.slice(-80).map((event) => JSON.stringify(event)).join("\n");
        return { brief: appendDetailShortcut(`${Math.min(events.length, 80)} recent runtime events`), detail: detail || "No runtime events yet." };
      }
      throw new Error("Usage: /debug latest|timeline|trace|blackboard|audit|usage|cache|events");
    }

if (command === "ext") {
      const subcommand = args[0]?.toLowerCase();
      if (!subcommand) {
        return { brief: appendDetailShortcut("Extension commands"), detail: renderSlashHelp({ namespace: "ext" }) };
      }
      if (subcommand === "capabilities") return runSlashCommand("capabilities", args.slice(1), parsed);
      if (subcommand === "commands") return runSlashCommand("commands", args.slice(1), parsed);
      if (subcommand === "skills") return runSlashCommand("skills", args.slice(1), parsed);
      if (subcommand === "plugins") return runSlashCommand("plugins", args.slice(1), parsed);
      if (subcommand === "mcp") return runSlashCommand("mcp", args.slice(1), parsed);
      throw new Error("Usage: /ext capabilities|commands|skills|plugins|mcp");
    }

if (command === "onboard") {
      setOnboard(createOnboardState(true));
      return { brief: "Opening onboarding." };
    }

if (command === "view") {
      const target = args[0]?.toLowerCase();
      if (!target) {
        return {
          brief: appendDetailShortcut(`Current view: ${mainPaneLabels[mainPane]}`, "views"),
          detail: mainPaneOrder.map((pane) => `${pane}${pane === mainPane ? " (current)" : ""} - ${mainPaneLabels[pane]}`).join("\n")
        };
      }
      const aliases: Record<string, MainPaneId> = {
        trace: "log",
        activity: "agents"
      };
      const pane = (aliases[target] ?? target) as MainPaneId;
      if (!mainPaneOrder.includes(pane)) {
        throw new Error("Usage: /view chat|trace|overview|output|sessions|attempts|agents|blackboard");
      }
      setMainPane(pane);
      if (pane === "chat") {
        setConversationViewport(resetConversationViewport());
      }
      return { brief: `Switched to ${mainPaneLabels[pane]}.` };
    }

if (command === "search") {
      setMainPane("chat");
      openTranscriptSearch(args.join(" "));
      return { brief: "Searching the transcript: Enter jumps to a match, Esc closes." };
    }

if (command === "provider") {
      const settings = loadSwarmSettings();
      if (!args[0]) {
        const detail = Object.values(settings.providers)
          .map((provider) => `${provider.id} (${provider.protocol}) ${provider.name}`)
          .join("\n");
        const current = settings.models.defaultProvider || "none selected";
        return { brief: appendDetailShortcut(`Current provider: ${current}`, "providers"), detail };
      }
      if (!settings.providers[args[0]]) {
        throw new Error(`Unknown provider: ${args[0]}`);
      }
      setModelSelection({ defaultProvider: args[0] });
      refreshSettingsSurface();
      return { brief: `Default provider set to ${args[0]}.` };
    }

if (command === "model") {
      const settings = loadSwarmSettings();
      if (!args[0]) {
        return { brief: currentModelBrief(settings), detail: JSON.stringify(settings.models, null, 2) };
      }
      if (["planner", "worker", "aggregator"].includes(args[0])) {
        const role = args[0] as "planner" | "worker" | "aggregator";
        const model = args[1];
        if (!model) {
          throw new Error(`Usage: /model ${role} <provider/model>`);
        }
        setModelSelection({ [role]: model });
        refreshSettingsSurface();
        return { brief: `${role} model set to ${model}.` };
      }
      if (!args[0].includes("/") && !settings.models.defaultProvider) {
        throw new Error("No default provider selected. Use /provider <id> first or pass <provider/model>.");
      }
      const modelRef = args[0].includes("/") ? args[0] : `${settings.models.defaultProvider}/${args[0]}`;
      setModelSelection({ planner: modelRef, worker: modelRef, aggregator: modelRef });
      refreshSettingsSurface();
      return { brief: `Planner, worker, and aggregator set to ${modelRef}.` };
    }

if (command === "models") {
      const settings = loadSwarmSettings();
      const providerId = args[0] ?? settings.models.defaultProvider;
      if (!providerId) {
        throw new Error("No provider selected. Use /models <provider>.");
      }
      const provider = settings.providers[providerId];
      if (!provider) {
        throw new Error(`Unknown provider: ${providerId}`);
      }
      const models = getProviderModels(provider);
      const detail = models.length ? models.join("\n") : "No models configured. Try /refresh-models.";
      return { brief: appendDetailShortcut(`${providerId}: ${models.length} models`, "list"), detail };
    }

if (command === "refresh-models") {
      const settings = loadSwarmSettings();
      const providerId = args[0] ?? settings.models.defaultProvider;
      if (!providerId) {
        throw new Error("No provider selected. Use /refresh-models <provider>.");
      }
      const result = await refreshProviderModels(providerId);
      refreshSettingsSurface();
      if (result.error) {
        return { brief: appendDetailShortcut(`${providerId}: model discovery failed`), detail: result.error };
      }
      return { brief: `${providerId}: discovered ${result.models.length} models.`, detail: result.models.join("\n") };
    }

if (command === "symphony") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const subcommand = args[0]?.toLowerCase();
      if (subcommand === "help") {
        return { brief: appendDetailShortcut("Symphony commands"), detail: renderSlashHelp({ namespace: "symphony" }) };
      }
      if (subcommand === "status") {
        args = args.slice(1);
      } else if (subcommand === "tick") {
        return runSlashCommand("symphony-tick", args.slice(1), parsed);
      } else if (subcommand === "run-once") {
        return runSlashCommand("symphony-run-once", args.slice(1), parsed);
      } else if (subcommand === "start") {
        return runSlashCommand("symphony-start", args.slice(1), parsed);
      } else if (subcommand === "stop") {
        return runSlashCommand("symphony-stop", args.slice(1), parsed);
      } else if (subcommand === "cleanup") {
        return runSlashCommand("symphony-cleanup", args.slice(1), parsed);
      }
      const status = getSymphonyStatus({
        runtime,
        workflowPath: args[0],
        limit: 100
      });
      if (!status.workflow.ok) {
        throw new Error(`${status.workflow.error.code}: ${status.workflow.error.message}`);
      }
      const detail = formatSymphonyStatus(status);
      return {
        brief: appendDetailShortcut(`Symphony: sessions=${status.totals.sessions}, running=${status.totals.running}, retrying=${status.totals.retrying}, capacity=${status.scheduler.capacity.running}/${status.scheduler.capacity.max_concurrent}`),
        detail
      };
    }

if (command === "work-items") {
      const workflowPath = args[0];
      const workflow = loadWorkflow(workflowPath);
      if (!workflow.ok) {
        throw new Error(`${workflow.error.code}: ${workflow.error.message}`);
      }
      const source = createWorkSourceFromConfig(normalizeWorkflowConfig(workflow.workflow));
      const [active, terminal] = await Promise.all([
        source.fetchCandidateItems(),
        source.listTerminalItems()
      ]);
      const detail = formatWorkItems(workflow, source.kind, active, terminal);
      return {
        brief: appendDetailShortcut(`Work items: active=${active.length}, terminal=${terminal.length}, source=${source.kind}`),
        detail
      };
    }

if (command === "symphony-tick" || command === "symphony-run-once") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const parsed = parseSymphonyTickArgs(args);
      const result = await runSymphonyTick({
        runtime,
        workflowPath: parsed.workflowPath,
        createWorkspace: parsed.createWorkspace,
        execute: command === "symphony-run-once",
        maxRunnerTurns: parsed.maxRunnerTurns,
        maxRunnerToolCalls: parsed.maxRunnerToolCalls
      });
      if (!result.workflow.ok) {
        throw new Error(`${result.workflow.error.code}: ${result.workflow.error.message}`);
      }
      const runs = result.runs ?? [];
      return {
        brief: appendDetailShortcut(`Symphony ${command === "symphony-run-once" ? "run-once" : "tick"}: candidates=${result.candidates.length}, dispatched=${result.dispatched.length}, skipped=${result.skipped.length}, failed=${result.failed.length}, runs=${runs.length}`),
        detail: formatSymphonyTick(result)
      };
    }

if (command === "symphony-daemon") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const manager = requireSymphonyDaemonManager();
      refreshSymphonyDaemonState(manager);
      const daemonId = args[0];
      const records = daemonId
        ? manager.getRecord(daemonId) ? [manager.getRecord(daemonId) as SymphonyDaemonRecord] : []
        : manager.listRecords();
      if (daemonId && records.length === 0) {
        throw new Error(`Unknown Symphony daemon: ${daemonId}`);
      }
      const detail = formatSymphonyDaemons(records);
      const active = records.filter((record) => record.status === "running" || record.status === "stopping").length;
      return {
        brief: appendDetailShortcut(`Symphony daemons: total=${records.length}, active=${active}`),
        detail
      };
    }

if (command === "symphony-start") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const parsed = parseSymphonyDaemonStartArgs(args);
      const manager = requireSymphonyDaemonManager();
      const result = await manager.start(parsed);
      if (!result.ok) {
        throw new Error(`${result.error.code}: ${result.error.message}`);
      }
      refreshSymphonyDaemonState(manager);
      const detail = formatSymphonyDaemons([result.daemon]);
      return {
        brief: appendDetailShortcut(`Symphony daemon ${result.created ? "started" : "already running"}: ${result.daemon.daemon_id} ticks=${result.daemon.tick_count}`),
        detail
      };
    }

if (command === "symphony-stop") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const parsed = parseSymphonyDaemonStopArgs(args);
      const manager = requireSymphonyDaemonManager();
      const records = manager.requestStop(parsed);
      refreshSymphonyDaemonState(manager);
      return {
        brief: appendDetailShortcut(`Symphony stop requested: ${records.length} daemon(s)`),
        detail: formatSymphonyDaemons(records)
      };
    }

if (command === "symphony-cleanup") {
      if (!runtime) throw new Error("Runtime is not ready.");
      const execute = args.includes("--execute") || args.includes("--run");
      const workflowPath = args.find((arg) => !arg.startsWith("--"));
      const result = await cleanupSymphonyWorkspaces({
        runtime,
        workflowPath,
        execute,
        limit: 100
      });
      if (!result.workflow.ok) {
        throw new Error(`${result.workflow.error.code}: ${result.workflow.error.message}`);
      }
      const detail = formatSymphonyCleanup(result);
      return {
        brief: appendDetailShortcut(`Symphony cleanup ${result.execute ? "execute" : "dry-run"}: inspected=${result.inspected}, removed=${result.removed}, skipped=${result.skipped}, failed=${result.failed}`),
        detail
      };
    }
  return undefined;
}
