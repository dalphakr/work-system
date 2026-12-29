import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { tabletGit } from "../src/ipad/git/operations.ts";

const projectId = "example";
const member = "018fc292-dccf-7123-a579-0e05c5a0f2b3";
const identity = {
  repository: "example/project",
  projectId,
  memberId: member,
  workspaceId: "team",
  defaultBranch: "main",
  origin: "https://workspace.example.test",
};
const access = {
  identity,
  author: { name: "Test Author", email: "author@example.test" },
  lease: "test-only",
  writable: true,
};
const pkt = (value) =>
  Buffer.from((value.length + 4).toString(16).padStart(4, "0") + value);
async function fixture(t) {
  const root = await fs.mkdtemp(
    join(process.env.RUN || tmpdir(), "git-fixture-"),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = join(root, "source"),
    disk = join(root, "tablet"),
    remote = join(root, "bare.git");
  await fs.mkdir(source);
  await fs.mkdir(disk);
  const environment = {
    PATH: process.env.PATH,
    HOME: root,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: "file",
  };
  const run = (cwd, ...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.test",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      {
        cwd,
        env: environment,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
      },
    ).trimEnd();
  const git = (...args) => run(source, ...args);
  const client = (...args) => run(join(disk, "repo"), ...args);
  const write = (path, data) => fs.writeFile(join(disk, "repo", path), data);
  git("init", "-q", "-b", "main");
  await fs.mkdir(join(source, "docs"));
  await fs.writeFile(join(source, "docs", "서울.md"), "Original\n");
  await fs.writeFile(join(source, "notes.txt"), "Notes\n");
  await fs.writeFile(join(source, ".gitignore"), "*.ignored\n");
  git("add", ".");
  git("commit", "-qm", "Initial");
  git("clone", "-q", "--bare", source, remote);
  git("remote", "add", "origin", remote);
  const state = { writable: true, requests: [], offline: false };
  const file = (path) => {
    assert.match(path, /^\/(?!.*(?:\/|\b)\.\.(\/|$))/);
    return join(disk, path);
  };
  async function io(body) {
    const { op, path, mode, exclusive } = body;
    const name = file(path);
    if (state.fail?.(body)) throw Object.assign(new Error(), { code: "EIO" });
    switch (op) {
      case "stat":
      case "lstat": {
        const s = await fs.lstat(name);
        assert.ok(!s.isSymbolicLink());
        return { ...s, type: s.isFile() ? "file" : "directory" };
      }
      case "readFile":
        return (await fs.readFile(name)).toString("base64");
      case "writeFile": {
        await fs.writeFile(name, Buffer.from(body.data, "base64"), {
          mode: mode & 0o111 ? 0o700 : 0o600,
          flag: exclusive ? "wx" : "w",
        });
        return null;
      }
      case "rename": {
        if (exclusive && (await fs.lstat(file(body.to)).catch(() => null)))
          throw Object.assign(new Error(), { code: "EEXIST" });
        await fs.rename(name, file(body.to));
        return null;
      }
      case "readdir":
        return fs.readdir(name);
      case "mkdir":
      case "unlink":
      case "rmdir":
        await fs[op](name);
        return null;
      default:
        throw new Error("Unexpected disk operation");
    }
  }
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const body = JSON.parse(options.body);
    if (url === "/__ipad/checkout") {
      assert.equal(body.projectId, projectId);
      return Response.json({
        value: {
          ...access,
          identity: state.identity ?? identity,
          writable: state.writable,
        },
      });
    }
    assert.equal(body.lease, access.lease);
    if (url === "/__ipad/disk") {
      try {
        return Response.json({ value: await io(body) });
      } catch (e) {
        if (!e.code || e.code === "ERR_ASSERTION") throw e;
        return Response.json({
          error: { code: e.code, message: "Disk request failed." },
        });
      }
    }
    // The only transport in this test is a local stateless Git subprocess.
    assert.equal(url, "/__ipad/git");
    assert.deepEqual(
      Object.keys(body).sort(),
      body.method === "POST"
        ? ["data", "lease", "method", "service"]
        : ["lease", "method", "service"],
    );
    const { service, method } = body;
    assert.ok(["git-upload-pack", "git-receive-pack"].includes(service));
    state.requests.push(service);
    if (state.offline) throw Error("Do not expose secret-transport-data");
    const advertise = method === "GET";
    const output = execFileSync(
      "git",
      [
        service.slice(4),
        "--stateless-rpc",
        ...(advertise ? ["--advertise-refs"] : []),
        remote,
      ],
      {
        cwd: root,
        env: environment,
        input: Buffer.from(body.data ?? "", "base64"),
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    if (!advertise && service === "git-receive-pack" && state.losePush)
      throw new Error("lost reply");
    return new Response(
      advertise
        ? Buffer.concat([
            pkt(`# service=${service}\n`),
            Buffer.from("0000"),
            output,
          ])
        : output,
      {
        headers: {
          "Content-Type":
            "application/x-" +
            service +
            (advertise ? "-advertisement" : "-result"),
        },
      },
    );
  });
  return {
    source,
    disk,
    git,
    client,
    write,
    state,
    server: (...args) => run(remote, ...args),
  };
}

