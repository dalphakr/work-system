import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deflateSync } from "node:zlib";
import { QueryClient } from "@tanstack/react-query";
import { pluginCommands } from "@work-system/protocol/plugins";

// Exercise the actual tablet file, Git, view and command code. Only the
// compile-time switch and the two HTTP transports are substituted.
const hook = registerHooks({
  load(url, context, next) {
    return url.endsWith("/ipad/platform.ts")
      ? {
          shortCircuit: true,
          format: "module",
          source:
            "export const isIPad=()=>true; export const hasIPadFiles=()=>true;",
        }
      : next(url, context);
  },
});
const { openView, viewGateway } = await import(
  "../src/features/plugins/gateway.ts"
);
const { fileSession } = await import("../src/features/plugins/file-session.ts");
const { ownView } = await import("../src/features/plugins/media.ts");
const { tabletPluginFile: send, setTabletPluginSnapshot } = await import(
  "../src/ipad/plugin-files/index.ts"
);
const { tabletFiles } = await import("../src/ipad/files/index.ts");
const { openView: openEditor } = await import(
  "../src/features/plugins/editor-open.ts"
);
const { bindEditorSession } = await import(
  "../src/features/plugins/editor-session.ts"
);
const { requestCommand } = await import("../src/api.ts");
hook.deregister();
const csp = { connectDomains: [], frameDomains: [], resourceDomains: [] };
function packaged(key) {
  const pkg = JSON.parse(
    readFileSync(
      new URL(`../../../plugins/${key}/plugin.json`, import.meta.url),
      "utf8",
    ),
  );
  const { screens, fileTypes } = pkg.extensions["work-system"];
  const activeReleaseId = randomUUID();
  return {
    id: randomUUID(),
    name: key,
    activeReleaseId,
    latestReleaseId: activeReleaseId,
    version: pkg.version,
    displayName: pkg.interface.displayName,
    description: pkg.description,
    icon: null,
    source: "included",
    builtIn: true,
    status: "enabled",
    runOn: null,
    addedBy: null,
    canManage: false,
    updateAvailable: false,
    menu: [],
    envKeys: [],
    skillCount: 0,
    csp,
    fileTypes,
    entrypoints: screens.map(({ type, resource, extensions = [], header }) => ({
      type,
      extensions,
      header,
      toolName: null,
      resourceUri: `ui://${key}/${resource}`,
      screen: { path: resource, csp },
    })),
  };
}
const items = ["markdown", "text-editor", "pdf", "media"].map(packaged);
const project = {
  id: "project",
  repository: "example/fixture",
  name: "Example",
  identifier: "EX",
  defaultBranch: "main",
  role: "member",
  access: "granted",
  visibility: "private",
  archived: false,
};
const uriFor = (path) =>
  `ws-file://EX/${path.split("/").map(encodeURIComponent).join("/")}`;
const origin = "http://127.0.0.1:6551";
const hash = (value) => createHash("sha256").update(value).digest("hex");

