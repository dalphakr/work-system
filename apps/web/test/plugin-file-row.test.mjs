import assert from "node:assert/strict";
import test from "node:test";
import { openFileRow, rowInput } from "../src/features/plugins/file-row.ts";

const location = {
  type: "file",
  projectId: "project-b",
  path: "media/clip.mp4",
  source: "remote",
  ref: "1".repeat(40),
  refOrigin: { kind: "pull", pullId: "review-1" },
};
const params = { element: "fileRow", target: location, gesture: "click" };
const row = {
  name: "clip.mp4",
  projectIdentifier: "B",
  projectId: location.projectId,
  projectName: "Project B",
  kind: "file",
  modifiedAt: "2026-11-28T00:00:00.000Z",
  location,
  path: location.path,
  resourceUri: "ws-file://B/media/clip.mp4",
  source: "remote",
};

test("file row opens require a fresh focused input for the same complete location and gesture", () => {
  let time = 0;
  const input = rowInput(() => time);
  const observe = (g = "click") => input.observe(g, JSON.stringify(location));
  assert.throws(() => input.consume(params, true), { code: "forbidden" });
  observe();
  assert.throws(
    () =>
      input.consume(
        { ...params, target: { ...location, projectId: "project-a" } },
        true,
      ),
    { code: "forbidden" },
  );
  observe();
  assert.throws(() => input.consume(params, false), { code: "forbidden" });
  observe();
  assert.deepEqual(input.consume(params, true).target, location);
  assert.throws(() => input.consume(params, true), { code: "forbidden" });
  observe("hold");
  time = 500;
  assert.equal(
    input.consume({ ...params, gesture: "longPress" }, true).gesture,
    "longPress",
  );
  observe("hold");
  input.observe("cancel", null);
  assert.throws(
    () => input.consume({ ...params, gesture: "longPress" }, true),
    { code: "forbidden" },
  );
  observe();
  time = 2500;
  assert.throws(() => input.consume(params, true), { code: "forbidden" });
  for (let i = 0; i < 5; i++) {
    observe();
    input.consume(params, true);
  }
  observe();
  assert.throws(() => input.consume(params, true), { code: "forbidden" });
});
test("current file list and selected viewer preserve the project, path, source and revision", async () => {
  const signal = new AbortController().signal;
  let queries = 0;
  const command = async (input) => {
    assert.equal(input.name, "customFile.list");
    assert.equal(input.input.extension, "mp4");
    queries++;
    return { items: input.input.kind === "file" ? [row] : [] };
  };
  const resolve = async (resource) => {
    assert.deepEqual(resource, {
      kind: "file",
      projectId: "project-b",
      filePath: "media/clip.mp4",
      fileSource: "remote",
      ref: location.ref,
      refOrigin: location.refOrigin,
    });
    return {
      file: {
        ...resource,
        source: "installed",
        pluginId: "viewer",
        entrypoint: "file",
      },
    };
  };
  const place = await openFileRow(location, command, signal, resolve);
  assert.equal(JSON.parse(place.id).ref, location.ref);
  for (const changed of [
    { ref: undefined },
    { refOrigin: { kind: "pull", pullId: "review-2" } },
    { source: "local" },
    { projectId: "project-a" },
  ])
    await assert.rejects(
      openFileRow({ ...location, ...changed }, command, signal, resolve),
      { code: "forbidden" },
    );
  await assert.rejects(
    openFileRow(location, async () => ({ items: [] }), signal, resolve),
    { code: "forbidden" },
  );
  assert.equal(queries, 10);
});

test("a Global row of a custom folder file opens that kind's File screen", async () => {
  const signal = new AbortController().signal;
  const folder = {
    type: "file",
    projectId: "project-a",
    path: "거래처/한빛.company",
    source: "local",
  };
  const company = {
    ...row,
    name: "한빛.company",
    projectIdentifier: "PRA",
    projectId: folder.projectId,
    kind: "folder",
    location: folder,
    path: folder.path,
    resourceUri:
      "ws-file://PRA/%EA%B1%B0%EB%9E%98%EC%B2%98/%ED%95%9C%EB%B9%9B.company",
    source: "local",
  };
  const command = async (input) => ({
    items: input.input.kind === "folder" ? [company] : [],
  });
  const resolve = async (resource) => {
    assert.deepEqual(resource, {
      kind: "folder",
      projectId: "project-a",
      filePath: "거래처/한빛.company",
      fileSource: "local",
      ref: undefined,
    });
    return {
      file: {
        ...resource,
        source: "installed",
        pluginId: "crm",
        entrypoint: "file",
      },
    };
  };
  const place = await openFileRow(folder, command, signal, resolve);
  assert.deepEqual(
    [JSON.parse(place.id).pluginId, place.title],
    ["crm", "한빛.company"],
  );
});
