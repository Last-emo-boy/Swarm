import { hostname } from "node:os";
import { z } from "zod/v4";
import { executable } from "@swarm/protocol";
import { HARNESS_KINDS, type HarnessKindId } from "./kinds.js";
import { type HarnessKind, HarnessSetupError, VARIABLE } from "./shared.js";

export { type HarnessPermission, type ToolsServer, type TurnRequest, type Prepared, type SettleContext, type HarnessUsage, type TurnEvents, type UsageProtocol, type HarnessKind, HarnessSetupError, SessionLost, type HarnessStatus, type TurnLimits, type TurnOutcome } from "./shared.js";
export { HARNESS_KINDS, type HarnessKindId } from "./kinds.js";
export { checkHarness, readOnlyProblem, harnessStatus, harnessAbility, harnessChecks, harnessAbilities, harnessUsageRows, runTurn } from "./runner.js";

const KIND_IDS = Object.keys(HARNESS_KINDS) as [HarnessKindId, ...HarnessKindId[]];

/**
 * Variables that hold credentials, such as ANTHROPIC_AUTH_TOKEN or OPENAI_API_KEY: a profile reads them from the
 * environment through `keys`, never from its settings. MAX_THINKING_TOKENS and the like are settings.
 */
const SECRET = /(^|_)(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?)(_|$)/i;

export const HarnessIdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, "A harness id: lowercase letters, digits and dashes");

const VariableSchema = z.string().regex(VARIABLE, "An environment variable name");

/**
 * A harness profile: its kind (the built-in profiles named after a kind are their own), the command (a name on PATH or an
 * absolute path), a model, arguments added to every turn, variables set for it, and `keys`: variables it gets from other
 * variables of the host's environment, such as `{ "ANTHROPIC_AUTH_TOKEN": "ZHIPU_API_KEY" }`.
 */
export const HarnessProfileSchema = z.object({
  kind: z.enum(KIND_IDS).optional(),
  command: z.string().trim().min(1).optional(),
  model: z.string().trim().min(1).optional(),
  args: z.array(z.string()).default([]),
  env: z.record(VariableSchema, z.string()).refine((env) => !Object.keys(env).some((name) => SECRET.test(name)),
    "Credentials are read from the environment: map them in `keys` instead of writing them here").default({}),
  keys: z.record(VariableSchema, VariableSchema).default({})
}).strict();

export type HarnessProfile = z.infer<typeof HarnessProfileSchema>;

type KindedProfile = HarnessProfile & { kind: HarnessKindId };

/**
 * Built-in profiles for other models behind Claude Code, through their providers' Anthropic-compatible endpoints, with the
 * variables those providers' Claude Code guides set: Zhipu's GLM Coding Plan (docs.bigmodel.cn, coding-plan/tool/claude;
 * Z.ai's international endpoint is https://api.z.ai/api/anthropic) and DeepSeek's API
 * (api-docs.deepseek.com, quick_start/agent_integrations/claude_code), as of November 2026. Their keys come from
 * ZHIPU_API_KEY and DEEPSEEK_API_KEY, the names OpenCode's providers for them read too.
 */
const MODEL_PROFILES: Record<string, KindedProfile> = {
  "claude-glm": {
    kind: "claude", model: "glm-5.3[1m]", args: [], keys: { ANTHROPIC_AUTH_TOKEN: "ZHIPU_API_KEY" },
    env: {
      ANTHROPIC_BASE_URL: "https://open.bigmodel.cn/api/anthropic",
      ANTHROPIC_DEFAULT_OPUS_MODEL: "glm-5.3[1m]", ANTHROPIC_DEFAULT_SONNET_MODEL: "glm-5.3[1m]", ANTHROPIC_DEFAULT_HAIKU_MODEL: "glm-5.3-flash[1m]",
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: "1000000", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", API_TIMEOUT_MS: "3000000"
    }
  },
  "claude-deepseek": {
    kind: "claude", model: "deepseek-flash[1m]", args: [], keys: { ANTHROPIC_AUTH_TOKEN: "DEEPSEEK_API_KEY" },
    env: {
      ANTHROPIC_BASE_URL: "https://api.deepseek.com/anthropic", ANTHROPIC_MODEL: "deepseek-flash[1m]",
      ANTHROPIC_DEFAULT_OPUS_MODEL: "deepseek-flash[1m]", ANTHROPIC_DEFAULT_SONNET_MODEL: "deepseek-flash[1m]", ANTHROPIC_DEFAULT_HAIKU_MODEL: "deepseek-flash",
      CLAUDE_CODE_SUBAGENT_MODEL: "deepseek-flash", CLAUDE_CODE_AUTO_COMPACT_WINDOW: "786432"
    }
  }
};

