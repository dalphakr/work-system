import assert from "node:assert/strict";
import test from "node:test";
import { LocalCommandError } from "../src/features/local/client.ts";
import { inspected } from "../src/features/local/composer.ts";
import { harnessConnection } from "../src/features/local/harness-connection.ts";

const baseInspection = {
  account: { email: "member@example.com" },
  boundModels: [],
  planModeSupported: true,
  connectionId: "conn-1",
  state: "ready",
  path: "/Applications/ChatGPT.app/Contents/Resources/codex",
  models: [],
};

test("inspected and harnessConnection pass the harness version through and fall back cleanly (04 1-2)", () => {
  const withVersion = inspected.parse({
    ...baseInspection,
    version: "0.171.0-alpha.13.2",
  });
  assert.equal(withVersion.version, "0.171.0-alpha.13.2");
  assert.deepEqual(harnessConnection({ data: withVersion }), {
    state: "ready",
    email: "member@example.com",
    version: "0.171.0-alpha.13.2",
    path: baseInspection.path,
  });

  // Older desktop runtimes or unreadable versions omit version without breaking the card.
  const legacy = inspected.parse(baseInspection);
  assert.equal(legacy.version, undefined);
  assert.deepEqual(harnessConnection({ data: legacy }), {
    state: "ready",
    email: "member@example.com",
    version: "",
    path: baseInspection.path,
  });

  assert.deepEqual(
    harnessConnection({ error: new LocalCommandError("not_found", "Missing") }),
    { state: "not_found" },
  );

  // Claude Code below the minimum version surfaces the update guidance on the harness row (04 1-12).
  const outdatedClaude = inspected.parse({
    ...baseInspection,
    state: "error",
    path: "/usr/local/bin/claude",
    version: "2.1.200",
    minVersion: "2.1.330",
    versionUnsupported: true,
    error: "Update Claude Code to 2.1.330 or later.",
    account: null,
    planModeSupported: false,
  });
  assert.equal(outdatedClaude.versionUnsupported, true);
  assert.equal(outdatedClaude.minVersion, "2.1.330");
  assert.equal(outdatedClaude.error, "Update Claude Code to 2.1.330 or later.");
  assert.deepEqual(harnessConnection({ data: outdatedClaude }), {
    state: "error",
    message: "Update Claude Code to 2.1.330 or later.",
  });
});