async function disk(root, input) {
  const { path, op } = input;
  assert.equal(input.lease, "unit-test");
  assert.ok(path.startsWith("/") && !path.split("/").includes(".."));
  const dest = join(root, path);
  switch (op) {
    case "lstat":
    case "stat": {
      const s = await fs.lstat(dest);
      return { ...s, type: s.isFile() ? "file" : "directory" };
    }
    case "readFile":
      return fs.readFile(dest, "base64");
    case "readdir":
      return fs.readdir(dest);
    case "mkdir":
      await fs.mkdir(dest);
      break;
    case "rmdir":
      await fs.rmdir(dest);
      break;
    case "unlink":
      await fs.unlink(dest);
      break;
    case "writeFile":
      await fs.writeFile(dest, Buffer.from(input.data, "base64"), {
        mode: input.mode,
      });
      break;
    case "rename":
      await fs.rename(dest, join(root, input.to));
      break;
    default:
      assert.fail(op);
  }
  return null;
}
async function fixture(t) {
  const root = await fs.mkdtemp(
    join(process.env.RUN || tmpdir(), "ipad-plugin-files-"),
  );
  const write = (path, body) => fs.writeFile(join(root, "repo", path), body);
  const read = (path) => fs.readFile(join(root, "repo", path), "utf8");
  const select = (branch) => write(".git/HEAD", `ref: refs/heads/${branch}\n`);
  await fs.mkdir(join(root, "repo/.git/refs/heads"), { recursive: true });
  await fs.mkdir(join(root, "repo/docs"));
  await select("main");
  await write(
    ".git/config",
    '[remote "origin"]\nurl = https://github.com/example/fixture.git\n',
  );
  await write("docs/one.md", "Hello\n![Chart](chart.png)\n[Next](two.md)\n");
  await write("docs/two.md", "Second");
  await write("docs/one.txt", "Text");
  await write(
    "docs/chart.png",
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]),
  );
  const state = {
    workspaceId: randomUUID(),
    memberId: "member",
    writable: true,
    server: true,
  };
  const granted = new Map();
  const calls = [];
  const declarations = new Map();
  const prior = globalThis.window;
  globalThis.window = Object.assign(new EventTarget(), {
    location: { origin },
    workSystemWorkspaces: { origin: "https://example.test" },
  });
  t.after(async () => {
    if (prior) globalThis.window = prior;
    else delete globalThis.window;
    for (const viewId of granted.keys())
      await send("local.plugin.closeView", { viewId });
    await fs.rm(root, { recursive: true, force: true });
  });
  function server(name, input) {
    if (name === "projects.issue.forBranch") return null;
    if (name === "plugin.list")
      return { plugins: state.withdrawn ? [] : items };
    if (name === "projects.get") return { ...project, ...state.project };
    if (name === "projects.files.customTypes")
      return {
        types: items.flatMap((item) =>
          item.fileTypes.map((t) => ({
            ...t,
            pluginId: item.id,
            pluginName: item.name,
            releaseId: item.activeReleaseId,
            required: [],
            isDefault: true,
          })),
        ),
      };
    if (name === "plugin.viewStatus")
      return {
        state: "active",
        writable: state.server,
        canComment: state.server,
        attachment: false,
      };
    if (name === "plugin.setEditing") return { ok: true };
    if (name === "rdb.list")
      return {
        rdbs: [
          {
            id: state.workspaceId,
            name: "workspace",
            display_name: "Workspace",
            kind: "builtin",
            visibility: "private",
            status: "available",
            my_role: "member",
            can_write: true,
            require_review: false,
          },
        ],
      };
    if (name === "plugin.runLocalDocumentQuery")
      return {
        branch: "original",
        columns: [],
        rows: [],
        truncated: false,
        sql: "select 1",
        resultAt: new Date().toISOString(),
      };
    if (name === "projects.list") return { projects: [project] };
    if (name === "plugin.open") {
      const p = items.find((row) => row.id === input.pluginId);
      const entry = p.entrypoints.find((e) => e.type === input.entrypoint);
      const viewId = randomUUID();
      const body = state.editorBody ?? "<main/>";
      const reused = input.cachedEditor?.sha256 === hash(body);
      const file = input.attachmentId
        ? {
            attachmentId: input.attachmentId,
            name: "report.pdf",
            resourceUri: `attachment://${input.attachmentId}`,
            writable: false,
            attachment: true,
          }
        : input.filePath
          ? {
              projectId: project.id,
              path: input.filePath,
              name: input.filePath.split("/").at(-1),
              resourceUri:
                uriFor(input.filePath) + (input.ref ? `?ref=${input.ref}` : ""),
              ref: input.ref,
              kind: "file",
              writable:
                input.fileSource === "local" &&
                entry.type === "file" &&
                !input.ref,
            }
          : undefined;
      granted.set(viewId, { file, p, input });
      return {
        viewId,
        pluginId: p.id,
        releaseId: p.activeReleaseId,
        entrypoint: entry.type,
        toolName: null,
        input: {},
        result: null,
        csp,
        resource: {
          uri: entry.resourceUri,
          mimeType: "text/html",
          text: reused ? "" : body,
        },
        editor: { sha256: hash(body), reused },
        hostContext: {
          workspace: { id: state.workspaceId, name: "Workspace" },
          member: { id: state.memberId, name: "Member" },
          path: "/",
          file,
        },
      };
    }
    if (name === "plugin.closeView") {
      granted.delete(input.viewId);
      return { ok: true };
    }
    const issued = granted.get(input.viewId);
    assert.ok(issued, name);
    if (name === "plugin.readResource") {
      assert.equal(issued.file.resourceUri, input.uri);
      return {
        contents: [
          { uri: input.uri, blob: "AA==", mimeType: "application/pdf" },
        ],
      };
    }
    if (name === "plugin.finishWrite") return { ok: true };
    const actor = { workspaceId: state.workspaceId, memberId: state.memberId };
    if (name === "plugin.localFileScope")
      return {
        ...actor,
        documentUri: issued.file?.resourceUri,
        projects: [project],
        types: issued.p.fileTypes.map((f) => ({ ...f, required: [] })),
      };
    if (name === "plugin.confirmLocalReferences") {
      const { targets, viewId, ...proof } = input;
      return {
        items: targets.map(({ uri }) => {
          const referenceId = hash(uri);
          declarations.set(referenceId, {
            ...proof,
            referenceId,
            parentViewId: viewId,
            targetUri: uri,
          });
          return {
            referenceId,
            resourceUri: uri,
            filePath: uri.slice(13),
            projectId: project.id,
          };
        }),
      };
    }
    assert.equal(name, "plugin.verifyView");
    const writable =
      !!issued.file?.writable &&
      state.server &&
      issued.file.resourceUri === input.uri;
    const check = declarations.get(issued.input.referenceId);
    return {
      ...actor,
      resourceUri: input.uri,
      projectId: project.id,
      filePath: issued.file?.path ?? input.uri.slice(13),
      ref: issued.file?.ref ?? null,
      ...(issued.input.refOrigin?.kind === "local-head" && {
        localHeadRepository: project.repository,
      }),
      fileSource: "local",
      writable,
      ...(writable && { writeRoot: { uri: input.uri, kind: "file" } }),
      ...(check && { referenceChecks: [check] }),
      ...state.override,
    };
  }
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const raw = JSON.parse(opts.body);
    const name = url.split("/").at(-1);
    if (name === "disk") {
      try {
        return Response.json({ value: await disk(root, raw) });
      } catch (e) {
        if (!e.code) throw e;
        return Response.json({ error: { code: e.code, message: e.code } });
      }
    }
    if (name === "checkout")
      return Response.json({
        value: {
          lease: "unit-test",
          writable: state.writable,
          identity: {
            memberId: state.memberId,
            workspaceId: state.workspaceId,
            projectId: project.id,
            repository: project.repository,
            origin: state.origin ?? "https://example.test",
            storageOrigin: state.storageOrigin,
            defaultBranch: "main",
          },
        },
      });
    calls.push([name, raw]);
    if (
      [
        "plugin.open",
        "plugin.verifyView",
        "plugin.viewStatus",
        "plugin.setEditing",
      ].includes(name)
    ) {
      if (state.transportError)
        return Response.json(
          {
            error: {
              code: "transport_error",
              message: "The connection could not be verified.",
            },
          },
          { status: 502 },
        );
      if (state.denied)
        return Response.json(
          { error: { code: "forbidden", message: "Access revoked." } },
          { status: 403 },
        );
      if (state.disconnected)
        return Response.json(
          {
            error: {
              code:
                name === "plugin.open" && state.offlineProof && raw.cachedEditor
                  ? "offline_editor"
                  : "server_unreachable",
              message: "Offline.",
            },
          },
          { status: 503 },
        );
    }
    if (name === "runtime") {
      assert.ok(!JSON.stringify(raw).includes("deviceKey"));
      return Response.json({ value: server(raw.name, raw.input) });
    }
    if (name === "media" || name === "offline")
      return Response.json({
        value: {
          url: `${origin}/api/local-media/${hash(raw.uri)}`,
          byteSize: raw.base64 ? Buffer.byteLength(raw.base64, "base64") : 9,
          expiresAt: new Date(Date.now() + 60000).toISOString(),
        },
      });
    if (name === "close") return Response.json({ value: null });
    if (name === "plugin.verifyView" && state.revokeOnVerify) {
      if (--state.revokeOnVerify === 0)
        state.override = { memberId: "changed" };
    }
    return Response.json(server(name, raw));
  });
  async function open(
    filePath = "docs/one.md",
    entrypoint = "file",
    builtin = "markdown",
    options = {},
  ) {
    const { parentViewId, referenceId, ...other } = options;
    const view = await openView(
      {
        pluginId: items.find((i) => i.name === builtin).id,
        source: "installed",
        entrypoint,
        ...(entrypoint !== "global" && {
          projectId: project.id,
          filePath,
          fileSource: "local",
        }),
        ...other,
      },
      parentViewId,
      undefined,
      undefined,
      referenceId ? { referenceId } : undefined,
    );
    const uri = view.hostContext.file?.resourceUri;
    const viewId = view.viewId;
    const session = fileSession(
      viewId,
      uri
        ? { uri, local: true, writable: view.hostContext.file.writable }
        : undefined,
      send,
    );
    const call = (op, args = {}) =>
      send(`local.plugin.${op}`, { viewId, uri, ...args });
    return { view, uri, viewId, session, call };
  }
  return { open, write, read, select, state, calls, root };
}

