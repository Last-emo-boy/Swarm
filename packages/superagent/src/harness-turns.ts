/**
 * A ticket's worker turns on an agent harness (harness.ts) instead of Swarm's coding loop. Each turn is one headless run of
 * the harness in the ticket's directory, with Swarm's ticket tools as its MCP server and Swarm's worker instructions; later
 * turns resume its session, whose id is kept under Swarm's state on the machine that runs the worker. Supports ordered
 * multi-harness failover when a harness hits quota, auth expiration, budget limits, outages, or safety refusals.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getSwarmPaths, loadSwarmSettings } from "@swarm/config";
import { SwarmDatabase, UsageStore } from "@swarm/storage";
import { assertBudget, BudgetReached } from "@swarm/usage";
import {
  buildHandoffPrompt,
  checkHarness,
  classifyFailover,
  HarnessFailoverManager,
  HarnessSetupError,
  harnessUsageRows,
  readOnlyProblem,
  resolveHarness,
  runTurn,
  SessionLost,
  type Harness,
  type HarnessKind,
  type TurnLimits,
  type TurnOutcome
} from "@swarm/tooling/harness";
import { transient, workerSessionId } from "./messages.js";
import { readSettings, settingsPath } from "./settings.js";
import type { WorkLink, WorkStart } from "./work-link.js";
import type { WorkerTurns } from "./worker.js";

/** The reminder for a turn that ended without a report, naming the report tool as the harness names it. */
const unreported = (report: string): string => `Your turn ended without calling the ${report} tool, so nobody knows what happened: your final message is not a report. Call ${report} now: state ready with message_for_person if the work is done and verified, progress if you wait for something such as CI or a review (say what), blocked or failed with what stops you, or dropped if there is nothing to do.`;

/** What a harness reads after Swarm's worker instructions, which were written for Swarm's own coding loop. */
const harnessSection = ({ label, tool }: HarnessKind): string => [
  `## Working in ${label}`,
  "",
  `You run in ${label} as this ticket's worker. Swarm's ticket host starts you for one turn at a time and resumes this session when the ticket has news.`,
  `Swarm's ticket tools are the MCP server \`ticket\`: ${["read", "attachment", "people", "devices", "directory", "mesh", "message", "remember", "recall", "ack", "report", "handback", "thread_follow", "lark_workspace", "request_approval", "knowledge_search", "knowledge_read", "knowledge_write"].map(tool).join(", ")} and ${tool("thread_unrelated")}.`,
  `Where the sections above mention tool_calls or a final JSON, call the tools as ${label} calls tools. Your final message is not a report and reaches nobody: end every turn with ${tool("report")}.`,
  "Nobody can answer a permission prompt: an action that is denied stays denied, so choose another way, or report blocked with human_action naming what it needs.",
  "Commit only what you changed for this ticket: stage those files by path, never with `git add -A` or `git add .`, and leave files you did not make, such as a tool's untracked state directory, out of every commit and where they are.",
  "Commits and pull requests carry no attribution to an agent, model or harness: no Co-Authored-By trailer and no \"Generated with\" line."
].join("\n");

interface Saved { harness: string; session: string; directory: string; at: string }
const savedPath = (ticketId: string): string => join(getSwarmPaths().stateDir, "harness-sessions", `${ticketId.replace(/[^A-Za-z0-9_-]/g, "_")}.json`);

/** The harness session this ticket's worker resumes here, when the same harness ran it in the same directory. */
function readSaved(ticketId: string, harness: string, directory: string): string | undefined {
  try {
    const saved = JSON.parse(readFileSync(savedPath(ticketId), "utf8")) as Partial<Saved>;
    return saved.harness === harness && saved.directory === directory && typeof saved.session === "string" ? saved.session : undefined;
  } catch { return undefined; }
}
function writeSaved(ticketId: string, saved: Saved): void {
  const path = savedPath(ticketId);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(saved)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}

