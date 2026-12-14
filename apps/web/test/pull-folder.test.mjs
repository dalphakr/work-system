import assert from "node:assert/strict";
import test from "node:test";
import { pullCommands, pullFileFolders } from "@work-system/protocol/projects";
import { decodePlugin } from "../src/features/plugins/location.ts";
import { pullFolderAction } from "../src/features/projects/pull-folder.ts";

const pullId = "a8bceef5-a486-47d7-89c9-161927008caf";
const head = "a".repeat(40);
const folder = {
  path: "customers/Acme & Co.company",
  type: {
    pluginId: "plugin-id",
    pluginName: "crm",
    pluginDisplayName: "Team CRM",
    releaseId: "release-id",
    kind: "folder",
    name: "Customer",
    extension: "company",
    required: ["profile.json"],
    isDefault: true,
  },
  paths: ["customers/Acme & Co.company/profile.json"],
};

test("a PR folder opens the installed File view at its reviewed head", () => {
  const opened = [];
  const action = pullFolderAction(
    (...args) => opened.push(args),
    "project",
    pullId,
    head,
    {
      ...folder,
      presentAtHead: true,
    },
  );
  assert.equal(action.label, "Open in Team CRM");
  action.onSelect();
  assert.equal(opened.length, 1);
  const [[location, options]] = opened;
  assert.equal(location.title, "Acme & Co.company");
  assert.equal(options.element, "file");
  assert.deepEqual(decodePlugin(location), {
    source: "installed",
    entrypoint: "file",
    pluginId: "plugin-id",
    projectId: "project",
    fileSource: "remote",
    filePath: folder.path,
    ref: head,
    refOrigin: { kind: "pull", pullId },
  });
});

test("base-only folders and older server payloads keep the Diff without a File action", () => {
  for (const row of [{ ...folder, presentAtHead: false }, folder]) {
    const response = pullCommands.files.output.parse({
      headSha: head,
      files: [],
      folders: [row],
    });
    assert.equal(
      pullFolderAction(
        assert.fail,
        "project",
        pullId,
        head,
        response.folders[0],
      ),
      undefined,
    );
  }
});

test("device file types group the same PR snapshot and open the Dev release at its head", () => {
  const path = "거래처/한빛.company";
  const child = `${path}/notes.md`;
  const files = [{ filename: child }];
  const entries = {
    before: [],
    after: [child, `${path}/entity.json`, `${path}/profile.json`],
  };
  const type = { ...folder.type, required: ["entity.json", "profile.json"] };
  assert.deepEqual(pullFileFolders(files, [], entries), []);
  assert.deepEqual(
    pullFileFolders(files, [type], { ...entries, after: [child] }),
    [],
  );
  const [group] = pullFileFolders(files, [type], entries);
  assert.deepEqual(group, { path, type, presentAtHead: true, paths: [child] });
  let target;
  pullFolderAction(
    (location) => {
      target = decodePlugin(location);
    },
    "project",
    pullId,
    head,
    group,
    "dev",
  ).onSelect();
  assert.equal(target.source, "dev");
  assert.equal(target.filePath, path);
  assert.equal(target.ref, head);
  assert.deepEqual(target.refOrigin, { kind: "pull", pullId });
});
