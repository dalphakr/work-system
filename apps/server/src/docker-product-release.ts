import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

const entry = "/app/apps/server/src/start.ts";
const dist = "/app/apps/server/dist";
const catalog = `${dist}/included-plugins/index.json`;
const stamp = `${dist}/release.json`;

// The image builder supplies both files alongside the server. Operator-provided
// display metadata and paths on the persistent volume are not release proofs.
export function dockerProductRelease(code: string) {
  if (process.platform !== "linux" || code !== entry) return;
  if (!existsSync(catalog) && !existsSync(stamp)) return;
  for (const file of [entry, catalog, stamp]) {
    if (realpathSync(file) !== file)
      throw Error("Unexpected image release path.");
    for (let path = file; ; path = dirname(path)) {
      const stat = lstatSync(path);
      if (
        stat.uid !== 0 ||
        stat.mode & 0o022 ||
        (path === file ? !stat.isFile() : !stat.isDirectory())
      )
        throw Error("Invalid image release ownership.");
      if (path === "/") break;
    }
  }
  const { commit } = z
    .object({ commit: z.string().regex(/^[a-f0-9]{40}$/) })
    .parse(JSON.parse(readFileSync(catalog, "utf8")));
  const { build } = z
    .object({ build: z.string() })
    .parse(JSON.parse(readFileSync(stamp, "utf8")));
  if (build !== commit.slice(0, 12)) throw Error("Mismatched image release.");
  return commit;
}
