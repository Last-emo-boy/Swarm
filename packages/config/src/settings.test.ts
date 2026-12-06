import { strict as assert } from "node:assert";
import test from "node:test";
import {
  codingLoopThinking,
  defaultSwarmSettings,
  loadSwarmVersion,
  resolveModelRef,
  shellAutoBackgroundMs
} from "./index.js";
import { normalizeSwarmSettings } from "./settings/normalize.js";

test("defaultSwarmSettings produces valid normalized settings with expected defaults", () => {
  const defaults = defaultSwarmSettings();
  const normalized = normalizeSwarmSettings(defaults);

  const version = loadSwarmVersion();
  assert.equal(typeof version, "string");
  assert.ok(version.length > 0);
  assert.equal(normalized.permissions.defaultMode, defaults.permissions.defaultMode);
  assert.ok(Object.keys(normalized.providers).includes("openai"));
  assert.ok(normalized.runtime.databasePath.length > 0);
});

test("resolveModelRef parses explicit provider/model refs and falls back to default provider", () => {
  const settings = defaultSwarmSettings();
  const explicit = resolveModelRef("openai/gpt-4o-mini", settings);
  assert.equal(explicit.providerId, "openai");
  assert.equal(explicit.model, "gpt-4o-mini");

  const bare = resolveModelRef("gpt-4o", settings);
  assert.equal(bare.providerId, settings.models.defaultProvider);
  assert.equal(bare.model, "gpt-4o");
});

test("codingLoopThinking and shellAutoBackgroundMs respect settings and bounds", () => {
  const settings = defaultSwarmSettings();
  assert.equal(typeof codingLoopThinking(settings), "boolean");
  const bgMs = shellAutoBackgroundMs(settings);
  assert.ok(bgMs === undefined || (typeof bgMs === "number" && bgMs > 0));
});
