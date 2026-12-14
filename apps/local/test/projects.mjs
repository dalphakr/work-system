import assert from "node:assert/strict";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { git, Projects } from "../src/projects.ts";

test("a native selection limits files, preserves staged work and pushes the chosen change", async (t) => {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "selected project ")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "working tree");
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
  await writeFile(join(root, "notes.md"), "first\n");
  await writeFile(join(root, ".gitignore"), "scratch\n");
  await git(root, "add", ".");
  await git(root, "commit", "-m", "Initial");
  await git(
    root,
    "push",
    "origin",
    "HEAD:main",
    "HEAD:refs/heads/demo-001-add-retry",
    "HEAD:refs/heads/demo-002",
    "HEAD:refs/heads/issue/demo-003",
  );
  const projects = new Projects(join(dir, "data"));
  const config = {
    projectId: "one",
    repository: "example/fixture",
    method: "existing",
    defaultBranch: "main",
  };
  const command = (name, input = {}) =>
    projects.command(name, { ...config, ...input });
  await assert.rejects(
    command("local.connectFolder", {
      grantId: "5051a1dc-4483-4e94-b8f1-bb23fb080130",
      path: root,
    }),
    /Choose a folder/,
  );
  await command("local.connectFolder", await projects.grant(root));
  await assert.rejects(
    command("local.setCurrentIssue", {
      issueKey: "DEMO-001",
      branch: "demo-002",
    }),
    /different Issue/,
  );
  await assert.rejects(
    command("local.setCurrentIssue", { issueKey: "DEMO-001", branch: "main" }),
  );
  assert.equal((await command("local.getStatus")).folderPath, root);
  assert.equal((await command("local.files.listTree")).folderPath, root);
  assert.equal(
    (await command("local.files.listTree")).headSha,
    (await git(root, "rev-parse", "HEAD")).trim(),
  );
  await assert.rejects(
    projects.command("local.revealFolder", { projectId: "one", path: dir }),
  );
  const newPath = "nested/path/a note";
  const created = await command("local.files.create", {
    path: newPath,
    content: "",
  });
  assert.equal(created.path, `${newPath}.md`);
  await assert.rejects(
    command("local.files.create", { path: newPath, content: "replace" }),
    (e) => e.code === "already_exists",
  );
  assert.equal(await readFile(join(root, created.path), "utf8"), "");
  await command("local.files.mkdir", { path: "nested/path/deeper" });
  await command("local.files.create", {
    path: "nested/path/deeper/example.txt",
    content: "",
  });
  assert.equal(
    (await command("local.files.itemCount", { path: "nested" })).count,
    4,
  );
  await assert.rejects(
    command("local.files.write", {
      path: "nested/path/deeper/example.txt",
      content: "no",
      revision: "unused",
    }),
    (e) => e.code === "read_only",
  );
  await symlink(dir, join(root, "linked-parent"));
  await assert.rejects(
    command("local.files.create", {
      path: "linked-parent/outside",
      content: "",
    }),
  );
  await rm(join(root, "linked-parent"));
  await rm(join(root, "nested"), { recursive: true, force: true });
  await command("local.files.mkdir", { path: "empty folder" });
  assert(
    (await command("local.files.listTree")).paths.includes("empty folder/"),
  );
  await command("local.files.move", { path: "notes.md", to: "moved notes.md" });
  assert.deepEqual((await command("local.getStatus")).changes, [
    { path: "moved notes.md", status: "renamed", originalPath: "notes.md" },
  ]);
  await command("local.files.move", { path: "moved notes.md", to: "notes.md" });
  const overName = "가".repeat(86);
  await assert.rejects(
    command("local.files.create", { path: overName, content: "" }),
    { code: "invalid_input", status: 400, message: "Name is too long." },
  );
  await assert.rejects(command("local.files.mkdir", { path: overName }), {
    code: "invalid_input",
    status: 400,
    message: "Name is too long.",
  });
  await assert.rejects(
    command("local.files.move", { path: "notes.md", to: `${overName}.md` }),
    { code: "invalid_input", status: 400, message: "Name is too long." },
  );
  await writeFile(join(root, ".git/info/exclude"), "ignored-dir/\n", "utf8");
  await mkdir(join(root, "ignored-dir"));
  assert(
    !(await command("local.files.listTree")).paths.includes("ignored-dir/"),
  );
  await assert.rejects(
    command("local.files.create", {
      path: "ignored-dir/secret.md",
      content: "",
    }),
    { code: "ignored_file", status: 400 },
  );
  await assert.rejects(
    command("local.files.mkdir", { path: "ignored-dir/sub" }),
    { code: "ignored_file", status: 400 },
  );
  await assert.rejects(
    command("local.files.move", {
      path: "notes.md",
      to: "ignored-dir/notes.md",
    }),
    { code: "ignored_file", status: 400 },
  );
  await rm(join(root, "ignored-dir"), { recursive: true, force: true });
  await rm(join(root, "notes.md"));
  await command("local.files.restore", { path: "notes.md" });
  assert.equal(await readFile(join(root, "notes.md"), "utf8"), "first\n");
  await git(root, "switch", "-c", "personal-notes");
  const before = await command("local.files.read", { path: "notes.md" });
  const notes = join(root, "notes.md");
  await chmod(notes, 0o444);
  try {
    await assert.rejects(
      command("local.files.write", {
        path: "notes.md",
        content: "read-only edit",
        revision: before.revision,
      }),
      { code: "permission_denied" },
    );
    assert.equal(await readFile(notes, "utf8"), before.content);
  } finally {
    await chmod(notes, 0o644);
  }
  await command("local.files.write", {
    path: "notes.md",
    content: "on personal branch",
    revision: before.revision,
  });
  assert.equal(
    (await command("local.files.listTree")).branch,
    "personal-notes",
  );
  assert.equal(
    await readFile(join(root, "notes.md"), "utf8"),
    "on personal branch",
  );
  const edited = await command("local.files.read", { path: "notes.md" });
  await command("local.files.write", {
    path: "notes.md",
    content: before.content,
    revision: edited.revision,
  });
  for (const [issueKey, branch] of [
    ["DEMO-003", "issue/demo-003"],
    ["DEMO-002", "demo-002"],
    ["DEMO-001", "demo-001-add-retry"],
  ]) {
    assert.equal(
      (await command("local.setCurrentIssue", { issueKey, branch })).branch,
      branch,
    );
  }

  const first = await command("local.files.read", { path: "notes.md" });
  await command("local.files.write", {
    path: "notes.md",
    revision: first.revision,
    content: "edited\n",
  });
  await assert.rejects(
    command("local.files.write", {
      path: "notes.md",
      revision: first.revision,
      content: "stale",
    }),
    /changed on disk/,
  );
  await writeFile(join(root, "scratch"), "ignored");
  await command("local.files.create", {
    path: "another.md",
    content: "staged elsewhere",
  });
  await git(root, "add", "another.md");
  await symlink(join(dir, "outside.md"), join(root, "link.md"));
  await writeFile(join(dir, "outside.md"), "outside");
  await assert.rejects(command("local.files.read", { path: "link.md" }));
  await assert.rejects(command("local.files.read", { path: "../outside.md" }));
  assert(!(await command("local.files.listTree")).paths.includes("scratch"));
  assert(
    (await command("local.getFileDiff", { path: "notes.md" })).diff.includes(
      "+edited",
    ),
  );
  await command("local.commitAndPush", {
    paths: ["notes.md"],
    branch: "demo-001-add-retry",
    message: "Edit notes",
  });
  assert.equal(
    await git(remote, "show", "demo-001-add-retry:notes.md"),
    "edited\n",
  );
  assert.equal(
    await git(root, "diff", "--cached", "--name-only"),
    "another.md\n",
  );
  assert.equal(await readFile(join(dir, "outside.md"), "utf8"), "outside");
  const thread = {
    threadId: "private-pr",
    expectedMemberId: "author",
    projectId: "one",
  };
  const prepare = {
    ...thread,
    paths: ["notes.md"],
    branch: "demo-001-add-retry",
    message: "DEMO-001 Publish notes",
  };
  await writeFile(join(root, "notes.md"), "private update\n");
  const beforePrepare = (await git(root, "rev-parse", "HEAD")).trimEnd();
  const prepared = await command("local.preparePullCommit", prepare);
  assert.notEqual(prepared.sha, beforePrepare);
  assert.equal(
    (await git(remote, "rev-parse", prepare.branch)).trimEnd(),
    beforePrepare,
  );
  assert.equal(
    (await git(root, "diff", "--cached", "--name-only")).trimEnd(),
    "another.md",
  );
  const receipts = join(projects.dir, "pull-attempts");
  const receipt = join(receipts, (await readdir(receipts))[0]);
  const record = JSON.parse(await readFile(receipt, "utf8"));
  // Simulate process exit after Git updates its ref and before the SHA is saved.
  delete record.sha;
  await writeFile(receipt, JSON.stringify(record));
  const restart = new Projects(projects.dir);
  assert.deepEqual(
    await restart.command("local.preparePullCommit", prepare),
    prepared,
  );
  await assert.rejects(
    restart.command("local.preparePullCommit", {
      ...prepare,
      paths: ["another.md"],
    }),
    { code: "changes_changed" },
  );
  await git(root, "config", "core.sshCommand", "false");
  await assert.rejects(restart.command("local.pushPullCommit", thread), {
    code: "git_failed",
  });
  await git(root, "config", "core.sshCommand", `"${transport}"`);
  assert.deepEqual(
    await new Projects(projects.dir).command("local.pushPullCommit", thread),
    prepared,
  );
  assert.equal(
    (await git(remote, "rev-parse", prepare.branch)).trimEnd(),
    prepared.sha,
  );
  assert.equal(
    (
      await git(root, "rev-list", "--count", `${beforePrepare}..HEAD`)
    ).trimEnd(),
    "1",
  );
  await git(root, "config", "core.sshCommand", "false");
  assert.deepEqual(
    await restart.command("local.pushPullCommit", thread),
    prepared,
  );
  await git(root, "config", "core.sshCommand", `"${transport}"`);
  await git(
    root,
    "stash",
    "push",
    "--include-untracked",
    "-m",
    "unrelated fixture changes",
  );
  await writeFile(join(root, "notes.md"), "another private change\n");
  const next = {
    ...prepare,
    threadId: "second-pr",
    message: "DEMO-001 Next update",
  };
  const pending = await command("local.preparePullCommit", next);
  const competitor = (
    await git(
      root,
      "commit-tree",
      `${prepared.sha}^{tree}`,
      "-p",
      prepared.sha,
      "-m",
      "Another member's work",
    )
  ).trimEnd();
  await git(
    root,
    "push",
    "origin",
    `${competitor}:refs/heads/${prepare.branch}`,
  );
  const rebased = await command("local.pushPullCommit", {
    ...thread,
    threadId: next.threadId,
  });
  assert.notEqual(rebased.sha, pending.sha);
  assert.equal(
    (await git(remote, "rev-parse", `${rebased.sha}^`)).trimEnd(),
    competitor,
  );
  assert.equal(
    (await git(remote, "show", `${rebased.sha}:notes.md`)).trimEnd(),
    "another private change",
  );
  const seen = await readdir(receipts);
  const secondReceipt = join(
    receipts,
    seen.find((name) => join(receipts, name) !== receipt),
  );
  const beforeSave = JSON.parse(await readFile(secondReceipt, "utf8"));
  beforeSave.sha = pending.sha;
  beforeSave.pushed = false;
  await writeFile(secondReceipt, JSON.stringify(beforeSave));
  assert.deepEqual(
    await restart.command("local.pushPullCommit", {
      ...thread,
      threadId: next.threadId,
    }),
    rebased,
  );
  await command("local.disconnectFolder");
  await assert.rejects(command("local.getStatus"), /Connect a local folder/);
});

