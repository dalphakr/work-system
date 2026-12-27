import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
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
import { LocalError } from "../src/http.ts";
import { git } from "../src/lifetime.ts";
import { Runtime } from "../src/runtime.ts";

test("creating a Company folder uses the authorized release, preserves bytes, branch and existing paths", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ws company "))),
    root = join(dir, "project");
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "device");
  const rt = new Runtime();
  t.after(async () => {
    rt.close();
    if (old === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
  await git(dir, "init", "-b", "fixture", root);
  await git(
    root,
    "remote",
    "add",
    "origin",
    "git@github.com:fixture/companies.git",
  );
  await mkdir(join(root, "거래처"));
  const pluginId = randomUUID(),
    releaseId = randomUUID(),
    projectId = randomUUID();
  await rt.parent({
    type: "bind",
    accountId: "owner",
    workspaceId: "workspace",
    serverOrigin: "http://127.0.0.1",
    sessionCookie: "actor=fixture",
  });
  await rt.projects.command("local.connectFolder", {
    projectId,
    repository: "fixture/companies",
    method: "existing",
    defaultBranch: "fixture",
    ...(await rt.projects.grant(root)),
  });
  const crm = new URL(
    "../skills/work-system-plugin/examples/crm/templates/company/",
    import.meta.url,
  );
  const files = await Promise.all(
    (await readdir(crm)).map(async (path) => ({
      path,
      data: (await readFile(new URL(path, crm))).toString("base64"),
    })),
  );
  files.push(
    { path: "nested/icon.bin", data: "AP8A" },
    { path: "notes/empty", data: "" },
  );
  let allowed = true,
    hook;
  rt.sync.post = async (name, input) => {
    assert.equal(name, "plugin.getTemplate");
    assert.deepEqual(input, {
      projectId,
      pluginId,
      releaseId,
      extension: "company",
      kind: "folder",
    });
    if (!allowed) throw new LocalError("forbidden", "Permission revoked.", 403);
    if (hook) await hook();
    return { pluginId, releaseId, files };
  };
  const args = {
    projectId,
    pluginId,
    releaseId,
    extension: "company",
    source: "installed",
    folder: "거래처",
    name: "한빛",
    expectedBranch: "fixture",
    expectedMemberId: "owner",
  };
  const create = (extra = {}) =>
    rt.command("local.customFile.create", { ...args, ...extra });
  const all = await Promise.allSettled([create(), create()]);
  assert.deepEqual(all[0].value, { path: "거래처/한빛.company" });
  assert.equal(all[1].reason.code, "already_exists");
  for (const f of files)
    assert.equal(
      (await readFile(join(root, all[0].value.path, f.path))).toString(
        "base64",
      ),
      f.data,
    );
  assert.equal((await git(root, "branch", "--show-current")).trim(), "fixture");
  await mkdir(join(root, "거래처/기존.company"));
  await assert.rejects(create({ name: "기존" }), { code: "already_exists" });
  await assert.rejects(create({ name: "../elsewhere" }));
  await assert.rejects(create({ expectedMemberId: "other" }), {
    code: "wrong_account",
  });
  await symlink(dir, join(root, "alias"));
  await assert.rejects(create({ folder: "alias" }), { code: "folder_missing" });
  hook = async () => {
    allowed = false;
    hook = undefined;
  };
  await assert.rejects(create({ name: "권한" }), { code: "forbidden" });
  assert.deepEqual(
    (await readdir(join(root, "거래처"))).sort(),
    ["기존.company", "한빛.company"].sort(),
  );
  allowed = true;
  await git(root, "switch", "--orphan", "elsewhere");
  await assert.rejects(create({ name: "다른" }), { code: "conflict" });
});

test("creating a custom file rejects names over 255 UTF-8 bytes and allows git-ignored folders", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ws custom "))),
    root = join(dir, "project");
  const old = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "device");
  const rt = new Runtime();
  t.after(async () => {
    rt.close();
    if (old === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = old;
    await rm(dir, { recursive: true, force: true });
  });
  await git(dir, "init", "-b", "fixture", root);
  await git(
    root,
    "remote",
    "add",
    "origin",
    "git@github.com:fixture/companies.git",
  );
  await git(root, "config", "user.name", "Fixture");
  await git(root, "config", "user.email", "fixture@example.test");
  await mkdir(join(root, "tracked-ign/sub"), { recursive: true });
  await writeFile(join(root, "tracked-ign/.gitkeep"), "", "utf8");
  await writeFile(join(root, "tracked-ign/sub/.gitkeep"), "", "utf8");
  await git(root, "add", "tracked-ign/.gitkeep", "tracked-ign/sub/.gitkeep");
  await git(root, "commit", "-qm", "track placeholder in ignored folder");
  await writeFile(
    join(root, ".gitignore"),
    "무시폴더/\nign/\ntracked-ign/\nmissing-dir/\nonly-dir/\nfile-pat\n*.tmp\n",
    "utf8",
  );
  await mkdir(join(root, "거래처"));
  await mkdir(join(root, "무시폴더/하위"), { recursive: true });
  await mkdir(join(root, "ign"));
  await mkdir(join(root, "file-pat"));
  await writeFile(join(root, "only-dir"), "plain file\n", "utf8");
  await writeFile(join(root, "notes.tmp"), "temp\n", "utf8");
  const pluginId = randomUUID(),
    releaseId = randomUUID(),
    projectId = randomUUID();
  await rt.parent({
    type: "bind",
    accountId: "owner",
    workspaceId: "workspace",
    serverOrigin: "http://127.0.0.1",
    sessionCookie: "actor=fixture",
  });
  await rt.projects.command("local.connectFolder", {
    projectId,
    repository: "fixture/companies",
    method: "existing",
    defaultBranch: "fixture",
    ...(await rt.projects.grant(root)),
  });
  const files = [
    { path: "profile.md", data: Buffer.from("# Company\n").toString("base64") },
  ];
  rt.sync.post = async (name, input) => {
    if (name === "projects.files.verifyAccess")
      return {
        id: input.projectId,
        repository: "fixture/companies",
        workspaceId: "workspace",
        memberId: "owner",
      };
    if (name === "me.get")
      return { member: { id: "owner" }, workspace: { id: "workspace" } };
    if (name === "projects.get")
      return {
        id: projectId,
        repository: "fixture/companies",
        role: "owner",
        archived: false,
        access: "granted",
      };
    assert.equal(name, "plugin.getTemplate");
    return { pluginId, releaseId, files };
  };
  const base = {
    projectId,
    pluginId,
    releaseId,
    extension: "company",
    source: "installed",
    folder: "거래처",
    expectedBranch: "fixture",
    expectedMemberId: "owner",
  };
  const create = (extra) =>
    rt.command("local.customFile.create", { ...base, ...extra });
  const checkIgnored = (path) =>
    rt.command("local.files.checkIgnored", {
      projectId,
      path,
      expectedMemberId: "owner",
      expectedWorkspaceId: "workspace",
    });

  await t.test(
    "(a) rejects names over 255 UTF-8 bytes without creating files",
    async () => {
      const overKorean = "가".repeat(83);
      assert.equal(Buffer.byteLength(`${overKorean}.company`), 257);
      await assert.rejects(create({ name: overKorean }), {
        code: "invalid_input",
        status: 400,
        message: "Name is too long.",
      });
      const overAscii = "a".repeat(248);
      assert.equal(Buffer.byteLength(`${overAscii}.company`), 256);
      await assert.rejects(create({ name: overAscii }), {
        code: "invalid_input",
        status: 400,
        message: "Name is too long.",
      });
      assert.deepEqual(await readdir(join(root, "거래처")), []);
    },
  );

  await t.test(
    "(b) creates Korean name at 255 UTF-8 bytes including extension",
    async () => {
      const exactKorean = `${"가".repeat(82)}a`;
      assert.equal(Buffer.byteLength(`${exactKorean}.company`), 255);
      const korean = await create({ name: exactKorean });
      assert.deepEqual(korean, { path: `거래처/${exactKorean}.company` });
      assert.equal(
        await readFile(join(root, korean.path, "profile.md"), "utf8"),
        "# Company\n",
      );
    },
  );

  await t.test(
    "(c) creates in a git-ignored folder and returns only { path }",
    async () => {
      const created = await create({ folder: "무시폴더", name: "숨김" });
      assert.deepEqual(created, { path: "무시폴더/숨김.company" });
      assert.equal(
        await readFile(join(root, created.path, "profile.md"), "utf8"),
        "# Company\n",
      );
    },
  );

  await t.test(
    "(d) local.files.checkIgnored handles root, directory patterns, file patterns and invalid paths",
    async () => {
      assert.deepEqual(await checkIgnored(""), { ignored: false });
      assert.deepEqual(await checkIgnored("거래처"), { ignored: false });
      assert.deepEqual(await checkIgnored("ign"), { ignored: true });
      assert.deepEqual(await checkIgnored("tracked-ign"), { ignored: true });
      assert.deepEqual(await checkIgnored("tracked-ign/sub"), {
        ignored: true,
      });
      assert.deepEqual(await checkIgnored("무시폴더"), { ignored: true });
      assert.deepEqual(await checkIgnored("무시폴더/하위"), { ignored: true });
      assert.deepEqual(await checkIgnored("missing-dir"), { ignored: true });
      assert.deepEqual(await checkIgnored("file-pat"), { ignored: true });
      assert.deepEqual(await checkIgnored("notes.tmp"), { ignored: true });
      assert.deepEqual(await checkIgnored("only-dir"), { ignored: false });
      await assert.rejects(checkIgnored("../outside"));
      await assert.rejects(checkIgnored(".git"));
    },
  );

  await t.test(
    "(e) creates in a tracked git-ignored folder and reports ignored root for scoped project",
    async () => {
      const created = await create({ folder: "tracked-ign", name: "내부" });
      assert.deepEqual(created, { path: "tracked-ign/내부.company" });
      await git(root, "check-ignore", "-q", "--", created.path);
      const scopedProjectId = randomUUID();
      await rt.projects.command("local.connectFolder", {
        projectId: scopedProjectId,
        projectPath: "tracked-ign",
        repository: "fixture/companies",
        method: "existing",
        defaultBranch: "fixture",
        ...(await rt.projects.grant(root)),
      });
      const prevPost = rt.sync.post;
      rt.sync.post = async (name, input) => {
        if (name === "projects.get")
          return {
            id: scopedProjectId,
            repository: "fixture/companies",
            role: "owner",
            archived: false,
            access: "granted",
          };
        return prevPost(name, input);
      };
      try {
        assert.deepEqual(
          await rt.command("local.files.checkIgnored", {
            projectId: scopedProjectId,
            path: "",
            expectedMemberId: "owner",
            expectedWorkspaceId: "workspace",
          }),
          { ignored: true },
        );
      } finally {
        rt.sync.post = prevPost;
      }
    },
  );

  await t.test(
    "(f) renaming a custom file rejects names over 255 UTF-8 bytes and allows 255 bytes",
    async () => {
      const created = await create({ name: "이름변경" });
      const move = (to) =>
        rt.command("local.files.move", {
          projectId,
          path: created.path,
          to,
          expectedMemberId: "owner",
          expectedWorkspaceId: "workspace",
        });
      const overKorean = `거래처/${"가".repeat(83)}.company`;
      const overAscii = `거래처/${"a".repeat(248)}.company`;
      await assert.rejects(move(overKorean), {
        code: "invalid_input",
        status: 400,
        message: "Name is too long.",
      });
      await assert.rejects(move(overAscii), {
        code: "invalid_input",
        status: 400,
        message: "Name is too long.",
      });
      const exactKorean = `거래처/${"가".repeat(82)}b.company`;
      assert.equal(Buffer.byteLength(`${"가".repeat(82)}b.company`), 255);
      assert.deepEqual(await move(exactKorean), {
        path: exactKorean,
        originalPath: created.path,
      });
    },
  );
});