test("a checked File view performs a conditional save against the same working tree as tabletFiles", async (t) => {
  const { open, read, calls, state } = await fixture(t);
  const { session, uri, call } = await open();
  const before = await session.read(uri, true);
  assert.equal(before.recovery.draft, null);
  const { etag } = before.contents[0]._meta;
  const body = "서울 한글\n";
  await call("noteDocumentEdit", { revision: 1, digest: hash(body), etag });
  const ack = await session.write({
    uri,
    ifMatch: etag,
    text: body,
    revision: 1,
  });
  assert.equal(await read("docs/one.md"), body);
  assert.equal(
    (
      await tabletFiles("local.files.read", {
        projectId: project.id,
        path: "docs/one.md",
      })
    ).revision,
    ack.etag,
  );
  assert.equal((await call("sourceStatus")).etag, ack.etag);
  const checks = calls.filter(
    ([name, p]) => name === "plugin.verifyView" && p.save,
  );
  assert.equal(checks.length, 2);
  assert.deepEqual(checks[0][1].save.pending, {
    revision: 1,
    contentHash: hash(body),
    ifMatch: etag,
  });
  assert.equal(
    checks[0][1].save.writeId,
    calls.find(([name]) => name === "plugin.finishWrite")[1].writeId,
  );
  await assert.rejects(
    session.write({ uri, ifMatch: ack.etag, text: "late", revision: 1 }),
    { code: "conflict" },
  );
  await assert.rejects(
    session.write({ uri, ifMatch: etag, text: "old", revision: 2 }),
    { code: "conflict" },
  );
  state.revokeOnVerify = 2;
  await assert.rejects(
    session.write({ uri, ifMatch: ack.etag, text: "revoked", revision: 2 }),
    { code: "forbidden" },
  );
  assert.equal(await read("docs/one.md"), body);
});

test("a checkout switch detaches the draft. Only the original account, path and branch can recover it", async (t) => {
  const { open, select, state, read } = await fixture(t);
  const { call, session, uri, viewId, view } = await open();
  const { etag } = (await session.read(uri)).contents[0]._meta;
  await select("another");
  assert.deepEqual(await call("sourceStatus"), {
    state: "sourceChanged",
    sameSource: false,
  });
  const saved = { uri, ifMatch: etag, text: "Keep this", revision: 4 };
  await assert.rejects(session.write(saved), { code: "source_changed" });
  await session.draft("keepDraft", saved);
  await ownView(Promise.resolve(view)).close();
  await assert.rejects(send("local.plugin.read", { viewId, uri }), {
    code: "forbidden",
  });
  assert.equal((await (await open()).call("readDraft")).draft, null);
  await select("main");
  assert.equal(
    (await (await open("docs/two.md")).call("readDraft")).draft,
    null,
  );
  state.memberId = "second";
  assert.equal((await (await open()).call("readDraft")).draft, null);
  state.memberId = "member";
  const second = await open();
  const result = await second.session.read(uri, true);
  assert.deepEqual(result.recovery.draft, {
    text: saved.text,
    ifMatch: etag,
    revision: 4,
  });
  await assert.rejects(
    second.call("discardDraft", { ifMatch: etag, revision: 3 }),
    { code: "conflict" },
  );
  await second.session.write(saved);
  await second.call("discardDraft", { ifMatch: etag, revision: 4 });
  assert.equal((await second.call("readDraft")).draft, null);
  assert.equal(await read("docs/one.md"), saved.text);
});

