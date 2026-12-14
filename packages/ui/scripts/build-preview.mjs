// Builds the Storybook of the latest origin/main into the Sites checkout of the private preview.
// Usage: node packages/ui/scripts/build-preview.mjs [site-checkout-directory], run inside a checkout of this repository.
// The default checkout is ~/work-system-storybook-preview. The script prints one JSON line:
// {"status":"unchanged"} when the preview already shows the latest main, or
// {"status":"built","commit":"<sha>"} when dist/ was rebuilt and needs to be published with Sites.
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const siteDirectory =
  process.argv[2] ?? join(homedir(), "work-system-storybook-preview");
const distDirectory = join(siteDirectory, "dist");
const versionFile = join(distDirectory, "preview-version.json");
const repositoryRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  cwd: process.cwd(),
  encoding: "utf8",
}).trim();

function run(command, args, cwd) {
  execFileSync(command, args, { cwd, stdio: ["ignore", "ignore", "inherit"] });
}

if (!existsSync(join(siteDirectory, ".openai", "hosting.json"))) {
  throw new Error(
    `${siteDirectory} is not a Sites checkout (.openai/hosting.json is missing).`,
  );
}

run("git", ["fetch", "origin", "main"], repositoryRoot);
const mainCommit = execFileSync("git", ["rev-parse", "origin/main"], {
  cwd: repositoryRoot,
  encoding: "utf8",
}).trim();

const deployedCommit = existsSync(versionFile)
  ? JSON.parse(readFileSync(versionFile, "utf8")).commit
  : null;
if (deployedCommit === mainCommit) {
  console.log(JSON.stringify({ status: "unchanged", commit: mainCommit }));
  process.exit(0);
}

const buildDirectory = mkdtempSync(join(tmpdir(), "work-system-preview-"));
try {
  run(
    "git",
    ["worktree", "add", "--detach", buildDirectory, mainCommit],
    repositoryRoot,
  );
  // Install and build under the verification lock shared by every worktree (scripts/run-exclusive.py).
  // "@work-system/ui..." also installs the workspace packages that the stories import, such as packages/editor.
  run(
    "python3",
    [
      join(buildDirectory, "scripts", "run-exclusive.py"),
      "sh",
      "-c",
      "pnpm install --frozen-lockfile --filter @work-system/ui... && pnpm --filter @work-system/ui build-storybook",
    ],
    buildDirectory,
  );
  rmSync(distDirectory, { recursive: true, force: true });
  cpSync(
    join(buildDirectory, "packages", "ui", "storybook-static"),
    distDirectory,
    { recursive: true },
  );
  writeFileSync(
    versionFile,
    `${JSON.stringify({ commit: mainCommit, builtAt: new Date().toISOString() })}\n`,
  );
} finally {
  run("git", ["worktree", "remove", "--force", buildDirectory], repositoryRoot);
}

console.log(JSON.stringify({ status: "built", commit: mainCommit }));