test("session shutdown kills active Git helpers and cancels queued folder changes", async (t) => {
  const { Runtime } = await import("../src/runtime.ts");
  const { mkdir, access } = await import("node:fs/promises");
  const { setTimeout: wait } = await import("node:timers/promises");
  const dir = await realpath(await mkdtemp(join(tmpdir(), "Git lifetime ")));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const rt = new Runtime();
  const originalPath = process.env.PATH;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "app");
  t.after(() => {
    process.env.PATH = originalPath;
    delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  });
  const root = join(dir, "repo");
  await git(dir, "init", root);
  await git(root, "remote", "add", "origin", "git@github.com:fixture/repo.git");
  await rt.parent({
    type: "bind",
    accountId: "fixture-user",
    serverOrigin: "https://workspace.invalid",
  });
  const { grantId } = await rt.parent({ type: "folder", path: root });
  const projectId = "repo";
  await rt.command("local.connectFolder", {
    grantId,
    projectId,
    method: "existing",
    repository: "fixture/repo",
    defaultBranch: "main",
  });
  const bin = join(dir, "bin");
  await mkdir(bin);
  const marker = join(dir, "started"),
    resume = join(dir, "resume"),
    late = join(dir, "did-run");
  // Wait for the actual helper, then release it only after closing the session.
  // A fixed sleep can expire before a busy runner has issued the cancellation.
  await writeFile(
    join(bin, "git"),
    `#!/bin/sh
(
  touch "${marker}"
  i=0
  while [ ! -e "${resume}" ] && [ "$i" -lt 200 ]; do
    sleep 0.05
    i=$((i+1))
  done
  touch "${late}"
) &
wait
`,
    { mode: 0o700 },
  );
  process.env.PATH = `${bin}:${originalPath}`;
  const work = Promise.allSettled([
    rt.command("local.getStatus", { projectId }),
    rt.command("local.disconnectFolder", { projectId }),
  ]);
  for (
    let i = 0;
    i < 100 &&
    !(await access(marker).then(
      () => true,
      () => false,
    ));
    i++
  )
    await wait(20);
  await access(marker);
  rt.close();
  await writeFile(resume, "");
  assert((await work).every((r) => r.status === "rejected"));
  await wait(1100);
  await assert.rejects(access(late));
  await access(rt.projects.mappingFile(projectId));
});

