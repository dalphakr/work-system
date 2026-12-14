import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The public repository starts at the source tree already shipped as 0.1.1665.
const publicRoot = "a503566a76a737a26ee5b31f764cc1553d70c92c";
export function releaseVersion(cwd, commit = "HEAD", requirePublic = false) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  if (git("rev-parse", "--is-shallow-repository") !== "false")
    throw Error(
      "A release requires full Git history. Run git fetch --unshallow.",
    );
  const head = git("rev-parse", "--verify", commit + "^{commit}");
  const count = Number(git("rev-list", "--first-parent", "--count", head));
  const root = git("rev-parse", head + "~" + (count - 1));
  if (requirePublic && root !== publicRoot)
    throw Error("Expected the dalphakr/work-system release history.");
  return `0.1.${root === publicRoot ? 1665 + count - 1 : count}`;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  console.log(releaseVersion(process.cwd(), process.argv[2]));
