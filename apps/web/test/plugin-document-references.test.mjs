import assert from "node:assert/strict";
import test from "node:test";
import { parentDocument } from "../src/features/plugins/document-reference.ts";
import { embedReference } from "../src/features/plugins/embed-reference.ts";
import { referenceDestination } from "../src/features/plugins/reference-target.ts";

const uri = "ws-file://TQA/docs/%EC%95%88%EB%82%B4.md";
const project = {
  projectId: "project",
  path: "docs/안내.md",
  resourceUri: uri,
  name: "안내.md",
};
const version = { etag: "parent-file-etag", revision: 3 };
const png = "![](assets/flow.png)",
  pdf = "![[docs/안내서.pdf#page=3]]";
const source = ["[[README]]", png, pdf, "`![](private.png)`"].join("\n\n");
const signal = new AbortController().signal;
function result(filePath) {
  const target = new URL(uri);
  target.pathname = `/${filePath.split("/").map(encodeURIComponent).join("/")}`;
  return {
    uri: target.href,
    filePath,
    name: filePath.split("/").at(-1),
    referenceId: "9".repeat(64),
  };
}
test("the host presents the exact local parent and declaration to resolve a link, PNG and third PDF page", async () => {
  const paths = new Map([
    ["[[README]]", "README.md"],
    [png, "docs/assets/flow.png"],
    [pdf, "docs/안내서.pdf"],
  ]);
  const requested = [];
  const doc = parentDocument(uri, "parent-view", async (name, input) => {
    assert.equal(name, "local.plugin.resolveDocumentReference");
    assert.deepEqual(input, {
      viewId: "parent-view",
      uri,
      ...version,
      markdown: input.markdown,
    });
    requested.push(input.markdown);
    assert.ok(paths.has(input.markdown));
    return result(paths.get(input.markdown));
  });
  doc.record(source, version);
  for (const [raw, path] of paths) {
    const embed = raw.startsWith("!");
    const confirmed = await doc.resolve(raw, embed, signal);
    assert.equal(confirmed.filePath, path);
    const target = embed ? embedReference(raw).target : raw;
    const destination = await referenceDestination(
      target,
      project,
      true,
      "parent-view",
      "http://localhost",
      signal,
      () => assert.fail("Unexpected original resource read"),
      confirmed,
    );
    assert.equal(destination.resource.filePath, path);
    assert.equal(destination.resource.page, raw === pdf ? 3 : undefined);
    assert.ok(!JSON.stringify(destination).includes("9".repeat(64)));
  }
  assert.equal(doc.hasEmbed("![](<assets/flow.png>)"), false);
  assert.equal(
    await doc.resolve("![](<assets/flow.png>)", true, signal),
    undefined,
  );
  assert.equal(await doc.resolve("![](private.png)", true, signal), undefined);
  assert.equal(await doc.resolve("[[README]]", true, signal), undefined);
  assert.deepEqual(requested, [...paths.keys()]);
});

test("a pinned wiki link opens the confirmed file and position with or without an installed viewer", async () => {
  const ref = "1".repeat(40);
  const refOrigin = { kind: "pull", pullId: "test-pull" };
  const pinned = {
    ...project,
    ref,
    refOrigin,
    resourceUri: uri + "?ref=" + ref,
  };
  const declared = result("nested/target.md");
  declared.uri += "?ref=" + ref;
  for (const [raw, position] of [
    ["[[target#Section|name]]", { heading: "Section" }],
    ["[[target#^anchor|name]]", { block: "anchor" }],
  ]) {
    const dest = await referenceDestination(
      raw,
      pinned,
      true,
      "parent",
      "https://workspace.test",
      signal,
      () => assert.fail("unexpected lookup"),
      declared,
    );
    for (const target of [dest.resource, JSON.parse(dest.location.id)]) {
      assert.equal(target.filePath ?? target.path, declared.filePath);
      assert.equal(target.ref, ref);
      assert.deepEqual(target.refOrigin, refOrigin);
      for (const [key, value] of Object.entries(position))
        assert.equal(target[key], value);
    }
  }
});