test("a verified address change recovers only that registration's editor draft", async (t) => {
  const { open, state } = await fixture(t);
  const first = await open();
  const { etag } = (await first.session.read(first.uri)).contents[0]._meta;
  await first.session.draft("keepDraft", {
    uri: first.uri,
    ifMatch: etag,
    text: "Earlier draft",
    revision: 7,
  });
  await ownView(Promise.resolve(first.view)).close();
  state.origin = "https://relocated.example.test";
  window.workSystemWorkspaces.origin = state.origin;
  const fresh = await open();
  assert.equal((await fresh.call("readDraft")).draft, null);
  await ownView(Promise.resolve(fresh.view)).close();
  state.storageOrigin = "https://example.test";
  const recovered = await open();
  assert.deepEqual((await recovered.call("readDraft")).draft, {
    ifMatch: etag,
    text: "Earlier draft",
    revision: 7,
  });
});

test("text edits detect another tab, deliberate overwrite and recreation use the latest observed version", async (t) => {
  const { open, read, root } = await fixture(t);
  const first = await open("docs/one.txt", "file", "text-editor");
  const second = await open("docs/one.txt", "file", "text-editor");
  const { etag } = (await first.call("read")).contents[0]._meta;
  await second.call("read");
  const body = { ifMatch: etag, text: "First", revision: 1 };
  const both = await Promise.allSettled([
    first.call("write", body),
    second.call("write", { ...body, text: "Second" }),
  ]);
  assert.deepEqual(
    both.map((r) => r.status),
    ["fulfilled", "rejected"],
  );
  const status = await second.call("sourceStatus");
  assert.equal(status.etag, both[0].value.etag);
  await second.call("write", {
    ...body,
    ifMatch: status.etag,
    text: "Overwrite",
  });
  await fs.unlink(join(root, "repo/docs/one.txt"));
  assert.equal((await second.call("sourceStatus")).state, "deleted");
  await second.call("write", { ifMatch: null, text: "Recreated", revision: 2 });
  assert.equal(await read("docs/one.txt"), "Recreated");
});

test("a Preview, a revoked lease, arbitrary siblings and attempts to execute code have no write authority", async (t) => {
  const { open, state, read } = await fixture(t);
  const p = await open("docs/one.md", "preview");
  const { etag } = (await p.call("read")).contents[0]._meta;
  await assert.rejects(
    p.call("write", { text: "bad", ifMatch: etag, revision: 1 }),
    { code: "forbidden" },
  );
  await assert.rejects(p.call("readDraft"), { code: "forbidden" });
  await assert.rejects(p.call("read", { uri: uriFor("docs/two.md") }), {
    code: "forbidden",
  });
  await assert.rejects(p.call("read", { uri: uriFor(".git/config") }), {
    code: "forbidden",
  });
  await assert.rejects(p.call("openServerHead"), { code: "method_not_found" });
  await assert.rejects(p.call("callTool"), { code: "method_not_found" });
  const a = await open();
  await a.call("read");
  state.server = false;
  await assert.rejects(
    a.call("write", { text: "bad", ifMatch: etag, revision: 1 }),
    { code: "forbidden" },
  );
  state.server = true;
  state.writable = false;
  await assert.rejects(
    a.call("write", { text: "bad", ifMatch: etag, revision: 1 }),
    { code: "forbidden" },
  );
  state.memberId = "other";
  await assert.rejects(a.call("read"), { code: "wrong_account" });
  assert.match(await read("docs/one.md"), /^Hello/);
});

test("a declared media preview depends on its original saved parent and closes its ticket", async (t) => {
  const { open, calls, write } = await fixture(t);
  const p = await open();
  const { etag, revision } = (await p.call("read")).contents[0]._meta;
  const resolve = (markdown) =>
    p.call("resolveDocumentReference", { etag, revision, markdown });
  await assert.rejects(resolve("![Other](chart.png)"), { code: "not_found" });
  const link = await p.call("resolveDocumentLink", {
    etag,
    revision,
    markdown: "[Next](two.md)",
  });
  assert.equal(link.filePath, "docs/two.md");
  const ref = await resolve("![Chart](chart.png)");
  const child = await open("docs/chart.png", "preview", "media", {
    parentViewId: p.viewId,
    referenceId: ref.referenceId,
  });
  const media = await child.call("mediaUrl");
  assert.equal(media.byteSize, 9);
  assert.deepEqual(calls.find(([name]) => name === "media")[1], {
    lease: "unit-test",
    path: "docs/chart.png",
    viewId: child.viewId,
    uri: child.uri,
  });
  await write("docs/one.md", "No image");
  await assert.rejects(child.call("mediaUrl"), { code: "conflict" });
  assert.equal(calls.filter(([name]) => name === "media").length, 1);
  await p.call("sourceStatus");
  await assert.rejects(child.call("mediaUrl"), { code: "forbidden" });
  assert.equal(
    calls.some(([name]) => name === "close"),
    true,
  );
  await ownView(Promise.resolve(child.view)).close();
  assert.deepEqual(calls.find(([name]) => name === "close")[1], {
    viewId: child.viewId,
  });
});

test("Global reads only regular rows returned by the active file type and repository scope", async (t) => {
  const { open, state } = await fixture(t);
  const { call, viewId } = await open(undefined, "global");
  const list = (member) =>
    send("local.customFile.listByExtension", {
      viewId,
      kind: "file",
      extensions: "declared",
      expectedMemberId: member,
    });
  await assert.rejects(list("other"), { code: "forbidden" });
  const result = await list(state.memberId);
  const { items } = pluginCommands.listFiles.output.parse(result);
  assert.deepEqual(items.map((i) => i.path).sort(), [
    "docs/one.md",
    "docs/two.md",
  ]);
  assert.deepEqual(result.projectIds, [project.id]);
  assert.equal(
    (await call("read", { uri: uriFor("docs/two.md") })).contents[0].text,
    "Second",
  );
  await assert.rejects(call("read", { uri: uriFor("docs/one.txt") }), {
    code: "forbidden",
  });
  await assert.rejects(
    call("write", {
      uri: uriFor("docs/two.md"),
      ifMatch: null,
      text: "No",
      revision: 1,
    }),
    { code: "forbidden" },
  );
});

