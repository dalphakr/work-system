import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Projects } from "../src/projects.ts";

test("project tree drops the old working name and keeps the comment address through commit and push", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "comment rename ")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repo = join(dir, "checkout"),
    bare = join(dir, "origin.git"),
    sub = join(repo, "scoped"),
    projectId = "one";
  const git = (...args) =>
    execFileSync("git", ["-C", repo, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  await mkdir(sub, { recursive: true });
  git("init", "-q", "-b", "main");
  git("init", "--bare", "-q", "-b", "main", bare);
  git("remote", "add", "origin", "git@github.com:fixture/rename.git");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.test");
  const old = "release notes.md",
    current = "handoff notes.md",
    final = "shipping notes.md";
  await writeFile(join(sub, old), "Release notes\n");
  await writeFile(join(sub, "removed.md"), "Distinct content\n");
  await writeFile(join(repo, "outside.md"), "Outside\n");
  git("add", ".");
  git("commit", "-qm", "base");
  git("push", "-q", bare, "main");
  git("fetch", "-q", bare, "main:refs/remotes/origin/main");
  git("switch", "-qc", "issue-1");
  git("mv", "outside.md", "moved-outside.md");
  await rm(join(sub, "removed.md"));
  await rename(join(sub, old), join(sub, current));
  const data = join(dir, "registration");
  let projects = new Projects(data);
  await projects.command("local.connectFolder", {
    projectId,
    projectPath: "scoped",
    method: "existing",
    defaultBranch: "main",
    repository: "fixture/rename",
    ...(await projects.grant(repo)),
  });
  const tree = () => projects.command("local.files.listTree", { projectId });
  const move = { path: current, originalPath: old };
  const before = await tree();
  assert.deepEqual(before.paths.sort(), [current, "removed.md"].sort()); // The unrelated deletion still supplies its Restore row.
  assert.deepEqual(before.commentRenames, [move]);
  assert(
    before.changes.some(
      (c) => c.status === "renamed" && c.originalPath === old,
    ),
  );
  git("add", "-A");
  assert.deepEqual((await tree()).commentRenames, [move]);
  git("commit", "-qm", "rename inside and outside the project");
  git("push", "-q", bare, "HEAD:refs/heads/issue-1");
  projects = new Projects(data); // No transient rename state survives the restart.
  const clean = await tree();
  assert.deepEqual(clean.paths, [current]);
  assert.deepEqual(clean.changes, []);
  assert.deepEqual(clean.commentRenames, [move]);
  await rename(join(sub, current), join(sub, final));
  const chained = await tree();
  assert.deepEqual(chained.paths, [final]);
  assert.deepEqual(chained.commentRenames, [
    { path: final, originalPath: old },
  ]);
  git("add", "-A");
  await writeFile(join(sub, current), "a distinct replacement\n");
  assert.deepEqual((await tree()).paths.sort(), [current, final].sort());
  await rm(join(sub, current));
  git("commit", "-qm", "second rename");
  git("push", "-q", bare, "HEAD:refs/heads/issue-1");
  git("switch", "-q", "main");
  git("merge", "--squash", "issue-1");
  git("commit", "-qm", "merge issue");
  git("push", "-q", bare, "main");
  git("fetch", "-q", bare, "main:refs/remotes/origin/main");
  git("switch", "-q", "issue-1");
  assert.deepEqual((await tree()).commentRenames, []);
});
