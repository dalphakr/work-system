import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { git } from "../../local/src/projects.ts";

export const crmTree = "bfed62d34dce3326c9cd0de464cb83d0b13027f7";
export const mergedCrm = "d9ea62612b13352b7555a7b0b53b7d9df8a32b1c";

// Replay the two commits from the reviewed #857 fixture in the isolated Git remote.
export async function restoreReviewedCrm(repository: {
  worktree: string;
  bare: string;
}) {
  const { worktree, bare } = repository;
  const branch = "refs/heads/main";
  const initial = (await git(worktree, "rev-parse", branch)).trim();
  const commitTree = (timestamp: number, args: string[]) => {
    const date = timestamp + " +0900";
    return execFileSync("git", ["commit-tree", ...args], {
      cwd: worktree,
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      encoding: "utf8",
    }).trim();
  };
  const parent = commitTree(1795824561, ["HEAD^{tree}", "-m", "Initial files"]);
  const folder = join(worktree, "plugins/crm");
  await mkdir(folder, { recursive: true });
  const archive = execFileSync("git", ["archive", crmTree]);
  execFileSync("tar", ["-xf", "-", "-C", folder], { input: archive });
  const customer = join(worktree, "거래처/한빛.company");
  await cp(join(folder, "templates/company"), customer, { recursive: true });
  const profile = join(customer, "profile.json");
  const source = JSON.parse(await readFile(profile, "utf8"));
  await writeFile(
    profile,
    JSON.stringify(
      { ...source, name: "한빛", status: "Lead", owner: "Jinsu Choi" },
      null,
      2,
    ) + "\n",
  );
  await git(worktree, "add", "--", "plugins", "거래처");
  const tree = (await git(worktree, "write-tree")).trim();
  const merged = commitTree(1795824572, [
    tree,
    "-p",
    parent,
    "-m",
    "PRA-001 Publish selected release notes (#1)",
  ]);
  assert.equal(merged, mergedCrm);
  await git(worktree, "update-ref", branch, merged, initial);
  await git(
    worktree,
    "push",
    "--force-with-lease=" + branch + ":" + initial,
    bare,
    branch,
  );
}