test("clones a real Git repository over the leased smart HTTP route", async (t) => {
  const { client, git } = await fixture(t);
  await op("connectFolder", { method: "clone", taskId: crypto.randomUUID() });
  assert.equal(client("rev-parse", "HEAD"), git("rev-parse", "HEAD"));
  assert.equal(
    client("remote", "get-url", "origin"),
    "https://github.com/example/project.git",
  );
  assert.equal(client("status", "--porcelain"), "");
  client("fsck", "--strict");
});

const op = (name, data = {}, reserve) =>
  tabletGit(
    `local.${name}`,
    {
      projectId,
      expectedMemberId: member,
      expectedWorkspaceId: "team",
      ...data,
    },
    undefined,
    reserve,
  );
const path = "docs/서울.md";
const branch = "issue/qa-7";
const pr = "018fc292-dccf-7123-a579-0e05c5a0f2b4";
const selection = { branch, paths: [path], message: "Edit document" };

test("offline commits only selected paths, then pushes the original local SHA", async (t) => {
  const f = await fixture(t);
  await op("clone");
  f.state.offline = true;
  const count = f.state.requests.length;
  await op("createBranch", { branch });
  await f.write(path, "Draft\n");
  await f.write("other.txt", "Unselected\n");
  await f.write("secret.ignored", "Ignored");
  const old = f.client("rev-parse", "HEAD");
  await assert.rejects(
    op("commit", { ...selection, expectedHeadSha: "0".repeat(40) }),
    { code: "changes_changed" },
  );
  await assert.rejects(
    op("commit", { ...selection, paths: ["secret.ignored"] }),
    { code: "changes_changed" },
  );
  const { sha } = await op("commit", selection);
  assert.notEqual(old, sha);
  assert.equal(f.client("show", `${sha}:${path}`), "Draft");
  assert.equal(f.client("status", "--porcelain"), "?? other.txt");
  assert.equal(f.state.requests.length, count);
  await assert.rejects(
    op("push", { branch }),
    (e) => e.code === "push_failed" && !e.message.includes("secret"),
  );
  assert.equal(f.client("rev-parse", "HEAD"), sha);
  f.state.offline = false;
  assert.equal((await op("push", { branch })).sha, sha);
  assert.equal(f.server("rev-parse", branch), sha);
  assert.equal((await op("repo.getStatus")).unpushed, 0);
  assert.ok((await op("branches")).remote.includes(branch));
  f.client("fsck", "--strict");
});

test("a saved issue, a dirty switch, a failed checkout and a reconnect preserve edits", async (t) => {
  const f = await fixture(t);
  f.git("switch", "-qc", branch);
  await fs.writeFile(join(f.source, path), "Issue\n");
  f.git("commit", "-qam", "Update issue");
  f.git("push", "-q", "origin", branch);
  await op("repo.link", { method: "clone" });
  await f.write(path, "Personal\n");
  await f.write("untitled", "Unsaved");
  const input = { branch, issueKey: "QA-7" };
  await assert.rejects(op("repo.setCurrentIssue", input), {
    code: "local_changes_present",
  });
  await assert.rejects(
    op("repo.setCurrentIssue", { ...input, changes: "bring" }),
    { code: "conflict" },
  );
  const read = () => fs.readFile(join(f.disk, "repo", path), "utf8");
  f.state.fail = (b) =>
    b.op === "rename" &&
    b.to === "/repo/.git/index" &&
    b.path.includes("/new-");
  await assert.rejects(
    op("repo.setCurrentIssue", { ...input, changes: "leave" }),
  );
  assert.equal(await read(), "Personal\n");
  assert.equal(f.client("branch", "--show-current"), "main");
  f.state.fail = null;
  await op("repo.setCurrentIssue", { ...input, changes: "leave" });
  assert.equal(await read(), "Issue\n");
  assert.equal(f.client("status", "--porcelain"), "");
  await op("repo.clearCurrentIssue");
  assert.equal(await read(), "Personal\n");
  assert.equal(
    await fs.readFile(join(f.disk, "repo", "untitled"), "utf8"),
    "Unsaved",
  );
  await op("repo.unlink");
  await assert.rejects(op("clone"));
  await op("link", { method: "existing" });
  assert.equal(await read(), "Personal\n");
  await op("discard", { branch: "main", path });
  assert.equal(await read(), "Original\n");
});

