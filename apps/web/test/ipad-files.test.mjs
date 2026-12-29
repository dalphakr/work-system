import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkout, preview, read } from "../src/ipad/files/checkout.ts";
import { status, workingTree } from "../src/ipad/files/status.ts";

import { readLocalPatch } from "../src/features/projects/local-patch.ts";
import { authorize, localResult } from "../src/ipad/files/access.ts";
import { execute } from "../src/ipad/files/commands.ts";
import { save } from "../src/ipad/files/edits.ts";

async function fixture(t) {
  const dir = await fs.mkdtemp(join(tmpdir(), "ipad-files-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.test",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
        },
      },
    ).trim();
  git("init", "-q", "-b", "main");
  const write = (path, value) => fs.writeFile(join(dir, path), value);
  await fs.mkdir(join(dir, "docs"));
  await write("docs/one.md", "Alpha\nBeta\n");
  await write("docs/two.md", "Second\n");
  await write(".gitignore", "private/\n*.ignored\n");
  git("add", ".");
  git("commit", "-qm", "Initial");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const identity = {
    projectId: "p",
    memberId: "m",
    workspaceId: "w",
    repository: "fixture/project",
    defaultBranch: "main",
    origin: "https://example.test",
  };
  const promises = {
    ...fs,
    async readRange(path, offset, length) {
      const handle = await fs.open(path, "r");
      try {
        const { bytesRead, buffer } = await handle.read(
          new Uint8Array(length),
          0,
          length,
          offset,
        );
        return buffer.subarray(0, bytesRead);
      } finally {
        await handle.close();
      }
    },
  };
  return {
    dir,
    git,
    write,
    repo: { fs: { promises }, dir, identity, writable: true },
  };
}
const decode = (bytes) => new TextDecoder().decode(bytes);

test("checkout reads actual files, immutable Git objects and guarded ranges", async (t) => {
  const { repo, write, git } = await fixture(t);
  const c = await checkout(repo);
  assert.equal(c.branch, "main");
  assert.equal(c.headSha, git("rev-parse", "HEAD"));
  const path = "docs/one.md";
  const original = await read(c, path);
  const { snapshot } = await preview(c, path, null, undefined, true);
  const part = await preview(c, path, null, {
    stamp: snapshot.stamp,
    offset: 6,
    length: 4,
  });
  assert.equal(decode(part.bytes), "Beta");
  await write(path, "new");
  await assert.rejects(
    preview(c, path, null, { stamp: snapshot.stamp, offset: 0, length: 1 }),
    { code: "file_changed" },
  );
  const pin = await read(c, path, c.headSha);
  assert.equal(decode(pin.bytes), decode(original.bytes));
  assert.equal(pin.writable, false);
  assert.notEqual(pin.etag, original.etag);
  assert.equal(decode((await read(c, path)).bytes), "new");
});

test("real checkout reports dirty paths, empty folders, exact renames and Git history divergence", async (t) => {
  const { repo, git, write, dir } = await fixture(t);
  git("switch", "-qc", "topic");
  await write("local.md", "local");
  git("add", ".");
  git("commit", "-qm", "Local change");
  git("switch", "-q", "main");
  await write("other.md", "remote");
  git("add", ".");
  git("commit", "-qm", "Remote change");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("switch", "-q", "topic");
  git("update-ref", "refs/remotes/origin/topic", "HEAD~1");
  await fs.rename(join(dir, "docs/one.md"), join(dir, "one.md"));
  await write("docs/two.md", "modified\n");
  await write("secret.ignored", "hidden");
  await fs.mkdir(join(dir, "empty"));
  const c = await checkout(repo);
  const tree = await workingTree(c);
  assert.deepEqual(tree.paths, [
    ".gitignore",
    "docs/two.md",
    "empty/",
    "local.md",
    "one.md",
  ]);
  assert.deepEqual(tree.changes, [
    { path: "docs/two.md", status: "modified" },
    { path: "one.md", status: "renamed", originalPath: "docs/one.md" },
  ]);
  const info = await status(c, false);
  assert.deepEqual(info.aheadCommitMessages, ["Local change"]);
  assert.equal(info.unpushed, 1);
  assert.equal(info.behind, 0);
  assert.deepEqual(
    [info.aheadOfBase, info.behindBase],
    git("rev-list", "--left-right", "--count", "HEAD...origin/main")
      .split(/\s+/)
      .map(Number),
  );
  assert.equal(git("diff", "--cached", "--name-only"), "");
});

