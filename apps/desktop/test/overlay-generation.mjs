import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { claimOverlayGeneration } from "../native/overlay-generation.mjs";

test("a new generation finishes retired cleanup and leaves live staging alone", async (t) => {
  const profile = await mkdtemp(join(tmpdir(), "ws-overlay-cleanup-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const root = join(profile, "write-overlays");
  const id = "a".repeat(32);
  const live = `starting-${process.pid}-${id}`;
  for (const name of ["retired-" + id, live, "other"])
    await mkdir(join(root, name), { recursive: true, mode: 0o700 });
  const generation = await claimOverlayGeneration(profile, "/unused");
  await generation.close();
  assert.deepEqual((await readdir(root)).sort(), ["other", live]);
});
