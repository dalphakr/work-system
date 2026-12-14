import assert from "node:assert/strict";
import test from "node:test";
import {
  fileSurfaces,
  isProjectFileScreen,
  pluginFileViews,
} from "../src/features/plugins/entries.ts";

import {
  decodePlugin,
  pluginLocation,
} from "../src/features/plugins/location.ts";

const entry = (type) => ({ type, extensions: [".company"] });
test("a custom File registration is required and Preview remains optional", () => {
  const plugin = {
    fileTypes: [{ extension: "company" }],
    entrypoints: [entry("preview")],
  };
  assert.deepEqual(fileSurfaces(plugin, "Accounts/Hanbit.company"), {
    file: false,
    preview: false,
  });
  assert.deepEqual(
    fileSurfaces(
      { ...plugin, entrypoints: [entry("file")] },
      "Accounts/Hanbit.company",
    ),
    { file: true, preview: false },
  );
  assert.deepEqual(
    fileSurfaces(
      { ...plugin, entrypoints: [entry("file"), entry("preview")] },
      "Accounts/Hanbit.company",
    ),
    { file: true, preview: true },
  );
});

test("a workspace registration resolves only the file and preview formats it actually provides", () => {
  const attachmentId = "87654321-4321-4321-8321-123456789abc";
  const formats = ["png", "mp4", "mp3"];
  const media = {
    id: "workspace-a-media",
    status: "enabled",
    fileTypes: formats.map((extension) => ({ extension, kind: "file" })),
    entrypoints: ["file", "preview"].map((type) => ({
      type,
      extensions: formats,
    })),
  };
  for (const ext of formats) {
    const resource = { attachmentId, name: "meeting." + ext.toUpperCase() };
    const views = pluginFileViews(media, resource);
    assert.deepEqual(views.file, {
      source: "installed",
      pluginId: media.id,
      entrypoint: "file",
      attachmentId,
    });
    assert.equal(views.preview.entrypoint, "preview");
    assert.equal(
      pluginFileViews({ ...media, id: "workspace-b-media" }, resource).file
        .pluginId,
      "workspace-b-media",
    );
  }
  assert.equal(
    pluginFileViews(media, { attachmentId, name: "notes.pdf" }),
    undefined,
  );
  assert.equal(
    pluginFileViews(
      { ...media, status: "disabled" },
      { attachmentId, name: "sound.mp3" },
    ),
    undefined,
  );
  assert.equal(
    pluginFileViews(
      { ...media, fileTypes: [{ extension: "mp3", kind: "folder" }] },
      { attachmentId, name: "sound.mp3" },
    ),
    undefined,
  );
});
test("a Markdown file at a pinned commit keeps its source and ref; preview is optional", () => {
  const markdown = {
    id: "md-installation",
    status: "enabled",
    fileTypes: [{ extension: "md", kind: "file" }],
    entrypoints: [{ type: "file", extensions: ["md"] }],
  };
  const file = {
    projectId: "project",
    filePath: "docs/notes.md",
    kind: "file",
    fileSource: "local",
  };
  const local = pluginFileViews(markdown, file);
  const fixed = pluginFileViews(markdown, { ...file, ref: "a".repeat(40) });
  const remote = pluginFileViews(markdown, {
    ...file,
    fileSource: "remote",
    ref: "a".repeat(40),
  });
  assert.equal(local.file.fileSource, "local");
  assert.equal(local.preview, undefined);
  // 06 FS-03: a device with a linked folder reads the commit from its own Git.
  assert.equal(fixed.file.fileSource, "local");
  assert.equal(fixed.file.ref, "a".repeat(40));
  assert.equal(remote.file.fileSource, "remote");
  assert.deepEqual(decodePlugin(pluginLocation(fixed.file)), fixed.file);
  assert.notEqual(pluginLocation(local.file).id, pluginLocation(fixed.file).id);
});

test("a device installation opens its declared types before this device lists its entrypoints", () => {
  const crm = {
    id: "crm-installation",
    status: "enabled",
    runOn: "device",
    fileTypes: [{ extension: "company", kind: "folder" }],
    entrypoints: [],
  };
  const folder = {
    projectId: "project",
    filePath: "Accounts/Hanbit.company",
    kind: "folder",
    fileSource: "local",
  };
  const views = pluginFileViews(crm, folder);
  assert.deepEqual(views.file, {
    source: "installed",
    pluginId: crm.id,
    entrypoint: "file",
    projectId: "project",
    filePath: "Accounts/Hanbit.company",
    fileSource: "local",
  });
  assert.equal(views.preview.entrypoint, "preview");
  assert.equal(pluginFileViews(crm, { ...folder, kind: "file" }), undefined);
  assert.equal(
    pluginFileViews(crm, { ...folder, filePath: "Accounts/notes.md" }),
    undefined,
  );
  assert.equal(pluginFileViews(crm, folder, "dev"), undefined);
  assert.equal(pluginFileViews({ ...crm, runOn: "server" }, folder), undefined);
  assert.equal(
    pluginFileViews({ ...crm, status: "disabled" }, folder),
    undefined,
  );
});

test("a File opener reports context only for its own project document", () => {
  const target = {
    entrypoint: "file",
    pluginId: "crm",
    projectId: "project",
    filePath: "qa/한빛.company",
  };
  const file = { projectId: target.projectId, path: target.filePath };
  const view = {
    entrypoint: "file",
    pluginId: "crm",
    toolName: "open_company",
    hostContext: { file },
  };
  assert.equal(isProjectFileScreen(target, view), true);
  for (const other of [
    { entrypoint: "global" },
    { entrypoint: "thread" },
    { entrypoint: "preview" },
    { pluginId: "another-plugin" },
    { projectId: "another-project" },
    { filePath: "qa/다온.company" },
    { ref: "another-revision" },
    { modal: { resourceUri: "ui://crm/action" } },
  ]) {
    assert.equal(isProjectFileScreen({ ...target, ...other }, view), false);
  }
  for (const other of [
    { entrypoint: "preview" },
    { hostContext: {} },
    { hostContext: { file: { attachmentId: "attachment" } } },
  ]) {
    assert.equal(isProjectFileScreen(target, { ...view, ...other }), false);
  }
});