const command =
  (repo) =>
  (name, input = {}) =>
    localResult(() =>
      execute(repo, name, {
        projectId: "p",
        expectedMemberId: "m",
        expectedWorkspaceId: "w",
        ...input,
      }),
    );
const disk = (dir, path) => fs.readFile(join(dir, path), "utf8");

test("desktop commands save offline without a commit, protect stale writes, and yield applicable patches", async (t) => {
  const { repo, git, dir } = await fixture(t);
  const run = command(repo);
  const path = "docs/one.md";
  const info = await run("local.repo.getStatus");
  assert.equal(info.aheadOfBase, 0);
  assert.equal(info.changes.length, 0);
  const file = await run("local.files.read", { path });
  const edit = { ...file, content: "Alpha\nEdit 한글" };
  const saved = await run("local.files.write", edit);
  assert.equal(await disk(dir, path), edit.content);
  assert.equal(git("rev-parse", "HEAD"), info.headSha);
  assert.equal(git("diff", "--cached", "--name-only"), "");
  assert.equal(
    saved.revision,
    (await run("local.files.read", { path })).revision,
  );
  await assert.rejects(run("local.files.write", edit), {
    code: "file_changed",
  });
  const changes = await run("local.getStatus");
  assert.deepEqual(changes.changes, [{ path, status: "modified" }]);
  assert.equal(changes.unpushed, 0);
  const { diff } = await run("local.repo.getFileDiff", { path });
  const local = readLocalPatch({ path, diff });
  assert.equal(local.additions, 1);
  assert.equal(local.deletions, 1);
  execFileSync("git", ["apply", "--reverse", "--check"], {
    input: diff,
    cwd: dir,
  });
  assert.deepEqual(
    (await run("local.repo.getDiff", { paths: [path, path] })).files,
    [{ path, diff }],
  );
  await run("local.files.discard", { path });
  assert.equal(await disk(dir, path), file.content);
  assert.equal(git("status", "--porcelain"), "");
});

test("files and folders survive move, trash, Git restore and discard", async (t) => {
  const { repo, git, dir } = await fixture(t);
  const run = command(repo);
  await run("local.files.mkdir", { path: "reports/empty" });
  const { path } = await run("local.files.create", {
    path: "reports/새 보고서",
    content: "hi",
  });
  assert.equal(path, "reports/새 보고서.md");
  assert.equal(
    (await run("local.files.itemCount", { path: "reports" })).count,
    2,
  );
  assert.equal(
    (await run("local.files.pathInfo", { path: "reports/empty" })).kind,
    "folder",
  );
  await assert.rejects(
    run("local.files.move", { path: "reports", to: "reports/more" }),
    { code: "invalid_path" },
  );
  await assert.rejects(run("local.files.move", { path, to: "docs/one.md" }), {
    code: "already_exists",
  });
  await run("local.files.discard", { path });
  await run("local.files.trash", { path: "reports" });
  await run("local.files.move", { path: "docs", to: "notes" });
  const renamed = await run("local.files.listTree");
  assert.equal(renamed.commentRenames.length, 2);
  await run("local.files.discard", { path: "notes/two.md" });
  await run("local.files.trash", { path: "notes/one.md" });
  const original = "docs/one.md";
  assert.equal(
    (await run("local.files.pathInfo", { path: original })).kind,
    "missing",
  );
  const deletion = await run("local.getFileDiff", { path: original });
  assert.equal(readLocalPatch({ path: original, ...deletion }).deletions, 2);
  execFileSync("git", ["apply", "--reverse", "--check"], {
    input: deletion.diff,
    cwd: dir,
  });
  await run("local.files.restore", { path: original });
  assert.equal(await disk(dir, original), "Alpha\nBeta\n");
  assert.equal(git("status", "--porcelain"), "");
});

