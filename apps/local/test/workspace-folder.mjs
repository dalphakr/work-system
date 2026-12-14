import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { postId } from "../src/post-id.ts";
import { Runtime } from "../src/runtime.ts";
import {
  defaultWorkspaceFolder,
  displayWorkspaceFolder,
  sanitizeWorkspaceFolderName,
} from "../src/workspace-folder.ts";

const exec = promisify(execFile);

async function pathExists(p) {
  return access(p).then(
    () => true,
    () => false,
  );
}

async function waitForRunEnd(rt, threadId, runId) {
  for (let i = 0; i < 150; i++) {
    const view = await rt.command("local.agent.read", { threadId });
    const run = view.runs.find((r) => r.id === runId);
    if (run?.endedAt) return { view, run };
    await delay(25);
  }
  assert.fail(`Timed out waiting for run ${runId} in thread ${threadId}`);
}

async function git(cwd, ...args) {
  const { stdout } = await exec("git", args, { cwd });
  return stdout.trim();
}

test("non-project threads share one workspace folder, Change folder applies to new threads only, project threads stay in repo root, and legacy per-thread folders keep working", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-workspace-folder-"));
  const dataDir = join(dir, "data");
  const trace = join(dir, "trace.jsonl");
  const projectsFile = join(dir, "codex-projects.json");
  const customFolder = join(dir, "custom-workspace");
  const projectRepo = join(dir, "project-repo");
  await mkdir(customFolder, { recursive: true });
  await mkdir(projectRepo, { recursive: true });

  await git(projectRepo, "init", "-b", "main");
  await git(projectRepo, "config", "user.name", "Fixture");
  await git(projectRepo, "config", "user.email", "fixture@example.com");
  await git(projectRepo, "remote", "add", "origin", "https://github.com/acme/repo.git");
  await writeFile(join(projectRepo, "README.md"), "# repo\n");
  await git(projectRepo, "add", ".");
  await git(projectRepo, "commit", "-m", "init");

  const prev = {
    WORK_SYSTEM_LOCAL_DATA_DIR: process.env.WORK_SYSTEM_LOCAL_DATA_DIR,
    WORK_SYSTEM_CODEX_PATH: process.env.WORK_SYSTEM_CODEX_PATH,
    WS_SIDE_TRACE: process.env.WS_SIDE_TRACE,
    WS_SIDE_PROJECTS: process.env.WS_SIDE_PROJECTS,
  };
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = dataDir;
  process.env.WORK_SYSTEM_CODEX_PATH = fileURLToPath(
    new URL("./fixtures/side-harness.mjs", import.meta.url),
  );
  process.env.WS_SIDE_TRACE = trace;
  process.env.WS_SIDE_PROJECTS = projectsFile;
  const traced = async (method) =>
    (await readFile(trace, "utf8"))
      .trim()
      .split("\n")
      .map(JSON.parse)
      .filter((entry) => entry.method === method);
  const nativeProjects = async () =>
    JSON.parse(await readFile(projectsFile, "utf8"));
  const startProjects = async (cwd) =>
    (await traced("thread/start"))
      .filter((entry) => entry.params.cwd === cwd)
      .map((entry) => entry.params.projectId);

  let rt = new Runtime();
  t.after(async () => {
    rt.close();
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(dir, { recursive: true, force: true });
  });

  const bindInput = {
    type: "bind",
    accountId: "owner",
    workspaceId: "ws-1",
    serverOrigin: "https://workspace.example.test",
  };
  await rt.parent(bindInput);
  const scope = {
    expectedMemberId: "owner",
    expectedWorkspaceId: "ws-1",
  };
  const conn = {
    harness: "codex",
    connectionId: rt.agents.connection("codex"),
    ...scope,
  };

  // 1. Default workspace folder is reported without creating it on disk yet (7-1).
  const initial = await rt.command("local.agent.workspaceFolder.get", {
    ...scope,
    workspaceName: "TeamName",
  });
  assert.equal(initial.custom, false);
  assert.ok(initial.path.endsWith(join("Work System", "TeamName")));
  assert.equal(await pathExists(initial.path), false);

  // listActions before first run should not prematurely create the default folder.
  await rt.command("local.agent.listActions", {
    ...conn,
    workspaceName: "TeamName",
  });
  assert.equal(await pathExists(initial.path), false);

  // 2. Two non-project threads in different channels share the same workspace folder (7-1, 7-8, D-8).
  const first = await rt.command("local.agent.start", {
    ...conn,
    channelId: "ch-workspace",
    projectId: null,
    model: "fixture",
    prompt: "First workspace task",
    workspaceName: "TeamName",
  });
  const firstDone = await waitForRunEnd(rt, first.threadId, first.runId);
  assert.equal(firstDone.run.state, "completed");
  assert.equal(firstDone.view.thread.cwd, initial.path);
  assert.equal(await pathExists(initial.path), true);

  // A file created in the workspace folder during thread 1 is visible to thread 2.
  const artifact = join(initial.path, "shared-note.txt");
  await writeFile(artifact, "from first thread");

  const second = await rt.command("local.agent.start", {
    ...conn,
    channelId: "ch-self-dm",
    projectId: null,
    model: "fixture",
    prompt: "Second workspace task",
    workspaceName: "TeamName",
  });
  const secondDone = await waitForRunEnd(rt, second.threadId, second.runId);
  assert.equal(secondDone.run.state, "completed");
  assert.equal(secondDone.view.thread.cwd, firstDone.view.thread.cwd);
  assert.equal(
    await readFile(join(secondDone.view.thread.cwd, "shared-note.txt"), "utf8"),
    "from first thread",
  );
  // 14-1: the workspace folder is one Codex project named after the
  // workspace, and both threads start in it.
  const inFolder = (await nativeProjects()).filter(
    (p) => p.roots[0].path === initial.path,
  );
  assert.equal(inFolder.length, 1);
  const workspaceProject = inFolder[0];
  assert.equal(workspaceProject.name, "TeamName");
  const workspaceStarts = await startProjects(initial.path);
  assert.ok(workspaceStarts.length >= 2);
  assert.ok(workspaceStarts.every((id) => id === workspaceProject.id));

  // Side conversation in thread 1 uses the same workspace folder.
  const side = await rt.command("local.agent.startSide", {
    ...conn,
    channelId: "ch-workspace",
    projectId: null,
    parentAiThreadId: first.threadId,
    parentThreadId: first.threadId,
    model: "fixture",
    prompt: "Side question",
  });
  const sideDone = await waitForRunEnd(rt, side.threadId, side.runId);
  assert.equal(sideDone.run.state, "completed");
  assert.equal(sideDone.view.thread.cwd, initial.path);

  // 3. Project channel thread still runs in the connected project repository root (7-1).
  const repoGrant = await rt.parent({ type: "folder", path: projectRepo });
  await rt.command("local.connectFolder", {
    ...scope,
    projectId: "proj-a",
    name: "Project A",
    grantId: repoGrant.grantId,
    method: "existing",
    repository: "acme/repo",
    defaultBranch: "main",
  });
  const projectRun = await rt.command("local.agent.start", {
    ...conn,
    channelId: "ch-proj-a",
    projectId: "proj-a",
    model: "fixture",
    prompt: "Work on project A",
    workspaceName: "TeamName",
  });
  const projectDone = await waitForRunEnd(rt, projectRun.threadId, projectRun.runId);
  assert.equal(projectDone.run.state, "completed");
  assert.equal(projectDone.view.thread.cwd, await realpath(projectRepo));
  assert.notEqual(projectDone.view.thread.cwd, initial.path);

  // 4. Legacy per-thread folder record still reads, replies, lists actions, and forks cleanly.
  const legacyId = postId();
  const legacyDir = join(rt.projects.dir, "workspaces", legacyId);
  await mkdir(legacyDir, { recursive: true, mode: 0o700 });
  rt.agents.store.saveThread(
    {
      id: legacyId,
      channelId: "ch-legacy",
      projectId: null,
      parentThreadId: null,
      connectionId: conn.connectionId,
      harness: "codex",
      model: "fixture",
      cwd: legacyDir,
      sessionId: null,
      imported: false,
      body: "Legacy thread",
      createdAt: new Date().toISOString(),
    },
    false,
  );
  const legacyActions = await rt.command("local.agent.listActions", {
    ...conn,
    threadId: legacyId,
  });
  assert.ok(Array.isArray(legacyActions.actions));
  const legacyReply = await rt.command("local.agent.reply", {
    ...scope,
    threadId: legacyId,
    prompt: "Continue legacy thread",
    model: "fixture",
  });
  const legacyReplyDone = await waitForRunEnd(rt, legacyId, legacyReply.runId);
  assert.equal(legacyReplyDone.run.state, "completed");
  assert.equal(legacyReplyDone.view.thread.cwd, legacyDir);
  // An older per-thread folder isn't the workspace folder, so its run starts
  // without the workspace project.
  const legacyStarts = await startProjects(legacyDir);
  assert.ok(legacyStarts.length >= 1);
  assert.ok(legacyStarts.every((id) => id === undefined));
  const legacySide = await rt.command("local.agent.startSide", {
    ...conn,
    channelId: "ch-legacy",
    projectId: null,
    parentAiThreadId: legacyId,
    parentThreadId: legacyId,
    model: "fixture",
    prompt: "Legacy side chat",
  });
  const legacySideDone = await waitForRunEnd(rt, legacySide.threadId, legacySide.runId);
  assert.equal(legacySideDone.run.state, "completed");
  assert.equal(legacySideDone.view.thread.cwd, legacyDir);

  // 5. Change folder via one-time grantId (7-1, local.agent.workspaceFolder.set).
  await assert.rejects(
    rt.command("local.agent.workspaceFolder.set", {
      ...scope,
      grantId: "5051a1dc-4483-4e94-b8f1-bb23fb080130",
    }),
    { code: "folder_grant_required" },
  );
  const internalGrant = await rt.parent({ type: "folder", path: rt.projects.dir });
  await assert.rejects(
    rt.command("local.agent.workspaceFolder.set", {
      ...scope,
      grantId: internalGrant.grantId,
    }),
    { code: "invalid_folder" },
  );

  const customGrant = await rt.parent({ type: "folder", path: customFolder });
  // With Codex connected, the folder change moves the Codex project (14-5).
  await writeFile(join(rt.projects.dir, "codex-connected.json"), "true");
  const updated = await rt.command("local.agent.workspaceFolder.set", {
    ...scope,
    grantId: customGrant.grantId,
  });
  const realCustom = await realpath(customFolder);
  assert.equal(updated.path, realCustom);
  assert.equal(updated.custom, true);
  let moved;
  for (let i = 0; i < 200 && !moved; i++) {
    moved = (await nativeProjects()).find(
      (p) => p.id === workspaceProject.id && p.roots[0].path === realCustom,
    );
    if (!moved) await delay(25);
  }
  assert.ok(moved, "the workspace project follows Change folder");
  assert.ok(
    (await traced("project/update")).some(
      (entry) => entry.params.roots[0].path === realCustom,
    ),
  );

  // One-time grant cannot be reused.
  await assert.rejects(
    rt.command("local.agent.workspaceFolder.set", {
      ...scope,
      grantId: customGrant.grantId,
    }),
    { code: "folder_grant_required" },
  );

  // Persists across runtime restart.
  const readsBefore = (await traced("project/read")).length;
  rt.close();
  rt = new Runtime();
  await rt.parent(bindInput);
  // The startup sync runs before the app tells this device the workspace
  // name; the project keeps "TeamName" instead of taking the folder name.
  for (let i = 0; i < 200; i++) {
    if ((await traced("project/read")).length > readsBefore) break;
    await delay(25);
  }
  await delay(100);
  const afterRestart = (await nativeProjects()).find(
    (p) => p.id === workspaceProject.id,
  );
  assert.equal(afterRestart.name, "TeamName");
  assert.ok(
    (await traced("project/update")).every(
      (entry) => entry.params.name === "TeamName",
    ),
  );
  // 14-1: a workspace rename reaches the Codex project.
  await rt.command("local.agent.workspaceFolder.get", {
    ...scope,
    workspaceName: "Renamed Team",
  });
  let renamed;
  for (let i = 0; i < 200 && !renamed; i++) {
    renamed = (await nativeProjects()).find(
      (p) => p.id === workspaceProject.id && p.name === "Renamed Team",
    );
    if (!renamed) await delay(25);
  }
  assert.ok(renamed, "the workspace project takes the new workspace name");
  const reloaded = await rt.command("local.agent.workspaceFolder.get", {
    ...scope,
    workspaceName: "TeamName",
  });
  assert.equal(reloaded.path, realCustom);
  assert.equal(reloaded.custom, true);

  // New non-project thread uses the updated workspace folder.
  const third = await rt.command("local.agent.start", {
    ...conn,
    channelId: "ch-workspace",
    projectId: null,
    model: "fixture",
    prompt: "After folder change",
    workspaceName: "TeamName",
  });
  const thirdDone = await waitForRunEnd(rt, third.threadId, third.runId);
  assert.equal(thirdDone.run.state, "completed");
  assert.equal(thirdDone.view.thread.cwd, realCustom);
  const customStarts = await startProjects(realCustom);
  assert.ok(customStarts.length >= 1);
  assert.ok(customStarts.every((id) => id === workspaceProject.id));

  // Existing thread created before Change folder keeps its original folder (7-1).
  const firstReply = await rt.command("local.agent.reply", {
    ...scope,
    threadId: first.threadId,
    prompt: "Reply after folder change",
    model: "fixture",
  });
  const firstReplyDone = await waitForRunEnd(rt, first.threadId, firstReply.runId);
  assert.equal(firstReplyDone.run.state, "completed");
  assert.equal(firstReplyDone.view.thread.cwd, initial.path);

  // Project thread still uses repo root after workspace folder change.
  const projectRun2 = await rt.command("local.agent.start", {
    ...conn,
    channelId: "ch-proj-a",
    projectId: "proj-a",
    model: "fixture",
    prompt: "Project work after workspace folder change",
  });
  const projectDone2 = await waitForRunEnd(rt, projectRun2.threadId, projectRun2.runId);
  assert.equal(projectDone2.run.state, "completed");
  assert.equal(projectDone2.view.thread.cwd, await realpath(projectRepo));

  // Missing custom workspace folder reports the spec's folder-missing error (6-2).
  await rm(customFolder, { recursive: true, force: true });
  await assert.rejects(
    rt.command("local.agent.start", {
      ...conn,
      channelId: "ch-workspace",
      projectId: null,
      model: "fixture",
      prompt: "Deleted custom folder",
    }),
    (err) =>
      err.code === "folder_missing" &&
      err.message === `The local folder ${realCustom} was not found.`,
  );

  // Verify harness trace recorded matching cwds for thread 1 and thread 2, and custom cwd for thread 3.
  const starts = (await readFile(trace, "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse)
    .filter((entry) => entry.method === "thread/start");
  const startCwds = starts.map((s) => s.params.cwd);
  assert.equal(startCwds.filter((c) => c === initial.path).length >= 2, true);
  assert.equal(startCwds.includes(realCustom), true);
  assert.equal(startCwds.includes(await realpath(projectRepo)), true);
});

test("default workspace folder formats ~/Work System/{workspaceName}, sanitizes names, and enforces account scope", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ws-folder-default-"));
  const fakeHome = join(dir, "home");
  const regDir = join(dir, "reg");
  await mkdir(fakeHome, { recursive: true });
  await mkdir(regDir, { recursive: true });
  t.after(() => rm(dir, { recursive: true, force: true }));

  const realHome = await realpath(fakeHome);
  const path = defaultWorkspaceFolder("TeamName", regDir, {
    home: fakeHome,
    localDataDir: null,
  });
  assert.equal(path, join(realHome, "Work System", "TeamName"));
  assert.equal(
    displayWorkspaceFolder(path, fakeHome),
    "~/Work System/TeamName",
  );
  assert.equal(displayWorkspaceFolder(realHome, fakeHome), "~");
  assert.equal(
    displayWorkspaceFolder("/Volumes/Work/Scratch", fakeHome),
    "/Volumes/Work/Scratch",
  );
  assert.equal(sanitizeWorkspaceFolderName("Acme / Lab:1"), "Acme - Lab-1");
  assert.equal(sanitizeWorkspaceFolderName(".."), "Workspace");
  assert.equal(sanitizeWorkspaceFolderName("   "), "Workspace");

  const prevDataDir = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "local-data");
  const rt = new Runtime();
  t.after(() => {
    rt.close();
    if (prevDataDir === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = prevDataDir;
  });

  await rt.parent({
    type: "bind",
    accountId: "owner",
    workspaceId: "ws-1",
    workspaceName: "BoundTeam",
    serverOrigin: "https://workspace.example.test",
  });

  const got = await rt.command("local.agent.workspaceFolder.get", {
    expectedMemberId: "owner",
    expectedWorkspaceId: "ws-1",
  });
  assert.ok(got.path.endsWith(join("Work System", "BoundTeam")));
  assert.equal(got.custom, false);

  await assert.rejects(
    rt.command("local.agent.workspaceFolder.get", {
      expectedMemberId: "other-member",
      expectedWorkspaceId: "ws-1",
    }),
    { code: "wrong_account" },
  );
  await assert.rejects(
    rt.command("local.agent.workspaceFolder.get", {
      expectedMemberId: "owner",
      expectedWorkspaceId: "other-ws",
    }),
    { code: "wrong_account" },
  );
});