test("changed document revisions, foreign resource URIs and aborted confirmations cannot return a reference", async () => {
  let finish;
  const doc = parentDocument(
    uri,
    "parent",
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  doc.record(source, {});
  await assert.rejects(doc.resolve(png, true, signal), { code: "not_found" });
  doc.record(source, version);
  const stale = doc.resolve(png, true, signal);
  doc.record(source, { ...version, revision: 4 });
  finish(result("docs/assets/flow.png"));
  await assert.rejects(stale, { code: "not_found" });
  const wrong = doc.resolve(png, true, signal);
  finish({
    ...result("docs/assets/flow.png"),
    uri: "ws-file://OTHER/docs/assets/flow.png",
  });
  await assert.rejects(wrong, { code: "not_found" });
  const controller = new AbortController();
  const cancelled = doc.resolve(png, true, controller.signal);
  controller.abort();
  finish(result("docs/assets/flow.png"));
  await assert.rejects(cancelled, { name: "AbortError" });
});

test("the local PDF child open sends its confirmation only to the host with its parent and third page", async (t) => {
  const { openView } = await import("../src/features/plugins/gateway.ts");
  const target = {
    source: "installed",
    pluginId: "pdf-install",
    entrypoint: "preview",
    projectId: "project",
    filePath: "docs/안내서.pdf",
    fileSource: "local",
    page: 3,
  };
  const referenceId = "9".repeat(64);
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/api/commands/plugin.open");
    seen.push(JSON.parse(options.body));
    return Response.json(
      { error: { code: "not_found", message: "Reference retired" } },
      { status: 404 },
    );
  });
  await assert.rejects(
    openView(target, "parent", undefined, undefined, { referenceId }),
    { code: "not_found" },
  );
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], {
    pluginId: "pdf-install",
    entrypoint: "preview",
    fileSource: "local",
    projectId: "project",
    filePath: "docs/안내서.pdf",
    page: 3,
    path: "/",
    parentViewId: "parent",
    referenceId,
  });
  assert.equal(Object.hasOwn(target, "referenceId"), false);
});

const company = "거래처/한빛.company";
const companyEmbed = `![[${company}]]`;
const crm = {
  pluginId: "11111111-1111-4111-8111-111111111111",
  releaseId: "22222222-2222-4222-8222-222222222222",
};

test("only the sidecar's typed folder and release can turn a declared working-copy reference into a folder", async () => {
  let reply;
  const document = parentDocument(uri, "parent", async () => reply);
  document.record(companyEmbed, version);
  for (const invalid of [
    { kind: "folder" },
    { kind: "folder", folder: { pluginId: crm.pluginId } },
    { folder: crm },
    { kind: "file", folder: crm },
  ]) {
    reply = { ...result(company), ...invalid };
    await assert.rejects(document.resolve(companyEmbed, true, signal));
  }
  const lookup = () => assert.fail("Unexpected server lookup");
  for (const extra of [{}, { kind: "folder", folder: crm }]) {
    reply = { ...result(company), ...extra };
    const confirmed = await document.resolve(companyEmbed, true, signal);
    const resolve = (parent, local) =>
      referenceDestination(
        company,
        parent,
        local,
        "parent",
        "https://workspace.test",
        signal,
        lookup,
        confirmed,
      );
    const { resource, location } = await resolve(project, true);
    assert.equal(resource.kind, extra.kind ?? "file");
    assert.equal(resource.fileSource, "local");
    assert.equal(resource.filePath, company);
    assert.ok(!JSON.stringify(location).includes(confirmed.referenceId));
    await assert.rejects(resolve(project, false), { code: "not_found" });
    // A pinned commit's declared child stays at the same commit (06 FS-03).
    const pinned = await resolve({ ...project, ref: "a".repeat(40) }, true);
    assert.equal(pinned.resource.ref, "a".repeat(40));
    assert.equal(pinned.resource.fileSource, "local");
  }
});