test("staged paste needs a real reference and the same version, saves once and never replaces a sibling", async (t) => {
  const { open, read, write, root } = await fixture(t);
  const bitmap = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async (blob) => {
    assert.equal(blob.type, "image/png");
    return { close() {} };
  };
  t.after(() => {
    if (bitmap) globalThis.createImageBitmap = bitmap;
    else delete globalThis.createImageBitmap;
  });
  const file = await open();
  const { etag: ifMatch, revision } = (await file.call("read")).contents[0]
    ._meta;
  await fs.mkdir(join(root, "repo/docs/assets"));
  await write("docs/assets/chart.png", "untouched");
  const data =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const input = {
    operationId: randomUUID(),
    ifMatch,
    revision,
    kind: "drop",
    images: [{ data, mimeType: "image/png", originalName: "chart.png" }],
  };
  const result = await file.call("prepareAssets", input);
  assert.deepEqual(result.paths, ["assets/chart 1.png"]);
  const save = {
    text: "![Chart](assets/chart%201.png)",
    assetOperationIds: [input.operationId],
    ifMatch,
    revision: 1,
  };
  const ack = await file.call("write", save);
  assert.deepEqual(await file.call("write", save), ack);
  assert.equal(await read("docs/assets/chart.png"), "untouched");
  assert.equal(
    await fs.readFile(join(root, "repo/docs/assets/chart 1.png"), "base64"),
    data,
  );
  const next = await file.call("prepareAssets", {
    ...input,
    operationId: randomUUID(),
    ifMatch: ack.etag,
    revision: 1,
  });
  await assert.rejects(
    file.call("write", {
      ...save,
      ifMatch: ack.etag,
      revision: 2,
      assetOperationIds: [next.operationId],
    }),
    { code: "conflict" },
  );
  await file.call("cancelAssets", { operationId: next.operationId });
  assert.equal(await read("docs/one.md"), save.text);
});

// Minimal immutable fixture, without invoking Git or staging the user's tree.
async function pinnedFixture(root) {
  const object = async (type, bytes) => {
    const encoded = Buffer.concat([
      Buffer.from(`${type} ${bytes.length}\0`),
      bytes,
    ]);
    const id = createHash("sha1").update(encoded).digest("hex");
    const path = join(root, "repo/.git/objects", id.slice(0, 2));
    await fs.mkdir(path, { recursive: true });
    await fs.writeFile(join(path, id.slice(2)), deflateSync(encoded));
    return id;
  };
  const doc = "```sql total\nselect 1\n```\n";
  const media = Buffer.from("immutable media");
  const tree = [];
  for (const [name, bytes] of [
    ["chart.png", media],
    ["one.md", Buffer.from(doc)],
  ]) {
    tree.push(
      Buffer.from(`100644 ${name}\0`),
      Buffer.from(await object("blob", bytes), "hex"),
    );
  }
  const id = await object("tree", Buffer.concat(tree));
  const actor = "Fixture <fixture@example.test> 1000000000 +0000";
  const ref = await object(
    "commit",
    Buffer.from(`tree ${id}\nauthor ${actor}\ncommitter ${actor}\n\nFixture\n`),
  );
  return { doc, media, ref };
}

test("pinned media and declared queries use only the immutable Git bytes", async (t) => {
  const { open, calls, root } = await fixture(t);
  const { doc, media, ref } = await pinnedFixture(root);
  const pin = { ref, refOrigin: { kind: "project" } };
  const image = await open("chart.png", "file", "media", pin);
  await image.call("mediaUrl");
  const ticket = calls.find(([name]) => name === "media")[1];
  assert.equal(ticket.ref, ref);
  assert.equal(ticket.base64, media.toString("base64"));
  const markdown = await open("one.md", "file", "markdown", pin);
  const {
    contents: [file],
  } = await markdown.call("read");
  assert.equal(file.text, doc);
  const { etag, revision } = file._meta;
  await assert.rejects(
    markdown.call("write", { text: "bad", ifMatch: etag, revision: 1 }),
    { code: "forbidden" },
  );
  const query = { etag, revision, block: "total" };
  await assert.rejects(
    markdown.call("runDocumentQuery", { ...query, documentText: "other" }),
    { code: "conflict" },
  );
  await assert.rejects(
    markdown.call("runDocumentQuery", { ...query, block: "unknown" }),
    { code: "conflict" },
  );
  const result = await markdown.call("runDocumentQuery", query);
  assert.equal(result.branch, "original");
  const sent = calls.filter(
    ([name, p]) =>
      name === "runtime" && p.name === "plugin.runLocalDocumentQuery",
  );
  assert.equal(sent.length, 1);
  assert.equal(sent[0][1].input.documentText, doc);
  assert.deepEqual(sent[0][1].input.local_changes, []);
});

