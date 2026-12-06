import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { executable } from "@swarm/protocol";
import { type Harness, harnessIds, type HarnessProfile, harnessProfiles, resolveHarness } from "./profiles.js";
import { CHECK_TIMEOUT_MS, type Event, exec, HarnessSetupError, type HarnessStatus, type Prepared, STOP_GRACE_MS, TAIL_CHARS, type TurnEvents, type TurnLimits, type TurnOutcome, type TurnRequest } from "./shared.js";
import { HARNESS_KINDS } from "./kinds.js";

/** Runs a harness's sign-in status command: whether it ran, and whether it says someone is signed in. */
async function signInStatus(harness: Harness): Promise<{ failure?: string; signedIn: boolean }> {
  const { kind, command } = harness;
  const { code, stdout, failure } = await exec(command, kind.signedIn.args, { env: harness.env, timeout: CHECK_TIMEOUT_MS, maxBuffer: 1024 * 1024 })
    .then((result) => ({ code: 0, stdout: result.stdout, failure: undefined as string | undefined }), (error: { code?: unknown; stdout?: string; killed?: boolean; message?: string }) => ({
      code: typeof error.code === "number" ? error.code : -1, stdout: error.stdout ?? "",
      failure: typeof error.code === "number" ? undefined : error.killed ? `did not answer within ${CHECK_TIMEOUT_MS / 1000} s` : error.message ?? String(error)
    }));
  return failure ? { failure, signedIn: false } : { signedIn: kind.signedIn.check(code, stdout, harness.env) };
}

/** Checks that a harness runs and is signed in. @throws HarnessSetupError with what to do. */
export async function checkHarness(harness: Harness): Promise<void> {
  const { kind, command } = harness;
  const { failure, signedIn } = await signInStatus(harness);
  if (failure) throw new HarnessSetupError(`${kind.label} does not run on ${hostname()}: \`${command} ${kind.signedIn.args.join(" ")}\` ${failure}.`);
  if (!signedIn) {
    throw new HarnessSetupError(`${kind.label} is not signed in on ${hostname()}: run \`${command} ${kind.signedIn.login}\` in a terminal as this user, then retry the ticket.`);
  }
}

/**
 * Why a harness cannot run a read-only turn, or undefined: its kind has no read-only mode, or the profile's own arguments
 * set its permissions, sandbox or tools, which would override Swarm's.
 */
export function readOnlyProblem(harness: Pick<Harness, "id" | "kind" | "args">): string | undefined {
  const { id, kind, args } = harness;
  if (!kind.readOnly) return `${kind.label} has no read-only mode Swarm can start it in.`;
  const flag = args.find((arg) => kind.permissionFlags.some((name) => arg === name || arg.startsWith(`${name}=`)));
  if (flag) return `the profile "${id}" passes ${flag} in its args, which sets ${kind.label}'s permissions itself, so Swarm cannot keep it read-only.`;
  return undefined;
}

/** A profile's status here; `signIn` also runs its sign-in status command. Never reads out a key's value. */
export async function harnessStatus(id: string, configured: Readonly<Record<string, HarnessProfile>>, where: string,
  options: { signIn?: boolean; base?: NodeJS.ProcessEnv } = {}): Promise<HarnessStatus> {
  const base = options.base ?? process.env;
  const profile = harnessProfiles(configured)[id];
  if (!profile) throw new HarnessSetupError(`No harness "${id}": the profiles here are ${harnessIds(configured).join(", ")}; add one under executor.harnesses in ${where}.`);
  const kind = HARNESS_KINDS[profile.kind];
  const keys = Object.entries(profile.keys).map(([name, from]) => ({ name, from, present: !!base[from] }));
  const status: HarnessStatus = { id, kind: profile.kind, label: kind.label, command: profile.command ?? kind.program,
    ...(profile.model ? { model: profile.model } : {}), installed: false, keys };
  try {
    status.command = executable(profile.command ?? kind.program, { ...base, ...profile.env }.PATH ?? "");
    status.installed = true;
  } catch {
    status.problem = `${kind.label} is not installed: ${profile.command ? `${profile.command} is not an executable file` : `no \`${kind.program}\` on PATH`}.`;
    return status;
  }
  let harness: Harness;
  try {
    harness = resolveHarness(id, configured, where, base);
  } catch (error) {
    if (!(error instanceof HarnessSetupError)) throw error;
    status.problem = error.message;
    return status;
  }
  if (!options.signIn) return status;
  const { failure, signedIn } = await signInStatus(harness);
  status.signedIn = signedIn;
  if (failure) status.problem = `\`${harness.command} ${kind.signedIn.args.join(" ")}\` ${failure}.`;
  else if (!signedIn) status.problem = `not signed in: run \`${harness.command} ${kind.signedIn.login}\` in a terminal as this user.`;
  return status;
}