test("a folder preview uses B's parent grant and opens only the confirmed CRM release", async (t) => {
  const { prepareFileEmbed } = await import(
    "../src/features/plugins/file-embed.ts"
  );
  const oldWindow = globalThis.window;
  globalThis.window = { location: new URL("https://workspace.test/") };
  t.after(() => {
    globalThis.window = oldWindow;
  });
  const reference = { ...result(company), kind: "folder", folder: crm };
  const parent = { viewId: "parent", hostContext: { file: project } };
  const views = {
    fileSource: "local",
    entrypoint: "file",
    source: "installed",
  };
  const type = {
    extension: "company",
    name: "Company",
    kind: "folder",
    required: ["entity.json", "profile.json"],
    isDefault: true,
  };
  const csp = { connectDomains: [], resourceDomains: [], frameDomains: [] };
  let selected = crm;
  let opened = crm;
  const requests = [],
    closed = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const input = JSON.parse(options.body);
    switch (url) {
      case "/api/commands/projects.files.customTypes":
        return Response.json({
          types: [{ ...type, ...selected, pluginName: "crm" }],
        });
      case "/api/commands/plugin.get":
        return Response.json({
          id: selected.pluginId,
          name: "crm",
          displayName: "CRM",
          description: "",
          version: "1",
          icon: null,
          fileTypes: [type],
          menu: [],
          entrypoints: ["file", "preview"].map((type) => ({
            type,
            extensions: ["company"],
            toolName: null,
            resourceUri: "ui://crm/card",
          })),
          runOn: "server",
          envKeys: [],
          skillCount: 0,
          csp,
          status: "enabled",
          source: "project",
          addedBy: "A",
          canManage: false,
          updateAvailable: false,
          activeReleaseId: selected.releaseId,
          latestReleaseId: selected.releaseId,
          tools: [],
          skills: [],
          releases: [],
        });
      case "/api/commands/plugin.open":
        requests.push(input);
        return Response.json({
          ...opened,
          viewId: "child",
          entrypoint: "preview",
          toolName: null,
          input: {},
          result: null,
          csp,
          resource: {
            uri: "ui://crm/card",
            mimeType: "text/html",
            text: "<main></main>",
          },
          hostContext: {
            workspace: { id: "ws", name: "PRA" },
            member: { id: "b", name: "B" },
            path: "/",
            writable: false,
            canComment: false,
            file: {
              ...project,
              path: company,
              name: reference.name,
              resourceUri: reference.uri,
              writable: false,
            },
          },
        });
      case "/api/commands/plugin.viewStatus":
        return Response.json({
          state: "active",
          writable: false,
          canComment: false,
          attachment: false,
        });
      case "/api/commands/plugin.closeView":
        closed.push(input.viewId);
        return Response.json({ ok: true });
      default:
        return assert.fail(url);
    }
  });
  const mounts = [];
  async function mount() {
    const lease = await prepareFileEmbed(
      companyEmbed,
      parent,
      views,
      [],
      signal,
      (_peer, _port, preview, child, _access, _ancestors, widget) => {
        mounts.push({ preview, child, widget });
        return () => {};
      },
      () => assert.fail("CRM declares a preview"),
      reference,
    );
    let fallback;
    lease.mount(
      {},
      {
        postMessage: (msg) => {
          fallback = msg.label;
        },
      },
    );
    lease.close();
    await new Promise((resolve) => setImmediate(resolve));
    return fallback;
  }
  for (selected of [
    { ...crm, pluginId: "33333333-3333-4333-8333-333333333333" },
    { ...crm, releaseId: "44444444-4444-4444-8444-444444444444" },
  ])
    assert.equal(await mount(), "Preview unavailable");
  assert.equal(requests.length, 0);
  selected = crm;
  opened = { ...crm, releaseId: "superseded" };
  assert.equal(await mount(), "Preview unavailable");
  assert.equal(mounts.length, 0);
  assert.deepEqual(closed, ["child"]);
  opened = crm;
  assert.equal(await mount(), undefined);
  assert.equal(mounts.length, 1);
  assert.equal(mounts[0].widget.header, true);
  assert.equal(mounts[0].widget.name, "한빛.company");
  assert.equal(mounts[0].preview.fileSource, "local");
  assert.equal(mounts[0].child.hostContext.member.id, "b");
  assert.equal(mounts[0].child.hostContext.file.resourceUri, reference.uri);
  assert.deepEqual(requests.at(-1), {
    pluginId: crm.pluginId,
    entrypoint: "preview",
    fileSource: "local",
    projectId: project.projectId,
    filePath: company,
    fileKind: "folder",
    path: "/",
    parentViewId: "parent",
    referenceId: reference.referenceId,
  });
});

