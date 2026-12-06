import { collectPositionalsWithValueFlags, normalizeOptionalValue, parseBooleanOption, parseOptions, parsePositiveIntegerOption } from "./args.js";
import { runHeadless } from "./run-command.js";

export async function runLiveControlCommand(commandName: "reply" | "interrupt", values: string[]): Promise<void> {
  const options = parseOptions(values);
  const jsonOutput = parseBooleanOption(options.json);
  if (options.help === "true") {
    console.log(commandName === "reply"
      ? "Usage: swarm reply <message> [--gateway-url <url>] [--request-id <id>] [--json]"
      : "Usage: swarm interrupt [message] [--gateway-url <url>] [--request-id <id>] [--json]");
    return;
  }

  const positionals = collectPositionalsWithValueFlags(values, new Set(["gateway-url", "request-id"]));
  const message = positionals.join(" ").trim();
  if (commandName === "reply" && !message) {
    console.error("Usage: swarm reply <message> [--gateway-url <url>] [--request-id <id>] [--json]");
    process.exitCode = 1;
    return;
  }

  const {
    sendActiveInterruptViaGateway,
    sendActiveReplyViaGateway,
    isSessionGatewayControlError
  } = await import("@swarm/gateway/sessions");
  try {
    const report = commandName === "reply"
      ? await sendActiveReplyViaGateway({
          gatewayUrl: normalizeOptionalValue(options["gateway-url"]),
          requestId: normalizeOptionalValue(options["request-id"]),
          message
        })
      : await sendActiveInterruptViaGateway({
          gatewayUrl: normalizeOptionalValue(options["gateway-url"]),
          requestId: normalizeOptionalValue(options["request-id"]),
          message: message || undefined
        });
    console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
  } catch (error) {
    if (jsonOutput && isSessionGatewayControlError(error)) {
      console.log(JSON.stringify({
        action: commandName,
        gateway_url: error.gatewayUrl,
        session_id: error.sessionId,
        error: {
          status: error.status,
          message: error.message,
          body: error.body
        }
      }, null, 2));
    } else {
      console.error(error instanceof Error ? error.message : String(error));
    }
    process.exitCode = 1;
  }
}

export async function runLiveStatusCommand(values: string[]): Promise<void> {
  const options = parseOptions(values);
  const jsonOutput = parseBooleanOption(options.json);
  if (options.help === "true") {
    console.log("Usage: swarm live [--gateway-url <url>] [--json]");
    return;
  }

  const positionals = collectPositionalsWithValueFlags(values, new Set(["gateway-url"]));
  if (positionals.length > 0) {
    console.error("Usage: swarm live [--gateway-url <url>] [--json]");
    process.exitCode = 1;
    return;
  }

  const {
    readActiveLiveStatusViaGateway,
    isSessionGatewayControlError
  } = await import("@swarm/gateway/sessions");
  try {
    const report = await readActiveLiveStatusViaGateway({
      gatewayUrl: normalizeOptionalValue(options["gateway-url"])
    });
    console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
  } catch (error) {
    if (jsonOutput && isSessionGatewayControlError(error)) {
      console.log(JSON.stringify({
        action: "live",
        gateway_url: error.gatewayUrl,
        session_id: error.sessionId,
        error: {
          status: error.status,
          message: error.message,
          body: error.body
        }
      }, null, 2));
    } else {
      console.error(error instanceof Error ? error.message : String(error));
    }
    process.exitCode = 1;
  }
}

