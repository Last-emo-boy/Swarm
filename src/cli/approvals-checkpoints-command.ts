import { collectPositionalsWithValueFlags, normalizeOptionalValue, parseBooleanOption, parseOptions, parsePositiveIntegerOption } from "./args.js";

export async function runApprovalsCommand(values: string[]): Promise<void> {
  const options = parseOptions(values);
  if (options.help === "true") {
    console.log("Usage: swarm approvals [list] [--session <session_id|latest>] [--status pending|approved|denied] [--limit N] [--gateway-url <url>] [--workspace <path>] [--json]");
    console.log("       swarm approvals show <approval_id|latest> [--session <session_id|latest>] [--gateway-url <url>] [--workspace <path>] [--json]");
    console.log("       swarm approvals pending [--session <session_id|latest>] [--limit N] [--gateway-url <url>] [--workspace <path>] [--json]");
    console.log("       swarm approvals approve <approval_id|latest> [--session <session_id|latest>] [--gateway-url <url>] [--workspace <path>] [--json]");
    console.log("       swarm approvals deny <approval_id|latest> [--session <session_id|latest>] [--gateway-url <url>] [--workspace <path>] [--json]");
    return;
  }

  const positionals = collectPositionalsWithValueFlags(values, new Set([
    "workspace",
    "session",
    "status",
    "limit",
    "gateway-url"
  ]));
  let subcommand = positionals[0] ?? "list";
  const implicitSelector = subcommand !== "list"
    && subcommand !== "show"
    && subcommand !== "pending"
    && subcommand !== "approve"
    && subcommand !== "deny";
  if (implicitSelector) {
    subcommand = "show";
  }

  const jsonOutput = parseBooleanOption(options.json);
  const { SwarmRuntime } = await import("@swarm/runtime");
  const {
    buildApprovalDetailReport,
    buildApprovalListReport,
    decideApprovalLocally,
    parseApprovalStatus,
    resolveApprovalSelector
  } = await import("@swarm/gateway/approvals");
  const { resolveSessionSelector } = await import("@swarm/gateway/sessions");
  const {
    decideApprovalViaGateway,
    isApprovalGatewayError,
    listApprovalsViaGateway,
    showApprovalViaGateway
  } = await import("@swarm/gateway/approvals");
  const runtime = new SwarmRuntime({ workspace: options.workspace });
  const resolveApprovalId = (selector: string, sessionSelector?: string, pendingOnly = false): string => {
    const resolution = resolveApprovalSelector(runtime, selector, { sessionSelector, pendingOnly });
    if (!resolution.approvalId) {
      throw new Error(resolution.error ?? `Unknown approval: ${selector}`);
    }
    return resolution.approvalId;
  };
  const resolveScopedSessionId = (selector?: string): string | undefined => {
    const normalized = normalizeOptionalValue(selector);
    if (!normalized) {
      return undefined;
    }
    const resolution = resolveSessionSelector(runtime, normalized);
    if (!resolution.sessionId) {
      throw new Error(resolution.error ?? `Unknown session: ${normalized}`);
    }
    return resolution.sessionId;
  };
  try {
    if (subcommand === "list") {
      const sessionSelector = normalizeOptionalValue(options.session);
      const report = normalizeOptionalValue(options["gateway-url"]) || process.env.SWARM_GATEWAY_URL?.trim()
        ? await listApprovalsViaGateway({
            gatewayUrl: normalizeOptionalValue(options["gateway-url"]),
            sessionId: resolveScopedSessionId(sessionSelector),
            limit: parsePositiveIntegerOption(options, "limit"),
            status: parseApprovalStatus(options.status)
          })
        : buildApprovalListReport(runtime, {
            limit: parsePositiveIntegerOption(options, "limit"),
            sessionSelector,
            status: parseApprovalStatus(options.status)
          });
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    if (subcommand === "pending") {
      const sessionSelector = normalizeOptionalValue(options.session);
      const report = normalizeOptionalValue(options["gateway-url"]) || process.env.SWARM_GATEWAY_URL?.trim()
        ? await listApprovalsViaGateway({
            gatewayUrl: normalizeOptionalValue(options["gateway-url"]),
            sessionId: resolveScopedSessionId(sessionSelector),
            limit: parsePositiveIntegerOption(options, "limit"),
            status: "pending"
          })
        : buildApprovalListReport(runtime, {
            limit: parsePositiveIntegerOption(options, "limit"),
            sessionSelector,
            status: "pending"
          });
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    const selector = implicitSelector ? positionals[0] : positionals[1];
    if (!selector) {
      console.error(`Usage: swarm approvals ${subcommand} <approval_id|latest> [--session <session_id|latest>] [--workspace <path>] [--json]`);
      process.exitCode = 1;
      return;
    }

    if (subcommand === "show") {
      const sessionSelector = normalizeOptionalValue(options.session);
      const report = normalizeOptionalValue(options["gateway-url"]) || process.env.SWARM_GATEWAY_URL?.trim()
        ? await showApprovalViaGateway({
            gatewayUrl: normalizeOptionalValue(options["gateway-url"]),
            approvalId: resolveApprovalId(selector, sessionSelector)
          })
        : buildApprovalDetailReport(runtime, selector, {
            sessionSelector
          });
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    if (subcommand === "approve" || subcommand === "deny") {
      const approvalId = resolveApprovalId(selector, normalizeOptionalValue(options.session), true);
      const approved = subcommand === "approve";
      const gatewayUrl = normalizeOptionalValue(options["gateway-url"]) || process.env.SWARM_GATEWAY_URL?.trim();
      const report = gatewayUrl
        ? await decideApprovalViaGateway({
            gatewayUrl,
            approvalId,
            approved
          })
        : decideApprovalLocally(runtime, approvalId, {
            approved,
            sessionSelector: normalizeOptionalValue(options.session)
          });
      console.log(jsonOutput ? JSON.stringify(report.data, null, 2) : report.detail);
      return;
    }

    console.error(`Unknown approvals command: ${subcommand}`);
    process.exitCode = 1;
  } catch (error) {
    if (jsonOutput && isApprovalGatewayError(error)) {
      console.log(JSON.stringify({
        gateway_url: error.gatewayUrl,
        approval_id: error.approvalId,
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
  } finally {
    runtime.dispose();
  }
}

export async function runCheckpointsCommand(values: string[]): Promise<void> {
  const options = parseOptions(values);
  if (options.help === "true") {
    console.log("Usage: swarm checkpoints [list] [--workspace <path>] [--json]");
    console.log("       swarm checkpoints create <name> [--reason <text>] [--workspace <path>] [--json]");
    console.log("       swarm checkpoints revert [checkpoint_id|last] [--workspace <path>] [--json]");
    return;
  }

  const positionals = collectPositionalsWithValueFlags(values, new Set(["workspace", "reason"]));
  const subcommand = positionals[0] ?? "list";
  const jsonOutput = parseBooleanOption(options.json);
  const workspace = options.workspace ?? process.cwd();
  const { SwarmRuntime } = await import("@swarm/runtime");
  const runtime = new SwarmRuntime({ workspace });
  try {
    if (subcommand === "list") {
      const checkpoints = await runtime.listCheckpoints(parsePositiveIntegerOption(options, "limit") ?? 20);
      const data = { workspace, checkpoints };
      if (jsonOutput) {
        console.log(JSON.stringify(data, null, 2));
      } else {
        console.log(formatCheckpointList(workspace, checkpoints));
      }
      return;
    }

    if (subcommand === "create") {
      const name = positionals.slice(1).join(" ").trim();
      if (!name) {
        console.error("Usage: swarm checkpoints create <name> [--reason <text>] [--workspace <path>] [--json]");
        process.exitCode = 1;
        return;
      }
      const checkpoint = await runtime.createCheckpoint(name, normalizeOptionalValue(options.reason));
      const data = { workspace, checkpoint };
      if (jsonOutput) {
        console.log(JSON.stringify(data, null, 2));
      } else {
        console.log(`Checkpoint created: ${checkpoint.name} (${checkpoint.id})`);
      }
      return;
    }

    if (subcommand === "revert") {
      const selector = positionals[1];
      const checkpoint = await runtime.revertCheckpoint(!selector || selector === "last" ? undefined : selector);
      if (!checkpoint) {
        console.error("No checkpoint found to revert.");
        process.exitCode = 1;
        return;
      }
      const data = { workspace, checkpoint };
      if (jsonOutput) {
        console.log(JSON.stringify(data, null, 2));
      } else if (checkpoint.status === "missing") {
        console.log(`Checkpoint missing: ${checkpoint.name} (${checkpoint.id})`);
      } else {
        console.log(`Reverted checkpoint: ${checkpoint.name} (${checkpoint.id})`);
      }
      return;
    }

    console.error(`Unknown checkpoints command: ${subcommand}`);
    process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    runtime.dispose();
  }
}

function formatCheckpointList(workspace: string, checkpoints: Array<{
  id: string;
  name: string;
  mode: string;
  status: string;
  revertAvailable: boolean;
}>): string {
  return [
    "Swarm Checkpoints",
    `workspace=${workspace}`,
    `summary total=${checkpoints.length}`,
    "",
    ...(checkpoints.length === 0
      ? ["No checkpoints recorded."]
      : checkpoints.map((checkpoint) =>
          `${checkpoint.id} [${checkpoint.status}/${checkpoint.mode}] ${checkpoint.name} revert=${checkpoint.revertAvailable ? "yes" : "no"}`
        ))
  ].join("\n");
}
