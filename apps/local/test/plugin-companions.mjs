import assert from "node:assert/strict";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LocalError } from "../src/http.ts";
import { git } from "../src/lifetime.ts";
import { PluginFileScope } from "../src/plugins/file-scope.ts";
import { PluginFiles } from "../src/plugins/files.ts";
import { Projects } from "../src/projects.ts";

const folder = "roll #1";
const raw = `${folder}/Dawn.v1.CR2`,
  sidecar = `${folder}/Dawn.v1.XmP`,
  guard = `${folder}/Dawn.v1.acr`;
const uri = (path) =>
  `ws-file://IMG/${path.split("/").map(encodeURIComponent).join("/")}`;
const metadata = (value) =>
  `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description value="${value}"/></rdf:RDF></x:xmpmeta>`;
const blob = (text) => Buffer.from(text).toString("base64");
const denied = { code: "forbidden" },
  conflict = { code: "conflict" };

async function fixture(t, opened = raw) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "companion-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "working"),
    repository = "fixture/photos";
  const full = (p) => join(root, p),
    save = (p, v) => writeFile(full(p), v),
    load = (p) => readFile(full(p), "utf8");
  await git(dir, "init", "-b", "main", root);
  await git(
    root,
    "remote",
    "add",
    "origin",
    "https://github.com/fixture/photos.git",
  );
  await mkdir(full(folder));
  await save(raw, "negative");
  await save(sidecar, metadata(1));
  const projects = new Projects(join(dir, "state"));
  projects.resolve = async () => ({
    root,
    m: { root, repository, projectId: "p", projectPath: "" },
  });
  const session = {
    writable: true,
    policy: { sidecarFor: ["cr2", "nef"], repository },
    beforeCheck() {},
    grant: {},
  };
  const scope = new PluginFileScope(
    projects,
    "member",
    async (name, params) => {
      if (name === "me.get")
        return { workspace: { id: "workspace" }, member: { id: "member" } };
      assert.equal(name, "plugin.verifyView");
      // No local content, edit data, or sibling path travels with the policy request.
      if (params.purpose) {
        assert.deepEqual(Object.keys(params).sort(), [
          "operation",
          "purpose",
          "uri",
          "viewId",
        ]);
        assert.equal(params.purpose, "companions");
        if (params.uri !== uri(opened))
          throw new LocalError("forbidden", "Wrong root.", 403);
        await session.beforeCheck(params);
      }
      const writable = session.writable && params.uri === uri(opened);
      if (!writable && params.operation === "write")
        throw new LocalError("forbidden", "Not writable.", 403);
      return {
        memberId: "member",
        workspaceId: "workspace",
        projectId: "p",
        fileSource: "local",
        ref: null,
        resourceUri: params.uri,
        filePath: decodeURIComponent(params.uri.slice("ws-file://IMG/".length)),
        writable,
        ...(writable && { writeRoot: { kind: "file", uri: uri(opened) } }),
        ...(params.purpose && { companions: session.policy, ...session.grant }),
      };
    },
    new AbortController().signal,
  );
  const files = new PluginFiles(scope);
  const bound = {
    viewId: "fixture",
    uri: uri(opened),
    expectedMemberId: "member",
    expectedWorkspaceId: "workspace",
  };
  const run = (method, input) => files.command(`local.plugin.${method}`, input);
  const read = async (path, viewId = bound.viewId) =>
    (await run("read", { viewId, uri: uri(path) })).contents[0];
  const inspect = (extra = {}) => run("companions", { ...bound, ...extra });
  const write = (baseline, extra = {}) =>
    run("writeCompanion", {
      ...bound,
      token: baseline.token,
      ifMatch: baseline.sidecar.etag,
      blob: blob(metadata(2)),
      ...extra,
    });
  const observe = async () => {
    await read(opened);
    const first = await inspect();
    if (first.primary && opened !== raw) await read(raw);
    if (first.sidecar.etag && opened !== sidecar) await read(sidecar);
    return first;
  };
  return {
    session,
    files,
    root,
    full,
    save,
    load,
    run,
    read,
    inspect,
    write,
    observe,
    bound,
  };
}

