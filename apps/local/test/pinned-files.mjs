import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { git, Projects } from "../src/projects.ts";

async function repository(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "pinned files ")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "working tree");
  const other = join(dir, "reviewer clone");
  const remote = join(dir, "bare.git");
  await git(dir, "init", "--bare", remote);
  await git(dir, "init", "-b", "main", root);
  const transport = join(dir, "fixture-ssh");
  await writeFile(
    transport,
    `#!/bin/sh\ncase "$*" in *git-upload-pack*) exec git-upload-pack "$FIXTURE_REMOTE";; *git-receive-pack*) exec git-receive-pack "$FIXTURE_REMOTE";; *) exit 1;; esac\n`,
    { mode: 0o700 },
  );
  process.env.FIXTURE_REMOTE = remote;
  for (const [name, value] of [
    ["user.name", "Local fixture"],
    ["user.email", "local@example.invalid"],
    ["commit.gpgsign", "false"],
    ["core.sshCommand", `"${transport}"`],
  ])
    await git(root, "config", name, value);
  await git(
    root,
    "remote",
    "add",
    "origin",
    "git@github.com:example/fixture.git",
  );
  return { dir, root, other, remote };
}

test("a pinned commit missing from the clone is fetched and read from the device Git clone", async (t) => {
  const { dir, root, other, remote } = await repository(t);
  const image = randomBytes(700 * 1024);
  await writeFile(join(root, "notes.md"), "first\n");
  await writeFile(join(root, "screen.png"), image);
  await git(root, "add", ".");
  await git(root, "commit", "-m", "Initial");
  await git(root, "push", "origin", "HEAD:main");
  const base = (await git(root, "rev-parse", "HEAD")).trim();

  // A pull request head that exists only on the remote.
  await git(dir, "clone", "--branch", "main", remote, other);
  await writeFile(join(other, "notes.md"), "pinned\n");
  await git(
    other,
    "-c",
    "user.name=Reviewer",
    "-c",
    "user.email=r@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-am",
    "Change notes",
  );
  await git(other, "push", "origin", "HEAD:refs/pull/7/head");
  const head = (await git(other, "rev-parse", "HEAD")).trim();
  await assert.rejects(git(root, "cat-file", "-e", `${head}^{commit}`));

  const projects = new Projects(join(dir, "data"));
  const config = {
    projectId: "one",
    repository: "example/fixture",
    method: "existing",
    defaultBranch: "main",
  };
  const command = (name, input = {}) =>
    projects.command(name, { ...config, ...input });
  await command("local.connectFolder", await projects.grant(root));
  await writeFile(join(root, "notes.md"), "local edit\n");

  const [pinned, again] = await Promise.all([
    command("local.files.read", { path: "notes.md", ref: head }),
    command("local.files.read", { path: "notes.md", ref: head }),
  ]);
  assert.equal(pinned.content, "pinned\n");
  assert.equal(pinned.encoding, "utf8");
  assert.deepEqual(again, pinned);
  await git(root, "cat-file", "-e", `${head}^{commit}`);
  assert.equal((await git(root, "branch", "--show-current")).trim(), "main");
  assert.equal(
    (await command("local.files.read", { path: "notes.md", ref: base }))
      .content,
    "first\n",
  );
  const working = await command("local.files.read", { path: "notes.md" });
  assert.equal(working.content, "local edit\n");
  assert.notEqual(working.source, pinned.source);

  const info = await command("local.files.info", {
    path: "screen.png",
    ref: base,
  });
  assert.deepEqual(
    { size: info.size, regular: info.regular, tooLarge: info.tooLarge },
    { size: image.length, regular: true, tooLarge: false },
  );
  const parts = [];
  for (let offset = 0; offset < info.size; offset += 512 * 1024) {
    const length = Math.min(512 * 1024, info.size - offset);
    const { data } = await command("local.files.chunk", {
      path: "screen.png",
      ref: base,
      offset,
      length,
      stamp: info.stamp,
    });
    parts.push(Buffer.from(data, "base64"));
  }
  assert.ok(Buffer.concat(parts).equals(image));
  await assert.rejects(
    command("local.files.chunk", {
      path: "screen.png",
      ref: head,
      offset: 0,
      length: 16,
      stamp: "0".repeat(40),
    }),
    (e) => e.code === "file_changed",
  );

  await assert.rejects(
    command("local.files.read", { path: "missing.md", ref: head }),
    (e) => e.code === "not_found",
  );
  await assert.rejects(
    command("local.files.read", { path: "notes.md", ref: "f".repeat(40) }),
    (e) => e.code === "commit_unavailable",
  );
  await assert.rejects(
    command("local.files.read", { path: "notes.md", ref: "main" }),
  );
});
test("03 PT-07: a large PR file diff is computed with local Git after fetching the head", async (t) => {
  const { dir, root, other, remote } = await repository(t);
  const lines = (label) =>
    Array.from({ length: 4000 }, (_, i) => `${label} line ${i}`).join("\n");
  await writeFile(join(root, "large.txt"), `${lines("old")}\n`);
  await writeFile(join(root, "before.txt"), "moved content\n");
  await writeFile(join(root, "image.bin"), randomBytes(1024));
  await git(root, "add", ".");
  await git(root, "commit", "-m", "Initial");
  await git(root, "push", "origin", "HEAD:main");
  const base = (await git(root, "rev-parse", "HEAD")).trim();

  await git(dir, "clone", "--branch", "main", remote, other);
  await writeFile(join(other, "large.txt"), `${lines("new")}\n`);
  await writeFile(join(other, "image.bin"), randomBytes(1024));
  await git(other, "mv", "before.txt", "after.txt");
  await git(
    other,
    "-c",
    "user.name=Reviewer",
    "-c",
    "user.email=r@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-am",
    "Large change",
  );
  await git(other, "push", "origin", "HEAD:refs/pull/8/head");
  const head = (await git(other, "rev-parse", "HEAD")).trim();

  const projects = new Projects(join(dir, "data"));
  const config = {
    projectId: "one",
    repository: "example/fixture",
    method: "existing",
    defaultBranch: "main",
  };
  const command = (name, input = {}) =>
    projects.command(name, { ...config, ...input });
  await command("local.connectFolder", await projects.grant(root));
  // Working tree edits do not change the diff between the two commits.
  await writeFile(join(root, "large.txt"), "local edit\n");

  const large = await command("local.getPullDiff", {
    base,
    head,
    path: "large.txt",
  });
  assert.equal(large.isBinary, false);
  assert.match(large.diff, /^@@ -1,4000 \+1,4000 @@/m);
  assert.match(large.diff, /^-old line 3999$/m);
  assert.match(large.diff, /^\+new line 3999$/m);
  assert.doesNotMatch(large.diff, /local edit/);

  const moved = await command("local.getPullDiff", {
    base,
    head,
    path: "after.txt",
    previousPath: "before.txt",
  });
  assert.match(moved.diff, /^rename from before\.txt$/m);
  assert.match(moved.diff, /^rename to after\.txt$/m);

  const binary = await command("local.getPullDiff", {
    base,
    head,
    path: "image.bin",
  });
  assert.equal(binary.isBinary, true);

  await assert.rejects(
    command("local.getPullDiff", {
      base,
      head: "f".repeat(40),
      path: "large.txt",
    }),
    (e) => e.code === "commit_unavailable",
  );
});
