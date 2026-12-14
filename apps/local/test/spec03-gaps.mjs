import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { git, Projects } from "../src/projects.ts";

async function createRepoFixture(t, remoteName = "origin") {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "spec03-local-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "repo");
  const bare = join(dir, "bare.git");
  await git(dir, "init", "--bare", bare);
  await git(dir, "init", "-b", "main", root);
  await git(root, "config", "user.name", "Local QA");
  await git(root, "config", "user.email", "qa@example.invalid");
  await git(root, "config", "commit.gpgsign", "false");
  const transport = join(dir, "fixture-ssh");
  await writeFile(
    transport,
    `#!/bin/sh\ncase "$*" in *git-upload-pack*) exec git-upload-pack "${bare}";; *git-receive-pack*) exec git-receive-pack "${bare}";; *) exit 1;; esac\n`,
    { mode: 0o700 },
  );
  await git(root, "config", "core.sshCommand", `"${transport}"`);
  await git(
    root,
    "remote",
    "add",
    remoteName,
    "git@github.com:example/fixture.git",
  );
  await writeFile(join(root, "README.md"), "hello\n");
  await git(root, "add", ".");
  await git(root, "commit", "-m", "Initial");
  await git(root, "push", remoteName, "HEAD:main");
  const projects = new Projects(join(dir, "data"));
  const base = {
    projectId: "proj-1",
    repository: "example/fixture",
    method: "existing",
    defaultBranch: "main",
  };
  const cmd = (name, input = {}) =>
    projects.command(name, { ...base, ...input });
  return { dir, root, bare, projects, cmd };
}

test("03 LF-03: connectFolder accepts a non-origin remote (upstream) pointing to the project repository", async (t) => {
  const { root, projects, cmd } = await createRepoFixture(t, "upstream");
  const linked = await cmd("local.connectFolder", await projects.grant(root));
  assert.equal(linked.connected, true);
});

test("03 PR-02 & local diff: getStatus reports conflicted=true on merge conflicts and getFileDiff reports binary byteSize", async (t) => {
  const { root, projects, cmd } = await createRepoFixture(t);
  await cmd("local.connectFolder", await projects.grant(root));

  // Binary file byteSize (1012)
  await writeFile(join(root, "blob.bin"), Buffer.from([0, 1, 2, 3, 4, 5]));
  await git(root, "add", "blob.bin");
  await git(root, "commit", "-m", "Add bin");
  await writeFile(
    join(root, "blob.bin"),
    Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]),
  );
  const binDiff = await cmd("local.getFileDiff", { path: "blob.bin" });
  assert.equal(binDiff.isBinary, true);
  assert.deepEqual(binDiff.byteSize, { before: 6, after: 10 });
  await git(root, "checkout", "--", "blob.bin");

  // Unmerged conflict detection (PR-02)
  await git(root, "switch", "-c", "side");
  await writeFile(join(root, "README.md"), "side\n");
  await git(root, "commit", "-am", "Side edit");
  await git(root, "switch", "main");
  await writeFile(join(root, "README.md"), "main\n");
  await git(root, "commit", "-am", "Main edit");
  await git(root, "merge", "side").catch(() => {});
  const status = await cmd("local.getStatus");
  assert.equal(
    status.conflicted,
    true,
    "PR-02: local.getStatus must report conflicted: true during merge conflicts",
  );
  await git(root, "merge", "--abort");
});

test("03 LF-06 & BR-05/07: folder_missing includes saved path, clearCurrentIssue on default branch skips dirty error, untracked stash pop conflict returns warning", async (t) => {
  const { root, projects, cmd } = await createRepoFixture(t);
  await cmd("local.connectFolder", await projects.grant(root));

  // BR-05: clearCurrentIssue when already on main with local changes should succeed
  await writeFile(join(root, "README.md"), "dirty on main\n");
  const alreadyMain = await cmd("local.clearCurrentIssue");
  assert.equal(alreadyMain.branch, "main");
  await git(root, "checkout", "--", "README.md");

  // BR-07: untracked file conflict on stash pop returns warning instead of throwing raw error
  await git(root, "push", "origin", "HEAD:refs/heads/qa-001");
  await cmd("local.setCurrentIssue", { issueKey: "QA-001", branch: "qa-001" });
  await writeFile(join(root, "untracked.txt"), "from stash\n");
  await cmd("local.clearCurrentIssue", { changes: "leave" });
  // Create a conflicting untracked file on main and bring it back to qa-001
  await writeFile(join(root, "untracked.txt"), "already on disk\n");
  const restored = await cmd("local.setCurrentIssue", {
    issueKey: "QA-001",
    branch: "qa-001",
    changes: "bring",
  });
  assert.match(
    restored.warning ?? "",
    /Couldn't restore your saved changes on qa-001/,
    "BR-07: untracked stash pop failure must return warning and keep stash",
  );
  await rm(join(root, "untracked.txt"), { force: true });

  // LF-06: folder_missing error carries folderPath
  await rm(root, { recursive: true, force: true });
  await assert.rejects(cmd("local.getStatus"), (err) => {
    assert.equal(err.code, "folder_missing");
    assert.equal(err.details?.folderPath, root);
    return true;
  });
});

