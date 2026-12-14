import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { unmergedFiles } from "../src/base-merge.ts";
import { IssueActions } from "../src/issue-actions.ts";
import { git } from "../src/lifetime.ts";
import { PrivateStore } from "../src/private-store.ts";
import { openRunMcp } from "../src/run-mcp.ts";
import { Runtime } from "../src/runtime.ts";

test("PR-17 reads all three Git stages for a conflicted path containing a tab", async () => {
  const root = await mkdtemp(join(tmpdir(), "base-merge-"));
  try {
    const path = "with spaces and\ta tab.txt";
    await git(root, "init", "--initial-branch=main");
    await git(root, "config", "user.name", "Fixture");
    await git(root, "config", "user.email", "fixture@example.test");
    async function commit(content) {
      await writeFile(join(root, path), content);
      await git(root, "add", "--", path);
      await git(root, "commit", "-m", content);
    }
    await commit("base");
    await git(root, "switch", "-c", "issue/flow-001");
    await commit("issue");
    await git(root, "switch", "main");
    await commit("default");
    await git(root, "switch", "issue/flow-001");

    await assert.rejects(git(root, "merge", "--no-commit", "main"));
    const files = await unmergedFiles(root);
    assert.equal(files.size, 1);
    const stages = files.get(path);
    assert.ok(stages);
    for (const [stage, expected] of [
      ["1", "base"],
      ["2", "issue"],
      ["3", "default"],
    ]) {
      assert.ok(stages[stage]);
      assert.equal(
        await git(root, "cat-file", "blob", stages[stage].id),
        expected,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("PR-17 starts, resolves, completes and cancels its own merge at the displayed remote revisions", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ws-base-merge-")));
  const source = join(dir, "source");
  const bare = join(dir, "remote");
  const checkout = join(dir, "checkout");
  const projectId = randomUUID();
  const memberId = randomUUID();
  const workspaceId = randomUUID();
  const pullId = randomUUID();
  const repository = "fixture/base-merge";
  const issueBranch = "issue/flow-004";
  const transport = join(dir, "ssh");
  const overrides = {
    WORK_SYSTEM_LOCAL_DATA_DIR: join(dir, "device"),
    GIT_SSH_COMMAND: `"${transport}"`,
    GIT_SSH_VARIANT: "ssh",
    WS_TEST_BASE_MERGE_REMOTE: bare,
  };
  const original = new Map(
    Object.keys(overrides).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, overrides);
  await writeFile(
    transport,
    '#!/bin/sh\ncase "$*" in\n*git-upload-pack*) exec git-upload-pack "$WS_TEST_BASE_MERGE_REMOTE" ;;\n*git-receive-pack*) exec git-receive-pack "$WS_TEST_BASE_MERGE_REMOTE" ;;\nesac\nexit 1\n',
    { mode: 0o700 },
  );
  let writable = true;
  const service = createServer((req, res) => {
    req.resume();
    const info = req.url?.endsWith("/me.get")
      ? { member: { id: memberId }, workspace: { id: workspaceId } }
      : req.url?.endsWith("/projects.get")
        ? {
            id: projectId,
            repository,
            role: "member",
            archived: false,
            access: writable ? "granted" : "revoke",
          }
        : undefined;
    res.writeHead(info ? 200 : 404, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify(
        info ?? { error: { code: "not_found", message: "Not found." } },
      ),
    );
  });
  await new Promise((resolve) => service.listen(0, "127.0.0.1", resolve));
  let runtime = new Runtime();
  const store = new PrivateStore(join(dir, "run"));
  const thread = {
    id: randomUUID(),
    channelId: "fixture",
    harness: "codex",
    sessionId: "native",
  };
  const run = store.newRun(thread, "fixture");
  store.db
    .prepare("UPDATE run_delivery SET bound=1 WHERE run_id=?")
    .run(run.id);
  const ruled = [];
  const actions = new IssueActions(
    store,
    thread,
    run,
    {
      delegate: async () => "local-git-fixture",
      call: async (_token, name, preview) => {
        assert.equal(name, "agentRun.previewAction");
        ruled.push(preview.command);
        return {
          requiresApproval: false,
          approval: "always-allowed",
          group: "local_git",
          inputHash: createHash("sha256")
            .update(JSON.stringify(preview.input))
            .digest("hex"),
          effect: {
            command: preview.command,
            input:
              preview.command === "local.repo.link"
                ? { ...preview.input, repository, defaultBranch: "main" }
                : preview.command === "local.repo.cleanupMerged"
                  ? {
                      projectId,
                      branch: issueBranch,
                      headSha: await rev(bare, issueBranch),
                      issueKey: "FLOW-004",
                    }
                  : preview.input,
          },
        };
      },
      human: async () => assert.fail("local_git is already allowed"),
      repo: (name, input, options) => runtime.command(name, input, options),
    },
    () => {},
  );
  const proxy = await openRunMcp(undefined, actions);
  let callId = 0;
  async function agentTool(name, args) {
    const res = await fetch(proxy.mcp.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${proxy.mcp.token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++callId,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const body = await res.json();
    assert.ok(body.result, JSON.stringify(body));
    const result = JSON.parse(body.result.content[0].text);
    assert.ok(!body.result.isError, JSON.stringify(result));
    return result;
  }
  t.after(async () => {
    await proxy.close();
    store.db.close();
    await runtime.shutdown();
    service.closeAllConnections();
    await new Promise((resolve) => service.close(resolve));
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { force: true, recursive: true });
  });
  const bind = () =>
    runtime.parent({
      type: "bind",
      accountId: memberId,
      workspaceId,
      sessionCookie: "qa=base-merge",
      serverOrigin: `http://127.0.0.1:${service.address().port}`,
    });
  const command = (name, input) => runtime.command(name, input);
  const rev = async (repo, ref) =>
    (await git(repo, "rev-parse", ref)).trimEnd();
  async function identity(root) {
    await git(root, "config", "user.name", "Fixture");
    await git(root, "config", "user.email", "fixture@example.test");
    await git(root, "config", "commit.gpgsign", "false");
  }
  async function note(message) {
    await writeFile(join(source, "notes.md"), message);
    await git(source, "add", "notes.md");
    await git(source, "commit", "-m", message);
  }
  await git(dir, "init", "--bare", "--initial-branch=main", bare);
  await git(dir, "init", "--initial-branch=main", source);
  await identity(source);
  await writeFile(join(source, "other.md"), "original");
  await git(source, "add", "other.md");
  await note("common ancestor");
  await git(source, "switch", "-c", issueBranch);
  await note("issue version");
  await git(source, "switch", "main");
  await note("base version");
  await git(source, "push", bare, "--all");
  await git(dir, "clone", bare, checkout);
  await identity(checkout);
  await git(
    checkout,
    "remote",
    "set-url",
    "origin",
    `git@github.com:${repository}.git`,
  );
  await git(checkout, "switch", issueBranch);

  let head = await rev(source, issueBranch);
  let base = await rev(source, "main");
  const input = () => ({
    projectId,
    pullId,
    expectedMemberId: memberId,
    branch: issueBranch,
    expectedHeadSha: head,
    expectedBaseSha: base,
  });
  const lookup = () =>
    command("local.getBaseMerge", {
      projectId,
      pullId,
      expectedMemberId: memberId,
    });
  const start = (changes = {}) =>
    command("local.startBaseMerge", { ...input(), ...changes });
  const abort = (mergeId) =>
    command("local.abortBaseMerge", { ...input(), mergeId });
  const complete = (mergeId) =>
    command("local.completeBaseMerge", { ...input(), mergeId });
  const inspect = (mergeId, path = "notes.md") =>
    command("local.readBaseMergeFile", { ...input(), mergeId, path });
  const accept = (mergeId, revision, content, path = "notes.md") =>
    command("local.writeResolution", {
      ...input(),
      mergeId,
      path,
      revision,
      content,
    });
  const failure = (code) => (error) => error.code === code;
  await bind();
  await agentTool("local_repo_link", {
    grantId: (await runtime.parent({ type: "folder", path: checkout })).grantId,
    projectId,
    method: "existing",
  });

  await assert.rejects(
    start({ expectedMemberId: randomUUID() }),
    failure("wrong_account"),
  );
  writable = false;
  await assert.rejects(start(), failure("forbidden"));
  writable = true;
  const activeRuns = runtime.agents.unfinishedProjectRunCount;
  runtime.agents.unfinishedProjectRunCount = () => 1;
  await assert.rejects(start(), failure("agent_run_in_progress"));
  runtime.agents.unfinishedProjectRunCount = activeRuns;
  await git(checkout, "switch", "main");
  await assert.rejects(start(), failure("wrong_branch"));
  await git(checkout, "switch", issueBranch);
  await writeFile(join(checkout, "notes.md"), "uncommitted");
  await assert.rejects(start(), failure("local_changes_present"));
  assert.equal(
    await readFile(join(checkout, "notes.md"), "utf8"),
    "uncommitted",
  );
  await git(checkout, "restore", "notes.md");

  await git(source, "commit", "--allow-empty", "-m", "Advance default branch");
  await git(source, "push", bare, "main");
  await assert.rejects(start(), failure("pull_request_changed"));
  assert.equal(await rev(checkout, "HEAD"), head);
  base = await rev(source, "main");
  await assert.rejects(git(checkout, "merge", "--no-commit", "main"));
  await assert.rejects(start(), failure("merge_in_progress"));
  assert.equal(await lookup(), null);
  assert.equal(await rev(checkout, "MERGE_HEAD"), await rev(checkout, "main"));
  await git(checkout, "merge", "--abort");

  const { conflicts, ...started } = await agentTool(
    "local_repo_start_base_merge",
    input(),
  );
  assert.equal(conflicts.length, 1);
  const [file] = conflicts;
  assert.deepEqual(
    [file.ancestor, file.issue, file.base],
    ["common ancestor", "issue version", "base version"],
  );
  assert.equal(file.revision, (await inspect(started.mergeId)).revision);
  assert.deepEqual(started.files, ["notes.md"]);
  assert.equal(await rev(checkout, "MERGE_HEAD"), base);
  assert.equal(await rev(bare, issueBranch), head);
  assert.match(
    await readFile(join(checkout, "notes.md"), "utf8"),
    /<<<<<<< HEAD/,
  );
  await runtime.shutdown();
  runtime = new Runtime();
  await bind();
  assert.deepEqual(await start(), started);
  assert.deepEqual(await lookup(), {
    target: input(),
    mergeId: started.mergeId,
    baseBranch: "main",
    files: ["notes.md"],
    remaining: ["notes.md"],
    pushed: false,
    committed: false,
  });
  writable = false;
  await assert.rejects(lookup(), failure("forbidden"));
  writable = true;

  await writeFile(join(checkout, "other.md"), "unrelated work");
  await git(checkout, "add", "other.md");
  await assert.rejects(
    abort(started.mergeId),
    failure("local_changes_present"),
  );
  assert.equal(await git(checkout, "show", ":other.md"), "unrelated work");
  await git(checkout, "restore", "--staged", "other.md");
  await assert.rejects(abort(randomUUID()), failure("merge_in_progress"));
  writable = false;
  assert.deepEqual(
    await agentTool("local_repo_abort_base_merge", {
      ...input(),
      mergeId: started.mergeId,
    }),
    { state: "aborted" },
  );
  writable = true;
  assert.equal(await lookup(), null);
  assert.equal(await rev(checkout, "HEAD"), head);
  assert.equal(
    await readFile(join(checkout, "notes.md"), "utf8"),
    "issue version",
  );
  assert.equal(
    await readFile(join(checkout, "other.md"), "utf8"),
    "unrelated work",
  );
  await assert.rejects(rev(checkout, "MERGE_HEAD"));

  await git(checkout, "restore", "other.md");
  await git(source, "switch", issueBranch);
  await git(source, "commit", "--allow-empty", "-m", "Advance Issue branch");
  await git(source, "push", bare, issueBranch);
  await assert.rejects(start(), failure("pull_request_changed"));
  assert.equal(await rev(checkout, "HEAD"), head);
  assert.equal(await git(checkout, "status", "--porcelain"), "");
  assert.equal(
    await git(checkout, "for-each-ref", "refs/work-system/base-merges"),
    "",
  );

  await git(checkout, "fetch", "origin");
  await git(checkout, "merge", "--ff-only", `origin/${issueBranch}`);
  head = await rev(source, issueBranch);
  const next = await start();
  await assert.rejects(
    complete(next.mergeId),
    failure("merge_conflicts_remain"),
  );
  const conflict = await inspect(next.mergeId);
  assert.deepEqual(
    [conflict.ancestor, conflict.issue, conflict.base],
    ["common ancestor", "issue version", "base version"],
  );
  await writeFile(join(checkout, "notes.md"), "manual changes after preview");
  await assert.rejects(
    accept(next.mergeId, conflict.revision, "stale proposal"),
    failure("file_changed"),
  );
  assert.equal(
    await readFile(join(checkout, "notes.md"), "utf8"),
    "manual changes after preview",
  );

  const fresh = await inspect(next.mergeId);
  await assert.rejects(
    accept(next.mergeId, fresh.revision, "unrelated", "other.md"),
    failure("not_found"),
  );
  assert.deepEqual(
    (
      await agentTool("local_repo_write_resolution", {
        ...input(),
        mergeId: next.mergeId,
        path: "notes.md",
        revision: fresh.revision,
        content: "reviewed resolution",
      })
    ).files,
    [],
  );
  assert.equal(await git(checkout, "show", ":notes.md"), "reviewed resolution");
  assert.deepEqual((await lookup()).remaining, []);
  await writeFile(join(checkout, "notes.md"), "unstaged manual edit");
  await assert.rejects(
    complete(next.mergeId),
    failure("local_changes_present"),
  );
  await git(checkout, "add", "notes.md");
  await git(source, "switch", "main");
  await git(source, "commit", "--allow-empty", "-m", "Race completion");
  await git(source, "push", bare, "main");
  await assert.rejects(complete(next.mergeId), failure("pull_request_changed"));
  assert.equal(await rev(checkout, "HEAD"), head);
  assert.equal(
    await git(checkout, "show", ":notes.md"),
    "unstaged manual edit",
  );
  await git(bare, "update-ref", "refs/heads/main", base);
  const hook = join(bare, "hooks", "pre-receive");
  await writeFile(hook, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  await assert.rejects(complete(next.mergeId), failure("git_failed"));
  const local = await rev(checkout, "HEAD");
  assert.notEqual(local, head);
  assert.equal(await rev(bare, issueBranch), head);
  assert.equal(
    (await git(checkout, "rev-list", "--parents", "-1", local)).trimEnd(),
    `${local} ${head} ${base}`,
  );
  await rm(hook);
  await runtime.shutdown();
  runtime = new Runtime();
  await bind();
  assert.equal((await lookup()).committed, true);
  assert.equal((await lookup()).pushed, false);
  const pushed = await agentTool("local_repo_complete_base_merge", {
    ...input(),
    mergeId: next.mergeId,
  });
  assert.deepEqual(pushed, { state: "pushed", sha: local });
  assert.deepEqual(await complete(next.mergeId), pushed);
  assert.equal((await lookup()).pushed, true);
  assert.equal(await rev(bare, issueBranch), local);
  assert.equal(await rev(bare, "main"), base);
  assert.equal(
    await git(bare, "show", `${local}:notes.md`),
    "unstaged manual edit",
  );
  const cleaned = await agentTool("local_repo_cleanup_merged", { pullId });
  assert.equal(cleaned.outcome, "switched_and_deleted");
  assert.equal(
    (await git(checkout, "branch", "--show-current")).trimEnd(),
    "main",
  );
  assert.deepEqual(ruled, [
    "local.repo.link",
    "local.repo.startBaseMerge",
    "local.repo.abortBaseMerge",
    "local.repo.writeResolution",
    "local.repo.completeBaseMerge",
    "local.repo.cleanupMerged",
  ]);
});
