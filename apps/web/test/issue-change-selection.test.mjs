import assert from "node:assert/strict";
import test from "node:test";
import {
  customFileChange,
  fileChangeLocation,
  groupWorkingChanges,
  resolveChangeProject,
  selectedIssueGroup,
} from "../src/features/projects/change-selection.ts";

const projectId = "9e97fe63-dde9-4d76-b044-aa7763e3bd1b";
const threadId = "49857cbd-07f9-4804-a781-c391c3c6284c";
const path = "거래처/한빛.company";
const profile = `${path}/profile.json`;
const notes = `${path}/notes.md`;
const readme = "README.md";
const type = {
  kind: "folder",
  extension: "company",
  required: ["profile.json", "notes.md"],
  isDefault: true,
};

test("Issue links retain their scope in canonical and old Composer locations", () => {
  for (const address of [
    { projectId, threadId, path },
    { projectId, path },
    { threadId, path, paths: [profile] },
    { threadId, paths: [profile, notes] },
  ])
    assert.deepEqual(fileChangeLocation.parse(address), address);
  for (const bad of [null, "", "invalid"])
    assert.equal(
      fileChangeLocation.safeParse({ projectId, threadId: bad, path }).success,
      false,
    );
  assert.equal(
    fileChangeLocation.safeParse({ projectId, threadId, path: "../README.md" })
      .success,
    false,
  );
});

test("restored Issue changes use the viewing device's current Composer rows", () => {
  const modified = [notes, profile, readme].map((path) => ({
    path,
    status: "modified",
  }));
  const groups = groupWorkingChanges(
    modified,
    [type],
    [notes, profile, readme],
  );
  const paths = (group) => group?.files.map((f) => f.path);
  assert.deepEqual(paths(selectedIssueGroup(groups, path, [readme])), [
    notes,
    profile,
  ]);
  assert.deepEqual(paths(selectedIssueGroup(groups, readme, [notes])), [
    readme,
  ]);
  assert.deepEqual(
    paths(selectedIssueGroup(groups, undefined, [profile, notes])),
    [notes, profile],
  );
  assert.equal(
    selectedIssueGroup(groups, undefined, [profile, readme]),
    undefined,
  );
  assert.equal(selectedIssueGroup(groups, "거래처"), undefined);
  const uninstalled = groupWorkingChanges(
    modified,
    [],
    [notes, profile, readme],
  );
  assert.equal(selectedIssueGroup(uninstalled, path), undefined);
  assert.deepEqual(paths(selectedIssueGroup(uninstalled, profile)), [profile]);
  const deleted = groupWorkingChanges(
    [
      { path: profile, status: "deleted" },
      { path: notes, status: "deleted" },
    ],
    [type],
    [readme],
  );
  assert.deepEqual(paths(selectedIssueGroup(deleted, path)), [profile, notes]);
});

test("opening an Issue change requires its current project and assigned branch", async () => {
  const address = { projectId, threadId, path };
  const signal = new AbortController().signal;
  const calls = [];
  let issue = { projectId, threadId, branch: "flow-001" };
  let denyProject = false;
  async function command(def, input, observedSignal) {
    assert.equal(observedSignal, signal);
    calls.push(def.name);
    if (def.name === "projects.issue.get") {
      assert.deepEqual(input, { threadId });
      if (!issue) throw Error("Not found");
      return issue;
    }
    assert.equal(def.name, "projects.get");
    assert.deepEqual(input, { projectId });
    if (denyProject) throw Error("Not found");
    return { id: projectId };
  }
  assert.deepEqual(await resolveChangeProject(command, address, signal), {
    project: { id: projectId },
    branch: "flow-001",
  });
  assert.deepEqual(calls.splice(0), ["projects.issue.get", "projects.get"]);
  denyProject = true;
  await assert.rejects(
    resolveChangeProject(command, address, signal),
    /Not found/,
  );
  assert.deepEqual(calls.splice(0), ["projects.issue.get", "projects.get"]);
  issue = { ...issue, projectId: threadId };
  await assert.rejects(
    resolveChangeProject(command, address, signal),
    /not in this project/,
  );
  issue = { threadId, projectId, branch: null };
  await assert.rejects(
    resolveChangeProject(command, address, signal),
    /Set this issue as current/,
  );
  issue = null;
  await assert.rejects(
    resolveChangeProject(command, address, signal),
    /Not found/,
  );
  assert.deepEqual(calls, Array(3).fill("projects.issue.get"));
});

test("a custom file folder reports one change kind wherever it is listed (07 CF-15)", () => {
  const kind = (files, paths) => {
    const changes = files.map((f) => ({ ...f }));
    const [group] = groupWorkingChanges(changes, [type], paths).filter(
      (g) => g.type,
    );
    return customFileChange(group.path, group.files, { paths, changes });
  };
  assert.deepEqual(
    kind(
      [
        { path: profile, status: "added" },
        { path: notes, status: "added" },
      ],
      [profile, notes, readme],
    ),
    { path, status: "added" },
  );
  assert.deepEqual(
    kind([{ path: notes, status: "modified" }], [profile, notes, readme]),
    { path, status: "modified" },
  );
  // A new member inside an existing folder is still an edit of that file.
  const extra = `${path}/logo.png`;
  assert.deepEqual(
    kind([{ path: extra, status: "added" }], [profile, notes, extra, readme]),
    { path, status: "modified" },
  );
  const moved = "거래처/한빛상사.company";
  assert.deepEqual(
    kind(
      [
        {
          path: `${moved}/profile.json`,
          status: "renamed",
          originalPath: profile,
        },
        { path: `${moved}/notes.md`, status: "renamed", originalPath: notes },
      ],
      [`${moved}/profile.json`, `${moved}/notes.md`, readme],
    ),
    { path: moved, status: "renamed", originalPath: path },
  );
  assert.deepEqual(
    kind(
      [
        { path: profile, status: "deleted" },
        { path: notes, status: "deleted" },
      ],
      [readme],
    ),
    { path, status: "deleted" },
  );
});
