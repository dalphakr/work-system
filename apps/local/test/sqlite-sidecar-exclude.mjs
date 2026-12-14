import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { changes } from "../src/file-operations.ts";
import { Runtime } from "../src/runtime.ts";
import {
  excludeEndMarker,
  excludeStartMarker,
  resolveExcludePath,
  SqliteSidecarExcludes,
  syncRepoSqliteExcludes,
  updateExcludeContent,
} from "../src/sqlite-sidecar-exclude.ts";

function gitSync(cwd, ...args) {
  return execFileSync(
    "git",
    ["-C", cwd, "-c", "core.quotepath=false", ...args],
    {
      encoding: "utf8",
    },
  );
}

async function initRepo(root, repository = "example/board-repo") {
  await mkdir(root, { recursive: true });
  gitSync(root, "init", "-q", "-b", "main");
  gitSync(root, "config", "user.name", "Fixture");
  gitSync(root, "config", "user.email", "fixture@example.test");
  gitSync(root, "config", "commit.gpgsign", "false");
  gitSync(
    root,
    "remote",
    "add",
    "origin",
    `https://github.com/${repository}.git`,
  );
}

function pluginRecord({
  id = randomUUID(),
  name,
  status = "enabled",
  fileTypes = [],
}) {
  return {
    id,
    name,
    displayName: name,
    description: "",
    version: "0.1.0",
    icon: null,
    fileTypes,
    menu: [],
    entrypoints: [],
    runOn: null,
    envKeys: [],
    skillCount: 0,
    csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
    activeReleaseId: randomUUID(),
    latestReleaseId: randomUUID(),
    status,
    addedBy: "owner",
    source: "project",
    canManage: true,
    builtIn: false,
    updateAvailable: false,
  };
}

function countOccurrences(text, needle) {
  return text.split(needle).length - 1;
}

async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await delay(20);
  }
  return predicate();
}

test("updateExcludeContent manages only its marker block, collapses duplicates and preserves outside lines", () => {
  const userBefore = "# default comment\n*.log\n";
  const added = updateExcludeContent(userBefore, ["board"]);
  assert.equal(countOccurrences(added, excludeStartMarker), 1);
  assert.equal(countOccurrences(added, excludeEndMarker), 1);
  assert.ok(added.startsWith(userBefore));
  assert.equal(updateExcludeContent(added, ["board"]), added);

  // Preserve lines both before and after, plus CRLF line endings.
  const crlf =
    "top.tmp\r\n" +
    `${excludeStartMarker}\r\nold\r\n${excludeEndMarker}\r\n` +
    "middle.tmp\r\n" +
    `${excludeStartMarker}\r\nduplicate\r\n${excludeEndMarker}\r\n` +
    "bottom.tmp\r\n";
  const collapsed = updateExcludeContent(crlf, ["company", "board"]);
  assert.equal(countOccurrences(collapsed, excludeStartMarker), 1);
  assert.equal(countOccurrences(collapsed, excludeEndMarker), 1);
  assert.ok(collapsed.startsWith(`top.tmp\r\n${excludeStartMarker}\r\n`));
  assert.ok(
    collapsed.endsWith(`${excludeEndMarker}\r\nmiddle.tmp\r\nbottom.tmp\r\n`),
  );

  // Removing all extensions strips the block and leaves user lines intact.
  assert.equal(updateExcludeContent(added, []), userBefore);
  assert.equal(
    updateExcludeContent(collapsed, []),
    "top.tmp\r\nmiddle.tmp\r\nbottom.tmp\r\n",
  );
  assert.equal(updateExcludeContent("", []), "");

  // An unclosed start marker never causes user lines after it to be deleted.
  const broken = `${excludeStartMarker}\nkeep-me.tmp\n`;
  const repaired = updateExcludeContent(broken, ["board"]);
  assert.ok(repaired.startsWith(broken));
  assert.equal(updateExcludeContent(repaired, []), broken);

  // Append cleanly when the user's file has no trailing newline.
  const noNewline = "*.tmp";
  const appended = updateExcludeContent(noNewline, ["board"]);
  assert.ok(appended.startsWith(`*.tmp\n${excludeStartMarker}\n`));
});

