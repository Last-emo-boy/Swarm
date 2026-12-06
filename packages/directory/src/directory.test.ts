import { strict as assert } from "node:assert";
import test from "node:test";
import { buildDirectory, mainSummary, PART_TTL_MS, routerCard, type DirectoryParts } from "./index.js";

function sampleParts(at = "2026-11-10T10:00:00.000Z", meshAt = at): DirectoryParts {
  return {
    at,
    here: {
      id: "node-local",
      name: "laptop",
      host: "running",
      os: "darwin",
      arch: "arm64",
      version: "0.1.0",
      protocol: 1,
      machine: ["macos", "docker"],
      harnesses: ["codex", "claude"],
      workers: { slots: 2, running: 0, free: 2, queued: 0 },
      takesWork: true
    },
    own: { protocol: 1, version: "0.1.0" },
    mesh: { at: meshAt, peers: [], given: {} },
    harnesses: {
      at,
      signIn: true,
      default: "codex",
      profiles: [
        { id: "codex", kind: "codex", readOnly: false },
        { id: "claude", kind: "claude", readOnly: false }
      ]
    },
    mcp: { servers: [] }
  };
}

test("buildDirectory and mainSummary are deterministic byte-for-byte for identical inputs", () => {
  const first = buildDirectory(sampleParts());
  const second = buildDirectory(sampleParts());

  assert.deepEqual(first, second);
  assert.equal(mainSummary(first), mainSummary(second));
  assert.match(mainSummary(first), /This node laptop: 2 of 2 workers free/);
  assert.deepEqual(first.here.machine, ["docker", "macos"]);
});

test("buildDirectory reports stale mesh section when age exceeds PART_TTL_MS.mesh", () => {
  const now = Date.parse("2026-11-10T10:00:00.000Z");
  const oldMesh = new Date(now - PART_TTL_MS.mesh - 5_000).toISOString();
  const dir = buildDirectory(sampleParts(new Date(now).toISOString(), oldMesh));

  assert.ok(dir.stale.some((item) => item.section === "nodes"));
  const cardForMember = routerCard(dir, false);
  const cardForOwner = routerCard(dir, true);
  assert.ok(cardForMember);
  assert.ok(cardForOwner);
});