test("prepared publication binds identity and selection and retries a failed push only", async (t) => {
  const f = await fixture(t);
  await op("clone");
  await op("createBranch", { branch });
  await f.write(path, "PR text\n");
  const request = { ...selection, threadId: pr };
  const prepared = await op("preparePullCommit", request);
  f.state.identity = { ...identity, origin: "https://moved.example.test" };
  await assert.rejects(op("preparePullCommit", request), {
    code: "changes_changed",
  });
  // Native storageOrigin is issued only after the server identity proof succeeds.
  f.state.identity.storageOrigin = identity.origin;
  assert.equal((await op("preparePullCommit", request)).sha, prepared.sha);
  await assert.rejects(
    op("preparePullCommit", { ...request, message: "Changed" }),
    { code: "changes_changed" },
  );
  await assert.rejects(
    op("pushPullCommit", { threadId: pr, expectedMemberId: "other" }),
    { code: "wrong_account" },
  );
  f.state.offline = true;
  await assert.rejects(op("pushPullCommit", { threadId: pr }));
  f.state.offline = false;
  await f.write(path, "Later edit");
  await op("pushPullCommit", { threadId: pr });
  assert.equal(f.server("show", `${branch}:${path}`), "PR text");
  assert.equal(f.client("rev-parse", "HEAD"), prepared.sha);
  const next = { ...request, threadId: crypto.randomUUID() };
  await assert.rejects(op("preparePrivatePullCommit", next), {
    code: "account_required",
  });
  const reserve = async (values) => {
    assert.equal(values.branch, branch);
    return { published: false, publicationId: "a".repeat(64) };
  };
  await op("preparePrivatePullCommit", next, reserve);
  await assert.rejects(op("pushPullCommit", next), { code: "changes_changed" });
  await op("pushPrivatePullCommit", next, reserve);
  assert.equal(f.server("show", `${branch}:${path}`), "Later edit");
});

test("unsafe trees and partial clones are never installed", async (t) => {
  const f = await fixture(t);
  f.state.fail = (b) => b.op === "writeFile" && b.path.endsWith(".idx");
  await assert.rejects(op("clone"));
  assert.deepEqual(await fs.readdir(f.disk), []);
  f.state.fail = null;
  await fs.symlink("../notes.txt", join(f.source, "docs", "link"));
  f.git("add", ".");
  f.git("commit", "-qm", "Link");
  f.git("push", "-q", "origin", "main");
  await assert.rejects(op("clone"), { code: "unsafe_tree" });
  assert.deepEqual(await fs.readdir(f.disk), []);
  f.git("rm", "-q", "docs/link");
  await fs.mkdir(join(f.source, "ＧＩＴ~１"));
  await fs.writeFile(join(f.source, "ＧＩＴ~１", "config"), "Not metadata");
  f.git("add", ".");
  f.git("commit", "-qm", "Alias");
  f.git("push", "-q", "origin", "main");
  await assert.rejects(op("clone"), { code: "unsafe_tree" });
  assert.deepEqual(await fs.readdir(f.disk), []);
});

async function advance(f, filename = path, content = "Remote edit\n") {
  await fs.writeFile(join(f.source, filename), content);
  f.git("add", ".");
  f.git("commit", "-qm", "Remote update");
  f.git("push", "-q", "origin", "main");
  return f.git("rev-parse", "HEAD");
}