test("03 MG-08: local.cleanupMerged cleans up merged issue branch safely across all 5 cases", async (t) => {
  const { root, projects, cmd } = await createRepoFixture(t);
  await cmd("local.connectFolder", await projects.grant(root));

  // Create issue branch qa-010, make commit, push, merge into bare main
  await git(root, "switch", "-c", "qa-010-demo");
  await writeFile(join(root, "feature.txt"), "v1\n");
  await git(root, "add", "feature.txt");
  await git(root, "commit", "-m", "Feature v1");
  const headSha = (await git(root, "rev-parse", "HEAD")).trim();
  await git(root, "push", "origin", "HEAD:refs/heads/qa-010-demo");
  // Simulate GitHub merge on remote main
  await git(root, "push", "origin", "HEAD:refs/heads/main");

  // Case 4: checked out + dirty → stays on branch with notice
  await writeFile(join(root, "dirty.txt"), "wip\n");
  const dirtyRes = await cmd("local.cleanupMerged", {
    branch: "qa-010-demo",
    headSha,
    issueKey: "QA-010",
  });
  assert.equal(dirtyRes.outcome, "kept_dirty");
  assert.equal(
    dirtyRes.message,
    "QA-010 was merged. Your local changes are still on qa-010-demo",
  );
  await rm(join(root, "dirty.txt"));

  // Case 1: local branch has commit not in headSha → no-op
  await writeFile(join(root, "extra.txt"), "unmerged\n");
  await git(root, "add", "extra.txt");
  await git(root, "commit", "-m", "Extra local commit");
  const extraRes = await cmd("local.cleanupMerged", {
    branch: "qa-010-demo",
    headSha,
    issueKey: "QA-010",
  });
  assert.equal(extraRes.outcome, "has_unmerged_commits");
  await git(root, "reset", "--hard", headSha);

  // Case 2: checked out + clean → switches to main, ff-only, deletes branch
  const cleanRes = await cmd("local.cleanupMerged", {
    branch: "qa-010-demo",
    headSha,
    issueKey: "QA-010",
  });
  assert.equal(cleanRes.outcome, "switched_and_deleted");
  assert.equal(cleanRes.message, "QA-010 was merged. Switched to main");
  assert.equal((await git(root, "branch", "--show-current")).trim(), "main");
  const branchesAfter = await git(root, "branch", "--list", "qa-010-demo");
  assert.equal(branchesAfter.trim(), "");

  // Case 3: not checked out → deletes branch without switching
  await git(root, "branch", "qa-011-other", headSha);
  const notCheckedOut = await cmd("local.cleanupMerged", {
    branch: "qa-011-other",
    headSha,
    issueKey: "QA-011",
  });
  assert.equal(notCheckedOut.outcome, "deleted");
  assert.equal(
    (await git(root, "branch", "--list", "qa-011-other")).trim(),
    "",
  );
});

test("03 MG-08.5, 04 7-9: a merge cleanup waits for the project's Agent runs and runs after they end, also after a restart", async (t) => {
  const { dir, root, projects, cmd } = await createRepoFixture(t);
  await cmd("local.connectFolder", await projects.grant(root));
  await git(root, "switch", "-c", "qa-020-demo");
  await writeFile(join(root, "feature.txt"), "v1\n");
  await git(root, "add", "feature.txt");
  await git(root, "commit", "-m", "Feature v1");
  const headSha = (await git(root, "rev-parse", "HEAD")).trim();
  await git(root, "push", "origin", "HEAD:refs/heads/main");
  const cleanup = { branch: "qa-020-demo", headSha, issueKey: "QA-020" };

  // The device restarts while a run is still unfinished.
  let runs = 1;
  const busy = new Projects(join(dir, "data"), undefined, () => runs);
  const deferred = await busy.command("local.cleanupMerged", {
    projectId: "proj-1",
    ...cleanup,
  });
  assert.deepEqual(deferred, { outcome: "deferred" });
  assert.equal(
    (await git(root, "branch", "--show-current")).trim(),
    "qa-020-demo",
  );
  await busy.runDeferredCleanups("proj-1");
  assert.equal(
    (await git(root, "branch", "--show-current")).trim(),
    "qa-020-demo",
  );

  runs = 0;
  const restarted = new Projects(join(dir, "data"), undefined, () => runs);
  await restarted.runDeferredCleanups("proj-1");
  assert.equal((await git(root, "branch", "--show-current")).trim(), "main");
  assert.equal((await git(root, "branch", "--list", "qa-020-demo")).trim(), "");
  // The cleanup ran once.
  await git(root, "switch", "-c", "qa-020-demo");
  await restarted.runDeferredCleanups("proj-1");
  assert.equal(
    (await git(root, "branch", "--show-current")).trim(),
    "qa-020-demo",
  );
});