function worktreeSummary(directory: string): string | undefined {
  try {
    return execFileSync("git", ["status", "--short"], { cwd: directory, encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Writes a turn's usage as Swarm's provider calls write theirs: one count row and its token rows, with the harness and model. */
function recordUsage(directory: string, sessionId: string, ticketId: string, harness: Harness, outcome: TurnOutcome): void {
  const rows = harnessUsageRows(harness, outcome, { purpose: "superagent_worker", sessionId, ticketId });
  if (!rows.length) return;
  const database = new SwarmDatabase(loadSwarmSettings(directory).runtime.databasePath);
  try {
    const store = new UsageStore(database);
    for (const row of rows) store.append({ session_id: sessionId, ...row });
  } finally {
    database.close();
  }
}

export interface HarnessTurnsRunner {
  resolve: (id: string) => Harness;
  check: (harness: Harness) => Promise<void>;
  run: typeof runTurn;
  checkBudget?: (harnessId: string, directory: string) => void;
}

export interface HarnessTurnsInput {
  ticketId: string;
  link: WorkLink;
  start: WorkStart;
  /** How to start the ticket tools' MCP server: the Node binary and the Swarm entry point. */
  entry: readonly string[];
  /** The primary harness profile the ticket's execution names. */
  harness: string;
  /** Optional ordered fallback harness profiles when the active harness fails over. */
  fallbacks?: readonly string[];
  /** Optional shared failover health/cooldown manager. */
  failover?: HarnessFailoverManager;
  /** Injectable test hooks for harness resolution and execution. */
  runner?: HarnessTurnsRunner;
  limits: TurnLimits;
}

const defaultFailover = new HarnessFailoverManager();

/**
 * A worker's turns on the ticket's harness, resolved with this machine's settings and checked to be installed and signed
 * in; automatically fails over through `fallbacks` / `executor.harnessFallbacks` on quota, auth, outage, budget, or refusal.
 */
export async function harnessTurns(input: HarnessTurnsInput): Promise<WorkerTurns | { failure: string }> {
  const { ticketId, link, start } = input;
  const where = settingsPath();
  const executorSettings = readSettings(where).settings.executor;
  const failover = input.failover ?? defaultFailover;
  const fallbackIds = input.fallbacks ?? executorSettings.harnessFallbacks ?? [];
  const runner: HarnessTurnsRunner = input.runner ?? {
    resolve: (id) => resolveHarness(id, executorSettings.harnesses, where),
    check: (h) => checkHarness(h),
    run: runTurn,
    checkBudget: (harnessId, directory) => assertBudget({ harness: harnessId }, directory)
  };

  const candidates = failover.selectOrder(input.harness, fallbackIds);
  const setupErrors: string[] = [];

  async function pickReady(ids: readonly string[]): Promise<Harness | undefined> {
    for (const id of ids) {
      try {
        const resolved = runner.resolve(id);
        await runner.check(resolved);
        const ro = start.write === "read-only" ? readOnlyProblem(resolved) : undefined;
        if (ro) {
          setupErrors.push(`${id}: ${ro}`);
          continue;
        }
        return resolved;
      } catch (error) {
        if (error instanceof HarnessSetupError) {
          const reason = classifyFailover({ error, isSetupError: true }) ?? "setup_unavailable";
          failover.markDegraded(id, reason, error.message);
          setupErrors.push(`${id}: ${error.message}`);
          continue;
        }
        throw error;
      }
    }
    return undefined;
  }

  let active = await pickReady(candidates);
  if (!active) {
    return { failure: setupErrors.join("; ") || `No usable harness found among: ${candidates.join(", ")}` };
  }

  const { directory } = start;
  const sessionId = workerSessionId(ticketId);
  const [node, ...entry] = input.entry;
  const tools = { command: node!, args: [...entry, ...link.tools.args], env: link.tools.env };
  const buildRequest = (h: Harness) => ({
    directory,
    instructions: `${start.prompt}\n\n${harnessSection(h.kind)}`,
    tools,
    permission: start.write === "read-only" ? "read-only" as const : process.env.SWARM_PERMISSION_MODE === "yolo" ? "yolo" as const : "full-auto" as const,
    blockedCommands: start.blockedCommands,
    variables: Object.keys(h.env).filter((name) => h.env[name] !== undefined)
  });

  let session = readSaved(ticketId, active.id, directory);
  const abort = new AbortController();

  return {
    get fresh() { return !session; },
    get unreported() { return unreported(active!.kind.tool("report")); },
    run: async (prompt) => {
      const tried = new Set<string>();
      let currentPrompt = prompt;

      while (active) {
        const harness = active;
        tried.add(harness.id);
        let outcome: TurnOutcome | undefined;
        let caughtError: unknown;

        try {
          runner.checkBudget?.(harness.id, directory);
          outcome = await runner.run(harness, { ...buildRequest(harness), ...(session ? { session } : {}) }, currentPrompt, input.limits, abort.signal);
          try { recordUsage(directory, sessionId, ticketId, harness, outcome); }
          catch (error) { process.stderr.write(`superagent: could not record the harness turn's usage: ${String(error)}\n`); }
        } catch (error) {
          caughtError = error;
        }

        if (!caughtError && outcome) {
          if (outcome.lost) {
            const gone = session;
            session = undefined;
            rmSync(savedPath(ticketId), { force: true });
            throw new SessionLost(`${harness.kind.label} no longer has session ${gone}`);
          }
          if (outcome.session && outcome.session !== session) {
            session = outcome.session;
            writeSaved(ticketId, { harness: harness.id, session, directory, at: new Date().toISOString() });
          }
          if (!outcome.toolsDown && outcome.status === "completed") {
            failover.markHealthy(harness.id);
            return { failed: false, words: outcome.text.slice(0, 4000) };
          }
        }

        const label = harness.kind.label;
        const why = caughtError
          ? (caughtError instanceof Error ? caughtError.message : String(caughtError))
          : outcome?.toolsDown
            ? `The ticket tools' MCP server did not connect in ${label} (${outcome.toolsDown}).`
            : `${label}: ${outcome?.error ?? "the turn failed"}`;

        const reason = classifyFailover({
          error: caughtError,
          text: why,
          toolsDown: Boolean(outcome?.toolsDown),
          isBudgetReached: caughtError instanceof BudgetReached
        });

        if (reason && !abort.signal.aborted) {
          failover.markDegraded(harness.id, reason, why);
          const remaining = failover.selectOrder(input.harness, fallbackIds).filter((id) => !tried.has(id));
          const replacement = await pickReady(remaining);
          if (replacement) {
            active = replacement;
            session = readSaved(ticketId, replacement.id, directory);
            currentPrompt = buildHandoffPrompt({
              fromHarness: harness.id,
              toHarness: replacement.id,
              reason,
              originalPrompt: prompt,
              lastWords: outcome?.text || why,
              gitSummary: worktreeSummary(directory)
            });
            continue;
          }
        }

        if (caughtError instanceof BudgetReached) throw caughtError;
        if (caughtError) {
          if (!abort.signal.aborted && transient(caughtError)) throw caughtError;
          return { failed: true, words: why.slice(0, 4000) };
        }
        if (!abort.signal.aborted && !outcome?.toolsDown && transient(new Error(why))) throw new Error(why);
        return { failed: true, words: why.slice(0, 4000) };
      }

      return { failed: true, words: "All configured harnesses failed." };
    },
    settle: async () => [],
    stop: () => abort.abort(),
    dispose: () => {}
  };
}