test("PR conflict stages, stale resolutions and lost push receipts use one merge commit", async (t) => {
  const f = await fixture(t);
  await op("clone");
  await op("createBranch", { branch });
  await f.write(path, "Local\n");
  const { sha: expectedHeadSha } = await op("repo.commitAndPush", selection);
  const expectedBaseSha = await advance(f);
  const target = { pullId: pr, branch, expectedHeadSha, expectedBaseSha };
  const started = await op("startBaseMerge", target);
  const handle = { ...target, mergeId: started.mergeId };
  assert.deepEqual(started.files, [path]);
  assert.equal((await op("getStatus")).conflicted, true);
  assert.equal(f.client("ls-files", "-u").split("\n").length, 3);
  assert.deepEqual((await op("getBaseMerge", { pullId: pr })).remaining, [
    path,
  ]);
  const file = await op("readBaseMergeFile", { ...handle, path });
  assert.equal(file.ancestor, "Original\n");
  assert.equal(file.issue, "Local\n");
  assert.equal(file.base, "Remote edit\n");
  await assert.rejects(op("completeBaseMerge", handle), {
    code: "merge_conflicts_remain",
  });
  const accepted = {
    ...handle,
    path,
    content: "Combined\n",
    revision: file.revision,
  };
  await f.write(path, "Unreviewed local edit");
  await assert.rejects(op("writeResolution", accepted), {
    code: "file_changed",
  });
  await assert.rejects(op("abortBaseMerge", handle));
  const latest = await op("readBaseMergeFile", { ...handle, path });
  assert.equal(latest.current, "Unreviewed local edit");
  await op("writeResolution", { ...accepted, revision: latest.revision });
  assert.equal((await op("getStatus")).conflicted, false);
  f.state.losePush = true;
  await assert.rejects(op("completeBaseMerge", handle), {
    code: "push_failed",
  });
  const sha = f.client("rev-parse", "HEAD");
  assert.equal(
    f.client("show", "-s", "--format=%P", sha),
    `${expectedHeadSha} ${expectedBaseSha}`,
  );
  assert.equal(f.server("rev-parse", branch), sha);
  f.state.losePush = false;
  assert.deepEqual(await op("completeBaseMerge", handle), {
    state: "pushed",
    sha,
  });
  assert.equal(f.server("show", `${branch}:${path}`), "Combined");
  assert.equal(f.client("status", "--porcelain"), "");
  f.client("fsck", "--strict");
});

test("fetch, fast-forward, divergent updates and a binary conflict respect local edits", async (t) => {
  const f = await fixture(t);
  await op("clone");
  const old = f.client("rev-parse", "HEAD");
  const expected = await advance(f);
  await op("fetch");
  assert.equal(f.client("rev-parse", "HEAD"), old);
  assert.equal((await op("merge", { branch: "main" })).sha, expected);
  await f.write("notes.txt", "Client note\n");
  await op("commit", {
    branch: "main",
    paths: ["notes.txt"],
    message: "Edit note",
  });
  await advance(f, path, "Another change\n");
  await assert.rejects(op("push", { branch: "main" }));
  const merged = await op("pull");
  assert.equal(f.client("show", `${merged.sha}:notes.txt`), "Client note");
  assert.equal(f.client("show", `${merged.sha}:${path}`), "Another change");
  await f.write(path, Buffer.from([0, 1, 2, 3]));
  await op("commit", { ...selection, branch: "main" });
  await advance(f, path, Buffer.from([0, 5, 6, 7]));
  const first = await op("pull");
  assert.deepEqual(first.files, [path]);
  await op("abortMerge", { mergeId: first.mergeId });
  const live = () => fs.readFile(join(f.disk, "repo", path));
  assert.deepEqual(await live(), Buffer.from([0, 1, 2, 3]));
  const { mergeId } = await op("merge", { branch: "main" });
  const file = await op("readMergeFile", { mergeId, path });
  assert.equal(file.state, "manual");
  await op("resolve", {
    mergeId,
    path,
    revision: file.revision,
    side: "theirs",
  });
  await op("completeMerge", { mergeId });
  assert.deepEqual(await live(), Buffer.from([0, 5, 6, 7]));
  assert.equal(f.client("status", "--porcelain"), "");
  f.client("fsck", "--strict");
});

test("no authority from input, dirty worktrees survive wrong origin and denied write", async (t) => {
  const f = await fixture(t);
  await assert.rejects(op("clone", { repository: "other/project" }), {
    code: "wrong_repository",
  });
  await op("clone");
  await f.write(path, "Only copy\n");
  const count = f.state.requests.length;
  await assert.rejects(op("clone"));
  f.state.writable = false;
  await assert.rejects(op("commitAndPush", { ...selection, branch: "main" }), {
    code: "forbidden",
  });
  f.state.writable = true;
  f.client("remote", "set-url", "origin", "https://example.invalid/other.git");
  await assert.rejects(op("fetch"), { code: "wrong_repository" });
  assert.equal(f.state.requests.length, count);
  assert.equal(
    await fs.readFile(join(f.disk, "repo", path), "utf8"),
    "Only copy\n",
  );
});

