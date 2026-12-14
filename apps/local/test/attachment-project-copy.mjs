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
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { attachmentChunkBytes } from "@work-system/protocol/conversations";
import { git, Projects } from "../src/projects.ts";

test("copying an attachment creates one byte-identical working file after checking both ends", async (t) => {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "project-attachment-")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "repo");
  await git(dir, "init", "-b", "main", root);
  await git(
    root,
    "remote",
    "add",
    "origin",
    "https://github.com/example/project",
  );
  await mkdir(join(root, "docs"));
  const attachmentId = randomUUID();
  const bytes = Buffer.alloc(attachmentChunkBytes + 3, 0xb1);
  let readable = true,
    writable = true,
    afterRead;
  const projects = new Projects(
    join(dir, "registration"),
    async (_mapping, write) => {
      assert.equal(write, true);
      if (!writable) throw Error("project access revoked");
    },
    undefined,
    async (source, command, { id, offset }) => {
      assert.equal(source, "remote");
      assert.equal(id, attachmentId);
      if (!readable) throw Error("attachment access revoked");
      if (command === "attachment.get")
        return {
          id,
          name: "original.pdf",
          size: bytes.length,
          ready: true,
          preview: null,
        };
      const part = bytes.subarray(offset, offset + attachmentChunkBytes);
      afterRead?.();
      return { data: part.toString("base64") };
    },
  );
  await projects.command("local.connectFolder", {
    ...(await projects.grant(root)),
    projectId: "project",
    repository: "example/project",
    method: "existing",
    defaultBranch: "main",
  });
  const copy = (folder) =>
    projects.command("local.files.copyAttachment", {
      projectId: "project",
      attachmentId,
      branch: "main",
      source: "remote",
      folder,
    });
  assert.deepEqual(await copy("docs"), { path: "docs/original.pdf" });
  assert.deepEqual(await readFile(join(root, "docs/original.pdf")), bytes);
  await assert.rejects(copy("docs"), { code: "already_exists" });
  assert.deepEqual(await readFile(join(root, "docs/original.pdf")), bytes);
  await mkdir(join(root, "blocked"));
  afterRead = () => {
    writable = false;
  };
  await assert.rejects(copy("blocked"), /project access revoked/);
  assert.deepEqual(await readdir(join(root, "blocked")), []);
  writable = true;
  afterRead = () => {
    readable = false;
  };
  await assert.rejects(copy("blocked"), /attachment access revoked/);
  assert.deepEqual(await readdir(join(root, "blocked")), []);
  readable = true;
  afterRead = undefined;
  await symlink(dir, join(root, "elsewhere"));
  await assert.rejects(copy("elsewhere"), /symbolic link/);
  assert.equal(
    await readFile(join(dir, "original.pdf")).catch((e) => e.code),
    "ENOENT",
  );
});
