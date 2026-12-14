import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LocalError, listen } from "../src/http.ts";
import { git } from "../src/lifetime.ts";
import { Runtime } from "../src/runtime.ts";

const commit = (root, message) =>
  git(
    root,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-am",
    message,
  );

// 06 FS-03: a device with a linked folder reads a pinned commit's view from its own Git.
test("a pinned-commit view reads files, folders, embeds and media ranges at that commit", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "pinned view ")));
  const root = join(dir, "project"),
    oldData = process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
  process.env.WORK_SYSTEM_LOCAL_DATA_DIR = join(dir, "device");
  const origin = "http://localhost",
    runtime = new Runtime(origin);
  t.after(async () => {
    runtime.close();
    if (oldData === undefined) delete process.env.WORK_SYSTEM_LOCAL_DATA_DIR;
    else process.env.WORK_SYSTEM_LOCAL_DATA_DIR = oldData;
    await rm(dir, { recursive: true, force: true });
  });
  await git(dir, "init", "-b", "main", root);
  await git(
    root,
    "remote",
    "add",
    "origin",
    "git@github.com:fixture/project.git",
  );
  const docPath = "docs/안내.md",
    image = "![](assets/flow.png)",
    wiki = "[[Pinned name]]",
    embed = "![[Current name]]",
    references = [wiki, embed, "[[External alias]]", "[[Pinned name.md]]"].join(
      "\n\n",
    ),
    pinnedPicture =
      '<picture><source srcset="assets/flow.png 2x"><img src="assets/fallback.png"></picture>',
    workingPicture = pinnedPicture.replace(
      "assets/flow.png",
      "assets/working.png",
    ),
    codePicture = workingPicture.replace(
      "assets/working.png",
      "assets/forged.png",
    ),
    pinnedText = `# Pinned\n\n${image}\n\n${pinnedPicture}\n\n${references}\n`,
    workingText = [
      workingPicture,
      "~~~html\n" + codePicture + "\n~~~",
      references,
    ].join("\n\n"),
    targetPath = "notes/record.md",
    pinnedPng = Buffer.from("89504e470d0a1a0a0001020304050607", "hex");
  await mkdir(join(root, "docs/assets"), { recursive: true });
  await mkdir(join(root, "notes"));
  await writeFile(
    join(root, targetPath),
    "---\naliases: [Pinned name]\n---\nold",
  );
  await writeFile(join(root, docPath), pinnedText);
  await writeFile(join(root, "docs/assets/flow.png"), pinnedPng);
  const large = "notes/large.md";
  await writeFile(
    join(root, large),
    "---\naliases: [Elsewhere]\n---\n" + "x".repeat(9 * 1024 * 1024),
  );
  const largeBlob = (await git(root, "hash-object", large)).trim();
  await git(root, "add", ".");
  await commit(root, "Pinned");
  const sha = (await git(root, "rev-parse", "HEAD")).trim();
  // The working tree moves on: a newer commit, a new file and an unsaved edit.
  await writeFile(join(root, "docs/assets/flow.png"), "newer image");
  await writeFile(join(root, "docs/later.md"), "later");
  await git(root, "add", ".");
  await commit(root, "Later");
  await writeFile(join(root, "docs/assets/working.png"), "working image");
  await writeFile(join(root, "docs/assets/forged.png"), "undeclared image");
  await writeFile(join(root, docPath), workingText);
  await writeFile(
    join(root, targetPath),
    "---\naliases: [Current name]\n---\nnew",
  );

  await runtime.parent({
    type: "bind",
    serverOrigin: origin,
    sessionCookie: "fixture",
    accountId: "author",
  });
  await runtime.projects.command("local.connectFolder", {
    projectId: "project",
    repository: "fixture/project",
    defaultBranch: "main",
    method: "existing",
    ...(await runtime.projects.grant(root)),
  });
  const uri = (path) =>
    `ws-file://PROJ/${path.split("/").map(encodeURIComponent).join("/")}?ref=${sha}`;
  const views = new Map([
    ["pinned-doc", { uri: uri(docPath) }],
    ["working-doc", { uri: uri(docPath).split("?")[0] }],
    ["pinned-folder", { uri: uri("docs"), folder: true }],
  ]);
  const checks = new Map();
  runtime.sync.post = async (name, input) => {
    if (name === "me.get")
      return { member: { id: "author" }, workspace: { id: "space" } };
    if (name === "projects.files.customTypes") return { types: [] };
    if (name === "plugin.confirmLocalReferences") {
      const { targets, deviceId, deviceKey, viewId, ...version } = input;
      return {
        items: targets.map((target) => {
          const referenceId = createHash("sha256")
            .update(JSON.stringify([target, version]))
            .digest("hex");
          checks.set(referenceId, {
            ...version,
            parentViewId: viewId,
            targetUri: target.uri,
            referenceId,
          });
          return {
            referenceId,
            resourceUri: target.uri,
            projectId: "project",
            filePath: decodeURIComponent(new URL(target.uri).pathname.slice(1)),
          };
        }),
      };
    }
    if (name !== "plugin.verifyView")
      throw new LocalError("not_found", "Not found.", 404);
    // The server keeps a pinned commit read-only (#1258).
    if (input.operation === "write" || input.operation === "delete")
      throw new LocalError("forbidden", "This view is read-only.", 403);
    const child = checks.get(input.viewId),
      view = views.get(input.viewId),
      folderUri = view?.folder && view.uri.split("?")[0];
    const allowed = child
      ? child.targetUri === input.uri
      : view &&
        (input.uri === view.uri ||
          (folderUri &&
            input.uri.startsWith(`${folderUri}/`) &&
            input.uri.endsWith(`?ref=${sha}`)));
    if (!allowed) throw new LocalError("not_found", "Not found.", 404);
    return {
      resourceUri: input.uri,
      workspaceId: "space",
      memberId: "author",
      projectId: "project",
      fileSource: "local",
      ref: new URL(input.uri).searchParams.get("ref"),
      filePath: decodeURIComponent(new URL(input.uri).pathname.slice(1)),
      writable: false,
      ...(child && { referenceChecks: [child] }),
    };
  };
  const { server, discovery } = await listen(
    origin,
    (n, i) => runtime.command(n, i),
    (id, req, res) => runtime.serveMedia(id, req, res),
  );
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const call = (name, input) => runtime.command(`local.plugin.${name}`, input);

  const read = async () =>
    (await call("read", { viewId: "pinned-doc", uri: uri(docPath) }))
      .contents[0];
  const doc = await read();
  assert.equal(doc.text, pinnedText);
  assert.equal(doc._meta.revision, 0);
  assert.equal(await readFile(join(root, docPath), "utf8"), workingText);

  // The two parents have identical declarations, but their Markdown files
  // and frontmatter belong to different sources.
  const resolve = async (name, id, markdown) => {
    const uri = views.get(id).uri;
    const { _meta } = (await call("read", { viewId: id, uri })).contents[0];
    return call(name, {
      viewId: id,
      uri,
      etag: _meta.etag,
      revision: _meta.revision,
      markdown,
    });
  };
  const link = await resolve("resolveDocumentLink", "pinned-doc", wiki);
  assert.equal(link.found, true);
  await assert.rejects(
    access(join(runtime.projects.dir, "pinned-blobs", largeBlob)),
    { code: "ENOENT" },
  );
  assert.equal(link.kind, "file");
  assert.equal(link.uri, uri(targetPath));
  assert.ok(link.referenceId);
  assert.deepEqual(await resolve("resolveDocumentLink", "working-doc", wiki), {
    found: false,
  });
  await writeFile(
    join(dir, "external.md"),
    "---\naliases: [External alias]\n---",
  );
  await symlink(join(dir, "external.md"), join(root, "outside.md"));
  assert.deepEqual(
    await resolve("resolveDocumentLink", "working-doc", "[[External alias]]"),
    { found: false },
  );
  assert.deepEqual(
    await resolve("resolveDocumentLink", "pinned-doc", "[[Pinned name.md]]"),
    { found: false },
  );
  const workingEmbed = await resolve(
    "resolveDocumentReference",
    "working-doc",
    embed,
  );
  assert.equal(workingEmbed.uri, uri(targetPath).split("?")[0]);
  await assert.rejects(
    resolve("resolveDocumentReference", "pinned-doc", embed),
    { code: "not_found" },
  );
  await writeFile(
    join(root, targetPath),
    "---\naliases: [Pinned name]\n---\nchanged",
  );
  assert.equal(
    (await resolve("resolveDocumentLink", "working-doc", wiki)).filePath,
    targetPath,
  );
  await assert.rejects(
    resolve("resolveDocumentReference", "working-doc", embed),
    { code: "not_found" },
  );
  await assert.rejects(
    resolve("resolveDocumentLink", "working-doc", "[[undeclared]]"),
    { code: "not_found" },
  );
  await assert.rejects(resolve("resolveDocumentLink", "working-doc", embed), {
    code: "not_found",
  });

  const folder = await call("read", {
    viewId: "pinned-folder",
    uri: uri("docs"),
  });
  assert.deepEqual(
    JSON.parse(folder.contents[0].text).map((item) => [
      item.path,
      item.uri,
      item.size,
    ]),
    [
      ["assets/flow.png", uri("docs/assets/flow.png"), pinnedPng.length],
      ["안내.md", uri(docPath), Buffer.byteLength(pinnedText)],
    ],
  );

  const pictureToken = (picture) => "picture:1\n" + picture;
  const resolvePicture = (viewId, picture) =>
    resolve("resolveDocumentReference", viewId, pictureToken(picture));
  const workingImage = await resolvePicture("working-doc", workingPicture);
  assert.equal(workingImage.filePath, "docs/assets/working.png");
  const readWorking = () =>
    call("read", { viewId: workingImage.referenceId, uri: workingImage.uri });
  const workingContent = (await readWorking()).contents[0];
  assert.equal(
    workingContent.text ??
      Buffer.from(workingContent.blob, "base64").toString(),
    "working image",
  );
  for (const [view, picture] of [
    ["working-doc", pinnedPicture],
    ["pinned-doc", workingPicture],
    ["working-doc", codePicture],
  ]) {
    await assert.rejects(resolvePicture(view, picture), { code: "not_found" });
  }
  await assert.rejects(
    resolve(
      "resolveDocumentReference",
      "pinned-doc",
      "picture:2\n" + pinnedPicture,
    ),
    { code: "not_found" },
  );
  for (const stale of [
    { etag: "other" },
    { revision: doc._meta.revision + 1 },
  ]) {
    await assert.rejects(
      call("resolveDocumentReference", {
        viewId: "pinned-doc",
        uri: uri(docPath),
        etag: doc._meta.etag,
        revision: doc._meta.revision,
        markdown: pictureToken(pinnedPicture),
        ...stale,
      }),
      { code: "conflict" },
    );
  }
  assert.equal(
    (await resolve("resolveDocumentReference", "pinned-doc", image)).uri,
    uri("docs/assets/flow.png"),
  );
  const embedded = await call("resolveDocumentReference", {
    viewId: "pinned-doc",
    uri: uri(docPath),
    etag: doc._meta.etag,
    revision: doc._meta.revision,
    markdown: pictureToken(pinnedPicture),
  });
  assert.equal(embedded.uri, uri("docs/assets/flow.png"));
  assert.equal(embedded.filePath, "docs/assets/flow.png");
  const { url } = await call("mediaUrl", {
    viewId: embedded.referenceId,
    uri: embedded.uri,
  });
  const get = (range) =>
    fetch(discovery.baseUrl + new URL(url).pathname, {
      headers: {
        Origin: origin,
        Authorization: `Bearer ${discovery.token}`,
        ...(range && { Range: range }),
      },
    });
  const whole = await get();
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()), pinnedPng);
  const ranged = await get("bytes=2-5");
  assert.equal(ranged.status, 206);
  assert.equal(
    ranged.headers.get("content-range"),
    `bytes 2-5/${pinnedPng.length}`,
  );
  assert.deepEqual(
    Buffer.from(await ranged.arrayBuffer()),
    pinnedPng.subarray(2, 6),
  );

  await writeFile(join(root, docPath), workingText.replace(workingPicture, ""));
  await assert.rejects(readWorking(), { code: "not_found" });

  // Switching the working tree's branch does not change what the commit view reads.
  await git(root, "stash");
  await git(root, "switch", "-c", "elsewhere");
  await writeFile(join(root, docPath), "another branch");
  assert.equal((await read())._meta.etag, doc._meta.etag);
  assert.equal((await get("bytes=0-1")).status, 206);

  await assert.rejects(
    call("write", {
      viewId: "pinned-doc",
      uri: uri(docPath),
      text: "overwrite",
      ifMatch: doc._meta.etag,
      editVersion: 0,
    }),
    (error) => error.status === 403,
  );
  assert.equal(await readFile(join(root, docPath), "utf8"), "another branch");
});