test("03 MG-08: a late edit outside the linked subfolder survives fetch; retry after the edits are saved", async (t) => {
  const { dir, root, projects, cmd, bare } = await createRepoFixture(t);
  await mkdir(join(root, "docs"));
  await writeFile(join(root, "docs", "one.md"), "one\n");
  await git(root, "add", "docs/one.md");
  await git(root, "commit", "-m", "Add project folder");
  await git(root, "push", "origin", "main");
  await cmd("local.connectFolder", {
    ...(await projects.grant(root)),
    projectPath: "docs",
  });
  await git(root, "switch", "-c", "qa-029-note");
  await writeFile(join(root, "docs", "one.md"), "two\n");
  await git(root, "commit", "-am", "Update notes");
  const headSha = (await git(root, "rev-parse", "HEAD")).trim();
  await git(root, "push", "origin", "HEAD:main");
  const input = { branch: "qa-029-note", issueKey: "QA-029", headSha };
  const transport = join(dir, "fixture-ssh");
  await writeFile(
    transport,
    `#!/bin/sh
case "$*" in *git-upload-pack*)
printf 'Draft' > "${root}/draft.txt"
exec git-upload-pack "${bare}";;
*) exit 1;; esac
`,
  );
  const late = await cmd("local.cleanupMerged", input);
  assert.equal(late.outcome, "kept_dirty");
  assert.equal(
    (await git(root, "branch", "--show-current")).trim(),
    input.branch,
  );
  assert.equal(await readFile(join(root, "draft.txt"), "utf8"), "Draft");
  await git(root, "add", "--", "draft.txt");
  await git(root, "stash", "push", "-m", "Save draft");
  await writeFile(transport, `#!/bin/sh\nexec git-upload-pack "${bare}"\n`);
  await assert.rejects(
    cmd("local.cleanupMerged", { ...input, issueKey: "QA-030" }),
    (e) => e.code === "wrong_branch",
  );
  assert.equal((await git(root, "status", "--porcelain")).trim(), "");
  const clean = await cmd("local.cleanupMerged", input);
  assert.equal(clean.outcome, "switched_and_deleted");
  assert.equal((await git(root, "rev-parse", "HEAD")).trim(), headSha);
  assert.equal(
    (await cmd("local.cleanupMerged", input)).outcome,
    "already_deleted",
  );
  await git(root, "stash", "pop");
  assert.equal(await readFile(join(root, "draft.txt"), "utf8"), "Draft");
});

test("03 LF-03, MG-08: failed fetch keeps the checkout, retry uses the verified remote even when origin is a different repository", async (t) => {
  const { dir, root, bare, projects, cmd } = await createRepoFixture(
    t,
    "upstream",
  );
  await git(
    root,
    "remote",
    "add",
    "origin",
    "git@github.com:example/other.git",
  );
  await cmd("local.connectFolder", await projects.grant(root));
  await git(root, "switch", "-c", "qa-030");
  await writeFile(join(root, "README.md"), "Merged\n");
  await git(root, "commit", "-am", "Update");
  const headSha = (await git(root, "rev-parse", "HEAD")).trim();
  const input = { branch: "qa-030", issueKey: "QA-030", headSha };
  await git(root, "push", "upstream", "HEAD:main");
  const transport = join(dir, "fixture-ssh");
  await writeFile(transport, "#!/bin/sh\nexit 1\n");
  await assert.rejects(cmd("local.cleanupMerged", input));
  assert.equal((await git(root, "branch", "--show-current")).trim(), "qa-030");
  await writeFile(
    transport,
    `#!/bin/sh
case "$*" in *example/fixture.git*) exec git-upload-pack "${bare}";; *) exit 1;; esac
`,
  );
  assert.equal(
    (await cmd("local.cleanupMerged", input)).outcome,
    "switched_and_deleted",
  );
  assert.equal((await git(root, "rev-parse", "main")).trim(), headSha);
  assert.equal((await git(root, "branch", "--list", "qa-030")).trim(), "");
});

test("03 MG-08: a diverged default branch keeps both local tips and the current checkout", async (t) => {
  const { root, projects, cmd } = await createRepoFixture(t);
  await cmd("local.connectFolder", await projects.grant(root));
  await git(root, "branch", "qa-031");
  await git(root, "commit", "--allow-empty", "-m", "Local only");
  const main = await git(root, "rev-parse", "main");
  await git(root, "switch", "qa-031");
  await git(root, "commit", "--allow-empty", "-m", "Merged elsewhere");
  const headSha = (await git(root, "rev-parse", "HEAD")).trim();
  await git(root, "push", "origin", "HEAD:main");
  const result = await cmd("local.cleanupMerged", {
    branch: "qa-031",
    issueKey: "QA-031",
    headSha,
  });
  assert.equal(result.outcome, "has_unmerged_commits");
  assert.equal(await git(root, "rev-parse", "main"), main);
  assert.equal((await git(root, "branch", "--show-current")).trim(), "qa-031");
  assert.equal((await git(root, "rev-parse", "HEAD")).trim(), headSha);
});
