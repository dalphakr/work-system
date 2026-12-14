import assert from "node:assert/strict";
import test from "node:test";
import { loadMarkdownFiles, openFile } from "./global-resource.ts";

function file(projectId, source, extension = "md") {
  const path = `docs/안내.${extension}`;
  return {
    projectId,
    projectIdentifier: projectId,
    projectName: `Project ${projectId}`,
    path,
    name: `안내.${extension}`,
    kind: "file",
    resourceUri: `ws-file://${projectId}/${path}`,
    source,
    modifiedAt: "2026-11-27T20:00:00.000Z",
    location: { type: "file", projectId, path, source },
  };
}

test("uses the common list command and opens the exact row location", async () => {
  const first = file("A", "local");
  const second = file("B", "remote");
  const host = {
    async request(method, input) {
      assert.equal(method, "work-system/command");
      assert.deepEqual(input, {
        name: "customFile.list",
        input: { extension: "md", kind: "file" },
      });
      return { items: [first, second] };
    },
  };
  const items = await loadMarkdownFiles(
    host,
    "md",
    new AbortController().signal,
  );
  assert.deepEqual(
    items.map(
      ({ location }) =>
        openFile.parse({
          target: location,
          element: "fileRow",
          gesture: "keyboard",
        }).target,
    ),
    [first.location, second.location],
  );
});

test("does not expose a result after its authorization scope is retired", async () => {
  const scope = new AbortController();
  const host = {
    async request() {
      scope.abort();
      return { items: [file("A", "remote", "markdown")] };
    },
  };
  await assert.rejects(loadMarkdownFiles(host, "markdown", scope.signal), {
    name: "AbortError",
  });
});

test("rejects mismatched locations and file types", async () => {
  const first = file("A", "local");
  const mismatched = { ...first, location: file("B", "remote").location };
  for (const row of [mismatched, file("A", "local", "markdown")]) {
    const host = { request: async () => ({ items: [row] }) };
    await assert.rejects(
      loadMarkdownFiles(host, "md", new AbortController().signal),
    );
  }
});
