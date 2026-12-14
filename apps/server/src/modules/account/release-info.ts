import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { releaseIdentity, releaseVersion } from "@work-system/protocol";
import type { z } from "zod";

const exec = promisify(execFile);
const repo = fileURLToPath(new URL("../../../../../", import.meta.url));
const release = releaseIdentity.extend({
  minClientVersion: releaseVersion.default("0.1.0"),
});
const firstVersion = "0.1.0";
async function metadata<T>(path: string, schema: z.ZodType<T>) {
  try {
    return schema.parse(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  }
}
async function serverRelease() {
  const packed = await metadata(
    process.env.WORK_SYSTEM_RELEASE_FILE ??
      join(repo, "apps/server/dist/release.json"),
    release,
  );
  if (packed) return packed;
  // Source checkouts can run unbuilt. Never derive a release number from a truncated history.
  async function rev(...args: string[]) {
    return (
      await exec("git", args, { cwd: repo, timeout: 3000 })
    ).stdout.trim();
  }
  let build: string | null = null;
  try {
    const commit = await rev("rev-parse", "--verify", "HEAD");
    if (/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) {
      build = commit.slice(0, 12);
      if ((await rev("rev-parse", "--is-shallow-repository")) === "false") {
        const { stdout } = await exec(
          process.execPath,
          ["ops/release-version.mjs", commit],
          { cwd: repo, timeout: 3000 },
        );
        return {
          version: releaseVersion.parse(stdout.trim()),
          build,
          minClientVersion: firstVersion,
        };
      }
    }
  } catch {
    /* The packaged metadata is authoritative for gitless releases. */
  }
  return { version: firstVersion, build, minClientVersion: firstVersion };
}
let current: ReturnType<typeof serverRelease> | undefined;
export async function releaseInfo() {
  current ??= serverRelease().catch((error) => {
    current = undefined;
    throw error;
  });
  const [server, desktop] = await Promise.all([
    current,
    metadata(
      process.env.WORK_SYSTEM_DESKTOP_RELEASE_FILE ??
        join(repo, "apps/web/dist/downloads/desktop-release.json"),
      releaseIdentity,
    ),
  ]);
  return { ...server, desktop };
}
