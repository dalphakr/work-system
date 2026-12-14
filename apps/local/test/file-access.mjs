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
  const post = async (name) => {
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
  await assert.rejects(command("move", { path: "note.md", to: "next.md" }), {
    code: "wrong_account",
  });
  assert.equal(await readFile(note, "utf8"), "read only");
});
