import { formatTuiReplaySuiteReport, runDefaultTuiReplaySuite } from "@swarm/tui";
import type { EvalCaseResult } from "../helpers.js";

export function checkTuiInteractionReplayHarnessBehavior(): EvalCaseResult {
  const suite = runDefaultTuiReplaySuite();
  const report = formatTuiReplaySuiteReport(suite).join("\n");
  const startup = suite.scenarios.find((scenario) => scenario.name === "startup-enter-command-output-guard");
  const debug = suite.scenarios.find((scenario) => scenario.name === "debug-mode-trace-action-detail");
  const cache = suite.scenarios.find((scenario) => scenario.name === "cache-miss-detail-search-replay");
  const lsp = suite.scenarios.find((scenario) => scenario.name === "lsp-fallback-detail-search-replay");
  const long = suite.scenarios.find((scenario) => scenario.name === "long-session-search-scroll-fold-budget");
  const ok = suite.status === "pass"
    && suite.failureCount === 0
    && startup?.trace[0]?.transition?.reason === "empty-enter"
    && startup.trace[0]?.detailOpen === false
    && startup.finalState.focus === "input"
    && debug?.trace.some((entry) => entry.event === "slash:/view trace" && entry.pane === "log")
    && debug.trace.some((entry) => entry.selectedActionRow === 2)
    && cache?.trace.some((entry) => entry.search?.includes("cache miss") && entry.currentSearchMessageIndex === 1)
    && lsp?.trace.some((entry) => entry.search?.includes("lsp fallback") && entry.currentSearchMessageIndex === 1)
    && long !== undefined
    && long.maxMountedMessageCount <= 42
    && long.trace.some((entry) => entry.event === "fold:1175" && entry.selectedRow === 1175)
    && /final_focus=input/.test(report)
    && /mounted_max=/.test(report);
  return ok
    ? {
        name: "TUI interaction replay harness covers focus detail search fold and long-session budgets",
        status: "pass",
        message: `scenarios=${suite.scenarios.length} traces=${suite.traceCount} mounted_max=${long?.maxMountedMessageCount ?? "-"}`
      }
    : {
        name: "TUI interaction replay harness covers focus detail search fold and long-session budgets",
        status: "fail",
        message: report
      };
}