for (const opened of [raw, sidecar])
  test(`conditional sidecar update from ${opened}`, async (t) => {
    const { full, save, load, read, inspect, write, run, root } = await fixture(
      t,
      opened,
    );
    await mkdir(full("other"));
    await save("other/Dawn.v1.CR2", "unrelated");
    await save("other/Dawn.v1.XmP", "unrelated");
    await save(guard, "mask");
    await git(root, "add", "--", raw, sidecar);
    await assert.rejects(inspect(), denied);
    const outer = await read(opened);
    const first = await inspect();
    assert.equal(first.writable, true);
    assert.equal(first.guarded, true);
    assert.equal(first.primary.uri, uri(raw));
    assert.equal(first.sidecar.uri, uri(sidecar));
    assert.equal(
      outer._meta.etag,
      opened === raw ? first.primary.etag : first.sidecar.etag,
    );
    await assert.rejects(write(first), conflict);
    const sibling = await read(opened === raw ? sidecar : raw);
    assert.equal(
      sibling._meta.etag,
      opened === raw ? first.sidecar.etag : first.primary.etag,
    );
    assert.deepEqual(await inspect(), first);
    await assert.rejects(
      run("write", {
        viewId: "fixture",
        uri: sibling.uri,
        ifMatch: sibling._meta.etag,
        text: "bad",
      }),
      denied,
    );
    const ack = await write(first);
    assert.equal(ack.uri, uri(sidecar));
    assert.equal(ack.etag, (await read(sidecar))._meta.etag);
    assert.equal(await load(raw), "negative");
    assert.equal(await load(guard), "mask");
    assert.equal(await load(sidecar), metadata(2));
    assert.equal(await load("other/Dawn.v1.XmP"), "unrelated");
    await assert.rejects(write(first), conflict);
    const second = await inspect();
    assert.notEqual(first.token, second.token);
    await write(second, { blob: blob(metadata(3)) });
    assert.equal(await load(sidecar), metadata(3));
  });

test("missing sidecar has a create-only claim and respects ignored or deleted names", async (t) => {
  const { full, inspect, write, read, load, root, save } = await fixture(t);
  await rm(full(sidecar));
  await read(raw);
  const first = await inspect();
  const created = `${folder}/Dawn.v1.xmp`;
  assert.deepEqual(first.sidecar, { uri: uri(created), etag: null });
  await save(sidecar, "concurrent");
  await assert.rejects(write(first), conflict);
  assert.equal(await load(sidecar), "concurrent");
  await rm(full(sidecar));
  await save(".gitignore", "*.xmp\n");
  await assert.rejects(inspect(), { code: "ignored_file" });
  await rm(full(".gitignore"));
  const ack = await write(await inspect());
  assert.equal(ack.uri, uri(created));
  assert.equal(await load(created), metadata(2));
  await git(root, "add", "--", created);
  await rm(full(created));
  await assert.rejects(inspect(), conflict);
});

test("orphan XMP never pairs with another folder or authorizes a primary write", async (t) => {
  const { full, save, read, inspect, write } = await fixture(t, sidecar);
  await rename(full(raw), full("Dawn.v1.CR2"));
  await read(sidecar);
  const first = await inspect();
  assert.equal(first.primary, null);
  assert.equal(first.writable, false);
  await assert.rejects(write(first), conflict);
  await save(raw, "negative");
  await assert.rejects(write(first), conflict);
});

test("refuse collisions, ambiguous sources, hard links, symlinks, executables, hidden and ignored files", async (t) => {
  const { full, save, read, inspect, write, load } = await fixture(t);
  await read(raw);
  for (const name of ["Dawn.v1.NEF", "dawn.v1.jpg", "Dawn.v1.png"]) {
    const path = `${folder}/${name}`;
    await save(path, "second");
    await assert.rejects(inspect(), conflict);
    await rm(full(path));
  }
  await chmod(full(sidecar), 0o755);
  await assert.rejects(inspect(), denied);
  await chmod(full(sidecar), 0o600);
  await save(".gitignore", "*.XmP\n");
  await assert.rejects(inspect(), { code: "ignored_file" });
  await rm(full(".gitignore"));
  await read(sidecar);
  const first = await inspect();
  await rename(full(sidecar), full("keep"));
  for (const fn of [symlink, link]) {
    await fn(full("keep"), full(sidecar));
    await assert.rejects(inspect(), denied);
    await assert.rejects(write(first));
    await rm(full(sidecar));
  }
  await mkdir(full(sidecar));
  await assert.rejects(inspect(), denied);
  assert.equal(await load("keep"), metadata(1));
  await rename(full(folder), full("other"));
  await symlink(full("other"), full(folder));
  await assert.rejects(inspect());
});