test("remote File and Preview pass the exact file or folder declaration, page, parent and original ref to child open", async (t) => {
  const { prepareFileEmbed } = await import(
    "../src/features/plugins/file-embed.ts"
  );
  const previous = globalThis.window;
  globalThis.window = { location: new URL("https://workspace.test/") };
  t.after(() => {
    globalThis.window = previous;
  });
  const ref = "a".repeat(40);
  const refOrigin = { kind: "pull", pullId: "pull" };
  const parent = {
    viewId: "parent",
    hostContext: { file: { ...project, ref, refOrigin } },
  };
  const deals = {
    pluginId: "33333333-3333-4333-8333-333333333333",
    releaseId: "44444444-4444-4444-8444-444444444444",
  };
  const pdfPath = "docs/명세.pdf";
  const markup = (path) =>
    path === pdfPath ? "![[명세.pdf#page=3]]" : `![[${path}]]`;
  const resources = new Map([
    [
      pdfPath,
      {
        pluginId: "55555555-5555-4555-8555-555555555555",
        releaseId: "66666666-6666-4666-8666-666666666666",
      },
    ],
    [company, crm],
    ["거래처/계약.company", deals],
  ]);
  let opened = 0;
  t.mock.method(globalThis, "fetch", async (url, { body }) => {
    const input = JSON.parse(body);
    if (url.endsWith("/plugin.resolveRemoteFileEmbed")) {
      const filePath = [...resources.keys()].find(
        (path) => input.markdown === markup(path),
      );
      assert.equal(input.viewId, parent.viewId);
      const viewer = resources.get(filePath);
      assert.ok(viewer);
      return Response.json({
        projectId: project.projectId,
        filePath,
        resourceUri: result(filePath).uri,
        viewer: { ...viewer, preview: { header: true } },
        page: filePath === pdfPath ? 3 : undefined,
        remoteFileEmbed: {
          kind: filePath === pdfPath ? "file" : "folder",
          markdown: input.markdown,
          revision: "c".repeat(40),
          releaseId: viewer.releaseId,
        },
      });
    }
    if (url.endsWith("/plugin.get"))
      return Response.json({ runOn: "server", displayName: "File viewer" });
    assert.equal(url, "/api/commands/plugin.open");
    const viewer = resources.get(input.filePath);
    assert.ok(viewer);
    assert.deepEqual(input, {
      entrypoint: "preview",
      pluginId: viewer.pluginId,
      fileSource: "remote",
      parentViewId: parent.viewId,
      projectId: project.projectId,
      filePath: input.filePath,
      path: "/",
      ref,
      refOrigin,
      ...(input.filePath === pdfPath && { page: 3 }),
      remoteFileEmbed: {
        kind: input.filePath === pdfPath ? "file" : "folder",
        markdown: markup(input.filePath),
        revision: "c".repeat(40),
        releaseId: viewer.releaseId,
      },
    });
    opened++;
    return Response.json(
      { error: { code: "not_found", message: "No longer readable" } },
      { status: 404 },
    );
  });
  for (const entrypoint of ["file", "preview"]) {
    for (const path of resources.keys()) {
      const lease = await prepareFileEmbed(
        markup(path),
        parent,
        { entrypoint, fileSource: "remote", ref, refOrigin },
        [],
        signal,
        () => assert.fail("retired grant mounted"),
      );
      lease.mount(
        {},
        {
          postMessage: ({ label }) =>
            assert.equal(label, "Preview unavailable"),
        },
      );
      lease.close();
    }
  }
  assert.equal(opened, 6);
});