test("the desktop view gateway dispatches local iPad reads, writes and closure without a desktop runtime", async (t) => {
  const { open, read } = await fixture(t);
  const { view, uri } = await open();
  const target = {
    entrypoint: "file",
    source: "installed",
    fileSource: "local",
    projectId: project.id,
    filePath: "docs/one.md",
    pluginId: view.pluginId,
  };
  const signal = new AbortController().signal;
  const host = viewGateway(target, view, signal);
  const resource = await host.resource(uri, signal, true);
  const { etag } = resource.contents[0]._meta;
  assert.equal(resource.recovery.draft, null);
  const value = "Through tabletCommand";
  const result = await host.writeFile({
    uri,
    text: value,
    revision: 1,
    ifMatch: etag,
  });
  assert.notEqual(result.etag, etag);
  assert.equal(await read("docs/one.md"), value);
  await ownView(Promise.resolve(view)).close();
  await assert.rejects(host.resource(uri), { code: "forbidden" });
});

test("the signed working Markdown query binds the edited bytes and rechecks the data snapshot", async (t) => {
  const { open, write, state, calls } = await fixture(t);
  const doc = "```sql total\nselect 1\n```\n";
  await write("docs/one.md", doc);
  const { call } = await open();
  const { etag } = (await call("read")).contents[0]._meta;
  const documentText = doc.replace("1", "2");
  await call("noteDocumentEdit", {
    etag,
    revision: 1,
    digest: hash(documentText),
  });
  const query = { etag, revision: 1, block: "total", documentText };
  let snapshots = 0;
  setTabletPluginSnapshot(async (scope) => {
    assert.deepEqual(scope, {
      branch: "original",
      rdb: state.workspaceId,
      expectedMemberId: state.memberId,
      expectedWorkspaceId: state.workspaceId,
    });
    return { changes: [], hash: hash(++snapshots < 4 ? "v1" : "v2") };
  });
  await assert.rejects(
    call("runDocumentQuery", { ...query, documentText: doc }),
    { code: "conflict" },
  );
  const result = await call("runDocumentQuery", query);
  assert.equal(result.rdbId, state.workspaceId);
  assert.equal(
    calls.find(
      ([name, p]) =>
        name === "runtime" && p.name === "plugin.runLocalDocumentQuery",
    )[1].input.documentText,
    documentText,
  );
  await assert.rejects(call("runDocumentQuery", query), { code: "conflict" });
});

test("PDF file bytes are conditional, while an attachment stays on the server path", async (t) => {
  const { open, write, calls } = await fixture(t);
  const ascii = Buffer.from("%PDF-1.5\r\nstartxref\r\n0\r\n%%EOF\r\n");
  await write("ascii.pdf", ascii);
  const plain = await open("ascii.pdf", "file", "pdf");
  const body = (await plain.call("read")).contents[0];
  assert.equal(body.text, undefined);
  assert.equal(body.blob, ascii.toString("base64"));
  await write("report.pdf", Buffer.from([37, 80, 68, 70, 0, 1]));
  const { call } = await open("report.pdf", "file", "pdf");
  const [file] = (await call("read")).contents;
  assert.equal(file.mimeType, "application/pdf");
  assert.ok(file.blob);
  const blob = Buffer.from([37, 80, 68, 70, 0, 2]).toString("base64");
  await call("write", { blob, ifMatch: file._meta.etag, revision: 1 });
  assert.equal((await call("read")).contents[0].blob, blob);
  const target = {
    pluginId: items.find((v) => v.name === "pdf").id,
    entrypoint: "file",
    source: "installed",
    attachmentId: randomUUID(),
  };
  const view = await openView(target);
  const uri = view.hostContext.file.resourceUri;
  const host = viewGateway(target, view, new AbortController().signal);
  assert.equal((await host.resource(uri)).contents[0].blob, "AA==");
  assert.equal(calls.at(-1)[0], "plugin.readResource");
  await assert.rejects(
    send("local.plugin.read", { viewId: view.viewId, uri }),
    { code: "forbidden" },
  );
  await assert.rejects(
    host.writeFile({ uri, blob, ifMatch: null, revision: 1 }),
    { code: "forbidden" },
  );
});

test("the device attests only the checkout's actual HEAD and stops serving it when HEAD moves", async (t) => {
  const { open, root, write, calls } = await fixture(t);
  const { ref, doc } = await pinnedFixture(root);
  await write(".git/refs/heads/main", `${ref}\n`);
  const options = { ref, refOrigin: { kind: "local-head" } };
  const file = await open("one.md", "file", "markdown", options);
  const issued = calls.find(
    ([name, p]) => name === "runtime" && p.name === "plugin.open",
  );
  assert.equal(issued[1].input.ref, ref);
  assert.equal((await file.call("read")).contents[0].text, doc);
  await write(".git/refs/heads/main", `${"a".repeat(40)}\n`);
  await assert.rejects(file.call("read"), { code: "source_changed" });
  await assert.rejects(open("one.md", "file", "markdown", options), {
    code: "conflict",
  });
  assert.equal(
    calls.filter(([name, p]) => name === "runtime" && p.name === "plugin.open")
      .length,
    1,
  );
});

async function offlineFixture(t) {
  const fixtureData = await fixture(t);
  const { state } = fixtureData;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const session = () => {
    client.setQueryData(
      ["plugins", state.workspaceId, state.memberId, "installed"],
      items,
    );
    client.setQueryData(["account", state.workspaceId, state.memberId, "me"], {
      member: { id: state.memberId, name: "Mina" },
      workspace: { id: state.workspaceId, name: "Example" },
    });
    return bindEditorSession(client, state.workspaceId, state.memberId);
  };
  let expire = session();
  t.after(() => {
    expire();
    client.clear();
  });
  const open = async (filePath = "docs/one.md", builtin = "markdown") => {
    const target = {
      source: "installed",
      entrypoint: "file",
      fileSource: "local",
      projectId: project.id,
      filePath,
      pluginId: items.find((item) => item.name === builtin).id,
    };
    const view = await openEditor(target);
    const { viewId } = view;
    const uri = view.hostContext.file.resourceUri;
    const host = viewGateway(target, view, new AbortController().signal);
    return {
      view,
      uri,
      viewId,
      host,
      lifecycle: (name, body = {}) =>
        requestCommand(`plugin.${name}`, { viewId, ...body }),
      read: async () => (await host.resource(uri)).contents[0],
      save: (text, ifMatch, revision) =>
        host.writeFile({ uri, text, ifMatch, revision }),
      close: () => ownView(Promise.resolve(view)).close(),
    };
  };
  return {
    ...fixtureData,
    openChild: fixtureData.open,
    session: () => {
      expire = session();
    },
    open,
  };
}

