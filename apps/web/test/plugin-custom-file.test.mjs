import assert from "node:assert/strict";
import test from "node:test";
import { CommandError } from "../src/api.ts";
import { customFileRequest } from "../src/features/plugins/custom-file-request.ts";

test("one focused click opens one creation dialog and returns its file URI or empty cancellation", async () => {
  let time = 0;
  const requests = customFileRequest(() => time);
  const signal = new AbortController().signal;
  const input = {
    extension: "company",
    projectId: "project",
    folder: "Clients",
  };
  const finished = Promise.withResolvers();
  const calls = [];
  const show = (args, received) => {
    calls.push(args);
    assert.equal(received, signal);
    return finished.promise;
  };
  const open = () => requests.open(input, true, show, signal);
  await assert.rejects(open(), { code: "forbidden" });
  requests.observeClick();
  await assert.rejects(requests.open(input, false, show, signal), {
    code: "forbidden",
  });
  requests.observeClick();
  await assert.rejects(requests.open(input, true, undefined, signal), {
    code: "forbidden",
  });
  requests.observeClick();
  time += 2000;
  await assert.rejects(open(), { code: "forbidden" });
  requests.observeClick();
  const created = open();
  requests.observeClick();
  await assert.rejects(open(), { code: "forbidden" });
  const file = { uri: "ws-file://project/Clients/Example.company" };
  finished.resolve(file);
  assert.deepEqual(await created, file);
  assert.deepEqual(calls, [input]);
  await assert.rejects(open(), { code: "forbidden" });
  requests.observeClick();
  assert.deepEqual(
    await requests.open(input, true, async () => null, signal),
    {},
  );
});

test("the creating frame cannot override its plugin, source or project-relative folder", async () => {
  const requests = customFileRequest(() => 0);
  for (const extra of [
    { pluginId: "other" },
    { source: "dev" },
    { folder: "../elsewhere" },
  ]) {
    requests.observeClick();
    await assert.rejects(
      requests.open(
        { extension: "company", ...extra },
        true,
        () => assert.fail(),
        new AbortController().signal,
      ),
      (error) => {
        assert.ok(
          error instanceof CommandError,
          `Expected CommandError, got ${error?.name}: ${error?.message}`,
        );
        assert.equal(error.code, "invalid_input");
        assert.equal(error.status, 400);
        assert.ok(error.message.length > 0);
        assert.equal(error.message.trimStart().startsWith("["), false);
        return true;
      },
    );
  }
});

test("creation chooses one template for a suffix and respects explicitly selected viewers", async () => {
  const { mergeFileTypes } = await import(
    "../src/features/local/dev-file-types.ts"
  );
  const { templateForPath, templateChoices, templateViewer } = await import(
    "../src/features/local/file-templates.ts"
  );
  const type = {
    pluginId: "writer",
    pluginName: "writer",
    releaseId: "release",
    kind: "file",
    extension: "pdf",
    name: "Document",
    template: "blank.pdf",
    isDefault: true,
    preferred: true,
    required: [],
  };
  const viewer = {
    ...type,
    pluginId: "reader",
    pluginName: "reader",
    preferred: false,
    explicitDefault: true,
    template: null,
  };
  const imported = { ...viewer, extension: "jpg" };
  const alternate = {
    ...type,
    pluginId: "other",
    pluginName: "other",
    preferred: false,
    isDefault: false,
  };
  const folder = {
    ...type,
    extension: "company",
    kind: "folder",
    template: "templates/company",
    required: ["index.json"],
  };
  const types = [
    viewer,
    imported,
    alternate,
    { ...type, isDefault: false },
    folder,
  ];
  assert.equal(templateForPath(types, "folder.pdf/no-extension"), undefined);
  assert.equal(templateForPath(types, "folder/.pdf"), undefined);
  assert.equal(templateForPath(types, "test.jpg"), undefined);
  assert.deepEqual(
    templateChoices(types).map((t) => t.extension),
    ["pdf", "company"],
  );
  assert.equal(
    templateForPath(types, "nested/Draft.PDF").pluginId,
    type.pluginId,
  );
  assert.equal(templateForPath(types, "Company.company"), folder);
  assert.equal(
    templateViewer(types, templateForPath(types, "Draft.pdf")),
    viewer,
  );
  const dev = {
    name: type.pluginName,
    id: "local",
    activeReleaseId: "local-one",
    fileTypes: [type],
    entrypoints: [{ type: "file", extensions: ["pdf"] }],
  };
  const implicit = mergeFileTypes([type], [dev], new Set());
  assert.equal(templateForPath(implicit, "doc.pdf").dev, dev);
  const explicit = mergeFileTypes(
    [{ ...type, explicitDefault: true }],
    [dev],
    new Set(),
  );
  assert.equal(templateForPath(explicit, "doc.pdf").pluginId, type.pluginId);
  assert.equal(explicit.filter((t) => t.isDefault).length, 1);
  assert.equal(templateChoices(mergeFileTypes([], [], new Set())).length, 0);
});