test("a document PDF with a File-only default uses the chosen File, ref and page without opening a Preview", async (t) => {
  const { prepareFileEmbed } = await import(
    "../src/features/plugins/file-embed.ts"
  );
  const previous = globalThis.window;
  globalThis.window = { location: new URL("https://workspace.test/") };
  t.after(() => {
    globalThis.window = previous;
  });
  const ref = "a".repeat(40);
  const refOrigin = { kind: "project" };
  const filePath = "docs/안내서.pdf";
  const parent = {
    viewId: "document",
    hostContext: { file: { ...project, ref, refOrigin } },
  };
  let readable = true;
  t.mock.method(globalThis, "fetch", async (url, { body }) => {
    assert.equal(url, "/api/commands/plugin.resolveRemoteFileEmbed");
    assert.deepEqual(JSON.parse(body), {
      viewId: parent.viewId,
      markdown: pdf,
    });
    if (!readable)
      return Response.json(
        { error: { code: "not_found", message: "No longer readable" } },
        { status: 404 },
      );
    return Response.json({
      projectId: project.projectId,
      filePath,
      resourceUri: result(filePath).uri,
      viewer: { ...crm, preview: null },
      page: 3,
      remoteFileEmbed: {
        kind: "file",
        markdown: pdf,
        revision: "c".repeat(40),
        releaseId: crm.releaseId,
      },
    });
  });
  let chips = 0;
  async function mount(ancestors = []) {
    const lease = await prepareFileEmbed(
      pdf,
      parent,
      { entrypoint: "file", fileSource: "remote", ref, refOrigin },
      ancestors,
      signal,
      () => assert.fail("unexpected preview"),
      (file, name) => {
        chips++;
        assert.deepEqual(file, {
          pluginId: crm.pluginId,
          source: "installed",
          entrypoint: "file",
          fileSource: "remote",
          projectId: project.projectId,
          filePath,
          ref,
          refOrigin,
          page: 3,
        });
        assert.equal(name, "안내서.pdf");
        return { mount() {}, close() {} };
      },
    );
    let label;
    lease.mount(
      {},
      {
        postMessage: (message) => {
          label = message.label;
        },
      },
    );
    lease.close();
    return label;
  }
  assert.equal(await mount(), undefined);
  assert.equal(await mount([result(filePath).uri]), "안내서.pdf");
  readable = false;
  assert.equal(await mount(), "Preview unavailable");
  assert.equal(chips, 1);
});

test("a document PDF that needs the project's local folder shows its file chip in place of the Preview", async (t) => {
  const { prepareFileEmbed } = await import(
    "../src/features/plugins/file-embed.ts"
  );
  const previous = globalThis.window;
  globalThis.window = { location: new URL("https://workspace.test/") };
  t.after(() => {
    globalThis.window = previous;
  });
  const filePath = "docs/안내서.pdf";
  const parent = { viewId: "document", hostContext: { file: project } };
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("/plugin.resolveRemoteFileEmbed"))
      return Response.json({
        projectId: project.projectId,
        filePath,
        resourceUri: result(filePath).uri,
        viewer: { ...crm, preview: { header: true } },
        remoteFileEmbed: {
          kind: "file",
          markdown: pdf,
          revision: "c".repeat(40),
          releaseId: crm.releaseId,
        },
      });
    if (url.endsWith("/plugin.get"))
      return Response.json({ runOn: "server", displayName: "PDF" });
    assert.equal(url, "/api/commands/plugin.open");
    return Response.json(
      {
        error: {
          code: "local_folder_required",
          message: "Link a local folder to open this file.",
        },
      },
      { status: 409 },
    );
  });
  const chips = [];
  await prepareFileEmbed(
    pdf,
    parent,
    { entrypoint: "file", fileSource: "remote" },
    [],
    signal,
    () => assert.fail("unexpected preview"),
    (file, name) => {
      chips.push([file.entrypoint, file.filePath, name]);
      return { mount() {}, close() {} };
    },
  );
  assert.deepEqual(chips, [["file", filePath, "안내서.pdf"]]);
});

