import assert from "node:assert/strict";
import test from "node:test";
import { createFileMentionContext } from "./context.ts";

const first = {
  projectId: "project-a",
  identifier: "AAA",
  name: "Shared name",
  paths: ["docs/설계.md", "image.png"],
};
const second = {
  projectId: "project-b",
  identifier: "BBB",
  name: "Shared name",
  paths: ["docs/설계.md"],
};
const origin = "http://workspace.example:8181";

test("outside a project, the picker contains authorized projects and canonical URLs", () => {
  const calls = [];
  const context = createFileMentionContext({
    origin,
    sources: [first, second],
    recentFiles: [
      { projectId: "private-unavailable", path: "hidden.md" },
      { projectId: second.projectId, path: "gone.md" },
      { projectId: second.projectId, path: "docs/설계.md" },
    ],
    onFileAction: (...args) => calls.push(args),
  });
  assert.equal(context.files, undefined);
  assert.deepEqual(
    context.recents?.map(({ project, path }) => [project, path]),
    [["Shared name (BBB)", "docs/설계.md"]],
  );
  const href = context.recents?.[0]?.href;
  assert.equal(href, `${origin}/projects/BBB/files/docs/%EC%84%A4%EA%B3%84.md`);
  const file = context.resolveFileLink(`${href}#L4-L6`);
  assert.deepEqual(file, {
    projectId: "project-b",
    path: "docs/설계.md",
    line: 4,
    endLine: 6,
  });
  assert.equal(
    context.resolveFileLink(
      "https://another.example/projects/BBB/files/docs/spec.md",
    ),
    undefined,
  );
  assert.equal(
    context.resolveFileLink(`${origin}/projects/SECRET/files/docs/spec.md`),
    undefined,
  );
  assert.equal(
    context.resolveFileLink(`${origin}/projects/BBB/files/docs%2fsecret.md`),
    undefined,
  );
  for (const action of [
    "open",
    "background",
    "open-in-drawer",
    "open-comments",
    "copy-path",
  ])
    context.onFileAction(file, action);
  assert.deepEqual(
    calls,
    ["open", "background", "open-in-drawer", "open-comments", "copy-path"].map(
      (action) => [file, action],
    ),
  );
});

test("in a project the picker uses its file source and produces wiki selections", () => {
  const calls = [];
  const context = createFileMentionContext({
    origin,
    sources: [first, second],
    currentProjectId: first.projectId,
    documentPath: "docs/current.md",
    onFileAction: (...args) => calls.push(args),
  });
  assert.deepEqual(context.files, first.paths);
  assert.ok(context.options.every((option) => !option.href && !option.project));
  context.onFileAction({ path: "image.png" }, "copy-path");
  assert.deepEqual(calls, [
    [{ projectId: first.projectId, path: "image.png" }, "copy-path"],
  ]);
});