test("concurrent intents, interrupted storage and stale discard protect a later edit", async (t) => {
  const f = await fixture(t);
  await op("clone");
  await f.write(path, "Edit A\n");
  const { revision } = await op("files.read", { path });
  await f.write(path, "Edit B\n");
  await assert.rejects(op("discard", { path, branch: "main", revision }), {
    code: "file_changed",
  });
  let closed = false;
  f.state.fail = (b) => {
    if (b.op === "rename" && b.to === "/repo/.git/index") closed = true;
    return closed;
  };
  await assert.rejects(op("createBranch", { branch, changes: "leave" }));
  f.state.fail = null;
  assert.equal((await op("branches")).branch, "main");
  assert.equal(
    await fs.readFile(join(f.disk, "repo", path), "utf8"),
    "Edit B\n",
  );
  const guarded = {
    ...selection,
    branch: "main",
    expectedHeadSha: f.client("rev-parse", "HEAD"),
  };
  const results = await Promise.allSettled([
    op("commit", guarded),
    op("commit", guarded),
  ]);
  assert.deepEqual(
    results.map((r) => r.status),
    ["fulfilled", "rejected"],
  );
  assert.equal(f.client("rev-list", "--count", "HEAD"), "2");
});

test("an unselected index change, deletion and rename survive a selected commit", async (t) => {
  const f = await fixture(t);
  await op("clone");
  await f.write("notes.txt", "Staged version");
  f.client("add", "notes.txt");
  await f.write("notes.txt", "Edited again");
  await fs.rename(
    join(f.disk, "repo", path),
    join(f.disk, "repo", "renamed.md"),
  );
  await op("commit", {
    branch: "main",
    paths: ["renamed.md"],
    message: "Rename",
  });
  assert.equal(f.client("show", "HEAD:renamed.md"), "Original");
  assert.equal(f.client("show", "HEAD:notes.txt"), "Notes");
  assert.equal(f.client("show", ":notes.txt"), "Staged version");
  assert.equal(
    await fs.readFile(join(f.disk, "repo", "notes.txt"), "utf8"),
    "Edited again",
  );
  assert.throws(() => f.client("show", `HEAD:${path}`));
  await fs.unlink(join(f.disk, "repo", "renamed.md"));
  await op("commit", {
    branch: "main",
    paths: ["renamed.md"],
    message: "Delete",
  });
  assert.throws(() => f.client("show", "HEAD:renamed.md"));
  assert.equal(f.client("show", ":notes.txt"), "Staged version");
});

test("a local branch merges offline and a non-overlapping edit in the same text file merges cleanly", async (t) => {
  const f = await fixture(t);
  await advance(f, path, "first\nmiddle\nlast\n");
  await op("clone");
  f.state.offline = true;
  await op("createBranch", { branch });
  await f.write(path, "FIRST\nmiddle\nlast\n");
  await op("commit", selection);
  await op("switchBranch", { branch: "main" });
  await f.write(path, "first\nmiddle\nLAST\n");
  await op("commit", { ...selection, branch: "main" });
  const result = await op("merge", { branch, source: "local" });
  assert.equal(
    f.client("show", `${result.sha}:${path}`),
    "FIRST\nmiddle\nLAST",
  );
  f.client("fsck", "--strict");
});

test("a failed fetch preserves tracking refs, a dirty merged branch stays intact", async (t) => {
  const f = await fixture(t);
  await op("clone");
  await op("createBranch", { branch });
  await f.write(path, "Approved\n");
  const { sha } = await op("commitAndPush", selection);
  const initial = f.client("rev-parse", "origin/main");
  f.git("fetch", "origin");
  f.git("merge", "--ff-only", `origin/${branch}`);
  f.git("push", "-q", "origin", "main");
  await advance(f, "notes.txt", "After merge");
  f.state.fail = (b) => b.op === "writeFile" && b.path.endsWith(".idx");
  await assert.rejects(op("fetch"));
  f.state.fail = null;
  assert.equal(f.client("rev-parse", "origin/main"), initial);
  const input = { issueKey: "QA-7", headSha: sha, branch };
  await f.write(path, "Do not delete");
  assert.equal((await op("cleanupMerged", input)).outcome, "kept_dirty");
  await op("discard", { path, branch });
  assert.equal(
    (await op("cleanupMerged", input)).outcome,
    "switched_and_deleted",
  );
  assert.equal(f.client("branch", "--show-current"), "main");
  assert.equal(f.client("rev-parse", "HEAD"), f.git("rev-parse", "HEAD"));
  assert.equal((await op("cleanupMerged", input)).outcome, "already_deleted");
});

