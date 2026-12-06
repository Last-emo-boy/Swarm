import { collectPositionals, firstPositionalArg, parseBooleanOption, parseOptions, parsePositiveIntegerOption } from "./args.js";

export async function runDoctorCommand(values: string[]): Promise<void> {
  const options = parseOptions(values);
  if (options.help === "true") {
    console.log("Usage: swarm doctor [workflow_path] [--workflow WORKFLOW.md] [--workspace <path>]");
    return;
  }
  const workflowPath = options.workflow ?? firstPositionalArg(values, new Set(["workspace", "workflow"]));
  const { buildDoctorReport } = await import("@swarm/gateway/doctor");
  const { SwarmRuntime } = await import("@swarm/runtime");
  const runtime = new SwarmRuntime({ workspace: options.workspace });
  try {
    const report = await buildDoctorReport({
      runtime,
      workflowPath,
      workspace: options.workspace
    });
    console.log(report.detail);
    if (!report.ok) {
      process.exitCode = 1;
    }
  } finally {
    runtime.dispose();
  }
}

export async function runLogsCommand(values: string[]): Promise<void> {
  const options = parseOptions(values);
  if (options.help === "true") {
    console.log("Usage: swarm logs [latest|log_name] [--tail N] [--limit N]");
    return;
  }
  const { formatSwarmLogList, listSwarmLogs, readSwarmLogTail, resolveSwarmLog } = await import("@swarm/gateway/doctor");
  const target = firstPositionalArg(values, new Set(["tail", "limit"]));
  const tailLines = parsePositiveIntegerOption(options, "tail");
  if (!target && tailLines === undefined) {
    console.log(formatSwarmLogList(listSwarmLogs(parsePositiveIntegerOption(options, "limit") ?? 20)));
    return;
  }
  const log = resolveSwarmLog(target);
  if (!log) {
    console.error(`No Swarm debug log matched: ${target ?? "latest"}`);
    process.exitCode = 1;
    return;
  }
  console.log(`Log: ${log.path}`);
  console.log(`Updated: ${log.updatedAt}`);
  console.log(`Bytes: ${log.size}`);
  console.log("");
  console.log(readSwarmLogTail(log.path, tailLines ?? 120));
}

export async function runBenchCommand(values: string[]): Promise<void> {
  const {
    listBenchSuites,
    runBenchSuite,
    readBenchReport,
    compareBenchReports,
    evaluateBenchComparisonGate
  } = await import("../bench/bench-runner.js");
  const subcommand = values[0] ?? "list";
  const options = parseOptions(values.slice(1));
  const positionals = collectPositionals(values.slice(1));
  const workspace = options.workspace ?? process.cwd();

  if (subcommand === "list") {
    const suites = listBenchSuites();
    for (const suite of suites) {
      console.log(`${suite.name.padEnd(18)} ${suite.description}`);
    }
    return;
  }

  if (subcommand === "run") {
    const suiteName = positionals[0] ?? options.suite;
    if (!suiteName) {
      console.error("Usage: swarm bench run <suite> [--workspace <path>]");
      process.exitCode = 1;
      return;
    }
    let result: Awaited<ReturnType<typeof runBenchSuite>>;
    try {
      result = await runBenchSuite({ workspace, suiteName });
    } catch (error) {
      printBenchCliError(error);
      if (error instanceof Error && error.message.startsWith("Unknown benchmark suite:")) {
        console.error("Run `swarm bench list` to see available benchmark suites.");
      }
      process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify({ report: result.report, report_path: result.reportPath }, null, 2));
    return;
  }

  if (subcommand === "report") {
    const runId = positionals[0] ?? options.run;
    if (!runId) {
      console.error("Usage: swarm bench report <run_id> [--workspace <path>]");
      process.exitCode = 1;
      return;
    }
    let report: Awaited<ReturnType<typeof readBenchReport>>;
    try {
      report = await readBenchReport(workspace, runId);
    } catch (error) {
      printBenchMissingReportError(error, runId);
      process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (subcommand === "compare") {
    const leftId = positionals[0] ?? options.left;
    const rightId = positionals[1] ?? options.right;
    if (!leftId || !rightId) {
      console.error("Usage: swarm bench compare <run_a> <run_b> [--workspace <path>] [--max-duration-delta-ms N] [--max-model-call-delta N] [--max-tool-call-delta N] [--max-failed-delta N] [--fail-on-status-change]");
      process.exitCode = 1;
      return;
    }
    let thresholds: import("../bench/bench-runner.js").BenchComparisonThresholds;
    try {
      thresholds = parseBenchComparisonThresholds(options);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
      return;
    }
    const readReportForCompare = async (runId: string): Promise<Awaited<ReturnType<typeof readBenchReport>> | undefined> => {
      try {
        return await readBenchReport(workspace, runId);
      } catch (error) {
        printBenchMissingReportError(error, runId);
        process.exitCode = 1;
        return undefined;
      }
    };
    const left = await readReportForCompare(leftId);
    if (!left) {
      return;
    }
    const right = await readReportForCompare(rightId);
    if (!right) {
      return;
    }
    console.log(compareBenchReports(left, right, thresholds));
    const gate = evaluateBenchComparisonGate(left, right, thresholds);
    if (gate.exit_code !== 0) {
      process.exitCode = gate.exit_code;
    }
    return;
  }

  console.error(`Unknown bench command: ${subcommand}`);
  console.log("Available suites:");
  for (const suite of listBenchSuites()) {
    console.log(`  ${suite.name} - ${suite.description}`);
  }
  process.exitCode = 1;
}

function printBenchCliError(error: unknown): void {
  console.error(error instanceof Error ? error.message : String(error));
}

function printBenchMissingReportError(error: unknown, runId: string): void {
  if (isNodeError(error) && error.code === "ENOENT") {
    console.error(`Benchmark report not found: ${runId}`);
    console.error("Run `swarm bench run <suite>` first or choose an existing run id.");
    return;
  }
  printBenchCliError(error);
}

function isNodeError(error: unknown): error is Error & { code?: string } {
  return error instanceof Error && "code" in error;
}

function parseBenchComparisonThresholds(options: Record<string, string>): import("../bench/bench-runner.js").BenchComparisonThresholds {
  return {
    maxDurationDeltaMs: parseNonNegativeNumberOption(options, "max-duration-delta-ms"),
    maxModelCallDelta: parseNonNegativeNumberOption(options, "max-model-call-delta"),
    maxToolCallDelta: parseNonNegativeNumberOption(options, "max-tool-call-delta"),
    maxFailedDelta: parseNonNegativeNumberOption(options, "max-failed-delta"),
    failOnStatusChange: parseBooleanOption(options["fail-on-status-change"])
  };
}

function parseNonNegativeNumberOption(options: Record<string, string>, key: string): number | undefined {
  const value = options[key];
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid --${key}: ${value}. Expected a non-negative number.`);
  }
  return parsed;
}
