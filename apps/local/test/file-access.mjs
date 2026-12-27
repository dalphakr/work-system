import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import {
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { verifyProjectFileAccess } from "../src/file-access.ts";
import { LocalError } from "../src/http.ts";
import { git, Projects } from "../src/projects.ts";

test("ordinary file commands use the current member's grant at publication and before returning file contents", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "project access ")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await git(dir, "init", "-q", "-b", "main");
  const repository = "fixture/access",
    projectId = "project";
  await git(dir, "remote", "add", "origin", `git@github.com:${repository}.git`);
  const note = join(dir, "note.md");
  await writeFile(note, "read only");
  let actor = "member",
    state = {
      id: projectId,
      repository,
      role: "member",
      archived: false,
      access: "granted",
    };
  let onGet = () => {};
  const calls = [];
  const post = async (name, input) => {
    calls.push(name);
    if (name === "projects.files.verifyAccess") {
      assert.deepEqual(input, { projectId });
      await onGet();
      return {
        id: projectId,
        repository,
        workspaceId: "workspace",
        memberId: actor,
      };
    }
    if (name === "me.get")
      return { member: { id: actor }, workspace: { id: "workspace" } };
    assert.equal(name, "projects.get");
    onGet();
    return state;
  };
  const p = new Projects(join(dir, "registration"), (mapping, write) =>
    verifyProjectFileAccess(post, "member", "workspace", mapping, write),
  );
  await p.command("local.connectFolder", {
    projectId,
    repository,
    method: "existing",
    defaultBranch: "main",
    ...(await p.grant(dir)),
  });
  const command = (name, input) =>
    p.command("local.files." + name, { projectId, ...input });
  calls.length = 0;
  await command("read", { path: "note.md" });
  assert.deepEqual(calls, [
    "projects.files.verifyAccess",
    "projects.files.verifyAccess",
  ]);
  const checkout = await p.command("local.getStatus", {
    projectId,
    checkoutOnly: true,
  });
  assert.deepEqual(checkout, {
    connected: true,
    folderPath: dir,
    branch: "main",
  });
  let checks = 0;
  onGet = async () => {
    if (++checks === 2) await writeFile(note, "changed during authorization");
  };
  await assert.rejects(command("read", { path: "note.md" }), {
    code: "file_changed",
  });
  await writeFile(note, "read only");
  checks = 0;
  onGet = async () => {
    if (++checks === 2) await git(dir, "switch", "--orphan", "alternate");
  };
  await assert.rejects(command("read", { path: "note.md" }), {
    code: "file_changed",
  });
  onGet = () => {};
  for (const access of ["failed", "pending", undefined]) {
    state.access = access;
    assert.equal(
      (await command("read", { path: "note.md" })).content,
      "read only",
    );
    await assert.rejects(command("move", { path: "note.md", to: "next.md" }), {
      code: "forbidden",
    });
  }
  state.access = "granted";
  state.role = null;
  assert.equal(
    (await command("read", { path: "note.md" })).content,
    "read only",
  );
  await assert.rejects(command("create", { path: "guest.md", content: "" }), {
    code: "forbidden",
  });
  state.role = "member";
  // Revoke after the first directory has been created, before the staged file is published.
  onGet = () => {
    if (existsSync(join(dir, "new"))) state.access = "pending";
  };
  await assert.rejects(
    command("create", { path: "new/nested/item.md", content: "draft" }),
    { code: "forbidden" },
  );
  await assert.rejects(stat(join(dir, "new")), { code: "ENOENT" });
  state.access = "granted";
  let checked = false;
  onGet = () => {
    if (checked) throw new LocalError("not_found", "No project.", 404);
    checked = true;
  };
  await assert.rejects(command("read", { path: "note.md" }), {
    code: "not_found",
  });
  onGet = () => {};
  actor = "other";
  await assert.rejects(command("read", { path: "note.md" }), {
    code: "wrong_account",
  });
  await assert.rejects(command("move", { path: "note.md", to: "next.md" }), {
    code: "wrong_account",
  });
  assert.equal(await readFile(note, "utf8"), "read only");
});

test("combined local read authorization validates identity and falls back only for an unknown command", async () => {
  const mapping = { projectId: "p", repository: "fixture/access" };
  const response = {
    id: "p",
    memberId: "member",
    workspaceId: "workspace",
    repository: mapping.repository,
  };
  const check = (post) =>
    verifyProjectFileAccess(post, "member", "workspace", mapping, false);
  for (const [change, code] of [
    [{ memberId: "other" }, "wrong_account"],
    [{ workspaceId: "other" }, "wrong_account"],
    [{ id: "other" }, "repository_mismatch"],
    [{ repository: "fixture/other" }, "repository_mismatch"],
  ]) {
    await assert.rejects(
      check(async () => ({ ...response, ...change })),
      { code },
    );
  }
  const calls = [];
  const post = async (name) => {
    calls.push(name);
    if (name === "projects.files.verifyAccess")
      throw new LocalError("not_found", "Command not found.", 404);
    if (name === "me.get")
      return { member: { id: "member" }, workspace: { id: "workspace" } };
    return { ...response, role: null, archived: false, access: "pending" };
  };
  await check(post);
  assert.deepEqual(calls, [
    "projects.files.verifyAccess",
    "me.get",
    "projects.get",
  ]);
  await assert.rejects(
    check(async (name) => {
      assert.equal(name, "projects.files.verifyAccess");
      throw new LocalError("not_found", "Project missing.", 404);
    }),
    { code: "not_found" },
  );
});