test("native folder grants clone the selected repository and report Git transfer progress", async (t) => {
  const { cloneProgress } = await import("../src/lifetime.ts");
  const dir = await realpath(await mkdtemp(join(tmpdir(), "clone progress ")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { mkdir } = await import("node:fs/promises");
  const bare = join(dir, "remote.git"),
    src = join(dir, "source"),
    parent = join(dir, "chosen parent");
  await mkdir(parent);
  await git(dir, "init", "--bare", "--initial-branch", "main", bare);
  await git(dir, "init", "--initial-branch", "main", src);
  for (let i = 0; i < 32; i++)
    await writeFile(join(src, `file-${i}.md`), `unique fixture ${i}\n`);
  await git(src, "add", ".");
  await git(
    src,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.test",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "Initial",
  );
  await git(src, "push", bare, "main");
  const transport = join(dir, "ssh");
  await writeFile(
    transport,
    '#!/bin/sh\nexec git-upload-pack "$WS_TEST_CLONE_REMOTE"\n',
    { mode: 0o700 },
  );
  const overrides = {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "url.git@github.com:.insteadOf",
    GIT_CONFIG_VALUE_0: "https://github.com/",
    GIT_SSH_VARIANT: "ssh",
    GIT_SSH_COMMAND: `"${transport}"`,
    WS_TEST_CLONE_REMOTE: bare,
  };
  const prior = Object.fromEntries(
    Object.keys(overrides).map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, overrides);
  t.after(() => {
    for (const [k, v] of Object.entries(prior)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const projects = new Projects(join(dir, "cache"));
  const seen = [];
  const input = {
    projectId: "p",
    repository: "owner/sample",
    defaultBranch: "main",
    method: "clone",
  };
  await cloneProgress.run(
    (n) => seen.push(n),
    async () =>
      projects.command("local.connectFolder", {
        ...input,
        ...(await projects.grant(parent)),
      }),
  );
  assert(seen.includes(100));
  assert.equal(
    await readFile(join(parent, "sample", "file-3.md"), "utf8"),
    "unique fixture 3\n",
  );
  await assert.rejects(
    projects.command("local.connectFolder", {
      ...input,
      ...(await projects.grant(parent)),
    }),
    (e) => e.code === "folder_exists",
  );
});

test("a clone in progress does not hold other folder commands", async (t) => {
  const { Runtime } = await import("../src/runtime.ts");
  const { mkdir, access } = await import("node:fs/promises");
  const { setTimeout: wait } = await import("node:timers/promises");
  const dir = await realpath(await mkdtemp(join(tmpdir(), "clone queue ")));
  const bare = join(dir, "remote.git"),
    src = join(dir, "source"),
    parent = join(dir, "chosen parent"),
    started = join(dir, "started"),
    release = join(dir, "release");
  await mkdir(parent);
  await git(dir, "init", "--bare", "--initial-branch", "main", bare);
  await git(dir, "init", "--initial-branch", "main", src);
  await writeFile(join(src, "notes.md"), "fixture\n");
  await git(src, "add", ".");
  await git(
    src,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.test",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "Initial",
  );
  await git(src, "push", bare, "main");
  // The transfer waits until the test releases it.
  const transport = join(dir, "ssh");
  await writeFile(
    transport,
    `#!/bin/sh\ntouch "${started}"\nwhile [ ! -f "${release}" ]; do sleep 0.05; done\nexec git-upload-pack "${bare}"\n`,
    { mode: 0o700 },
  );
  const overrides = {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "url.git@github.com:.insteadOf",
    GIT_CONFIG_VALUE_0: "https://github.com/",
    GIT_SSH_VARIANT: "ssh",
    GIT_SSH_COMMAND: `"${transport}"`,
    WORK_SYSTEM_LOCAL_DATA_DIR: join(dir, "app"),
  };
  const prior = Object.fromEntries(
    Object.keys(overrides).map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, overrides);
  const rt = new Runtime();
  t.after(async () => {
    await writeFile(release, "");
    await rt.shutdown();
    for (const [k, v] of Object.entries(prior)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(dir, { recursive: true, force: true });
  });
  await rt.parent({
    type: "bind",
    accountId: "fixture-user",
    serverOrigin: "https://workspace.invalid",
  });
  const { grantId } = await rt.parent({ type: "folder", path: parent });
  const cloning = rt.command("local.connectFolder", {
    taskId: "4b8d1d8e-61a4-4c0e-9d5a-0b2a7f1c3e11",
    grantId,
    projectId: "cloned",
    method: "clone",
    repository: "owner/sample",
    defaultBranch: "main",
  });
  for (
    let i = 0;
    i < 200 &&
    !(await access(started).then(
      () => true,
      () => false,
    ));
    i++
  )
    await wait(20);
  await access(started);
  const other = rt
    .command("local.getStatus", { projectId: "unconnected" })
    .then(
      () => "settled",
      () => "settled",
    );
  assert.equal(await Promise.race([other, wait(2000, "blocked")]), "settled");
  await writeFile(release, "");
  assert.deepEqual(await cloning, { connected: true });
  assert.equal(
    await readFile(join(parent, "sample", "notes.md"), "utf8"),
    "fixture\n",
  );
});
