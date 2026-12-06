import { collectPositionalsWithValueFlags, normalizeOptionalValue, parseBooleanOption, parseOptions, parsePositiveIntegerOption } from "./args.js";

export async function runWorkersCommand(values: string[]): Promise<void> {
  const options = parseOptions(values);
  if (options.help === "true") {
    console.log("Usage: swarm workers [list] [--session <session_id|latest>] [--limit N] [--workspace <path>] [--json]");
    console.log("       swarm workers show <worker_id|latest> [--session <session_id|latest>] [--workspace <path>] [--json]");
    console.log("       swarm workers watch <worker_id|latest> [--session <session_id|latest>] [--gateway-url <url>] [--protocol runtime|work] [--workspace <path>] [--jsonl]");
    console.log("       swarm workers stop <worker_id|latest> [--session <session_id|latest>] [--gateway-url <url>] [--workspace <path>] [--json]");
    console.log("       swarm workers continue <worker_id|latest> <message> [--session <session_id|latest>] [--gateway-url <url>] [--workspace <path>] [--json]");
    return;
  }

  const positionals = collectPositionalsWithValueFlags(values, new Set([
    "workspace",
    "session",
    "limit",
    "gateway-url",
    "protocol"
  ]));
  let subcommand = positionals[0] ?? "list";
  const implicitSelector = subcommand !== "list"
    && subcommand !== "show"
    && subcommand !== "watch"
    && subcommand !== "stop"
    && subcommand !== "continue";
  if (implicitSelector) {
    subcommand = "show";
  }

  const jsonOutput = parseBooleanOption(options.json);
  const jsonlOutput = parseBooleanOption(options.jsonl);
  const { SwarmRuntime } = await import("@swarm/runtime");
  const {
    buildWorkerDetailReport,
    buildWorkerListReport,
    resolveWorkerSelector
  } = await import("@swarm/gateway/workers");
  const {
    continueWorkerViaGateway,
    isWorkerGatewayControlError,
    stopWorkerViaGateway
  } = await import("@swarm/gateway/workers");
  const {
    isWorkerWatchError,
    watchWorkerViaGateway
  } = await import("@swarm/gateway/workers");
  const runtime = new SwarmRuntime({ workspace: options.workspace });
  const resolveWorkerId = (selector: string, sessionSelector?: string): string => {
    const resolution = resolveWorkerSelector(runtime, selector, { sessionSelector });
    if (!resolution.workerId) {
      throw new Error(resolution.error ?? `Unknown worker: ${selector}`);
    }
    return resolution.workerId;
  };
  const resolveWorkerRecord = (selector: string, sessionSelector?: string) => {
    const workerId = resolveWorkerId(selector, sessionSelector);
    const worker = runtime.workerStateStore.get(workerId);
    if (!worker) {
      throw new Error(`Unknown worker: ${workerId}`);
    }
    return worker;
  };
  try {
    if (subcommand === "list") {
      const report = buildWorkerListReport(runtime, {
        limit: parsePositiveIntegerOption(options, "limit"),
        sessionSelector: normalizeOptionalValue(options.session)
      });
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    const selector = implicitSelector ? positionals[0] : positionals[1];
    if (!selector) {
      console.error(subcommand === "watch"
        ? "Usage: swarm workers watch <worker_id|latest> [--session <session_id|latest>] [--gateway-url <url>] [--protocol runtime|work] [--workspace <path>] [--jsonl]"
        : `Usage: swarm workers ${subcommand} <worker_id|latest>${subcommand === "continue" ? " <message>" : ""} [--session <session_id|latest>] [--workspace <path>] [--json]`);
      process.exitCode = 1;
      return;
    }

    if (subcommand === "show") {
      const report = buildWorkerDetailReport(runtime, selector, {
        sessionSelector: normalizeOptionalValue(options.session)
      });
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    if (subcommand === "watch") {
      if (jsonOutput) {
        console.error("Use --jsonl with `swarm workers watch`; --json is only supported by list/show and control commands.");
        process.exitCode = 1;
        return;
      }
      await watchWorkerViaGateway({
        gatewayUrl: normalizeOptionalValue(options["gateway-url"]),
        worker: resolveWorkerRecord(selector, normalizeOptionalValue(options.session)),
        protocol: normalizeOptionalValue(options.protocol),
        jsonl: jsonlOutput,
        writeLine: (line) => process.stdout.write(`${line}\n`)
      });
      return;
    }

    if (subcommand === "stop") {
      const report = await stopWorkerViaGateway({
        gatewayUrl: normalizeOptionalValue(options["gateway-url"]),
        workerId: resolveWorkerId(selector, normalizeOptionalValue(options.session))
      });
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    if (subcommand === "continue") {
      const message = positionals.slice(2).join(" ").trim();
      if (!message) {
        console.error("Usage: swarm workers continue <worker_id|latest> <message> [--session <session_id|latest>] [--gateway-url <url>] [--workspace <path>] [--json]");
        process.exitCode = 1;
        return;
      }
      const report = await continueWorkerViaGateway({
        gatewayUrl: normalizeOptionalValue(options["gateway-url"]),
        workerId: resolveWorkerId(selector, normalizeOptionalValue(options.session)),
        message
      });
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    console.error(`Unknown workers command: ${subcommand}`);
    process.exitCode = 1;
  } catch (error) {
    if (jsonOutput && isWorkerGatewayControlError(error)) {
      console.log(JSON.stringify({
        gateway_url: error.gatewayUrl,
        worker_id: error.workerId,
        error: {
          status: error.status,
          message: error.message,
          body: error.body
        }
      }, null, 2));
    } else if (jsonlOutput && isWorkerWatchError(error)) {
      console.log(JSON.stringify({
        schema_version: "swarm.workers.watch.v1",
        type: "watch_error",
        gateway_url: error.gatewayUrl,
        worker_id: error.workerId,
        error: {
          status: error.status,
          message: error.message,
          body: error.body
        }
      }));
    } else {
      console.error(error instanceof Error ? error.message : String(error));
    }
    process.exitCode = 1;
  } finally {
    runtime.dispose();
  }
}

export async function runHandoffsCommand(values: string[]): Promise<void> {
  const options = parseOptions(values);
  if (options.help === "true") {
    console.log("Usage: swarm handoffs [list] [--session <session_id|latest>] [--limit N] [--workspace <path>] [--json]");
    console.log("       swarm handoffs show <handoff_id|latest> [--session <session_id|latest>] [--workspace <path>] [--json]");
    console.log("       swarm handoffs watch <handoff_id|latest> [--session <session_id|latest>] [--gateway-url <url>] [--protocol runtime|work] [--workspace <path>] [--jsonl]");
    console.log("       swarm handoffs take-back <handoff_id|latest> [--session <session_id|latest>] [--gateway-url <url>] [--workspace <path>] [--json]");
    return;
  }

  const positionals = collectPositionalsWithValueFlags(values, new Set([
    "workspace",
    "session",
    "limit",
    "gateway-url",
    "protocol"
  ]));
  let subcommand = positionals[0] ?? "list";
  const implicitSelector = subcommand !== "list"
    && subcommand !== "show"
    && subcommand !== "watch"
    && subcommand !== "take-back";
  if (implicitSelector) {
    subcommand = "show";
  }

  const jsonOutput = parseBooleanOption(options.json);
  const jsonlOutput = parseBooleanOption(options.jsonl);
  const { SwarmRuntime } = await import("@swarm/runtime");
  const {
    buildHandoffDetailReport,
    buildHandoffListReport,
    resolveHandoffSelector
  } = await import("@swarm/gateway/handoffs");
  const {
    isHandoffGatewayControlError,
    takeBackHandoffViaGateway
  } = await import("@swarm/gateway/handoffs");
  const {
    isHandoffWatchError,
    watchHandoffViaGateway
  } = await import("@swarm/gateway/handoffs");
  const runtime = new SwarmRuntime({ workspace: options.workspace });
  const resolveHandoffId = (selector: string, sessionSelector?: string): string => {
    const resolution = resolveHandoffSelector(runtime, selector, { sessionSelector });
    if (!resolution.handoffId) {
      throw new Error(resolution.error ?? `Unknown handoff: ${selector}`);
    }
    return resolution.handoffId;
  };
  const resolveHandoffRecord = (selector: string, sessionSelector?: string) => {
    const handoffId = resolveHandoffId(selector, sessionSelector);
    const handoff = runtime.getHandoff(handoffId);
    if (!handoff) {
      throw new Error(`Unknown handoff: ${handoffId}`);
    }
    return handoff;
  };
  try {
    if (subcommand === "list") {
      const report = buildHandoffListReport(runtime, {
        limit: parsePositiveIntegerOption(options, "limit"),
        sessionSelector: normalizeOptionalValue(options.session)
      });
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    const selector = implicitSelector ? positionals[0] : positionals[1];
    if (!selector) {
      console.error(subcommand === "watch"
        ? "Usage: swarm handoffs watch <handoff_id|latest> [--session <session_id|latest>] [--gateway-url <url>] [--protocol runtime|work] [--workspace <path>] [--jsonl]"
        : `Usage: swarm handoffs ${subcommand} <handoff_id|latest> [--session <session_id|latest>] [--workspace <path>] [--json]`);
      process.exitCode = 1;
      return;
    }

    if (subcommand === "show") {
      const report = buildHandoffDetailReport(runtime, selector, {
        sessionSelector: normalizeOptionalValue(options.session)
      });
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    if (subcommand === "watch") {
      if (jsonOutput) {
        console.error("Use --jsonl with `swarm handoffs watch`; --json is only supported by list/show and control commands.");
        process.exitCode = 1;
        return;
      }
      const handoff = resolveHandoffRecord(selector, normalizeOptionalValue(options.session));
      await watchHandoffViaGateway({
        gatewayUrl: normalizeOptionalValue(options["gateway-url"]),
        handoff,
        worker: runtime.workerStateStore.get(handoff.worker_id),
        protocol: normalizeOptionalValue(options.protocol),
        jsonl: jsonlOutput,
        writeLine: (line) => process.stdout.write(`${line}\n`)
      });
      return;
    }

    if (subcommand === "take-back") {
      const report = await takeBackHandoffViaGateway({
        gatewayUrl: normalizeOptionalValue(options["gateway-url"]),
        handoffId: resolveHandoffId(selector, normalizeOptionalValue(options.session))
      });
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    console.error(`Unknown handoffs command: ${subcommand}`);
    process.exitCode = 1;
  } catch (error) {
    if (jsonOutput && isHandoffGatewayControlError(error)) {
      console.log(JSON.stringify({
        gateway_url: error.gatewayUrl,
        handoff_id: error.handoffId,
        error: {
          status: error.status,
          message: error.message,
          body: error.body
        }
      }, null, 2));
    } else if (jsonlOutput && isHandoffWatchError(error)) {
      console.log(JSON.stringify({
        schema_version: "swarm.handoffs.watch.v1",
        type: "watch_error",
        gateway_url: error.gatewayUrl,
        handoff_id: error.handoffId,
        error: {
          status: error.status,
          message: error.message,
          body: error.body
        }
      }));
    } else {
      console.error(error instanceof Error ? error.message : String(error));
    }
    process.exitCode = 1;
  } finally {
    runtime.dispose();
  }
}