test("connecting a folder hides SQLite sidecars from git status and git add -A, handles updates and offline errors", async (t) => {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "cf27 sqlite exclude ")),
  );
  const prevDataDir = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  const dataDir = join(dir, "local-data");
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dataDir;

  const repo = join(dir, "repo");
  const repository = "example/board-repo";
  const projectId = randomUUID();
  const workspaceId = randomUUID();
  const accountId = "owner";
  await initRepo(repo, repository);

  const excludeFile = join(repo, ".git", "info", "exclude");
  const userExclude =
    "# user custom exclude\n.DS_Store\n# keep this line exact\nscratch/\n";
  await writeFile(excludeFile, userExclude);

  let serverOnline = true;
  let installedPlugins = [
    pluginRecord({
      name: "markdown",
      status: "enabled",
      fileTypes: [
        { extension: "md", kind: "file", name: "Markdown", required: [] },
      ],
    }),
    pluginRecord({
      name: "board",
      status: "enabled",
      fileTypes: [
        {
          extension: "board",
          kind: "folder",
          name: "Board",
          required: ["board.db"],
        },
      ],
    }),
    pluginRecord({
      name: "disabled-ext",
      status: "disabled",
      fileTypes: [
        {
          extension: "secret",
          kind: "folder",
          name: "Secret",
          required: ["data.db"],
        },
      ],
    }),
  ];

  const server = createServer(async (req, res) => {
    for await (const _chunk of req) {
      // Drain request body.
    }
    const name = req.url?.split("/").at(-1);
    if (!serverOnline) {
      res.writeHead(503, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          error: { code: "unavailable", message: "offline" },
        }),
      );
      return;
    }
    if (name === "plugin.list") {
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ plugins: installedPlugins }));
      return;
    }
    if (name === "me.get") {
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          member: { id: accountId, name: "Owner", email: "owner@example.test" },
          workspace: { id: workspaceId },
        }),
      );
      return;
    }
    if (name === "projects.get") {
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          id: projectId,
          repository,
          role: "member",
          access: "granted",
          archived: false,
        }),
      );
      return;
    }
    res
      .writeHead(404, { "Content-Type": "application/json" })
      .end(
        JSON.stringify({ error: { code: "not_found", message: "unknown" } }),
      );
  });
  await new Promise((resolveListen) =>
    server.listen(0, "127.0.0.1", resolveListen),
  );
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;

  const runtime = new Runtime();
  t.after(async () => {
    await runtime.shutdown();
    server.closeAllConnections();
    await new Promise((resolveClose) => server.close(resolveClose));
    if (prevDataDir === undefined)
      delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = prevDataDir;
    await rm(dir, { recursive: true, force: true });
  });

  await runtime.parent({
    type: "bind",
    accountId,
    workspaceId,
    serverOrigin: origin,
    sessionCookie: "session=owner",
  });

  const connect = async () => {
    const { grantId } = await runtime.parent({ type: "folder", path: repo });
    return runtime.command("local.connectFolder", {
      projectId,
      grantId,
      method: "existing",
      repository,
      defaultBranch: "main",
      expectedMemberId: accountId,
      expectedWorkspaceId: workspaceId,
    });
  };

  assert.deepEqual(await connect(), { connected: true });

  // Managed block exists, outside user lines are unchanged, no .gitignore created.
  const afterConnect = await readFile(excludeFile, "utf8");
  assert.ok(afterConnect.startsWith(userExclude));
  assert.equal(countOccurrences(afterConnect, excludeStartMarker), 1);
  assert.equal(countOccurrences(afterConnect, excludeEndMarker), 1);
  assert.match(afterConnect, /\[bB\]\[oO\]\[aA\]\[rR\]\[dD\]/);
  assert.doesNotMatch(afterConnect, /\[sS\]\[eE\]\[cC\]\[rR\]\[eE\]\[tT\]/);
  assert.doesNotMatch(afterConnect, /\[mM\]\[dD\]/);
  await assert.rejects(stat(join(repo, ".gitignore")));

  // 22.5 scenario: docs/출시.board/board.db open in WAL mode with -wal and -shm.
  const boardDir = join(repo, "docs", "출시.board");
  await mkdir(boardDir, { recursive: true });
  const boardRel = "docs/출시.board/board.db";
  const db = new DatabaseSync(join(repo, boardRel));
  t.after(() => db.isOpen && db.close());
  db.exec(
    "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE cards(title TEXT); INSERT INTO cards VALUES ('Launch');",
  );
  await writeFile(join(repo, `${boardRel}-journal`), "hot");
  // Verify -wal and -shm actually exist on disk.
  await stat(join(repo, `${boardRel}-wal`));
  await stat(join(repo, `${boardRel}-shm`));

  const statusBeforeAdd = gitSync(
    repo,
    "status",
    "--short",
    "--untracked-files=all",
  ).trim();
  assert.equal(statusBeforeAdd, `?? ${boardRel}`);
  assert.doesNotMatch(statusBeforeAdd, /board\.db-(?:wal|shm|journal)/);

  gitSync(repo, "add", "-A");
  const staged = gitSync(repo, "diff", "--cached", "--name-only")
    .trim()
    .split("\n");
  assert.deepEqual(staged, [boardRel]);
  assert.equal(
    gitSync(repo, "status", "--short", "--untracked-files=all").trim(),
    `A  ${boardRel}`,
  );

  // Case-insensitive extension matching even when core.ignorecase=false,
  // while non-custom folders and bare "-wal" are NOT ignored.
  gitSync(repo, "config", "core.ignorecase", "false");
  assert.equal(
    gitSync(repo, "check-ignore", "--", "docs/출시.BOARD/board.db-wal").trim(),
    "docs/출시.BOARD/board.db-wal",
  );
  assert.throws(() =>
    gitSync(repo, "check-ignore", "--", "docs/출시.board/-wal"),
  );
  assert.throws(() =>
    gitSync(repo, "check-ignore", "--", "docs/plain/board.db-wal"),
  );

  // Commit board.db, then write WAL-only edits: changes(repo) must still
  // checkpoint the ignored -wal and surface board.db as modified.
  await rm(join(repo, `${boardRel}-journal`));
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  gitSync(repo, "add", "--", boardRel);
  gitSync(repo, "commit", "-q", "-m", "Add board");
  db.exec("INSERT INTO cards VALUES ('Second card')");
  assert.equal(
    gitSync(repo, "status", "--short", "--untracked-files=all").trim(),
    "",
  );
  assert.deepEqual(await changes(repo), [
    { path: boardRel, status: "modified" },
  ]);
  db.close();

  // Re-connecting produces no duplicate block and does not rewrite when unchanged.
  const past = new Date(Date.now() - 10_000);
  await utimes(excludeFile, past, past);
  const beforeMtime = (await stat(excludeFile)).mtimeMs;
  assert.deepEqual(await connect(), { connected: true });
  assert.equal(await readFile(excludeFile, "utf8"), afterConnect);
  assert.equal((await stat(excludeFile)).mtimeMs, beforeMtime);

  // Adding a second folder plugin (and one in error state) updates the single block.
  installedPlugins = [
    ...installedPlugins,
    pluginRecord({
      name: "crm",
      status: "error",
      fileTypes: [
        {
          extension: "company",
          kind: "folder",
          name: "Company",
          required: ["profile.json"],
        },
      ],
    }),
  ];
  assert.deepEqual(
    await runtime.command("local.plugin.syncExcludes", {
      expectedMemberId: accountId,
      expectedWorkspaceId: workspaceId,
    }),
    { synced: true },
  );
  const withCompany = await readFile(excludeFile, "utf8");
  assert.equal(countOccurrences(withCompany, excludeStartMarker), 1);
  assert.match(withCompany, /\[bB\]\[oO\]\[aA\]\[rR\]\[dD\]/);
  assert.match(withCompany, /\[cC\]\[oO\]\[mM\]\[pP\]\[aA\]\[nN\]\[yY\]/);
  assert.ok(withCompany.startsWith(userExclude));

  // Server lookup failure (offline) preserves the existing block and never fails connectFolder.
  serverOnline = false;
  assert.deepEqual(
    await runtime.command("local.plugin.syncExcludes", {
      expectedMemberId: accountId,
      expectedWorkspaceId: workspaceId,
    }),
    { synced: false },
  );
  assert.equal(await readFile(excludeFile, "utf8"), withCompany);
  assert.deepEqual(await connect(), { connected: true });
  assert.equal(await readFile(excludeFile, "utf8"), withCompany);

  // Dev plugin loadDev adds its folder extension, unloadDev removes it.
  serverOnline = true;
  installedPlugins = [];
  assert.deepEqual(
    await runtime.command("local.plugin.syncExcludes", {
      expectedMemberId: accountId,
      expectedWorkspaceId: workspaceId,
    }),
    { synced: true },
  );
  assert.equal(await readFile(excludeFile, "utf8"), userExclude);

  const crmDir = join(repo, "crm-plugin");
  await cp(
    new URL("../skills/work-system-plugin/examples/crm/", import.meta.url),
    crmDir,
    { recursive: true },
  );
  const loaded = await runtime.command("local.plugin.loadDev", {
    projectId,
    path: "crm-plugin",
    expectedMemberId: accountId,
    expectedWorkspaceId: workspaceId,
  });
  const afterDevLoad = await readFile(excludeFile, "utf8");
  assert.equal(countOccurrences(afterDevLoad, excludeStartMarker), 1);
  assert.match(afterDevLoad, /\[cC\]\[oO\]\[mM\]\[pP\]\[aA\]\[nN\]\[yY\]/);

  await runtime.command("local.plugin.unloadDev", {
    pluginId: loaded.id,
    expectedMemberId: accountId,
    expectedWorkspaceId: workspaceId,
  });
  assert.equal(await readFile(excludeFile, "utf8"), userExclude);
});