test("an embed typed into the editor is declared only once the write that contains it is recorded", () => {
  const embed = "![[거래처/한빛.company]]";
  const doc = parentDocument(uri, "parent-view", async () => {
    throw new Error("Not resolved in this test.");
  });
  const changes = [];
  doc.record("# 고객 현황\n", version);
  const stop = doc.watchEmbed(embed, () => changes.push(doc.hasEmbed(embed)));
  // The guest asks for the widget while the new node exists only in its editor.
  assert.equal(doc.hasEmbed(embed), false);
  doc.record(`# 고객 현황\n\n${embed}\n`, { etag: "saved", revision: 4 });
  assert.equal(doc.hasEmbed(embed), true);
  assert.deepEqual(changes, [true]);
  stop();
});

test("a wiki chip and its click recheck the exact alias declaration at the parent commit", async () => {
  const { documentLinkAddress, documentLinkDestination } = await import(
    "../src/features/plugins/reference-target.ts"
  );
  const ref = "a".repeat(40);
  const pinned = {
    ...project,
    resourceUri: uri + "?ref=" + ref,
    ref,
    refOrigin: { kind: "project" },
  };
  const markdown = "[[  거래#^메모  |본문]]";
  const raw = "[[거래#^메모]]";
  const address = documentLinkAddress(raw);
  for (const local of [true, false]) {
    let calls = 0;
    const fetchLink = async (name, input) => {
      calls++;
      assert.equal(
        name,
        local
          ? "local.plugin.resolveDocumentLink"
          : "plugin.resolveDocumentLink",
      );
      assert.deepEqual(input, {
        viewId: "parent",
        markdown,
        ...(local && { uri: pinned.resourceUri, ...version }),
      });
      const filePath = "teams/고객.md";
      return {
        found: true,
        kind: "file",
        name: "고객.md",
        filePath,
        uri: result(filePath).uri + "?ref=" + ref,
      };
    };
    const unused = () => assert.fail("wrong authority");
    const document = parentDocument(
      pinned.resourceUri,
      "parent",
      local ? fetchLink : unused,
      local ? unused : fetchLink,
    );
    document.record(markdown + "\n\n`[[다른]]`", local ? version : {});
    assert.equal(
      (await document.resolveLink(raw, local, signal)).name,
      "고객.md",
    );
    const click = await document.resolveLink(raw, local, signal);
    const dest = documentLinkDestination(address, click, pinned, local);
    assert.equal(dest.resource.filePath, "teams/고객.md");
    assert.equal(dest.resource.block, "메모");
    assert.deepEqual(JSON.parse(dest.location.id), {
      projectId: project.projectId,
      path: "teams/고객.md",
      ref,
      refOrigin: pinned.refOrigin,
      block: "메모",
    });
    await assert.rejects(document.resolveLink("[[다른]]", local, signal), {
      code: "not_found",
    });
    assert.equal(calls, 2);
  }
});

test("a code-comment directive declares its repository file and opens it at the start line", async () => {
  const { documentLinkAddress, documentLinkDestination } = await import(
    "../src/features/plugins/reference-target.ts"
  );
  const markdown =
    '::code-comment{title="Check" body="Previews stop at 2MB." file="src/spec.ts" start=3 end=4}';
  const target = "/src/spec.ts:3";
  const requested = [];
  const document = parentDocument(
    uri,
    "parent",
    undefined,
    async (name, input) => {
      assert.equal(name, "plugin.resolveDocumentLink");
      requested.push(input.markdown);
      return {
        found: true,
        kind: "file",
        name: "spec.ts",
        filePath: "src/spec.ts",
        uri: result("src/spec.ts").uri,
      };
    },
  );
  document.record(
    [markdown, '`::code-comment{title="Code" body="x" file="other.ts"}`'].join(
      "\n\n",
    ),
    {},
  );
  const link = await document.resolveLink(target, false, signal);
  assert.deepEqual(requested, [markdown]);
  const destination = documentLinkDestination(
    documentLinkAddress(target),
    link,
    project,
    false,
  );
  assert.equal(destination.resource.filePath, "src/spec.ts");
  assert.deepEqual(destination.resource.lines, { start: 3, end: 3 });
  await assert.rejects(document.resolveLink("/other.ts", false, signal), {
    code: "not_found",
  });
});