export async function runSessionsCommand(values: string[]): Promise<void> {
  const options = parseOptions(values);
  const jsonOutput = parseBooleanOption(options.json);
  const jsonlOutput = parseBooleanOption(options.jsonl);
  if (options.help === "true") {
    console.log("Usage: swarm sessions [list] [--limit N] [--workspace <path>] [--json]");
    console.log("       swarm sessions show [session_id|latest] [--workspace <path>] [--json]");
    console.log("       swarm sessions watch|attach <session_id|latest> [--gateway-url <url>] [--protocol runtime|work] [--workspace <path>] [--jsonl]");
    console.log("       swarm sessions resume <session_id|latest> [message] [--workspace <path>] [resume flags]");
    console.log("       swarm sessions continue [message] [--workspace <path>] [resume flags]");
    console.log("       swarm sessions execute <session_id|latest> [--gateway-url <url>] [--workspace <path>] [--json]");
    console.log("       swarm sessions fork <session_id|latest> [message] [--gateway-url <url>] [--workspace <path>] [--json]");
    console.log("       swarm sessions reply <session_id|latest> <message> [--gateway-url <url>] [--request-id <id>] [--workspace <path>] [--json]");
    console.log("       swarm sessions interrupt|stop|kill <session_id|latest> [message] [--gateway-url <url>] [--request-id <id>] [--workspace <path>] [--json]");
    console.log("       swarm ps [--limit N] [--workspace <path>] [--json]");
    return;
  }

  const positionals = collectPositionalsWithValueFlags(values, new Set([
    "workspace",
    "gateway-url",
    "request-id",
    "limit",
    "protocol"
  ]));
  let subcommand = positionals[0] ?? "list";
  if (subcommand === "attach") {
    subcommand = "watch";
  } else if (subcommand === "stop" || subcommand === "kill") {
    subcommand = "interrupt";
  }
  const implicitSelector = subcommand !== "list"
    && subcommand !== "show"
    && subcommand !== "watch"
    && subcommand !== "resume"
    && subcommand !== "continue"
    && subcommand !== "execute"
    && subcommand !== "fork"
    && subcommand !== "reply"
    && subcommand !== "interrupt";
  if (implicitSelector) {
    subcommand = "show";
  }

  if (subcommand === "resume") {
    const selector = positionals[1];
    if (!selector) {
      console.error("Usage: swarm sessions resume <session_id|latest> [message] [--workspace <path>] [resume flags]");
      process.exitCode = 1;
      return;
    }
    const { SwarmRuntime } = await import("@swarm/runtime");
    const { resolveSessionSelector } = await import("@swarm/gateway/sessions");
    const runtime = new SwarmRuntime({ workspace: options.workspace });
    let sessionId: string | undefined;
    try {
      const resolved = resolveSessionSelector(runtime, selector);
      if (!resolved.sessionId) {
        console.error(resolved.error ?? `Unknown session: ${selector}`);
        process.exitCode = 1;
        return;
      }
      sessionId = resolved.sessionId;
    } finally {
      runtime.dispose();
    }
    await runHeadless(["--resume", sessionId!, ...values.slice(2)]);
    return;
  }

  if (subcommand === "continue") {
    await runHeadless(["--continue", ...values.slice(1)]);
    return;
  }

  if (subcommand === "watch") {
    const selector = positionals[1];
    if (!selector) {
      console.error("Usage: swarm sessions watch|attach <session_id|latest> [--gateway-url <url>] [--protocol runtime|work] [--workspace <path>] [--jsonl]");
      process.exitCode = 1;
      return;
    }
    if (jsonOutput) {
      console.error("Use --jsonl with `swarm sessions watch`; --json is only supported by list/show and control commands.");
      process.exitCode = 1;
      return;
    }
    const { SwarmRuntime } = await import("@swarm/runtime");
    const { resolveSessionSelector } = await import("@swarm/gateway/sessions");
    const { isSessionWatchError, watchSessionViaGateway } = await import("@swarm/gateway/sessions");
    const runtime = new SwarmRuntime({ workspace: options.workspace });
    try {
      const resolved = resolveSessionSelector(runtime, selector);
      if (!resolved.sessionId) {
        console.error(resolved.error ?? `Unknown session: ${selector}`);
        process.exitCode = 1;
        return;
      }
      await watchSessionViaGateway({
        gatewayUrl: normalizeOptionalValue(options["gateway-url"]),
        sessionId: resolved.sessionId,
        protocol: normalizeOptionalValue(options.protocol),
        jsonl: jsonlOutput,
        writeLine: (line) => process.stdout.write(`${line}\n`)
      });
      return;
    } catch (error) {
      if (jsonlOutput && isSessionWatchError(error)) {
        console.log(JSON.stringify({
          schema_version: "swarm.sessions.watch.v1",
          type: "watch_error",
          gateway_url: error.gatewayUrl,
          session_id: error.sessionId,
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
      return;
    } finally {
      runtime.dispose();
    }
  }

  if (subcommand === "execute" || subcommand === "fork" || subcommand === "reply" || subcommand === "interrupt") {
    const selector = positionals[1];
    const message = positionals.slice(2).join(" ").trim();
    if (!selector) {
      const messageUsage = subcommand === "reply"
        ? " <message>"
        : subcommand === "fork" || subcommand === "interrupt"
          ? " [message]"
          : "";
      const commandUsage = subcommand === "interrupt" ? "interrupt|stop|kill" : subcommand;
      console.error(`Usage: swarm sessions ${commandUsage} <session_id|latest>${messageUsage} [--gateway-url <url>] [--request-id <id>] [--workspace <path>] [--json]`);
      process.exitCode = 1;
      return;
    }
    if (subcommand === "reply" && !message) {
      console.error("Usage: swarm sessions reply <session_id|latest> <message> [--gateway-url <url>] [--request-id <id>] [--workspace <path>] [--json]");
      process.exitCode = 1;
      return;
    }
    const { SwarmRuntime } = await import("@swarm/runtime");
    const { resolveSessionSelector } = await import("@swarm/gateway/sessions");
    const {
      sendSessionExecuteViaGateway,
      sendSessionForkViaGateway,
      isSessionGatewayControlError,
      sendSessionInterruptViaGateway,
      sendSessionReplyViaGateway
    } = await import("@swarm/gateway/sessions");
    const runtime = new SwarmRuntime({ workspace: options.workspace });
    try {
      const resolved = resolveSessionSelector(runtime, selector);
      if (!resolved.sessionId) {
        console.error(resolved.error ?? `Unknown session: ${selector}`);
        process.exitCode = 1;
        return;
      }
      const report = subcommand === "reply"
          ? await sendSessionReplyViaGateway({
            gatewayUrl: normalizeOptionalValue(options["gateway-url"]),
            requestId: normalizeOptionalValue(options["request-id"]),
            sessionId: resolved.sessionId,
            message
          })
        : subcommand === "interrupt"
          ? await sendSessionInterruptViaGateway({
              gatewayUrl: normalizeOptionalValue(options["gateway-url"]),
              requestId: normalizeOptionalValue(options["request-id"]),
              sessionId: resolved.sessionId,
              message: message || undefined
            })
          : subcommand === "execute"
            ? await sendSessionExecuteViaGateway({
                gatewayUrl: normalizeOptionalValue(options["gateway-url"]),
                sessionId: resolved.sessionId
              })
            : await sendSessionForkViaGateway({
                gatewayUrl: normalizeOptionalValue(options["gateway-url"]),
                sessionId: resolved.sessionId,
                message: message || undefined
              });
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    } catch (error) {
      if (jsonOutput && isSessionGatewayControlError(error)) {
        console.log(JSON.stringify({
          action: subcommand,
          gateway_url: error.gatewayUrl,
          session_id: error.sessionId,
          error: {
            status: error.status,
            message: error.message,
            body: error.body
          }
        }, null, 2));
      } else {
        console.error(error instanceof Error ? error.message : String(error));
      }
      process.exitCode = 1;
      return;
    } finally {
      runtime.dispose();
    }
  }

  const { SwarmRuntime } = await import("@swarm/runtime");
  const { buildSessionDetailReport, buildSessionListReport } = await import("@swarm/gateway/sessions");
  const runtime = new SwarmRuntime({ workspace: options.workspace });
  try {
    if (subcommand === "list") {
      const report = buildSessionListReport(runtime, {
        limit: parsePositiveIntegerOption(options, "limit")
      });
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    const selector = implicitSelector ? positionals[0] : positionals[1];
    const report = buildSessionDetailReport(runtime, selector);
    console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    runtime.dispose();
  }
}

export async function runRunsCommand(values: string[]): Promise<void> {
  const options = parseOptions(values);
  if (options.help === "true") {
    console.log("Usage: swarm runs [list] [--gateway-url <url>] [--json]");
    console.log("       swarm runs show <run_id|latest> [--gateway-url <url>] [--json]");
    console.log("       swarm runs watch [run_id|latest] [--gateway-url <url>] [--protocol runtime|work] [--jsonl]");
    return;
  }

  const positionals = collectPositionalsWithValueFlags(values, new Set([
    "gateway-url",
    "protocol"
  ]));
  let subcommand = positionals[0] ?? "list";
  const implicitSelector = subcommand !== "list" && subcommand !== "show" && subcommand !== "watch";
  if (implicitSelector) {
    subcommand = "show";
  }

  const jsonOutput = parseBooleanOption(options.json);
  const jsonlOutput = parseBooleanOption(options.jsonl);
  const {
    isRunGatewayError,
    listRunsViaGateway,
    showRunViaGateway
  } = await import("@swarm/gateway/runs");
  const {
    isRunWatchError,
    watchRunViaGateway
  } = await import("@swarm/gateway/runs");
  try {
    if (subcommand === "list") {
      const report = await listRunsViaGateway({
        gatewayUrl: normalizeOptionalValue(options["gateway-url"])
      });
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    if (subcommand === "watch") {
      if (jsonOutput) {
        console.error("Use --jsonl with `swarm runs watch`; --json is only supported by list/show.");
        process.exitCode = 1;
        return;
      }
      await watchRunViaGateway({
        gatewayUrl: normalizeOptionalValue(options["gateway-url"]),
        selector: positionals[1] ?? "latest",
        protocol: normalizeOptionalValue(options.protocol),
        jsonl: jsonlOutput,
        writeLine: (line) => process.stdout.write(`${line}\n`)
      });
      return;
    }

    const selector = implicitSelector ? positionals[0] : positionals[1];
    if (!selector) {
      console.error("Usage: swarm runs show <run_id|latest> [--gateway-url <url>] [--json]");
      process.exitCode = 1;
      return;
    }
    const report = await showRunViaGateway({
      gatewayUrl: normalizeOptionalValue(options["gateway-url"]),
      selector
    });
    console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
  } catch (error) {
    if (jsonOutput && isRunGatewayError(error)) {
      console.log(JSON.stringify({
        gateway_url: error.gatewayUrl,
        run_id: error.runId,
        error: {
          status: error.status,
          message: error.message,
          body: error.body
        }
      }, null, 2));
    } else if (jsonlOutput && isRunWatchError(error)) {
      console.log(JSON.stringify({
        schema_version: "swarm.runs.watch.v1",
        type: "watch_error",
        gateway_url: error.gatewayUrl,
        run_id: error.runId,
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
  }
}

export async function runWatchCommand(values: string[]): Promise<void> {
  const options = parseOptions(values);
  if (options.help === "true") {
    console.log("Usage: swarm watch [--gateway-url <url>] [--protocol runtime|work] [--jsonl]");
    return;
  }

  const positionals = collectPositionalsWithValueFlags(values, new Set([
    "gateway-url",
    "protocol"
  ]));
  if (positionals.length > 0) {
    console.error("Usage: swarm watch [--gateway-url <url>] [--protocol runtime|work] [--jsonl]");
    process.exitCode = 1;
    return;
  }

  const jsonOutput = parseBooleanOption(options.json);
  const jsonlOutput = parseBooleanOption(options.jsonl);
  const {
    isWorkspaceWatchError,
    watchWorkspaceViaGateway
  } = await import("@swarm/gateway/watch");
  try {
    if (jsonOutput) {
      console.error("Use --jsonl with `swarm watch`; --json is not supported for live event streams.");
      process.exitCode = 1;
      return;
    }
    await watchWorkspaceViaGateway({
      gatewayUrl: normalizeOptionalValue(options["gateway-url"]),
      protocol: normalizeOptionalValue(options.protocol),
      jsonl: jsonlOutput,
      writeLine: (line) => process.stdout.write(`${line}\n`)
    });
  } catch (error) {
    if (jsonlOutput && isWorkspaceWatchError(error)) {
      console.log(JSON.stringify({
        schema_version: "swarm.watch.v1",
        type: "watch_error",
        gateway_url: error.gatewayUrl,
        scope: "workspace",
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
  }
}
