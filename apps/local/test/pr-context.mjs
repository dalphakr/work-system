import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { git, Projects } from "../src/projects.ts";

test("PR drafts read commit bodies and selected diffs only inside the assigned project and checkout", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ws-pr context ")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "repo"),
    issue = "demo-009-outline",
    projectId = "nested";
  await git(dir, "init", "-b", "main", root);
  await git(root, "config", "user.email", "test@example.invalid");
  await git(root, "config", "user.name", "Fixture");
  await git(root, "config", "commit.gpgSign", "false");
  await git(root, "remote", "add", "origin", "git@github.com:fixture/docs.git");
  await mkdir(join(root, "team docs"));
  const note = join(root, "team docs", "note.md");
  await writeFile(note, "base\n");
  await git(root, "add", ".");
  await git(root, "commit", "-m", "Baseline");
  await git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  await git(root, "switch", "-c", issue);
  const projects = new Projects(join(dir, "data"));
  await projects.command("local.connectFolder", {
    projectId,
    method: "existing",
    repository: "fixture/docs",
    projectPath: "team docs",
    defaultBranch: "main",
    ...(await projects.grant(root)),
  });
  const scope = { projectId, branch: issue, expectedMemberId: "member" };
  const status = () => projects.command("local.getStatus", scope);
  assert.deepEqual((await status()).aheadCommitMessages, []);
  await writeFile(note, "first\n");
  await git(
    root,
    "commit",
    "-am",
    "First",
    "-m",
    "Details on two lines\nwith additional context.",
  );
  await writeFile(join(root, "other.md"), "out of scope\n");
  await git(root, "add", "other.md");
  await git(root, "commit", "-m", "Another project");
  await writeFile(note, "second\n");
  await git(root, "commit", "-am", "Second");
  await writeFile(note, "uncommitted in project\n");
  await writeFile(join(root, "other.md"), "uncommitted elsewhere\n");
  const actual = await status();
  assert.deepEqual(actual.aheadCommitMessages, [
    "First\n\nDetails on two lines\nwith additional context.",
    "Second",
  ]);
  assert.equal(actual.aheadOfBase, 2);
  assert.deepEqual(
    actual.changes.map((c) => c.path),
    ["note.md"],
  );
  const diff = (
    await projects.command("local.getFileDiff", { ...scope, path: "note.md" })
  ).diff;
  assert.match(diff, /\+uncommitted in project/);
  assert.doesNotMatch(diff, /elsewhere|team docs/);
  assert.equal(
    "aheadCommitMessages" in
      (await projects.command("local.getStatus", { projectId })),
    false,
  );
  await assert.rejects(
    projects.command("local.getFileDiff", { ...scope, path: "../other.md" }),
  );
  await git(root, "switch", "-c", "demo-010-next");
  for (const name of ["local.getStatus", "local.getFileDiff"])
    await assert.rejects(
      projects.command(name, { ...scope, path: "note.md" }),
      { code: "wrong_branch" },
    );
});

