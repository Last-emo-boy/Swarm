import type { RuntimeEvent } from "@swarm/runtime";
import { formatRuntimeEventBrief } from "@swarm/runtime";
import { redactSensitive } from "@swarm/protocol";
import { declaredToolTaskFileScope, declaredToolTaskWritePolicy } from "@swarm/tooling/tools";
import { statusBadge } from "../theme.js";
import type { TuiActionDeepLink, TuiActionFacet, TuiActionRow, TuiActionStatus } from "./types.js";

export function row(
  event: RuntimeEvent,
  index: number,
  kind: string,
  status: TuiActionStatus,
  title: string,
  summary?: string,
  details: string[] = []
): TuiActionRow {
  return enrichActionRow({
    id: `${index}:${event.type}:${formatRuntimeEventBrief(event)}`,
    kind,
    status,
    title,
    summary,
    meta: event.type,
    details
  }, event);
}

export function enrichActionRow(row: TuiActionRow, event?: RuntimeEvent): TuiActionRow {
  const details = row.details.map((detail) => redactSensitive(detail));
  const summary = row.summary === undefined ? undefined : redactSensitive(row.summary);
  const title = redactSensitive(row.title);
  const meta = row.meta === undefined ? undefined : redactSensitive(row.meta);
  const normalized: TuiActionRow = {
    ...row,
    title,
    ...(summary !== undefined ? { summary } : {}),
    ...(meta !== undefined ? { meta } : {}),
    details
  };
  const facets = uniqueFacets([
    ...(row.facets ?? []),
    ...inferActionFacets(normalized, event)
  ]);
  const deepLinks = uniqueDeepLinks([
    ...(row.deepLinks ?? []),
    ...inferActionDeepLinks(normalized, event)
  ]);
  return {
    ...normalized,
    facets,
    deepLinks,
    copySummary: actionCopySummary(normalized, facets, deepLinks)
  };
}

export function renderActionRowDetail(row: TuiActionRow | undefined): string {
  if (!row) {
    return "No action selected.";
  }
  return [
    `${statusBadge(row.status)} ${row.title}`,
    row.summary ? `summary: ${row.summary}` : undefined,
    row.meta ? `meta: ${row.meta}` : undefined,
    `kind: ${row.kind}`,
    row.facets?.length ? `facets: ${row.facets.join(",")}` : undefined,
    row.deepLinks?.length ? [
      "",
      "Links",
      ...row.deepLinks.map((link) => `link:${link.kind}=${link.target}`)
    ].join("\n") : undefined,
    row.copySummary ? [
      "",
      "Copy Summary",
      row.copySummary
    ].join("\n") : undefined,
    "",
    ...(row.details.length ? row.details : ["No additional details."])
  ].filter((line): line is string => typeof line === "string").map(redactSensitive).join("\n");
}

function inferActionFacets(row: TuiActionRow, event?: RuntimeEvent): TuiActionFacet[] {
  const text = actionSearchText(row, event).toLowerCase();
  const facets: TuiActionFacet[] = [];
  if (row.kind.startsWith("message:")) facets.push("message");
  if (row.kind.includes("tool") || /\b(action|tool|output_ref|output)=/u.test(text)) facets.push("tool");
  if (row.kind.includes("worker") || row.kind.includes("agent") || row.kind.includes("handoff") || /\b(worker|agent|agent_spec)=/u.test(text)) facets.push("worker");
  if (row.kind.includes("permission") || row.kind.includes("approval") || /\bapproval=|approve|permission/u.test(text)) facets.push("approval");
  if (row.kind.includes("review") || /\breview\b/u.test(text)) facets.push("review");
  if (row.kind === "final" || row.title.toLowerCase().startsWith("final ") || /\b(result|changed=|checks=)\b/u.test(text)) facets.push("result");
  if (row.status === "error" || /\b(error|failed|failure)\b/u.test(text)) facets.push("failure");
  if (row.kind.includes("budget") || /\b(budget|pressure=|deferred_tasks|sleeping_actors)\b/u.test(text)) facets.push("budget");
  if (row.status === "warning" || /\b(warn|warning|critical|exhausted|degraded|partial|blocked)\b/u.test(text)) facets.push("warning");
  if (/\b(recovery|retry|next action|diagnosis=\/debug latest)\b/u.test(text)) facets.push("recovery");
  if (/\b(cache|prompt_cache|cache_miss|cache_hit|cached_input_tokens|prefix_drift)\b/u.test(text)) facets.push("cache");
  if (/\b(lsp|lsp\.|lsp_|semantic-ready|fallback_reason|fallback_reasons)\b/u.test(text)) facets.push("lsp");
  if (/\b(gateway|symphony|live_control|operator action|not_supported)\b/u.test(text)) facets.push("gateway");
  if (/\b(artifact|artifacts|output|output_ref|report|trajectory|log)=/u.test(text)) facets.push("artifact");
  return facets;
}