/** The ability a node lists for a harness profile it can run, which work on that harness needs of its machine. */
export const harnessAbility = (id: string): string => `harness:${id}`;

/**
 * Every profile's check on this machine: an ability for each one installed and signed in here with its keys set, and for
 * each other one why not, which peers show so a person learns what to fix where. Problems never carry a key's value.
 */
export async function harnessChecks(configured: Readonly<Record<string, HarnessProfile>>, where: string,
  base: NodeJS.ProcessEnv = process.env): Promise<{ abilities: string[]; problems: Record<string, string> }> {
  const statuses = await Promise.all(harnessIds(configured).map((id) =>
    harnessStatus(id, configured, where, { signIn: true, base }).catch((error: unknown) => ({ id, problem: String(error) }))));
  return {
    abilities: statuses.flatMap((status) => status.problem ? [] : [harnessAbility(status.id)]),
    problems: Object.fromEntries(statuses.flatMap((status) => status.problem ? [[status.id, status.problem]] : []))
  };
}

/**
 * The harness abilities of this machine: one per profile that is installed and signed in here, with its keys set. A
 * profile whose check fails is not listed.
 */
export async function harnessAbilities(configured: Readonly<Record<string, HarnessProfile>>, where: string,
  base: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  return (await harnessChecks(configured, where, base)).abilities;
}

/**
 * A turn's usage as rows of Swarm's usage records, as its provider calls write theirs: one count row and its token rows,
 * with the harness, its model and what else `context` says, such as the session, ticket and purpose.
 */
export function harnessUsageRows(harness: Pick<Harness, "id" | "kind" | "model">, outcome: TurnOutcome, context: Record<string, unknown>):
  { kind: "llm_call"; amount: number; unit: "count" | "tokens"; metadata: Record<string, unknown> }[] {
  const usage = outcome.usage;
  if (!usage) return [];
  const total = harness.kind.cachedInInput ? usage.inputTokens : usage.inputTokens + usage.cachedInputTokens + usage.cacheCreationInputTokens;
  const metadata = {
    providerId: `harness:${harness.id}`, protocol: outcome.protocol ?? harness.kind.protocol, model: outcome.model ?? harness.model ?? "unknown",
    ...context, harness: harness.id, harnessKind: harness.kind.program,
    ...(outcome.session ? { harnessSession: outcome.session } : {}), status: outcome.status, durationMs: outcome.durationMs,
    inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cachedInputTokens: usage.cachedInputTokens,
    cacheCreationInputTokens: usage.cacheCreationInputTokens, totalInputWithCacheTokens: total,
    uncachedInputTokens: Math.max(0, total - usage.cachedInputTokens),
    ...(usage.reasoningOutputTokens ? { reasoningOutputTokens: usage.reasoningOutputTokens } : {}),
    ...(usage.costUsd !== undefined ? { reportedCostUsd: usage.costUsd } : {}),
    ...(usage.partial ? { usagePartial: true } : {})
  };
  return [
    { kind: "llm_call", amount: 1, unit: "count", metadata: { ...metadata, event: "harness_turn" } },
    ...([["input", usage.inputTokens], ["output", usage.outputTokens], ["cached_input", usage.cachedInputTokens],
      ["cache_creation_input", usage.cacheCreationInputTokens]] as const)
      .filter(([, amount]) => amount > 0).map(([name, amount]) => ({ kind: "llm_call" as const, amount, unit: "tokens" as const, metadata: { ...metadata, token_type: name } }))
  ];
}