test("an observation is scoped to a view, exact root, user, repository and active checkout", async (t) => {
  const { observe, session, write, inspect, read, root, load } =
    await fixture(t);
  const first = await observe();
  for (const override of [
    { uri: uri(sidecar) },
    { expectedMemberId: "other" },
    { expectedWorkspaceId: "other" },
    { path: "elsewhere.xmp" },
    { uri: uri(raw).replace("Dawn", "%44awn") },
    { target: uri(raw) },
  ])
    await assert.rejects(write(first, override));
  await read(raw, "other");
  await read(sidecar, "other");
  await assert.rejects(write(first, { viewId: "other" }), conflict);
  await assert.rejects(write(first, { ifMatch: null }), conflict);
  await assert.rejects(write(first, { token: "f".repeat(64) }), conflict);
  for (const data of [
    "",
    blob("#!/bin/sh"),
    blob("<script>"),
    blob("<rdf:RDF><!DOCTYPE x>"),
    "CQ= ",
    `${blob(metadata(1))}\n`,
    blob(Buffer.alloc(1024 ** 2 + 1)),
  ])
    await assert.rejects(write(first, { blob: data }));
  const policy = session.policy;
  session.policy = undefined;
  await assert.rejects(inspect(), denied);
  session.policy = { ...policy, repository: "other/photos" };
  await assert.rejects(inspect(), { code: "repository_mismatch" });
  session.policy = policy;
  for (const grant of [
    { ref: "a".repeat(40) },
    { writeRoot: { kind: "folder", uri: uri(raw) } },
    { filePath: "elsewhere.CR2" },
    { memberId: "other" },
    { workspaceId: "other" },
  ]) {
    session.grant = grant;
    await assert.rejects(inspect(), denied);
  }
  session.grant = {};
  session.writable = false;
  assert.equal((await inspect()).writable, false);
  await assert.rejects(write(first), denied);
  session.writable = true;
  await git(root, "symbolic-ref", "HEAD", "refs/heads/other");
  await assert.rejects(write(first), conflict);
  await assert.rejects(inspect(), conflict);
  assert.equal(await load(sidecar), metadata(1));
});

test("recheck all participants and authority immediately before replacement", async (t) => {
  const { session, observe, write, save, full, root, load, files } =
    await fixture(t);
  for (const change of [
    () => save(raw, "changed negative"),
    () => save(guard, "new mask"),
    () => save(guard, "changed mask"),
    () => rm(full(guard)),
    () => save(sidecar, metadata(4)),
    () => save(".gitignore", "*.CR2\n"),
    () => {
      session.writable = false;
    },
    () => files.close("fixture"),
  ]) {
    session.beforeCheck = () => {};
    session.writable = true;
    await rm(full(".gitignore"), { force: true });
    const first = await observe();
    let passes = 0;
    session.beforeCheck = async () => {
      if (++passes === 2) await change();
    };
    await assert.rejects(write(first));
    assert.equal(passes, 2);
    assert.notEqual(await load(sidecar), metadata(2));
    assert.ok(!(await readdir(root)).some((p) => p.startsWith(".ws-edit-")));
  }
});

test("protect an unrelated or active file with a metadata suffix and keep the source unchanged", async (t) => {
  const { observe, write, save, load } = await fixture(t);
  for (const text of [
    "SQLite format 3\0data",
    "<html>content</html>",
    "<rdf:RDF><script>x</script></rdf:RDF>",
  ]) {
    await save(sidecar, text);
    const baseline = await observe();
    await assert.rejects(write(baseline), { code: "invalid_input" });
    assert.equal(await load(sidecar), text);
  }
  assert.equal(await load(raw), "negative");
});

test("an addition at publish time and a competing save cannot replace each other", async (t) => {
  const { session, read, inspect, write, save, load, full } = await fixture(t);
  await rm(full(sidecar));
  await read(raw);
  const initial = await inspect();
  let checks = 0;
  session.beforeCheck = async () => {
    if (++checks === 2) await save(sidecar, metadata(4));
  };
  await assert.rejects(write(initial), conflict);
  assert.equal(await load(sidecar), metadata(4));
  const first = await inspect();
  await read(sidecar);
  const attempts = await Promise.allSettled([
    write(first),
    write(first, { blob: blob(metadata(3)) }),
  ]);
  assert.equal(attempts.filter((a) => a.status === "fulfilled").length, 1);
  assert.equal(
    attempts.find((a) => a.status === "rejected").reason.code,
    "conflict",
  );
  assert.ok([metadata(2), metadata(3)].includes(await load(sidecar)));
});

test("hidden folders and nested checkouts never supply a companion", async (t) => {
  const { root, full, save, read, inspect } = await fixture(t);
  await read(raw);
  await mkdir(full(`${folder}/.git`));
  await assert.rejects(inspect(), { code: "invalid_path" });
  await rm(full(`${folder}/.git`), { recursive: true });
  await save(".gitignore", "*.CR2\n");
  await git(root, "add", "-f", "--", raw);
  await assert.rejects(inspect(), { code: "ignored_file" });
});

test("do not operate in hidden, dependency or application folders", async (t) => {
  for (const folder of [".private", "node_modules", "Photo.app"]) {
    const path = `${folder}/Dawn.CR2`;
    const { full, read, inspect, save } = await fixture(t, path);
    await mkdir(full(folder));
    await save(path, "negative");
    await read(path);
    await assert.rejects(inspect(), denied);
  }
});