test("only a confirmed missing declaration supplies the missing name or explicit path", async () => {
  const { documentLinkAddress, documentLinkDestination } = await import(
    "../src/features/plugins/reference-target.ts"
  );
  let reply;
  const doc = parentDocument(
    uri,
    "parent",
    undefined,
    () =>
      new Promise((resolve) => {
        reply = resolve;
      }),
  );
  const raw = "[[없음]]",
    explicit = "[[other/Missing.md#Heading]]";
  doc.record(raw + " " + explicit, {});
  const lookup = doc.resolveLink(raw, false, signal);
  reply({ found: false });
  assert.throws(
    () =>
      documentLinkDestination(
        documentLinkAddress(raw),
        { found: false },
        project,
        false,
      ),
    { fileName: "없음" },
  );
  assert.deepEqual(await lookup, { found: false });
  const pathLookup = doc.resolveLink(explicit, false, signal);
  reply({ found: false });
  const dest = documentLinkDestination(
    documentLinkAddress(explicit),
    await pathLookup,
    project,
    false,
  );
  assert.deepEqual(JSON.parse(dest.location.id), {
    projectId: "project",
    path: "other/Missing.md",
    heading: "Heading",
  });
  assert.equal(dest.resource, undefined);
  const late = doc.resolveLink(raw, false, signal);
  doc.record(explicit, {});
  reply({ found: false });
  await assert.rejects(late, { code: "not_found" });
  const foreign = doc.resolveLink(explicit, false, signal);
  reply({
    ...result("other/Missing.md"),
    found: true,
    kind: "file",
    uri: uri + "?ref=other",
  });
  await assert.rejects(foreign, { code: "not_found" });
});

test("a picture selection requires the exact current parent declaration before opening the pinned image", async () => {
  const raw =
    '<picture><source srcset="assets/wide.png"><img src="assets/small.png"></picture>';
  const selected = "picture:1\n" + raw;
  const fallback = "picture:0\n" + raw;
  const ref = "a".repeat(40);
  const pinnedUri = uri + "?ref=" + ref;
  const refOrigin = { kind: "project" };
  const child = result("docs/assets/wide.png");
  child.uri += "?ref=" + ref;
  let calls = 0;
  const doc = parentDocument(pinnedUri, "parent", async (name, input) => {
    calls++;
    assert.equal(name, "local.plugin.resolveDocumentReference");
    assert.deepEqual(input, {
      viewId: "parent",
      uri: pinnedUri,
      ...version,
      markdown: selected,
    });
    return child;
  });
  doc.record("Before " + raw + " after", version);
  assert.equal(embedReference(selected).target, "assets/wide.png");
  assert.equal(embedReference(fallback).target, "assets/small.png");
  assert.ok(doc.hasEmbed(fallback));
  const confirmed = await doc.resolve(selected, true, signal);
  const { resource } = await referenceDestination(
    embedReference(selected).target,
    { ...project, resourceUri: pinnedUri, ref, refOrigin },
    true,
    "parent",
    "https://workspace.test",
    signal,
    () => assert.fail("unexpected lookup"),
    confirmed,
  );
  assert.equal(resource.filePath, "docs/assets/wide.png");
  assert.equal(resource.ref, ref);
  assert.deepEqual(resource.refOrigin, refOrigin);
  assert.throws(() => embedReference("picture:2\n" + raw), {
    code: "invalid_input",
  });
  assert.equal(doc.hasEmbed("picture:2\n" + raw), false);
  const visibility = [];
  const stop = doc.watchEmbed(selected, () =>
    visibility.push(doc.hasEmbed(selected)),
  );
  doc.record("```html\n" + raw + "\n```", { ...version, revision: 4 });
  assert.equal(await doc.resolve(selected, true, signal), undefined);
  assert.deepEqual(visibility, [false]);
  stop();
  assert.equal(calls, 1);
});
