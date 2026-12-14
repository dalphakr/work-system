import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("registration reads and mutations reject denied access without interaction or retries", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "credential-test-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const binary = join(dir, "test");
  execFileSync("/usr/bin/xcrun", [
    "clang",
    "-fobjc-arc",
    "-fblocks",
    "-Wno-deprecated-declarations",
    fileURLToPath(new URL("credential-guard.m", import.meta.url)),
    "-framework",
    "Foundation",
    "-framework",
    "Security",
    "-framework",
    "LocalAuthentication",
    "-o",
    binary,
  ]);
  execFileSync(binary, { timeout: 5000 });
});