test("a credential-bearing push URL, case aliases and a changed origin never get a network write", async (t) => {
  const f = await fixture(t);
  f.git(
    "-c",
    "core.ignorecase=false",
    "update-index",
    "--add",
    "--cacheinfo",
    `100644,${f.git("rev-parse", "HEAD:notes.txt")},NOTES.txt`,
  );
  f.git("commit", "-qm", "Case aliases");
  f.git("push", "-q", "origin", "main");
  await assert.rejects(op("clone"), { code: "unsafe_tree" });
  f.git("update-index", "--force-remove", "NOTES.txt");
  f.git("commit", "-qm", "Drop alias");
  f.git("push", "-q", "origin", "main");
  await op("clone");
  f.client(
    "config",
    "remote.origin.pushurl",
    "https://placeholder@example.invalid/repo.git",
  );
  const count = f.state.requests.length;
  await assert.rejects(
    op("push", { branch: "main" }),
    (e) => e.code === "wrong_repository" && !e.message.includes("placeholder"),
  );
  assert.equal(f.state.requests.length, count);
});

test("an empty repository supports an offline initial commit and the first push", async (t) => {
  const f = await fixture(t);
  f.server("update-ref", "-d", "refs/heads/main");
  await op("clone");
  assert.equal((await op("branches")).headSha, null);
  await f.write("new.md", "First\n");
  f.state.offline = true;
  const result = await op("commit", {
    branch: "main",
    paths: ["new.md"],
    message: "Initial commit",
  });
  f.state.offline = false;
  await op("push", { branch: "main" });
  assert.equal(f.server("rev-parse", "HEAD"), result.sha);
  assert.equal(f.server("show", "HEAD:new.md"), "First");
});

test("an updated remote cannot overwrite parked edits and cleanup refuses unpublished commits", async (t) => {
  const f = await fixture(t);
  await op("clone");
  await f.write(path, "Parked\n");
  await op("createBranch", { branch, changes: "leave" });
  await f.write(path, "Never pushed");
  const { sha } = await op("commit", selection);
  await advance(f);
  const switched = await op("clearCurrentIssue");
  assert.match(switched.warning, /Restored/);
  assert.equal(
    await fs.readFile(join(f.disk, "repo", path), "utf8"),
    "Parked\n",
  );
  assert.equal(
    (await op("cleanupMerged", { branch, issueKey: "QA-7", headSha: sha }))
      .outcome,
    "has_unmerged_commits",
  );
  assert.equal(f.client("rev-parse", branch), sha);
});

test("a previously approved merge refuses new tips and can be cancelled without losing unrelated work", async (t) => {
  const f = await fixture(t);
  await op("clone");
  await op("createBranch", { branch });
  await f.write(path, "Issue work");
  const { sha: expectedHeadSha } = await op("repo.commitAndPush", selection);
  const expectedBaseSha = await advance(f);
  const target = { branch, pullId: pr, expectedHeadSha, expectedBaseSha };
  const { mergeId, conflicts } = await op("repo.startBaseMerge", target);
  const file = conflicts[0];
  assert.equal(file.issue, "Issue work");
  const handle = { ...target, mergeId };
  await op("repo.writeResolution", {
    ...handle,
    path,
    revision: file.revision,
    content: "Accepted",
  });
  await advance(f, "notes.txt", "Changed base");
  await assert.rejects(op("repo.completeBaseMerge", handle), {
    code: "pull_request_changed",
  });
  await f.write("notes.txt", "Unrelated edit");
  await op("repo.abortBaseMerge", handle);
  assert.equal(
    await fs.readFile(join(f.disk, "repo", "notes.txt"), "utf8"),
    "Unrelated edit",
  );
  assert.equal(f.client("rev-parse", "HEAD"), expectedHeadSha);
  assert.equal(f.server("rev-parse", branch), expectedHeadSha);
});