/**
 * Runs one turn of a harness: the prompt on standard input or in its arguments, the events read as they come. A kind that
 * writes files for the turn gets a private scratch directory, removed with what it wrote once the turn ends. A turn that
 * goes past its limits, or whose signal aborts, is stopped: SIGTERM, then SIGKILL after a grace period.
 */
export async function runTurn(harness: Harness, request: Omit<TurnRequest, "model" | "extra" | "prompt" | "scratch" | "own">, prompt: string,
  limits: TurnLimits, signal?: AbortSignal): Promise<TurnOutcome> {
  const started = Date.now();
  const turn: TurnEvents = { text: "", done: false, steps: 0, toolCalls: 0 };
  const { kind } = harness;
  const scratch = kind.prepare ? mkdtempSync(join(tmpdir(), "swarm-harness-")) : undefined;
  const full: TurnRequest = { ...request, ...(harness.model ? { model: harness.model } : {}), extra: harness.args, own: harness.own, prompt,
    ...(scratch ? { scratch } : {}) };
  let prepared: Prepared = {};
  try {
    try {
      prepared = kind.prepare?.(full, harness.env) ?? {};
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ...turn, error: message, status: "failed", lost: false, durationMs: Date.now() - started, stderr: "" };
    }
    return await runPrepared(harness, full, { ...harness.env, ...prepared.env }, limits, turn, started, signal);
  } finally {
    try { prepared.undo?.(); } finally { if (scratch) rmSync(scratch, { recursive: true, force: true }); }
  }
}

async function runPrepared(harness: Harness, request: TurnRequest, env: NodeJS.ProcessEnv, limits: TurnLimits, turn: TurnEvents, started: number,
  signal?: AbortSignal): Promise<TurnOutcome> {
  const { kind } = harness;
  const child = spawn(harness.command, kind.args(request), { cwd: request.directory, env, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  let over: string | undefined;
  let stopped = false;
  let killer: NodeJS.Timeout | undefined;
  const stop = () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    killer ??= setTimeout(() => child.kill("SIGKILL"), STOP_GRACE_MS);
  };
  const abort = () => { stopped = true; stop(); };
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  const exited = new Promise<{ code: number | null; error?: string }>((resolve) => {
    child.on("error", (error) => resolve({ code: null, error: error.message }));
    child.on("close", (code) => resolve({ code }));
  });
  child.stdin.on("error", () => { /* A harness that exited before reading its prompt says why on stderr. */ });
  child.stdin.end(kind.promptArgument ? undefined : request.prompt);
  child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString("utf8")).slice(-TAIL_CHARS); });
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    let event: unknown;
    try { event = JSON.parse(line); } catch { return; }
    if (!event || typeof event !== "object") return;
    kind.read(event as Event, turn);
    if (!over && (turn.steps > limits.steps || turn.toolCalls > limits.toolCalls)) {
      over = `The turn ran out of budget after ${turn.steps} model messages and ${turn.toolCalls} tool calls (at most ${limits.steps} and ${limits.toolCalls}).`;
      stop();
    }
  });
  const { code, error } = await exited;
  if (killer) clearTimeout(killer);
  signal?.removeEventListener("abort", abort);
  await kind.settle?.(turn, { command: harness.command, env, directory: request.directory, started });
  const completed = turn.done && !over && !stopped && code === 0;
  const tail = stderr.trim().split("\n").slice(-5).join("\n");
  const why = over ?? (stopped ? "The turn was stopped." : undefined) ?? (completed ? undefined
    : kind.detail?.(stderr) ?? turn.error ?? error ?? (tail || (code === null ? "The harness was killed." : `The harness exited with code ${code} before it finished the turn.`)));
  return {
    ...turn, ...(why ? { error: why } : {}), status: completed ? "completed" : "failed",
    lost: !!request.session && !completed && kind.lost(`${turn.error ?? ""}\n${stderr}`),
    durationMs: Date.now() - started, stderr
  };
}
