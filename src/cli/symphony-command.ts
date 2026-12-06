import { delay, firstLine, parseOptions, parsePositiveIntegerOption, workItemDisplayName } from "./args.js";

export async function runSymphonyCommand(values: string[]): Promise<void> {
  const subcommand = values[0] ?? "preview";
  if (subcommand !== "preview" && subcommand !== "tick" && subcommand !== "run-once" && subcommand !== "daemon" && subcommand !== "status" && subcommand !== "cleanup") {
    console.error(`Unknown symphony command: ${subcommand}`);
    process.exitCode = 1;
    return;
  }
  const options = parseOptions(values.slice(1));
  let maxRunnerTurns: number | undefined;
  let maxRunnerToolCalls: number | undefined;
  let maxTicks: number | undefined;
  try {
    maxRunnerTurns = parsePositiveIntegerOption(options, "max-turns");
    maxRunnerToolCalls = parsePositiveIntegerOption(options, "max-tool-calls");
    maxTicks = parsePositiveIntegerOption(options, "max-ticks");
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return;
  }
  const { SwarmRuntime } = await import("@swarm/runtime");
  const runtime = new SwarmRuntime({ workspace: options.workspace });
  try {
    if (subcommand === "status") {
      const { getSymphonyStatus } = await import("@swarm/symphony");
      const { formatSymphonyCliStatus } = await import("@swarm/symphony");
      const status = getSymphonyStatus({
        runtime,
        workflowPath: options.workflow,
        limit: maxTicks
      });
      printSymphonyStatus(formatSymphonyCliStatus(status));
      return;
    }

    if (subcommand === "cleanup") {
      const { cleanupSymphonyWorkspaces } = await import("@swarm/symphony");
      const result = await cleanupSymphonyWorkspaces({
        runtime,
        workflowPath: options.workflow,
        execute: options.execute === "true" || options.run === "true",
        limit: maxTicks
      });
      if (!result.workflow.ok) {
        console.error(`${result.workflow.error.code}: ${result.workflow.error.message}`);
        process.exitCode = 1;
        return;
      }
      console.log(`Workflow: ${result.workflow.workflow.path}`);
      console.log(`Cleanup: ${result.execute ? "execute" : "dry-run"} inspected=${result.inspected} removed=${result.removed} skipped=${result.skipped} failed=${result.failed}`);
      console.log(`Retention: min_age_ms=${result.retention.min_age_ms} keep_latest=${result.retention.keep_latest} preserve_artifacts=${result.retention.preserve_artifacts}`);
      for (const record of result.records.slice(0, 30)) {
        console.log(`  ${record.session_id} [${record.status}] ${workItemDisplayName(record.work_item)} ${record.workspace?.workspace_path ?? ""}${record.reason ? ` - ${record.reason}` : ""}${record.age_ms !== undefined ? ` age_ms=${record.age_ms}` : ""}${record.artifact_path ? ` artifact=${record.artifact_path}` : ""}${record.error ? ` error=${record.error}` : ""}`);
      }
      return;
    }

    if (subcommand === "daemon") {
      await runSymphonyDaemon(runtime, options, { maxRunnerTurns, maxRunnerToolCalls, maxTicks });
      return;
    }

    if (subcommand === "tick" || subcommand === "run-once") {
      const { runSymphonyTick } = await import("@swarm/symphony");
      const result = await runSymphonyTick({
        runtime,
        workflowPath: options.workflow,
        createWorkspace: options["no-create"] !== "true",
        execute: subcommand === "run-once",
        maxRunnerTurns,
        maxRunnerToolCalls
      });
      if (!result.workflow.ok) {
        console.error(`${result.workflow.error.code}: ${result.workflow.error.message}`);
        process.exitCode = 1;
        return;
      }
      console.log(`Workflow: ${result.workflow.workflow.path}`);
      console.log(`Candidates: ${result.candidates.length}`);
      console.log(`Dispatched: ${result.dispatched.length}`);
      for (const dispatch of result.dispatched) {
        console.log("");
        console.log(`${dispatch.session?.session_id ?? "(no-session)"} ${dispatch.session?.objective ?? dispatch.work_item.title}`);
        console.log(`  workspace: ${dispatch.workspace_path ?? "(none)"}`);
        console.log(`  attempt: ${dispatch.attempt?.attempt ?? 0} ${dispatch.attempt?.status ?? ""}`);
        console.log(`  prompt: ${firstLine(dispatch.prompt ?? "")}`);
      }
      if (result.skipped.length) {
        console.log(`Skipped: ${result.skipped.length}`);
        for (const skipped of result.skipped) {
          console.log(`  ${workItemDisplayName(skipped.work_item)}: ${skipped.reason ?? "skipped"}`);
        }
      }
      if (result.failed.length) {
        console.log(`Failed: ${result.failed.length}`);
        for (const failed of result.failed) {
          console.log(`  ${workItemDisplayName(failed.work_item)}: ${failed.error ?? failed.reason ?? "failed"}`);
        }
      }
      if (result.preflight && result.preflight.issues.length) {
        console.log(`Preflight: ${result.preflight.ok ? "passed_with_warnings" : "failed"}`);
        for (const issue of result.preflight.issues) {
          console.log(`  ${issue.severity} ${issue.code}${issue.field ? ` ${issue.field}` : ""}: ${issue.message}`);
        }
      }
      if (result.runs?.length) {
        console.log(`Runs: ${result.runs.length}`);
        for (const run of result.runs) {
          console.log(`  ${run.session_id ?? "(no-session)"}: ${run.status}${run.error ? ` - ${run.error}` : ""}`);
        }
      }
      console.log(`Capacity: ${result.snapshot.capacity.running}/${result.snapshot.capacity.max_concurrent}`);
      return;
    }

    const { createSymphonyPreview } = await import("@swarm/symphony");
    const result = await createSymphonyPreview({
      runtime,
      workflowPath: options.workflow,
      createWorkspace: options["no-create"] !== "true"
    });
    if (!result.workflow.ok) {
      console.error(`${result.workflow.error.code}: ${result.workflow.error.message}`);
      process.exitCode = 1;
      return;
    }
    console.log(`Workflow: ${result.workflow.workflow.path}`);
    console.log(`Items: ${result.items.length}`);
    for (const session of result.sessions) {
      console.log("");
      console.log(`${session.session.session_id} ${session.session.objective}`);
      console.log(`  workspace: ${session.workspace_path}`);
      console.log(`  source: ${workItemDisplayName(session.session.source)}`);
      console.log(`  prompt: ${firstLine(session.prompt)}`);
    }
  } finally {
    runtime.dispose();
  }
}