test("an open editor keeps its local file while offline, cold opens require authenticated bytes and reconnect issues a new grant", async (t) => {
  const { state, open, read, write, calls } = await offlineFixture(t);
  const original = await open();
  const { etag } = (await original.read())._meta;
  state.disconnected = true;
  assert.deepEqual(await original.lifecycle("viewStatus"), {
    state: "active",
    writable: true,
    attachment: false,
    canComment: false,
  });
  assert.deepEqual(await original.lifecycle("setEditing", { dirty: true }), {
    ok: true,
  });
  const saved = await original.save("Offline one", etag, 1);
  assert.equal(await read("docs/one.md"), "Offline one");
  await original.close();
  await assert.rejects(open(), { code: "server_unreachable" });
  state.offlineProof = true;
  const local = await open();
  assert.match(local.viewId, /^ipad-editor:/);
  assert.equal(local.view.resource.text, "<main/>");
  const current = await local.read();
  assert.equal(current._meta.etag, saved.etag);
  await write("docs/one.md", "A newer edit");
  await assert.rejects(local.save("Stale", saved.etag, 2), {
    code: "conflict",
  });
  assert.equal(await read("docs/one.md"), "A newer edit");
  const next = await local.read();
  await local.save("Offline two", next._meta.etag, 2);
  state.disconnected = false;
  assert.equal((await local.lifecycle("viewStatus")).state, "active");
  const remote = (await local.read())._meta;
  await local.save("Reconnected", remote.etag, 3);
  assert.equal(await read("docs/one.md"), "Reconnected");
  await local.close();
  assert.equal(
    calls.some(([, body]) => String(body.viewId).startsWith("ipad-editor:")),
    false,
  );
  assert.equal(
    calls.filter(([name]) => name === "plugin.finishWrite").length,
    1,
  );
});

test("a changed workspace member, release or explicit refusal cannot use an editor's previous offline access", async (t) => {
  const { state, open, session, read } = await offlineFixture(t);
  const file = await open();
  const snapshot = await file.read();
  state.disconnected = true;
  state.project = { role: null };
  await assert.rejects(file.save("No role", snapshot._meta.etag, 1), {
    code: "forbidden",
  });
  state.project = undefined;
  await assert.rejects(file.read(), { code: "forbidden" });
  state.disconnected = false;
  const second = await open();
  await second.read();
  state.denied = true;
  await assert.rejects(second.lifecycle("viewStatus"), { code: "forbidden" });
  state.denied = false;
  state.disconnected = true;
  await assert.rejects(second.read(), { code: "forbidden" });
  await assert.rejects(open(), { code: "server_unreachable" });
  state.disconnected = false;
  const third = await open();
  state.disconnected = true;
  state.withdrawn = true;
  await assert.rejects(third.read(), { code: "forbidden" });
  state.withdrawn = false;
  state.disconnected = false;
  const fourth = await open();
  session();
  state.disconnected = true;
  await assert.rejects(fourth.read(), { code: "forbidden" });
  await assert.rejects(open(), { code: "server_unreachable" });
  assert.equal(await read("docs/one.md"), snapshot.text);
});

test("an offline editor refuses a changed server body before submitting any bytes", async (t) => {
  const { state, open, read, calls } = await offlineFixture(t);
  const live = await open();
  await live.close();
  state.disconnected = true;
  state.offlineProof = true;
  const file = await open("docs/two.md");
  const content = await file.read();
  state.disconnected = false;
  state.editorBody = "<main>New package</main>";
  await assert.rejects(file.save("Attempted write", content._meta.etag, 1), {
    code: "forbidden",
  });
  assert.equal(await read("docs/two.md"), content.text);
  assert.equal(
    calls.filter(
      ([name, body]) =>
        name === "plugin.verifyView" && body.operation === "write",
    ).length,
    0,
  );
});

test("TLS failure, a missing receipt and an offline asset request do not authorize new disk writes", async (t) => {
  const { state, open, read, calls } = await offlineFixture(t);
  const live = await open();
  const original = await live.read();
  state.transportError = true;
  await assert.rejects(live.save("TLS", original._meta.etag, 1), {
    code: "transport_error",
  });
  await assert.rejects(open(), { code: "transport_error" });
  state.transportError = false;
  state.disconnected = state.offlineProof = true;
  const offline = await open();
  await offline.read();
  await assert.rejects(
    send("local.plugin.prepareAssets", {
      viewId: offline.viewId,
      uri: offline.uri,
      operationId: randomUUID(),
      ifMatch: original._meta.etag,
      revision: 0,
      kind: "paste",
      images: [{ data: "AA==", mimeType: "image/png" }],
    }),
    { code: "server_unreachable" },
  );
  state.offlineProof = false;
  await assert.rejects(offline.save("No receipt", original._meta.etag, 1), {
    code: "server_unreachable",
  });
  assert.equal(await read("docs/one.md"), original.text);
  assert.equal(
    calls.filter(([name]) => name === "plugin.finishWrite").length,
    0,
  );
});