test("a single-branch clone can retry the PR comparison without changing the checkout or fetch settings", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ws-pr narrow ")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const seed = join(dir, "seed"),
    remote = join(dir, "upstream.git"),
    clone = join(dir, "work tree");
  const issue = "demo-031-release",
    projectId = "p";
  await git(dir, "init", "--bare", "-b", "main", remote);
  await git(dir, "init", "-b", "main", seed);
  async function identity(root) {
    await git(root, "config", "user.name", "Fixture");
    await git(root, "config", "user.email", "test@example.invalid");
    await git(root, "config", "commit.gpgsign", "false");
  }
  await identity(seed);
  await writeFile(join(seed, "notes.md"), "base\n");
  await git(seed, "add", ".");
  await git(seed, "commit", "-m", "Base");
  await git(seed, "switch", "-c", issue);
  await writeFile(join(seed, "notes.md"), "pushed\n");
  await git(seed, "commit", "-am", "Already on the Issue branch");
  await git(seed, "push", remote, "main", issue);
  await git(dir, "clone", "--single-branch", "--branch", issue, remote, clone);
  const transport = join(dir, "fixture-ssh");
  await writeFile(
    transport,
    '#!/bin/sh\nexec git-upload-pack "$(dirname "$0")/upstream.git"\n',
    { mode: 0o700 },
  );
  async function connect(root) {
    await git(
      root,
      "remote",
      "set-url",
      "origin",
      "git@github.com:fixture/docs.git",
    );
    await git(root, "config", "core.sshCommand", `"${transport}"`);
    await git(root, "config", "ssh.variant", "ssh");
    const projects = new Projects(join(dir, "data"));
    await projects.command("local.connectFolder", {
      ...(await projects.grant(root)),
      projectId,
      method: "existing",
      repository: "fixture/docs",
      defaultBranch: "main",
    });
    return projects;
  }
  const projects = await connect(clone);
  const scoped = { projectId, branch: issue, expectedMemberId: "member" };
  await identity(clone);
  await writeFile(join(clone, "notes.md"), "local commit\n");
  await git(
    clone,
    "commit",
    "-am",
    "Local commit",
    "-m",
    "Details kept in the PR context.",
  );
  await writeFile(join(clone, "notes.md"), "staged\n");
  await git(clone, "add", "notes.md");
  await writeFile(join(clone, "notes.md"), "unstaged\n");
  await writeFile(join(clone, "extra.md"), "untracked\n");
  const fetchHead = join(clone, ".git", "FETCH_HEAD");
  await writeFile(fetchHead, "unchanged by status\n");
  const snapshot = async () => ({
    head: await git(clone, "rev-parse", "HEAD"),
    branch: await git(clone, "branch", "--show-current"),
    fetch: await git(clone, "config", "--get-all", "remote.origin.fetch"),
    fetchHead: await readFile(fetchHead, "utf8"),
    issueTip: await git(clone, "rev-parse", `refs/remotes/origin/${issue}`),
    index: await git(clone, "diff", "--cached"),
    dirty: await git(clone, "diff"),
    extra: await readFile(join(clone, "extra.md"), "utf8"),
  });
  const before = await snapshot();
  await git(remote, "update-ref", "refs/tags/remote-only", "refs/heads/main");

  const base = "refs/remotes/origin/main";
  const offline = join(dir, "offline.git");
  assert.equal(
    (await projects.command("local.getStatus", { projectId })).aheadOfBase,
    null,
  );
  await assert.rejects(git(clone, "show-ref", "--verify", base));
  await rename(remote, offline);
  const unavailable = await projects.command("local.getStatus", scoped);
  assert.equal(unavailable.aheadCommitMessages, null);
  assert.equal(unavailable.aheadOfBase, null);
  assert.match(unavailable.comparisonError, /origin\/main/);
  assert.deepEqual(unavailable.changes.map((f) => f.path).sort(), [
    "extra.md",
    "notes.md",
  ]);
  assert.match(
    (
      await projects.command("local.getFileDiff", {
        ...scoped,
        path: "extra.md",
      })
    ).diff,
    /untracked/,
  );
  await rename(offline, remote);
  const checked = await projects.command("local.getStatus", scoped);
  assert.equal(checked.aheadOfBase, 2);
  assert.equal(checked.unpushed, 1);
  assert.deepEqual(checked.aheadCommitMessages, [
    "Already on the Issue branch",
    "Local commit\n\nDetails kept in the PR context.",
  ]);
  assert.equal(
    await git(clone, "rev-parse", base),
    await git(seed, "rev-parse", "main"),
  );
  await rename(remote, offline);
  assert.deepEqual(
    (await projects.command("local.getStatus", scoped)).aheadCommitMessages,
    checked.aheadCommitMessages,
  );
  assert.deepEqual(await snapshot(), before);
  await assert.rejects(
    git(clone, "show-ref", "--verify", "refs/tags/remote-only"),
  );

  await rename(offline, remote);
  const shallow = join(dir, "shallow");
  await git(
    dir,
    "clone",
    "--depth=1",
    "--single-branch",
    "--branch",
    issue,
    pathToFileURL(remote).href,
    shallow,
  );
  const partial = await (await connect(shallow)).command(
    "local.getStatus",
    scoped,
  );
  assert.equal(partial.aheadOfBase, null);
  assert.equal(partial.aheadCommitMessages, null);
  assert.match(partial.comparisonError, /history/);
});