test("bind creates the exclude section for folders connected before this change, worktrees and missing info dirs", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "cf27 bind ")));
  const prevDataDir = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  const dataDir = join(dir, "local-data");
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dataDir;

  const mainRepo = join(dir, "main-repo");
  const worktreeRepo = join(dir, "wt-repo");
  const repository = "example/preconnected";
  const accountId = "owner";
  const workspaceId = randomUUID();
  await initRepo(mainRepo, repository);
  await writeFile(join(mainRepo, "README.md"), "hello\n");
  gitSync(mainRepo, "add", ".");
  gitSync(mainRepo, "commit", "-q", "-m", "Init");
  gitSync(mainRepo, "worktree", "add", "-q", "-b", "wt-branch", worktreeRepo);

  // Remove .git/info entirely to verify missing info directory creation.
  await rm(join(mainRepo, ".git", "info"), { recursive: true, force: true });

  const server = createServer(async (req, res) => {
    for await (const _chunk of req) {
      // Drain request body.
    }
    const name = req.url?.split("/").at(-1);
    if (name === "plugin.list") {
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          plugins: [
            pluginRecord({
              name: "board",
              status: "enabled",
              fileTypes: [
                {
                  extension: "board",
                  kind: "folder",
                  name: "Board",
                  required: ["board.db"],
                },
              ],
            }),
          ],
        }),
      );
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" }).end("{}");
  });
  await new Promise((resolveListen) =>
    server.listen(0, "127.0.0.1", resolveListen),
  );
  const origin = `http://127.0.0.1:${server.address().port}`;

  const runtimes = [];
  t.after(async () => {
    for (const rt of runtimes) await rt.shutdown();
    server.closeAllConnections();
    await new Promise((resolveClose) => server.close(resolveClose));
    if (prevDataDir === undefined)
      delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = prevDataDir;
    await rm(dir, { recursive: true, force: true });
  });

  // First bind without sessionCookie to create the mapping on disk without writing exclude
  // (simulating a folder connected before CF-27).
  const initial = new Runtime();
  runtimes.push(initial);
  await initial.parent({
    type: "bind",
    accountId,
    workspaceId,
    serverOrigin: origin,
  });
  const grant = await initial.parent({ type: "folder", path: worktreeRepo });
  await initial.command("local.connectFolder", {
    projectId: "p1",
    grantId: grant.grantId,
    method: "existing",
    repository,
    defaultBranch: "main",
    expectedMemberId: accountId,
    expectedWorkspaceId: workspaceId,
  });
  await initial.shutdown();

  const expectedExclude = await resolveExcludePath(worktreeRepo);
  assert.equal(expectedExclude, join(mainRepo, ".git", "info", "exclude"));
  await assert.rejects(stat(expectedExclude));

  // New session binds with existing mapping -> bind automatically writes .git/info/exclude.
  const next = new Runtime();
  runtimes.push(next);
  await next.parent({
    type: "bind",
    accountId,
    workspaceId,
    serverOrigin: origin,
    sessionCookie: "session=owner",
  });

  const content = await waitFor(() =>
    readFile(expectedExclude, "utf8").catch(() => null),
  );
  assert.ok(
    content,
    "expected bind to create .git/info/exclude for pre-connected worktree",
  );
  assert.equal(countOccurrences(content, excludeStartMarker), 1);
  assert.match(content, /\[bB\]\[oO\]\[aA\]\[rR\]\[dD\]/);

  // Later syncs from the same bind (the first WebSocket connection) would rewrite the section with
  // only "board" and race the writes below, so let the runtime drain them first.
  await next.shutdown();

  // Concurrent writes to the same exclude file serialize cleanly with no leftover temp files.
  await Promise.all([
    syncRepoSqliteExcludes(mainRepo, ["board"]),
    syncRepoSqliteExcludes(worktreeRepo, ["board", "company"]),
    syncRepoSqliteExcludes(mainRepo, ["board", "company"]),
  ]);
  const finalExclude = await readFile(expectedExclude, "utf8");
  assert.equal(countOccurrences(finalExclude, excludeStartMarker), 1);
  // Each call resolves the exclude path with git before it takes the file lock, so the calls can
  // enter the lock in any order. The file must still hold exactly one complete write.
  assert.ok(
    [
      updateExcludeContent(content, ["board"]),
      updateExcludeContent(content, ["board", "company"]),
    ].includes(finalExclude),
    finalExclude,
  );
  const infoEntries = await readdir(dirname(expectedExclude));
  assert.deepEqual(infoEntries, ["exclude"]);
});

