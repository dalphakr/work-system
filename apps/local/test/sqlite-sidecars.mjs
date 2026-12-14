import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { changes, fileOperation } from "../src/file-operations.ts";
import { workingTree } from "../src/file-tree.ts";
import { commitSelection } from "../src/private-pull.ts";
import { Projects } from "../src/projects.ts";
import { syncRepoSqliteExcludes } from "../src/sqlite-sidecar-exclude.ts";

test("SQLite sidecars stay out of the change list and the commit holds the checkpointed data", async (t) => {
  const repo = await realpath(
    await mkdtemp(join(tmpdir(), "sqlite sidecars ")),
  );
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.test");
  const folder = join(repo, "docs", "launch.board");
  await mkdir(folder, { recursive: true });
  const board = "docs/launch.board/board.db";
  const setup = new DatabaseSync(join(repo, board));
  setup.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE cards(title TEXT); PRAGMA wal_checkpoint(TRUNCATE);",
  );
  setup.close();
  git("add", ".");
  git("commit", "-q", "-m", "Board");

  // An open connection keeps the WAL file and its uncommitted frames on disk.
  const writer = new DatabaseSync(join(repo, board));
  t.after(() => writer.isOpen && writer.close());
  writer.exec("PRAGMA wal_autocheckpoint=0");
  writer.exec("INSERT INTO cards VALUES ('First'), ('Second')");
  const raw = git("status", "--porcelain", "--untracked-files=all");
  assert.match(raw, /board\.db-wal/);

  assert.deepEqual(await changes(repo), [{ path: board, status: "modified" }]);
  const tree = await workingTree(repo, null);
  assert.deepEqual(
    tree.paths.filter((p) => p.startsWith("docs/launch.board/")),
    [board],
  );

  writer.exec("INSERT INTO cards VALUES ('Third')");
  const sha = await commitSelection(repo, {
    paths: [board],
    message: "Cards",
    branch: "main",
  });
  writer.close();
  const committed = join(repo, "committed.db");
  execFileSync("sh", [
    "-c",
    'git -C "$1" show "$2" > "$3"',
    "sh",
    repo,
    `${sha}:${board}`,
    committed,
  ]);
  const read = new DatabaseSync(committed, { readOnly: true });
  t.after(() => read.isOpen && read.close());
  assert.deepEqual(
    read
      .prepare("SELECT title FROM cards ORDER BY rowid")
      .all()
      .map((r) => r.title),
    ["First", "Second", "Third"],
  );
  read.close();
  assert.deepEqual(git("show", "--name-only", "--format=", sha).trim(), board);
});

test("files named like sidecars stay listed when no SQLite database sits next to them", async (t) => {
  const repo = await realpath(await mkdtemp(join(tmpdir(), "sidecar names ")));
  t.after(() => rm(repo, { recursive: true, force: true }));
  execFileSync("git", ["-C", repo, "init", "-q", "-b", "main"]);
  await writeFile(join(repo, "notes.md"), "Plain\n");
  await writeFile(join(repo, "notes.md-journal"), "Plain journal\n");
  await writeFile(join(repo, "-wal"), "Root\n");
  assert.deepEqual((await changes(repo)).map((c) => c.path).sort(), [
    "-wal",
    "notes.md",
    "notes.md-journal",
  ]);
});

test("Discard waits for an open database connection and then restores the committed file without sidecars", async (t) => {
  const repo = await realpath(await mkdtemp(join(tmpdir(), "sqlite discard ")));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.test");
  const board = "launch.board/board.db";
  await mkdir(join(repo, "launch.board"));
  const setup = new DatabaseSync(join(repo, board));
  setup.exec("PRAGMA journal_mode=WAL; CREATE TABLE cards(title TEXT)");
  setup.close();
  await syncRepoSqliteExcludes(repo, ["board"]);
  git("add", ".");
  git("commit", "-q", "-m", "Board");

  const writer = new DatabaseSync(join(repo, board));
  t.after(() => writer.isOpen && writer.close());
  writer.exec("PRAGMA wal_autocheckpoint=0");
  writer.exec("INSERT INTO cards VALUES ('Draft')");
  assert.equal(git("status", "--porcelain", "--untracked-files=all"), "");
  assert.deepEqual(await changes(repo), [{ path: board, status: "modified" }]);
  await assert.rejects(
    fileOperation("local.files.discard", repo, { path: board }),
    (e) => e.code === "database_busy",
  );
  assert.equal(writer.prepare("SELECT count(*) AS n FROM cards").get().n, 1);
  writer.close();
  await fileOperation("local.files.discard", repo, { path: board });
  assert.equal(git("status", "--porcelain", "--untracked-files=all"), "");
  // A read-only connection keeps its -wal and -shm after closing.
  const read = new DatabaseSync(join(repo, board), { readOnly: true });
  assert.equal(read.prepare("SELECT count(*) AS n FROM cards").get().n, 0);
  read.close();
  assert.deepEqual(await changes(repo), []);
});

test("switching the current Issue releases databases and ignores SQLite sidecars as local changes", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "sqlite switch ")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "working tree");
  const remote = join(dir, "bare.git");
  const git = (cwd, ...args) =>
    execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  git(dir, "init", "-q", "--bare", remote);
  git(dir, "init", "-q", "-b", "main", root);
  git(root, "config", "user.name", "Fixture");
  git(root, "config", "user.email", "fixture@example.test");
  const transport = join(dir, "fixture-ssh");
  await writeFile(
    transport,
    `#!/bin/sh\ncase "$*" in *git-upload-pack*) exec git-upload-pack "$FIXTURE_REMOTE";; *git-receive-pack*) exec git-receive-pack "$FIXTURE_REMOTE";; *) exit 1;; esac\n`,
    { mode: 0o700 },
  );
  process.env.FIXTURE_REMOTE = remote;
  git(root, "config", "core.sshCommand", `"${transport}"`);
  git(root, "remote", "add", "origin", "git@github.com:example/fixture.git");
  const board = "launch.board/board.db";
  await mkdir(join(root, "launch.board"));
  const setup = new DatabaseSync(join(root, board));
  setup.exec("PRAGMA journal_mode=WAL; CREATE TABLE cards(title TEXT)");
  setup.close();
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "Board");
  git(root, "push", "-q", "origin", "HEAD:main", "HEAD:refs/heads/demo-001");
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

  const writer = new DatabaseSync(join(root, board));
  t.after(() => writer.isOpen && writer.close());
  writer.exec("PRAGMA wal_autocheckpoint=0");
  writer.exec("INSERT INTO cards VALUES ('Draft')");
  const switchTo = (changes) =>
    command("local.setCurrentIssue", {
      issueKey: "DEMO-001",
      branch: "demo-001",
      ...(changes ? { changes } : {}),
    });
  await assert.rejects(switchTo("bring"), (e) => e.code === "database_busy");
  assert.equal(git(root, "branch", "--show-current").trim(), "main");
  writer.close();
  assert.equal((await switchTo("bring")).branch, "demo-001");
  const read = new DatabaseSync(join(root, board), { readOnly: true });
  assert.equal(read.prepare("SELECT count(*) AS n FROM cards").get().n, 1);
  read.close();

  git(root, "restore", "--", board);
  // A leftover empty journal is not a local change and does not block a switch.
  await writeFile(join(root, `${board}-journal`), "");
  assert.equal((await command("local.clearCurrentIssue")).branch, "main");
});
