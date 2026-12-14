import assert from "node:assert/strict";
import test from "node:test";
import {
  openedFileType,
  readFileTabIcon,
} from "../src/features/plugins/file-tab-icon.ts";
import { fileTabKey } from "../src/frame-file-page.ts";

const pluginId = "11111111-1111-4111-8111-111111111111",
  releaseId = "22222222-2222-4222-8222-222222222222";
const type = { extension: "company", kind: "folder", icon: "company.svg" };
const item = { id: pluginId, activeReleaseId: releaseId, fileTypes: [type] };
const file = { name: "한빛.COMPANY", path: "Customers/한빛.COMPANY" };
const grant = {
  pluginId,
  releaseId,
  entrypoint: "file",
  hostContext: { file },
};

test("the opened release supplies the folder icon; ambiguous old grants cannot borrow a newer type", () => {
  assert.deepEqual(openedFileType(grant, item), {
    kind: "folder",
    extension: "company",
  });
  assert.equal(
    openedFileType(grant, { ...item, activeReleaseId: "updated" }),
    undefined,
  );
  const both = { ...item, fileTypes: [type, { ...type, kind: "file" }] };
  assert.equal(openedFileType(grant, both), undefined);
  assert.deepEqual(
    openedFileType(
      { ...grant, hostContext: { file: { ...file, kind: "file" } } },
      both,
    ),
    { kind: "file", extension: "company" },
  );
  assert.equal(
    openedFileType({ ...grant, entrypoint: "preview" }, item),
    undefined,
  );
  assert.equal(
    openedFileType(grant, { ...item, fileTypes: [{ ...type, icon: null }] }),
    undefined,
  );
  assert.deepEqual(
    openedFileType(grant, {
      ...item,
      icon: "plugin.svg",
      fileTypes: [{ ...type, icon: null }],
    }),
    { kind: "folder", extension: "company" },
  );
});
test("file art belongs to a workspace, account, frame, visit and source", () => {
  const session = { workspace: { id: "work" }, member: { id: "B" } };
  const at = (path, ref) => ({
    kind: "file",
    id: JSON.stringify({ projectId: "customer", path, ref }),
  });
  const frame = {
    id: "tab",
    index: 0,
    entries: [at("한빛.company"), at("한빛.company", "pinned")],
  };
  const key = fileTabKey(session, frame);
  assert.ok(key);
  assert.notEqual(fileTabKey({ ...session, member: { id: "A" } }, frame), key);
  assert.notEqual(fileTabKey(session, { ...frame, index: 1 }), key);
  assert.notEqual(
    fileTabKey(session, { ...frame, entries: [at("계약.company")] }),
    key,
  );
  assert.notEqual(fileTabKey(session, { ...frame, id: "new" }), key);
  assert.equal(
    fileTabKey(session, { ...frame, entries: [{ kind: "thread", id: "123" }] }),
    undefined,
  );
});
test("the icon request uses the live view, its release and member and discards a late result", async (t) => {
  const input = {
    pluginId,
    releaseId,
    kind: "folder",
    extension: "company",
    viewId: "current",
    expectedMemberId: "B",
  };
  const data = Buffer.from("<svg/>").toString("base64");
  let complete;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/api/commands/plugin.fileTypeIcon");
    assert.deepEqual(JSON.parse(options.body), input);
    if (complete) await complete;
    return Response.json({ mimeType: "image/svg+xml", data });
  });
  const controller = new AbortController();
  assert.equal(
    await readFileTabIcon("installed", input, controller.signal),
    `data:image/svg+xml;base64,${data}`,
  );
  let resolve;
  complete = new Promise((done) => {
    resolve = done;
  });
  const result = readFileTabIcon("installed", input, controller.signal);
  controller.abort();
  resolve();
  await assert.rejects(result, { name: "AbortError" });
});
