import assert from "node:assert/strict";
import {
  chmod,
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
import { fileSystemFailure } from "../src/file-operations.ts";
import { git, Projects } from "../src/projects.ts";

const permissionDenied = {
  code: "permission_denied",
  message: "You don't have permission to change this file.",
};
const movedOrDeleted = {
  code: "not_found",
  message: "This item was moved or deleted.",
};

test("failed file operations report why and keep the folder as it was (06 FL-16)", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "file failures ")));
  const root = join(dir, "working tree");
  const locked = join(root, "locked");
  t.after(async () => {
    await chmod(locked, 0o755).catch(() => {});
    await rm(dir, { recursive: true, force: true });
  });
  const remote = join(dir, "bare.git");
  await git(dir, "init", "--bare", remote);
  await git(dir, "init", "-b", "main", root);
  await git(root, "config", "user.name", "Local fixture");
  await git(root, "config", "user.email", "local@example.invalid");
  await git(root, "config", "commit.gpgsign", "false");
  const transport = join(dir, "fixture-ssh");
  await writeFile(
    transport,
    `#!/bin/sh\ncase "$*" in *git-upload-pack*) exec git-upload-pack "$FIXTURE_REMOTE";; *git-receive-pack*) exec git-receive-pack "$FIXTURE_REMOTE";; *) exit 1;; esac\n`,
    { mode: 0o700 },
  );
  process.env.FIXTURE_REMOTE = remote;
  await git(root, "config", "core.sshCommand", `"${transport}"`);
  await git(
    root,
    "remote",
    "add",
    "origin",
    "git@github.com:example/fixture.git",
  );
  await mkdir(locked);
  await writeFile(join(locked, "notes.md"), "first\n");
  await writeFile(join(root, "draft.md"), "draft\n");
  await git(root, "add", ".");
  await git(root, "commit", "-m", "Initial");
  await git(root, "push", "origin", "HEAD:main");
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

  await writeFile(join(locked, "notes.md"), "changed\n");
  await chmod(locked, 0o555);
  await assert.rejects(
    command("local.files.create", { path: "locked/new", content: "" }),
    permissionDenied,
  );
  await assert.rejects(
    command("local.files.mkdir", { path: "locked/folder" }),
    permissionDenied,
  );
  await assert.rejects(
    command("local.files.move", { path: "locked/notes.md", to: "notes.md" }),
    permissionDenied,
  );
  await assert.rejects(
    command("local.files.trash", { path: "locked/notes.md" }),
    permissionDenied,
  );
  await assert.rejects(
    command("local.files.discard", { path: "locked/notes.md" }),
    permissionDenied,
  );
  assert.equal(await readFile(join(locked, "notes.md"), "utf8"), "changed\n");

  // The same input succeeds once the folder is writable again.
  await chmod(locked, 0o755);
  assert.equal(
    (await command("local.files.create", { path: "locked/new", content: "" }))
      .path,
    "locked/new.md",
  );
  await command("local.files.discard", { path: "locked/notes.md" });
  assert.equal(await readFile(join(locked, "notes.md"), "utf8"), "first\n");

  // Another app moved the file while its name was being edited.
  await rename(join(root, "draft.md"), join(root, "moved.md"));
  await assert.rejects(
    command("local.files.move", { path: "draft.md", to: "renamed.md" }),
    movedOrDeleted,
  );
  await assert.rejects(
    command("local.files.trash", { path: "draft.md" }),
    movedOrDeleted,
  );
  await assert.rejects(
    command("local.files.move", { path: "moved.md", to: "gone/moved.md" }),
    movedOrDeleted,
  );
  await assert.rejects(readFile(join(root, "draft.md")));
  await assert.rejects(readFile(join(root, "renamed.md")));
  assert.equal(await readFile(join(root, "moved.md"), "utf8"), "draft\n");
});

test("the filesystem's write failures keep the FL-16 reason", () => {
  for (const code of ["ENOSPC", "EDQUOT", "EIO", "EFBIG"]) {
    const failure = fileSystemFailure(Object.assign(new Error(code), { code }));
    assert.equal(failure.code, "write_failed");
    assert.equal(failure.message, "Couldn't write to disk.");
  }
});