function inferActionDeepLinks(row: TuiActionRow, event?: RuntimeEvent): TuiActionDeepLink[] {
  const lines = [
    ...(row.meta ? [`meta=${row.meta}`] : []),
    ...(row.summary ? [`summary=${row.summary}`] : []),
    ...row.details
  ];
  const links: TuiActionDeepLink[] = [];
  for (const line of lines) {
    const [key, rawValue] = keyValueLine(line);
    if (!key || !rawValue) {
      continue;
    }
    const values = splitLinkValues(rawValue);
    for (const value of values) {
      const kind = deepLinkKind(key, value);
      if (!kind) {
        continue;
      }
      links.push({
        kind,
        label: `${kind}:${shortLinkLabel(value)}`,
        target: redactSensitive(value)
      });
    }
  }
  if (row.details.some((detail) => detail.includes("diagnosis=/debug latest"))) {
    links.push({ kind: "diagnosis", label: "diagnosis:/debug latest", target: "/debug latest" });
  }
  if (event?.type === "provider_usage") {
    links.push({
      kind: "diagnosis",
      label: "diagnosis:/debug cache",
      target: "/debug cache"
    });
  }
  if (event?.type === "control") {
    links.push({
      kind: "gateway",
      label: `gateway:${shortLinkLabel(event.message_id)}`,
      target: redactSensitive(event.message_id)
    });
  }
  return links;
}

function actionCopySummary(
  row: TuiActionRow,
  facets: readonly TuiActionFacet[],
  deepLinks: readonly TuiActionDeepLink[]
): string {
  return [
    `${row.status.toUpperCase()} ${row.title}`,
    row.summary ? `summary: ${row.summary}` : undefined,
    `kind: ${row.kind}`,
    facets.length ? `facets: ${facets.join(",")}` : undefined,
    ...deepLinks.slice(0, 6).map((link) => `link:${link.kind}=${link.target}`)
  ].filter((line): line is string => Boolean(line)).map(redactSensitive).join("\n");
}

function keyValueLine(line: string): [string | undefined, string | undefined] {
  const match = line.match(/^([a-zA-Z0-9_.-]+)=(.+)$/u);
  if (!match) {
    return [undefined, undefined];
  }
  return [match[1]?.toLowerCase(), match[2]?.trim()];
}

function splitLinkValues(value: string): string[] {
  return value
    .split(/,\s*/u)
    .map((item) => item.trim())
    .filter(Boolean);
}

function deepLinkKind(key: string, value: string): TuiActionDeepLink["kind"] | undefined {
  if (key === "session" || key === "session_id" || key === "worker_session" || key === "parent" || key === "resume") return "session";
  if (key === "task" || key === "target_task") return "task";
  if (key === "output" || key === "output_ref") return "output";
  if (key === "artifact" || key === "artifacts") return artifactDeepLinkKind(value);
  if (key === "log") return "log";
  if (key === "report") return "report";
  if (key === "trajectory") return "trajectory";
  if (key === "diagnosis") return "diagnosis";
  if (key === "gateway" || key === "live_control") return "gateway";
  if (key === "lsp" || key === "capability") return /\blsp[._-]/iu.test(value) ? "lsp" : undefined;
  return undefined;
}

function artifactDeepLinkKind(value: string): TuiActionDeepLink["kind"] {
  const lower = value.toLowerCase();
  if (lower.includes("report")) return "report";
  if (lower.includes("trajectory")) return "trajectory";
  if (lower.endsWith(".log") || lower.includes("/logs/") || lower.includes("\\logs\\")) return "log";
  return "artifact";
}

