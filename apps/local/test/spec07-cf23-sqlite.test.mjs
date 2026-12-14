import assert from "node:assert/strict";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { pluginCommands } from "@work-system/protocol/plugins";
import { LocalError } from "../src/http.ts";
import { git } from "../src/lifetime.ts";
import { Runtime } from "../src/runtime.ts";
import { closeSqliteConnections } from "../src/sqlite-connections.ts";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const memberId = "22222222-2222-4222-8222-222222222222";
const projectId = "33333333-3333-4333-8333-333333333333";
// A device view's ID is a signed token, longer than a record ID.
const workingViewId = `device-view.${"4".repeat(900)}`;
const pinnedViewId = "44444444-4444-4444-8444-444444444442";
const rootUri = "ws-file://BRD/launch.board";
const dbUri = rootUri + "/board.db";

// 07 completion 22 (PD-66): the example Board package is the plugin under test.
const boardExample = new URL(
  "../skills/work-system-plugin/examples/board/",
  import.meta.url,
);

test("07 CF-23 and CF-25: a File view queries and writes SQLite files inside its custom file", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ws-spec07-cf23-")));
  const root = join(dir, "repo");
  const pluginDir = join(root, "plugins", "board");
  const boardDir = join(root, "launch.board");
  const dbFile = join(boardDir, "board.db");
  const before = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "device");
  const runtime = new Runtime("http://localhost");
  t.after(async () => {
    runtime.close();
    if (before === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = before;
    await rm(dir, { recursive: true, force: true });
  });

  await git(dir, "init", "-b", "main", root);
  await git(
    root,
    "remote",
    "add",
    "origin",
    "git@github.com:fixture/board.git",
  );
  await cp(boardExample, pluginDir, { recursive: true });
  await mkdir(boardDir, { recursive: true });
  const seed = new DatabaseSync(dbFile);
  seed.exec(
    "PRAGMA journal_mode = WAL; CREATE TABLE cards (id INTEGER PRIMARY KEY, title TEXT NOT NULL, \"column\" TEXT NOT NULL, position INTEGER NOT NULL); INSERT INTO cards VALUES (1, 'Committed', 'Todo', 0);",
  );
  seed.close();
  await git(root, "add", ".");
  await git(
    root,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "Initial",
  );
  const headSha = (await git(root, "rev-parse", "HEAD")).trim();

  await runtime.parent({
    type: "bind",
    serverOrigin: "http://localhost",
    sessionCookie: "member=owner",
    accountId: memberId,
  });
  runtime.sync.post = async (name, input) => {
    if (name === "me.get")
      return {
        workspace: { id: workspaceId, name: "Test" },
        member: {
          id: memberId,
          name: "Owner",
          email: "owner@example.test",
          role: "owner",
        },
      };
    if (name === "projects.get")
      return {
        id: projectId,
        repository: "fixture/board",
        role: "owner",
        archived: false,
        access: "granted",
      };
    if (name === pluginCommands.bindDevView.name) {
      const viewId = input.ref ? pinnedViewId : workingViewId;
      return {
        viewId,
        hostContext: {
          path: "/",
          theme: "light",
          displayMode: "fullscreen",
          workspace: { id: workspaceId, name: "Test" },
          member: { id: memberId, name: "Owner", email: "owner@example.test" },
          file: {
            projectId,
            path: "launch.board",
            name: "launch.board",
            resourceUri: rootUri,
            folder: true,
            writable: !input.ref,
          },
        },
      };
    }
    if (name === pluginCommands.viewStatus.name)
      return {
        state: "active",
        writable: true,
        canComment: true,
        attachment: false,
      };
    if (
      name === pluginCommands.closeView.name ||
      name === pluginCommands.finishWrite.name
    )
      return { ok: true };
    // No installed packages, so the dev Board's .board extension alone
    // decides the .git/info/exclude block (07 CF-27).
    if (name === pluginCommands.list.name) return { plugins: [] };
    if (name === pluginCommands.verifyView.name) {
      const pinned = input.viewId === pinnedViewId;
      return {
        workspaceId,
        memberId,
        projectId,
        fileSource: "local",
        ref: pinned ? headSha : null,
        writable: !pinned,
        resourceUri: input.uri,
        filePath: decodeURIComponent(input.uri.slice("ws-file://BRD/".length)),
        ...(!pinned && { writeRoot: { uri: rootUri, kind: "folder" } }),
      };
    }
    throw new LocalError("not_found", "Unexpected command " + name, 404);
  };
  await runtime.projects.command("local.connectFolder", {
    projectId,
    repository: "fixture/board",
    defaultBranch: "main",
    method: "existing",
    ...(await runtime.projects.grant(root)),
  });
  const loaded = await runtime.command("local.plugin.loadDev", {
    projectId,
    path: "plugins/board",
  });
  const open = (ref) =>
    runtime.command("local.plugin.open", {
      pluginId: loaded.id,
      entrypoint: "file",
      projectId,
      filePath: "launch.board",
      fileSource: "local",
      ...(ref && { ref }),
    });
  const working = await open();
  assert.equal(working.viewId, workingViewId);
  const query = (sql, params, viewId = workingViewId, uri = dbUri) =>
    runtime.command("local.customFile.sqliteQuery", {
      viewId,
      uri,
      sql,
      ...(params && { params }),
    });
  const exec = (sql, params, viewId = workingViewId, uri = dbUri) =>
    runtime.command("local.customFile.sqliteExec", {
      viewId,
      uri,
      sql,
      ...(params && { params }),
    });
  const rejects = (promise, code, message) =>
    assert.rejects(promise, (error) => {
      assert.equal(error.code, code);
      if (message) assert.match(error.message, message);
      return true;
    });
  const stamp = async () =>
    (
      await runtime.command("local.customFile.sqliteStamp", {
        viewId: workingViewId,
        uri: rootUri,
      })
    ).stamp;

  // Several statements commit as one transaction, with ? split per statement.
  const first = await stamp();
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.deepEqual(
    await exec(
      "INSERT INTO cards (title, \"column\", position) VALUES (?, 'Todo', 1); INSERT INTO cards (title, \"column\", position) VALUES (?, 'Done', 2);",
      ["Write; the plan", "Ship"],
    ),
    { changes: 2 },
  );
  assert.deepEqual(
    await query(
      'SELECT id, title, "column" FROM cards WHERE id > :after ORDER BY id',
      { after: 1 },
    ),
    {
      columns: ["id", "title", "column"],
      rows: [
        [2, "Write; the plan", "Todo"],
        [3, "Ship", "Done"],
      ],
    },
  );
  const disk = new DatabaseSync(dbFile, { readOnly: true });
  assert.equal(disk.prepare("SELECT count(*) AS n FROM cards").get().n, 3);
  disk.close();
  assert.notEqual(await stamp(), first);

  // A failing statement rolls back the earlier ones with SQLite's own message.
  await rejects(
    exec(
      "UPDATE cards SET \"column\" = 'Done'; INSERT INTO missing VALUES (1);",
    ),
    "invalid_input",
    /no such table: missing/,
  );
  assert.deepEqual(
    (await query("SELECT count(*) FROM cards WHERE \"column\" = 'Done'")).rows,
    [[1]],
  );

  // ATTACH, extension loading, transaction control and writes through query are refused.
  await rejects(
    exec("ATTACH DATABASE '/tmp/x.db' AS x"),
    "invalid_input",
    /ATTACH/,
  );
  await rejects(query("select 1; attach 'x' as y"), "invalid_input");
  await rejects(query("SELECT load_extension('libfoo')"), "invalid_input");
  await rejects(exec("BEGIN; DELETE FROM cards; COMMIT;"), "invalid_input");
  await rejects(query("DELETE FROM cards"), "invalid_input", /readonly/);
  await rejects(query("SELECT 1; SELECT 2"), "invalid_input");
  // A trigger body keeps its semicolons inside one statement. Like SQLite's
  // changes(), the count leaves out rows changed by the trigger.
  assert.deepEqual(
    await exec(
      "CREATE TRIGGER stamp AFTER INSERT ON cards BEGIN UPDATE cards SET position = position + 10 WHERE id = new.id; END; INSERT INTO cards (title, \"column\", position) VALUES ('T', 'Todo', 0)",
    ),
    { changes: 1 },
  );
  assert.deepEqual(
    (await query("SELECT position FROM cards WHERE title = 'T'")).rows,
    [[10]],
  );

  // Only files inside the linked custom file, and only SQLite files.
  await rejects(
    query(
      "SELECT 1",
      undefined,
      workingViewId,
      "ws-file://BRD/other.board/board.db",
    ),
    "forbidden",
  );
  await rejects(
    query("SELECT 1", undefined, workingViewId, rootUri + "/plugin.json"),
    "not_found",
  );
  await writeFile(join(boardDir, "notes.txt"), "plain");
  await rejects(
    query("SELECT 1", undefined, workingViewId, rootUri + "/notes.txt"),
    "invalid_input",
    /isn't a SQLite database/,
  );

  // A pinned commit reads its own copy and never writes.
  const pinned = await open(headSha);
  assert.equal(pinned.viewId, pinnedViewId);
  assert.deepEqual(
    (
      await query(
        "SELECT title FROM cards ORDER BY id",
        undefined,
        pinnedViewId,
      )
    ).rows,
    [["Committed"]],
  );
  await rejects(
    exec("DELETE FROM cards", undefined, pinnedViewId),
    "read_only",
  );

  // 07 22.4 (CF-24): archive_done runs in the device plugin on the working copy's board.db.
  const board = { name: "launch.board", resourceUri: rootUri };
  await exec("UPDATE cards SET \"column\" = 'Done' WHERE title = 'T'");
  const archived = await runtime.command("local.plugin.callTool", {
    viewId: workingViewId,
    name: "archive_done",
    arguments: { file: board },
  });
  assert.notEqual(archived.isError, true, JSON.stringify(archived));
  assert.deepEqual(
    (await query("SELECT count(*) FROM cards WHERE \"column\" = 'Done'")).rows,
    [[0]],
  );
  // A pinned commit's call gets no path, so nothing is archived.
  await exec("UPDATE cards SET \"column\" = 'Done' WHERE title = 'T'").catch(
    () => undefined,
  );
  await exec(
    "INSERT INTO cards (title, \"column\", position) VALUES ('Later', 'Done', 20)",
  );
  const pinnedArchive = await runtime
    .command("local.plugin.callTool", {
      viewId: pinnedViewId,
      name: "archive_done",
      arguments: {
        file: { ...board, resourceUri: `${rootUri}?ref=${headSha}` },
      },
    })
    .catch((error) => ({ isError: true, code: error.code }));
  assert.equal(pinnedArchive.isError, true);
  assert.deepEqual(
    (await query("SELECT count(*) FROM cards WHERE \"column\" = 'Done'")).rows,
    [[1]],
  );

  // 07 22.5 (CF-27): the WAL sidecars stay out of git status and git add -A.
  const excludeFile = join(root, ".git", "info", "exclude");
  for (let tries = 0; tries < 50; tries++) {
    const written = await readFile(excludeFile, "utf8").catch(() => "");
    if (written.includes("board.db-wal") || written.includes(".board")) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const watcher = new DatabaseSync(dbFile);
  watcher.exec("PRAGMA journal_mode = WAL");
  watcher.prepare("SELECT count(*) FROM cards").get();
  const status = await git(root, "status", "--short", "--untracked-files=all");
  assert.match(status, /launch\.board\/board\.db$/m);
  assert.doesNotMatch(status, /board\.db-(wal|shm)/);
  await git(root, "add", "-A");
  assert.doesNotMatch(
    await git(root, "diff", "--cached", "--name-only"),
    /board\.db-(wal|shm)/,
  );
  watcher.close();

  // A branch switch or a discard closes a running call before Git touches the file.
  const slow = query(
    "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 500000000) SELECT count(*) FROM c",
  );
  await new Promise((resolve) => setTimeout(resolve, 500));
  await closeSqliteConnections(root);
  await rejects(slow, "conflict", /connection was closed/);
});
