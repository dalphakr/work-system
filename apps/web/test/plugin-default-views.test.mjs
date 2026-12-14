import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveAttachmentOpening,
  resolveDefaultFileViews,
} from "../src/features/plugins/default-views.ts";

const attachmentId = "11111111-1111-4111-8111-111111111111",
  pluginId = "22222222-2222-4222-8222-222222222222",
  releaseId = "33333333-3333-4333-8333-333333333333";
test("the attachment original determines File and a headerless Preview, independently of its displayed name", async (t) => {
  let viewer = { pluginId, releaseId, preview: { header: false } };
  const send = t.mock.method(globalThis, "fetch", async (path, options) => {
    assert.equal(path, "/api/commands/plugin.resolveAttachment");
    assert.deepEqual(JSON.parse(options.body), { attachmentId });
    return Response.json({ viewer });
  });
  const resource = { attachmentId, name: "link-label.pdf", page: 3 };
  const views = await resolveDefaultFileViews(resource);
  assert.equal(views.file.pluginId, pluginId);
  assert.equal(views.preview.attachmentId, attachmentId);
  assert.equal(views.previewHeader, false);
  assert.equal(views.file.page, 3);
  assert.equal(views.preview.page, 3);
  for (const page of [undefined, 1, 3, 1, undefined]) {
    const { preview } = await resolveDefaultFileViews({ ...resource, page });
    assert.deepEqual(preview, {
      source: "installed",
      pluginId,
      entrypoint: "preview",
      attachmentId,
      ...(page === undefined ? {} : { page }),
    });
  }
  viewer = { pluginId, releaseId, preview: null };
  assert.equal((await resolveDefaultFileViews(resource)).preview, undefined);
  viewer = null;
  assert.equal(await resolveDefaultFileViews(resource), null);
  send.mock.mockImplementation(async () =>
    Response.json(
      { error: { code: "not_found", message: "Unavailable" } },
      { status: 404 },
    ),
  );
  await assert.rejects(resolveDefaultFileViews(resource), {
    code: "not_found",
  });
});
test("remote File and Preview use the same eligible installation at the PR head and parent scope", async (t) => {
  const ref = "a".repeat(64);
  const refOrigin = { kind: "pull", pullId: "pr-2" };
  const resource = {
    projectId: "project",
    fileSource: "remote",
    kind: "folder",
    filePath: "client.COMPANY",
    ref,
    refOrigin,
    lines: { start: 12, end: 18 },
  };
  let viewer = { pluginId, releaseId, preview: { header: false } };
  t.mock.method(globalThis, "fetch", async (path, options) => {
    assert.equal(path, "/api/commands/plugin.resolveProjectFile");
    assert.deepEqual(JSON.parse(options.body), {
      projectId: "project",
      filePath: "client.COMPANY",
      kind: "folder",
      ref,
      refOrigin,
      parentViewId: "parent",
    });
    return Response.json({ viewer });
  });
  const open = () => resolveDefaultFileViews(resource, undefined, "parent");
  const first = await open();
  assert.equal(first.file.pluginId, pluginId);
  assert.equal(first.file.fileSource, "remote");
  // 06 FS-03: a device with a linked folder keeps the pinned commit local.
  const linked = await resolveDefaultFileViews(
    { ...resource, fileSource: "local" },
    undefined,
    "parent",
  );
  assert.equal(linked.file.fileSource, "local");
  assert.equal(linked.preview.fileSource, "local");
  assert.equal(linked.file.ref, ref);
  assert.deepEqual(first.file.lines, resource.lines);
  assert.deepEqual(first.preview.lines, resource.lines);
  assert.equal(first.preview.ref, ref);
  assert.deepEqual(first.preview.refOrigin, refOrigin);
  assert.equal(first.previewHeader, false);
  for (const position of [{ heading: "회의" }, { block: "decision" }, {}]) {
    const { file, preview } = await resolveDefaultFileViews(
      { ...resource, lines: undefined, ...position },
      undefined,
      "parent",
    );
    assert.deepEqual(preview, { ...file, entrypoint: "preview" });
    assert.equal(preview.heading, position.heading);
    assert.equal(preview.block, position.block);
    assert.equal(preview.lines, undefined);
  }
  const other = "44444444-4444-4444-8444-444444444444";
  viewer = { pluginId: other, releaseId, preview: null };
  const second = await open();
  assert.equal(second.file.pluginId, other);
  assert.equal(second.preview, undefined);
  assert.equal(first.file.pluginId, pluginId);
  viewer = null;
  assert.equal(await open(), null);
});