export function shortLinkLabel(value: string): string {
  const normalized = value.replace(/\\/g, "/");
  const tail = normalized.split("/").filter(Boolean).at(-1) ?? normalized;
  return tail.length > 40 ? `${tail.slice(0, 37)}...` : tail;
}

function uniqueFacets(facets: readonly TuiActionFacet[]): TuiActionFacet[] {
  return [...new Set(facets)];
}

function uniqueDeepLinks(links: readonly TuiActionDeepLink[]): TuiActionDeepLink[] {
  const seen = new Set<string>();
  const result: TuiActionDeepLink[] = [];
  for (const link of links) {
    const key = `${link.kind}:${link.target}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(link);
  }
  return result;
}

function actionSearchText(row: TuiActionRow, event?: RuntimeEvent): string {
  return [
    row.kind,
    row.status,
    row.title,
    row.summary,
    row.meta,
    ...row.details,
    event?.type
  ].filter(Boolean).join("\n");
}

export function compactLines(...items: Array<string | undefined>): string[] {
  return items.flatMap((item) => {
    if (!item) {
      return [];
    }
    return item
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line.trim().length > 0);
  });
}

export function approvalDetail(
  event: RuntimeEvent | undefined,
  field: "why" | "attention" | "impact" | "rollback"
): string | undefined {
  if (event?.type !== "approval") {
    return undefined;
  }
  switch (field) {
    case "why":
      return `why=${event.request.why_now}`;
    case "attention":
      return event.request.attention_note ? `attention=${event.request.attention_note}` : undefined;
    case "impact":
      return `impact=${event.request.predicted_impact}`;
    case "rollback":
      return `rollback=${event.request.rollback_plan}`;
  }
}

export function formatPlanTask(
  task: Extract<RuntimeEvent, { type: "plan" }>["plan"]["tasks"][number],
  taskIndex: number
): string {
  const inputs = task.inputs && typeof task.inputs === "object" ? task.inputs : {};
  const action = typeof inputs.action === "string" && inputs.action.trim().length ? inputs.action.trim() : undefined;
  const writePolicy = declaredToolTaskWritePolicy(inputs);
  const fileScope = declaredToolTaskFileScope(inputs);
  return [
    `${taskIndex + 1}. ${task.title} [${task.status}]`,
    `id=${task.task_id}`,
    task.required_capabilities.length ? `caps=${task.required_capabilities.join(",")}` : undefined,
    action ? `action=${action}` : undefined,
    writePolicy ? `policy=${writePolicy}` : undefined,
    fileScope?.length ? `scope=${fileScope.join(",")}` : undefined
  ].filter(Boolean).join(" ");
}

export function statusFromText(status: string): TuiActionStatus {
  const normalized = status.toLowerCase();
  if (normalized === "failed" || normalized === "error" || normalized === "denied" || normalized === "reject" || normalized === "cancelled") {
    return "error";
  }
  if (normalized === "completed" || normalized === "success" || normalized === "approved" || normalized === "pass" || normalized === "done") {
    return "success";
  }
  if (normalized === "pending" || normalized === "queued" || normalized === "assigned" || normalized === "waiting" || normalized === "received") {
    return "pending";
  }
  if (normalized === "running" || normalized === "started" || normalized === "processing" || normalized === "applied") {
    return "running";
  }
  if (normalized === "partial" || normalized === "stopped" || normalized === "needs_revision" || normalized === "blocked") {
    return "warning";
  }
  return "info";
}

export function loopStatus(phase: Extract<RuntimeEvent, { type: "loop_activity" }>["phase"]): TuiActionStatus {
  switch (phase) {
    case "completed":
    case "turn_complete":
      return "success";
    case "failed":
      return "error";
    case "waiting_approval":
      return "pending";
    case "stopped":
      return "warning";
    default:
      return "running";
  }
}

export function shortId(value: string): string {
  return value.length > 8 ? value.slice(0, 8) : value;
}

export function agentIdentityLabel(agent: NonNullable<Extract<RuntimeEvent, { type: "loop_activity" }>["agent"]>): string {
  const name = agent.display_name?.trim() || agent.agent_id || agent.worker_id || agent.agent_spec_id || agent.capability || agent.role || "agent";
  const role = agent.role_title?.trim();
  return role ? `${name} / ${role}` : name;
}

export function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}