test("a disconnected Media File requests one checkout-bound native ticket and cannot select a sibling", async (t) => {
  const { state, open, calls } = await offlineFixture(t);
  const live = await open("docs/chart.png", "media");
  await live.close();
  state.disconnected = state.offlineProof = true;
  const file = await open("docs/chart.png", "media");
  const { uri, viewId } = file;
  const ticket = await send("local.plugin.mediaUrl", { uri, viewId });
  assert.equal(ticket.byteSize, 9);
  await assert.rejects(
    send("local.plugin.mediaUrl", { uri: uriFor("docs/other.png"), viewId }),
    { code: "forbidden" },
  );
  const all = calls
    .filter(([name]) => name === "offline")
    .map(([, input]) => input);
  const plugin = items.find((i) => i.name === "media");
  assert.deepEqual(all, [
    {
      lease: "unit-test",
      viewId,
      uri,
      path: "docs/chart.png",
      pluginId: plugin.id,
      cachedEditor: {
        releaseId: plugin.activeReleaseId,
        uri: "ui://media/viewer.html",
        sha256: hash("<main/>"),
      },
    },
  ]);
  await file.close();
  assert.equal(calls.find(([name]) => name === "close")[1].viewId, viewId);
});

test("a live Media renewal uses a stable offline UUID and retires both ticket identities", async (t) => {
  const { state, open, calls } = await offlineFixture(t);
  const file = await open("docs/chart.png", "media");
  const { uri, viewId } = file;
  const renew = () => send("local.plugin.mediaUrl", { uri, viewId });
  await renew();
  state.disconnected = true;
  await renew();
  await renew();
  state.disconnected = false;
  await renew();
  const offline = calls
    .filter(([name]) => name === "offline")
    .map(([, args]) => args);
  assert.equal(offline.length, 2);
  assert.deepEqual(offline[0], offline[1]);
  assert.match(
    offline[0].viewId,
    /^ipad-editor:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
  );
  assert.deepEqual(Object.keys(offline[0]).sort(), [
    "cachedEditor",
    "lease",
    "path",
    "pluginId",
    "uri",
    "viewId",
  ]);
  assert.equal(offline[0].uri, uri);
  assert.deepEqual(
    calls.filter(([n]) => n === "media").map(([, input]) => input.viewId),
    [viewId, viewId],
  );
  await file.close();
  assert.deepEqual(
    calls
      .filter(([n]) => n === "close")
      .map(([, input]) => input.viewId)
      .sort(),
    [viewId, offline[0].viewId].sort(),
  );
});

test("disconnected branches isolate draft recovery, including a later disk replacement", async (t) => {
  const { open, select, state, read, write } = await offlineFixture(t);
  const first = await open();
  const { uri } = first;
  const original = await first.read();
  state.disconnected = state.offlineProof = true;
  const draft = {
    ifMatch: original._meta.etag,
    text: "Recover my changes",
    revision: 3,
  };
  await select("review");
  await assert.rejects(first.save(draft.text, draft.ifMatch, draft.revision), {
    code: "source_changed",
  });
  await first.host.draft("keepDraft", { uri, ...draft });
  await first.close();
  const review = await open();
  assert.deepEqual(await review.host.draft("readDraft", { uri }), {
    draft: null,
  });
  await review.close();
  await select("main");
  await write("docs/one.md", "Updated in Files");
  const recovered = await open();
  const loaded = await recovered.host.resource(uri, undefined, true);
  assert.equal(loaded.contents[0].text, "Updated in Files");
  assert.deepEqual(loaded.recovery.draft, draft);
  state.disconnected = false;
  await assert.rejects(
    recovered.save(draft.text, draft.ifMatch, draft.revision),
    { code: "conflict" },
  );
  assert.equal(await read("docs/one.md"), "Updated in Files");
  assert.deepEqual(await recovered.host.draft("readDraft", { uri }), { draft });
  await recovered.close();
});

test("a live permission downgrade cannot become a fresh offline editing grant", async (t) => {
  const { state, open, read } = await offlineFixture(t);
  const file = await open();
  const initial = await file.read();
  state.server = false;
  assert.equal((await file.lifecycle("viewStatus")).writable, false);
  state.disconnected = state.offlineProof = true;
  await assert.rejects(file.lifecycle("viewStatus"), { code: "forbidden" });
  await assert.rejects(file.save("No", initial._meta.etag, 1), {
    code: "forbidden",
  });
  assert.equal(await read("docs/one.md"), initial.text);
});

test("reconnected Markdown verifies a linked image with its server parent and closes it with its local tab", async (t) => {
  const { state, open, openChild, calls } = await offlineFixture(t);
  const initial = await open();
  await initial.close();
  state.disconnected = state.offlineProof = true;
  const parent = await open();
  const { viewId, uri } = parent;
  const { etag, revision } = (await parent.read())._meta;
  const resolve = () =>
    send("local.plugin.resolveDocumentReference", {
      viewId,
      uri,
      etag,
      revision,
      markdown: "![Chart](chart.png)",
    });
  await assert.rejects(resolve(), { code: "forbidden" });
  state.disconnected = false;
  await parent.lifecycle("viewStatus");
  const { referenceId } = await resolve();
  const child = await openChild("docs/chart.png", "preview", "media", {
    parentViewId: viewId,
    referenceId,
  });
  assert.equal((await child.call("mediaUrl")).byteSize, 9);
  assert.equal(
    calls.some(
      ([name, body]) =>
        name.startsWith("plugin.") &&
        JSON.stringify(body).includes("ipad-editor:"),
    ),
    false,
  );
  await parent.close();
  await assert.rejects(child.call("mediaUrl"), { code: "forbidden" });
  await ownView(Promise.resolve(child.view)).close();
});