test("a local working file retains the project type order and selected installation", async (t) => {
  const types = ["first", pluginId].map((id) => ({
    pluginId: id,
    pluginName: "test",
    releaseId,
    kind: "file",
    name: "Document",
    extension: "md",
    required: [],
    isDefault: id === pluginId,
  }));
  t.mock.method(globalThis, "fetch", async (path, options) => {
    const input = JSON.parse(options.body);
    if (path.endsWith("/projects.files.customTypes")) {
      assert.deepEqual(input, { projectId: "project" });
      return Response.json({ types });
    }
    assert.equal(path, "/api/commands/plugin.get");
    assert.equal(input.pluginId, pluginId);
    return Response.json({
      name: "markdown",
      displayName: "Markdown",
      description: "",
      version: "0.1.0",
      icon: null,
      fileTypes: [
        { extension: "md", name: "Markdown", kind: "file", isDefault: true },
      ],
      menu: [],
      entrypoints: ["file", "preview"].map((type) => ({
        type,
        header: false,
        toolName: null,
        resourceUri: "ui://md/view",
        extensions: ["md"],
      })),
      runOn: null,
      envKeys: [],
      skillCount: 0,
      csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
      id: pluginId,
      activeReleaseId: releaseId,
      latestReleaseId: releaseId,
      status: "enabled",
      addedBy: "owner",
      source: "project",
      canManage: false,
      updateAvailable: false,
      tools: [],
      skills: [],
      releases: [],
    });
  });
  const target = {
    projectId: "project",
    filePath: "docs/notes.MD",
    fileSource: "local",
    kind: "file",
    lines: { start: 12, end: 18 },
  };
  const result = await resolveDefaultFileViews(target);
  assert.equal(result.file.pluginId, pluginId);
  assert.equal(result.file.fileSource, "local");
  assert.equal(result.preview.ref, target.ref);
  assert.deepEqual(result.file.lines, target.lines);
  assert.deepEqual(result.preview.lines, target.lines);
  assert.equal(result.previewHeader, false);
  assert.equal(
    await resolveDefaultFileViews({ ...target, filePath: "slides.pdf" }),
    null,
  );
});

test("an explicit text opening keeps the old selector on older servers and drops cancelled reads", async (t) => {
  const resource = { attachmentId, name: "sample.txt" };
  const inputs = [];
  const send = t.mock.method(globalThis, "fetch", async (_path, options) => {
    const input = JSON.parse(options.body);
    inputs.push(input);
    if (input.includeSmallText)
      return Response.json(
        {
          error: {
            code: "invalid_input",
            message: 'Unrecognized key: "includeSmallText"',
          },
        },
        { status: 400 },
      );
    return Response.json({ viewer: { pluginId, releaseId, preview: null } });
  });
  const ctl = new AbortController();
  assert.equal(
    (await resolveAttachmentOpening(resource, ctl.signal)).view.pluginId,
    pluginId,
  );
  assert.deepEqual(inputs, [
    { attachmentId, includeSmallText: true },
    { attachmentId },
  ]);
  const pending = Promise.withResolvers();
  send.mock.mockImplementation(() => pending.promise);
  const result = resolveAttachmentOpening(resource, ctl.signal);
  ctl.abort();
  pending.resolve(
    Response.json({
      viewer: null,
      opening: {
        file: {
          id: attachmentId,
          name: "sample.txt",
          size: 1,
          ready: true,
          preview: null,
        },
        text: "x",
      },
    }),
  );
  await assert.rejects(result, { name: "AbortError" });
  assert.equal(send.mock.callCount(), 3);
});