test("pinned, unauthorized, ignored, missing and out-of-scope targets fail closed", async (t) => {
  const { repo, git, dir } = await fixture(t);
  const run = command(repo);
  const path = "docs/one.md";
  const file = await run("local.files.read", { path });
  for (const p of [
    "../escape.md",
    "docs/../escape.md",
    ".git/config",
    "DOCS/.GiT/head",
    "bad\\path",
    "/abs.md",
    "a\u0000b",
  ]) {
    await assert.rejects(run("local.files.create", { path: p, content: "" }), {
      code: "invalid_input",
    });
  }
  await fs.symlink(join(dir, "docs"), join(dir, "link"));
  await assert.rejects(run("local.files.read", { path: "link/one.md" }), {
    code: "unsupported_file",
  });
  assert.equal(
    (await run("local.files.checkIgnored", { path: "private" })).ignored,
    true,
  );
  await assert.rejects(
    run("local.files.create", { path: "private/key.md", content: "hidden" }),
    { code: "ignored_file" },
  );
  await assert.rejects(
    run("local.files.read", { path, expectedMemberId: "other" }),
    { code: "wrong_account" },
  );
  assert.throws(
    () =>
      authorize(
        repo,
        { projectId: "p" },
        { ...repo.identity, repository: "other/repository" },
        true,
      ),
    { code: "repository_mismatch" },
  );
  assert.throws(
    () =>
      authorize(
        repo,
        { projectId: "p" },
        { ...repo.identity, origin: "https://other.test" },
        false,
      ),
    { code: "wrong_account" },
  );
  for (const extra of [
    { fileSource: "remote" },
    { ref: git("rev-parse", "HEAD") },
    { refOrigin: { kind: "project" } },
  ]) {
    await assert.rejects(run("local.files.write", { ...file, ...extra }), {
      code: "read_only",
    });
  }
  repo.writable = false;
  await assert.rejects(run("local.files.write", file), { code: "forbidden" });
  repo.writable = true;
  git("switch", "-qc", "different");
  await assert.rejects(run("local.files.write", file), {
    code: "file_changed",
  });
  await fs.unlink(join(dir, path));
  await assert.rejects(run("local.files.write", file), {
    code: "file_changed",
  });
  await assert.rejects(fs.stat(join(dir, path)), { code: "ENOENT" });
});

test("plugin batch guards every etag and rolls back installed assets if the last rename fails", async (t) => {
  const { repo, dir, git } = await fixture(t);
  const c = await checkout(repo);
  const a = await read(c, "docs/one.md");
  const b = await read(c, "docs/two.md");
  const files = [
    { path: "docs/one.md", ifMatch: a.etag, bytes: Buffer.from("edited") },
    { path: "docs/two.md", ifMatch: b.etag, bytes: Buffer.from("also edited") },
    {
      path: "assets/image.png",
      ifMatch: null,
      bytes: Uint8Array.of(0, 99, 255),
    },
  ];
  const original = repo.fs.promises.rename;
  repo.fs.promises.rename = async (from, to) => {
    if (to === join(dir, "docs/one.md"))
      throw Object.assign(new Error("full"), { code: "ENOSPC" });
    await original(from, to);
  };
  await assert.rejects(
    localResult(() => save(c, files)),
    { code: "storage_full" },
  );
  assert.equal(git("status", "--porcelain"), "");
  assert.equal(await disk(dir, "docs/two.md"), "Second\n");
  assert.equal(
    (await fs.readdir(join(dir, ".git"))).some((name) => name.endsWith(".tmp")),
    false,
  );
  repo.fs.promises.rename = original;
  await assert.rejects(save(c, [{ ...files[0], ifMatch: b.etag }, files[2]]), {
    code: "file_changed",
  });
  files[1].ifMatch = (await read(c, files[1].path)).etag;
  const saved = await save(c, files);
  assert.equal(saved.length, 3);
  const image = await read(c, files[2].path);
  assert.equal(image.etag, saved[2].etag);
  assert.deepEqual([...image.bytes], [0, 99, 255]);
  assert.equal(
    (await command(repo)("local.getFileDiff", { path: files[2].path }))
      .isBinary,
    true,
  );
  assert.equal(git("diff", "--cached", "--name-only"), "");
});