/**
 * The profiles there are, each with its kind: one per kind and the built-in model profiles, as settings change them, and
 * those settings add. Settings for a kind's profile replace it; settings for a model profile add to its variables and keys
 * and replace what else they set.
 */
export function harnessProfiles(configured: Readonly<Record<string, HarnessProfile>>): Record<string, KindedProfile> {
  const profiles: Record<string, KindedProfile> = {};
  for (const id of KIND_IDS) {
    const own = configured[id];
    profiles[id] = own ? { ...own, kind: own.kind ?? id } : { args: [], env: {}, keys: {}, kind: id };
  }
  for (const [id, builtIn] of Object.entries(MODEL_PROFILES)) {
    const own = configured[id];
    profiles[id] = own ? {
      ...builtIn, ...own, kind: own.kind ?? builtIn.kind, args: own.args.length ? own.args : builtIn.args,
      env: { ...builtIn.env, ...own.env }, keys: { ...builtIn.keys, ...own.keys }
    } : builtIn;
  }
  for (const [id, profile] of Object.entries(configured)) if (profile.kind && !(id in profiles)) profiles[id] = { ...profile, kind: profile.kind };
  return profiles;
}

/** Why a harness setting cannot be used, or undefined: an unknown default, or an added profile without a kind. */
export function harnessSettingsProblem(harness: string | null, configured: Readonly<Record<string, HarnessProfile>>): string | undefined {
  const untyped = Object.entries(configured).find(([id, profile]) => !(id in HARNESS_KINDS) && !(id in MODEL_PROFILES) && !profile.kind);
  if (untyped) return `executor.harnesses.${untyped[0]} needs a kind: ${KIND_IDS.join(", ")}`;
  if (harness && !(harness in harnessProfiles(configured))) return `executor.harness names no harness profile: ${harness}`;
  return undefined;
}

/** The harness profile ids people can choose. */
export const harnessIds = (configured: Readonly<Record<string, HarnessProfile>>): string[] => Object.keys(harnessProfiles(configured));

/** A harness profile resolved on this machine: its kind, command, model and arguments, and the environment its turns run in. */
export interface Harness {
  id: string;
  kind: HarnessKind;
  command: string;
  model?: string;
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  /** The profile's own variables and key values, which a kind can pass again where the harness's settings would override them. */
  own: Readonly<Record<string, string>>;
}

/**
 * Resolves a harness profile here: its command on PATH or as configured, and its environment: the host's, without the
 * variables the kind must not inherit, with the profile's variables and keys. `where` names the settings file for hints.
 * @throws HarnessSetupError when the profile is unknown, its command is missing or a key is not set.
 */
export function resolveHarness(id: string, configured: Readonly<Record<string, HarnessProfile>>, where: string,
  base: NodeJS.ProcessEnv = process.env): Harness {
  const profile = harnessProfiles(configured)[id];
  if (!profile) {
    throw new HarnessSetupError(`No harness "${id}" on ${hostname()}: the profiles here are ${harnessIds(configured).join(", ")}; add one under executor.harnesses in ${where}.`);
  }
  const kind = HARNESS_KINDS[profile.kind];
  const env: NodeJS.ProcessEnv = { ...base };
  for (const name of kind.unset) delete env[name];
  const own: Record<string, string> = { ...profile.env };
  for (const [name, source] of Object.entries(profile.keys)) {
    const value = base[source];
    if (!value) throw new HarnessSetupError(`The ${kind.label} profile "${id}" reads ${name} from ${source}, which is not set where Swarm runs on ${hostname()}.`);
    own[name] = value;
  }
  Object.assign(env, own);
  let command: string;
  try {
    command = executable(profile.command ?? kind.program, env.PATH ?? "");
  } catch {
    const named = profile.command ? `${profile.command} is not an executable file` : `no \`${kind.program}\` on PATH`;
    throw new HarnessSetupError(`${kind.label} is not installed on ${hostname()}: ${named}. Install it, or set executor.harnesses.${id}.command in ${where} to its full path, then retry the ticket.`);
  }
  return { id, kind, command, ...(profile.model ? { model: profile.model } : {}), args: profile.args, env, own };
}
