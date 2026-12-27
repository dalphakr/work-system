import assert from "node:assert/strict";
import test from "node:test";
import {
  discussionFile,
  passageLine,
  relatedFiles,
  sectionTop,
  tabOffset,
} from "../src/timeline-state.ts";

test("a file discussion lists its origin once before mentions, even with a namesake in another project", () => {
  const source = discussionFile(
    { type: "file", name: "src/README.md", projectId: "alpha" },
    "Alpha",
  );
  assert.ok(source);
  assert.deepEqual(relatedFiles(source, []), [source]);
  const duplicate = { ...source, mentionCount: 2 };
  const namesake = { ...duplicate, project: "Beta", projectId: "beta" };
  const sibling = { ...duplicate, path: "docs/README.md" };
  const mentions = [namesake, duplicate, sibling];
  assert.deepEqual(relatedFiles(source, mentions), [
    duplicate,
    namesake,
    sibling,
  ]);
  assert.equal(relatedFiles(undefined, mentions), mentions);
  assert.equal(
    discussionFile({ type: "project", name: "README.md", projectId: "alpha" }),
    undefined,
  );
  assert.equal(
    discussionFile({ type: "file", name: "README.md", projectId: null }),
    undefined,
  );
});

test("a moved passage opens on its current line and a removed passage has no line", () => {
  const quote = {
    line: 1,
    quote: "June total",
    prefix: "Sales: ",
    suffix: ".",
  };
  assert.equal(passageLine(quote, "June total\n\nSales: June total."), 3);
  assert.equal(passageLine(quote, "Sales: July total."), undefined);
});

test("switching sections restores the reading position without jumping over the first file or a new reply", () => {
  assert.equal(sectionTop(undefined, 887, 302), 302);
  assert.equal(sectionTop(undefined, 16, 302), 16);
  assert.equal(sectionTop(887, 0, 302), 887);
  assert.equal(sectionTop(0, 302, 302), 0);
  assert.equal(sectionTop(undefined, -7, 302), 0);
});

test("a large-text tab retains its gutter in both directions and does not recenter during count changes", () => {
  const files = tabOffset(0, 320, 346, 80, 16);
  assert.equal(346 + 80 - files, 304);
  assert.equal(tabOffset(files, 320, 150, 72, 16), files);
  assert.equal(tabOffset(files, 320, 16, 90, 16), 0);
  assert.equal(tabOffset(0, 412, 322, 74, 16), 0);
});