test("a failed plugin lookup is retried without another sync request", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "ws-sqlite-retry-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  await initRepo(root);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const calls = [];
  const excludes = new SqliteSidecarExcludes({
    projects: { listMappings: async () => [{ root }] },
    post: async (name) => {
      calls.push(name);
      if (calls.length === 1) throw new Error("503 Service Unavailable");
      return {
        plugins: [
          pluginRecord({
            name: "board",
            fileTypes: [
              {
                extension: "board",
                kind: "folder",
                name: "Board",
                required: ["board.db"],
              },
            ],
          }),
        ],
      };
    },
    devExtensions: () => [],
    signal: controller.signal,
    retryAfterMs: 30,
  });

  assert.deepEqual(await excludes.sync(), { synced: false });
  const excludeFile = await resolveExcludePath(root);
  const written = await waitFor(async () => {
    const text = await readFile(excludeFile, "utf8").catch(() => "");
    return text.includes(excludeStartMarker) ? text : undefined;
  });
  assert.ok(written, "the retry writes the exclude block");
  assert.match(written, /\[bB\]\[oO\]\[aA\]\[rR\]\[dD\]/);
  assert.deepEqual(calls, ["plugin.list", "plugin.list"]);

  // A successful lookup stops further retries.
  await delay(100);
  assert.equal(calls.length, 2);
});
