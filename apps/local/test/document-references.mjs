import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { listen, LocalError } from "../src/http.ts";
import { git } from "../src/lifetime.ts";
import { Runtime } from "../src/runtime.ts";
import { frontmatterAliases } from "../src/plugins/wiki-aliases.ts";

test("Wiki aliases stop consuming a file at its opening header", async () => {
  async function* chunks(parts) {
    for (const part of parts) yield Buffer.from(part);
    assert.fail("read past the frontmatter into the document body");
  }
  assert.deepEqual(
    await frontmatterAliases(
      chunks(["\uFEFF---\r", "\naliases: [한빛]\r\n--", "- \t\r\nBody"]),
    ),
    ["한빛"],
  );
  assert.deepEqual(
    await frontmatterAliases(chunks(["Ordinary Markdown without a newline"])),
    [],
  );
});

test("a local document grants only its current declared child, including streamed ranges", async (t) => {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "document reference ")),
  );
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
  const path = "docs/안내.md",
    pngPath = "docs/assets/flow.png",
    pdfPath = "docs/안내서.pdf";
  const image = "![](assets/flow.png)",
    pdf = "![[docs/안내서.pdf#page=3]]",
    wiki = "[[README]]";
  await mkdir(join(root, "docs/assets"), { recursive: true });
  await writeFile(join(root, path), [wiki, image, pdf].join("\n\n"));
  await writeFile(join(root, pngPath), Buffer.from("89504e470d0a1a0a", "hex"));
  await writeFile(join(root, pdfPath), "%PDF-1.4");
  await writeFile(join(root, "README.md"), "# README");
  const original = await readFile(join(root, path), "utf8");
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
    "ws-file://PROJ/" + path.split("/").map(encodeURIComponent).join("/");
  const parentId = "document-file",
    documentUri = uri(path),
    checks = new Map(),
    posts = [];
  let parentAccess = true;
  let refuseTarget = false;
  let targetPolicy;
  let afterConfirm;
  let confirmedRequired;
  const crm = {
    pluginId: "00000000-0000-4000-8000-000000000001",
    releaseId: "00000000-0000-4000-8000-000000000002",
    pluginName: "crm",
    kind: "folder",
    extension: "company",
    required: ["profile.json", "entity.json"],
    name: "Company",
    isDefault: true,
  };
  runtime.sync.post = async (name, input) => {
    if (name === "me.get")
      return { member: { id: "author" }, workspace: { id: "space" } };
    if (name === "projects.files.customTypes") return { types: [crm] };
    if (name === "plugin.confirmLocalReferences") {
      const { targets, deviceId, deviceKey, viewId, ...version } = input;
      await targetPolicy?.(targets);
      if (refuseTarget && targets.length)
        throw new LocalError("not_found", "Not found.", 404);
      assert.equal(
        deviceId,
        createHash("sha256").update(deviceKey).digest("hex"),
      );
      assert.ok([parentId, "cancel-parent"].includes(viewId));
      assert.equal(version.documentUri, documentUri);
      posts.push({ generation: version.generation, targets });
      if (targets.length && afterConfirm) {
        const run = afterConfirm;
        afterConfirm = undefined;
        await run();
      }
      return {
        items: targets.map((t) => {
          const referenceId = createHash("sha256")
            .update(JSON.stringify([t, version]))
            .digest("hex");
          checks.set(referenceId, {
            ...version,
            parentViewId: viewId,
            targetUri: t.uri,
            referenceId,
            ...(t.folder && {
              folder: {
                ...t.folder,
                required: confirmedRequired ?? crm.required,
              },
            }),
          });
          return {
            referenceId,
            resourceUri: t.uri,
            ...(t.folder && {
              folder: {
                ...t.folder,
                required: confirmedRequired ?? crm.required,
              },
            }),
            projectId: "project",
            filePath: decodeURIComponent(new URL(t.uri).pathname.slice(1)),
          };
        }),
      };
    }
    if (name !== "plugin.verifyView")
      throw new LocalError("not_found", "Not found.", 404);
    const child = checks.get(input.viewId);
    if (
      !parentAccess ||
      !(child
        ? child.targetUri === input.uri ||
          (child.folder && input.uri.startsWith(child.targetUri + "/"))
        : [parentId, "cancel-parent"].includes(input.viewId) &&
          input.uri === documentUri)
    )
      throw new LocalError("not_found", "Not found.", 404);
    return {
      resourceUri: input.uri,
      workspaceId: "space",
      memberId: "author",
      projectId: "project",
      fileSource: "local",
      ref: null,
      filePath: decodeURIComponent(new URL(input.uri).pathname.slice(1)),
      writable: !child,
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
  const call = (name, input) => runtime.command("local.plugin." + name, input);
  const readParent = async () =>
    (await call("read", { viewId: parentId, uri: documentUri })).contents[0]
      ._meta;
  let meta = await readParent();
  const resolve = (markdown, extra = {}) =>
    call("resolveDocumentReference", {
      viewId: parentId,
      uri: documentUri,
      ...meta,
      markdown,
      ...extra,
    });
  const media = async (item) => {
    const { url } = await call("mediaUrl", {
      viewId: item.referenceId,
      uri: item.uri,
    });
    return (method = "GET", range) =>
      fetch(discovery.baseUrl + new URL(url).pathname, {
        method,
        headers: {
          Origin: origin,
          Authorization: "Bearer " + discovery.token,
          ...(range && { Range: range }),
        },
      });
  };
  const rejected = { code: "not_found" };
  const link = (markdown, changes = {}) =>
    call("resolveDocumentLink", {
      viewId: parentId,
      uri: documentUri,
      ...meta,
      markdown,
      ...changes,
    });
  refuseTarget = true;
  assert.deepEqual(await link(wiki), { found: false });
  parentAccess = false;
  await assert.rejects(link(wiki), rejected);
  parentAccess = true;
  await assert.rejects(link(wiki, { revision: meta.revision + 1 }), {
    code: "conflict",
  });
  refuseTarget = false;
  const readme = await resolve(wiki);
  assert.equal(readme.filePath, "README.md");
  assert.equal(posts.at(-1).targets[0].embed, false);
  await assert.rejects(
    call("read", { viewId: readme.referenceId, uri: readme.uri }),
    rejected,
  );
  const flow = await resolve(image),
    guide = await resolve(pdf);
  assert.equal(flow.filePath, pngPath);
  assert.equal(guide.filePath, pdfPath);
  assert.ok(posts.every((p) => p.generation === 1));
  assert.ok(!Object.hasOwn(flow, "sourceKey"));
  await assert.rejects(resolve("![](<assets/flow.png>)"), rejected);
  await assert.rejects(resolve("![[README]]"), rejected);
  await assert.rejects(resolve(pdf, { revision: meta.revision + 1 }), {
    code: "conflict",
  });
  await assert.rejects(
    call("read", { viewId: parentId, uri: flow.uri }),
    rejected,
  );
  const opened = await call("read", {
    viewId: guide.referenceId,
    uri: guide.uri,
  });
  const content = opened.contents[0];
  assert.deepEqual(
    content.text === undefined
      ? Buffer.from(content.blob, "base64")
      : Buffer.from(content.text),
    await readFile(join(root, pdfPath)),
  );
  const get = await media(flow);
  const bytes = await readFile(join(root, pngPath));
  assert.equal((await get("HEAD")).status, 200);
  const chunk = await get("GET", "bytes=0-3");
  assert.equal(chunk.status, 206);
  assert.deepEqual(
    Buffer.from(await chunk.arrayBuffer()),
    bytes.subarray(0, 4),
  );
  assert.deepEqual(Buffer.from(await (await get()).arrayBuffer()), bytes);
  await writeFile(join(root, path), original.replace(image, ""));
  assert.equal((await get("GET", "bytes=0-3")).status, 404);
  assert.deepEqual(posts.at(-1).targets, []);
  await writeFile(join(root, path), original);
  await assert.rejects(
    call("read", { viewId: guide.referenceId, uri: guide.uri }),
    rejected,
  );
  meta = await readParent();
  const renewed = await resolve(pdf);
  assert.notEqual(renewed.referenceId, guide.referenceId);
  const newMedia = await media(renewed);
  afterConfirm = () => writeFile(join(root, path), original.replace(image, ""));
  await assert.rejects(resolve(image), { code: "conflict" });
  assert.deepEqual(posts.at(-1).targets, []);
  await writeFile(join(root, path), original);
  meta = await readParent();
  const last = await resolve(pdf);
  const lastMedia = await media(last);
  parentAccess = false;
  assert.equal((await newMedia("HEAD")).status, 404);
  assert.equal((await lastMedia("HEAD")).status, 404);
  parentAccess = true;
  await t.test(
    "Wiki resolution tries ranked readable targets while the same parent is valid",
    async () => {
      const alias = "docs/company.md",
        fallback = "README.md",
        embed = "![[README]]";
      await writeFile(join(root, path), [wiki, embed].join("\n\n"));
      await writeFile(join(root, alias), "---\naliases: [README]\n---\nBody");
      meta = await readParent();
      const attempts = [];
      const denied = new Set([uri(alias)]);
      let failure;
      targetPolicy = (targets) => {
        if (!targets.length && failure === "expired")
          throw new LocalError("not_found", "Expired parent", 404);
        for (const target of targets) {
          attempts.push(target.uri);
          if (denied.has(target.uri)) {
            if (failure === "revoked") parentAccess = false;
            throw new LocalError("forbidden", "Unreadable", 403);
          }
        }
      };
      assert.equal((await link(wiki)).filePath, fallback);
      assert.deepEqual(attempts.splice(0), [uri(alias), uri(fallback)]);
      const visible = await resolve(embed);
      assert.equal(visible.uri, uri(fallback));
      assert.equal(
        (await call("read", { viewId: visible.referenceId, uri: visible.uri }))
          .contents[0].text,
        "# README",
      );
      denied.add(uri(fallback));
      assert.deepEqual(await link(wiki), { found: false });
      await assert.rejects(resolve(embed), rejected);
      denied.delete(uri(fallback));
      for (failure of ["expired", "revoked"]) {
        attempts.length = 0;
        await assert.rejects(link(wiki), rejected);
        assert.deepEqual(attempts, [uri(alias)]);
      }
      parentAccess = true;
      targetPolicy = undefined;
    },
  );
  await t.test(
    "a declared folder Preview remains bound to its release, required children, and worktree",
    async () => {
      const company = "거래처/한빛.company",
        random = "docs/ordinary";
      const embed = "![[거래처/한빛.company]]";
      await mkdir(join(root, company), { recursive: true });
      await mkdir(join(root, random), { recursive: true });
      const required = join(root, company, "entity.json");
      await writeFile(required, "{}");
      await writeFile(
        join(root, company, "profile.json"),
        '{"status":"Active"}',
      );
      await writeFile(join(root, random, "notes.md"), "Notes");
      await writeFile(
        join(root, path),
        [embed, embed.slice(1), "![[docs/ordinary]]"].join("\n\n"),
      );
      await git(root, "add", ".");
      meta = await readParent();
      await assert.rejects(resolve("![[docs/ordinary]]"), rejected);
      confirmedRequired = ["another.json"];
      await assert.rejects(resolve(embed), rejected);
      confirmedRequired = undefined;
      const companyLink = await link(embed.slice(1));
      assert.equal(companyLink.found, true);
      assert.equal(companyLink.kind, "folder");
      assert.ok(companyLink.referenceId);
      assert.deepEqual(companyLink.folder, {
        pluginId: crm.pluginId,
        releaseId: crm.releaseId,
      });
      const folder = await resolve(embed);
      assert.equal(folder.kind, "folder");
      assert.deepEqual(folder.folder, {
        pluginId: crm.pluginId,
        releaseId: crm.releaseId,
      });
      assert.deepEqual(posts.at(-1).targets, [
        { uri: uri(company), embed: true, folder: folder.folder },
      ]);
      const profile = (proof) =>
        call("read", {
          viewId: proof.referenceId,
          uri: uri(company + "/profile.json"),
        });
      assert.equal(
        (await profile(folder)).contents[0].text,
        '{"status":"Active"}',
      );
      await assert.rejects(
        call("read", { viewId: parentId, uri: uri(company + "/profile.json") }),
        rejected,
      );
      await rm(required);
      assert.deepEqual(await link(embed.slice(1)), { found: false });
      await assert.rejects(profile(folder), rejected);
      await assert.rejects(resolve(embed), rejected);
      await symlink(join(root, "README.md"), required);
      await assert.rejects(resolve(embed), rejected);
      await rm(required);
      await writeFile(required, "{}");
      const renewed = await resolve(embed);
      assert.notEqual(renewed.referenceId, folder.referenceId);
      crm.releaseId = "00000000-0000-4000-8000-000000000003";
      await assert.rejects(profile(renewed), rejected);
      const updated = await resolve(embed);
      assert.equal(updated.folder.releaseId, crm.releaseId);
      await git(root, "switch", "-c", "another-branch");
      await assert.rejects(profile(updated), rejected);
    },
  );
  // Closing the parent between the first refusal and a retry ends resolution.
  await writeFile(join(root, path), wiki);
  const cancelView = { viewId: "cancel-parent", uri: documentUri };
  const cancelMeta = (await call("read", cancelView)).contents[0]._meta;
  const canceledAttempts = [];
  const invalidated = Promise.withResolvers();
  const invalidate = runtime.pluginFiles.invalidate.bind(runtime.pluginFiles);
  runtime.pluginFiles.invalidate = (name, input) => {
    invalidate(name, input);
    if (name === "local.plugin.closeView" && input.viewId === cancelView.viewId)
      invalidated.resolve();
  };
  let closing;
  targetPolicy = async (targets) => {
    if (targets.length) {
      canceledAttempts.push(targets[0].uri);
      closing = call("closeView", { viewId: cancelView.viewId });
      await invalidated.promise;
      throw new LocalError("not_found", "Not found.", 404);
    }
  };
  await assert.rejects(
    call("resolveDocumentLink", {
      ...cancelView,
      ...cancelMeta,
      markdown: wiki,
    }),
    { code: "forbidden" },
  );
  await closing;
  assert.deepEqual(canceledAttempts, [uri("docs/company.md")]);
  await call("closeView", { viewId: parentId });

  await assert.rejects(
    call("read", { viewId: last.referenceId, uri: last.uri }),
    rejected,
  );
});