async function runSymphonyDaemon(
  runtime: InstanceType<typeof import("@swarm/runtime").SwarmRuntime>,
  options: Record<string, string>,
  parsed: {
    maxRunnerTurns?: number;
    maxRunnerToolCalls?: number;
    maxTicks?: number;
  } = {}
): Promise<void> {
  const { SymphonyDaemonManager } = await import("@swarm/symphony");
  const manager = new SymphonyDaemonManager(runtime);
  const start = await manager.start({
    workflowPath: options.workflow,
    createWorkspace: options["no-create"] !== "true",
    execute: options.execute === "true" || options.run === "true",
    maxRunnerTurns: parsed.maxRunnerTurns,
    maxRunnerToolCalls: parsed.maxRunnerToolCalls,
    maxTicks: parsed.maxTicks
  });
  if (!start.ok) {
    console.error(`${start.error.code}: ${start.error.message}`);
    process.exitCode = 1;
    return;
  }
  const daemonId = start.daemon.daemon_id;
  let stopping = false;
  let lastPrintedTick = 0;
  const stop = (): void => {
    stopping = true;
    manager.requestStop({ daemonId, reason: "signal_stop", cancelRunning: true });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    console.log(`Symphony daemon started: ${daemonId}${parsed.maxTicks !== undefined ? ` for ${parsed.maxTicks} tick(s)` : ""}.`);
    while (true) {
      const record = manager.getRecord(daemonId);
      if (!record) {
        console.error(`Symphony daemon record disappeared: ${daemonId}`);
        process.exitCode = 1;
        break;
      }
      if (record.tick_count > lastPrintedTick) {
        const history = record.history.filter((item) => item.tick > lastPrintedTick);
        if (history.length) {
          for (const item of history) {
            printSymphonyDaemonRecord(record, item);
          }
        } else {
          printSymphonyDaemonRecord(record, record.last_result);
        }
        lastPrintedTick = record.tick_count;
      }
      if (record.status === "failed") {
        process.exitCode = 1;
        break;
      }
      if (record.status === "stopped" || (stopping && record.status !== "running")) {
        break;
      }
      await delay(100);
    }
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    await manager.stopAll("cli_exit", true);
  }
  console.log("Symphony daemon stopped.");
}

function printSymphonyStatus(status: import("@swarm/symphony").SymphonyStatusFormatResult): void {
  const write = status.ok ? console.log : console.error;
  for (const line of status.lines) {
    write(line);
  }
  if (status.exitCode !== undefined) {
    process.exitCode = status.exitCode;
  }
}

function printSymphonyDaemonRecord(
  record: import("@swarm/symphony").SymphonyDaemonRecord,
  summary = record.last_result
): void {
  const isLatest = (summary?.tick ?? record.tick_count) === record.tick_count;
  console.log([
    `tick=${summary?.tick ?? record.tick_count}`,
    `status=${isLatest ? record.status : summary?.status ?? record.status}`,
    summary ? `candidates=${summary.candidates}` : undefined,
    summary ? `dispatched=${summary.dispatched}` : undefined,
    summary ? `skipped=${summary.skipped}` : undefined,
    summary ? `failed=${summary.failed}` : undefined,
    summary ? `running=${summary.running}/${summary.max_concurrent}` : undefined,
    summary?.preflight_issues ? `preflight=${summary.preflight_ok ? "warn" : "failed"}` : undefined,
    summary?.runs ? `runs=${summary.runs.join(",") || "none"}` : undefined,
    isLatest && record.stop_reason ? `reason=${record.stop_reason}` : undefined,
    isLatest && record.last_error ? `error=${record.last_error}` : undefined
  ].filter(Boolean).join(" "));
  if (summary?.preflight_issue_summaries?.length) {
    for (const issue of summary.preflight_issue_summaries) {
      console.log(`  preflight ${issue.severity} ${issue.code}: ${issue.message}`);
    }
    if ((summary.preflight_issues ?? 0) > summary.preflight_issue_summaries.length) {
      console.log(`  preflight ... ${(summary.preflight_issues ?? 0) - summary.preflight_issue_summaries.length} more`);
    }
  }
}
