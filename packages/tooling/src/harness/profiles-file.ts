import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getSwarmPaths } from "@swarm/config";
import { z } from "zod/v4";
import { HarnessProfileSchema, type HarnessProfile } from "./harness.js";

const HarnessSettingsFileSchema = z.object({
  executor: z.object({
    harnesses: z.record(z.string(), HarnessProfileSchema).default({})
  }).default({ harnesses: {} })
}).default({ executor: { harnesses: {} } });

/** Default path of the superagent settings file where `executor.harnesses` lives. */
export function harnessSettingsPath(home = getSwarmPaths().home): string {
  if (process.env.SWARM_SUPERAGENT_SETTINGS) {
    return process.env.SWARM_SUPERAGENT_SETTINGS;
  }
  const stateDir = process.env.SWARM_SUPERAGENT_HOME ?? join(home, "superagent");
  return join(stateDir, "settings.json");
}

/** Reads configured `executor.harnesses` profiles from the superagent settings file, or `{}` if absent. */
export function readConfiguredHarnessProfiles(path = harnessSettingsPath()): {
  configured: Record<string, HarnessProfile>;
  where: string;
} {
  if (!existsSync(path)) {
    return { configured: {}, where: path };
  }
  const parsed = HarnessSettingsFileSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  return { configured: parsed.executor.harnesses, where: path };
}
