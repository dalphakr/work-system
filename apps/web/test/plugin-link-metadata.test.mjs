import assert from "node:assert/strict";
import test from "node:test";
import {
  boundLink,
  fileMetadataTarget,
  resolveLinkMetadata,
} from "../src/features/plugins/link-metadata.ts";

test("link metadata preserves request order, checks workspace references in the issued scope and hides missing targets", async () => {
  const file = { path: "a.md", name: "a.md", resourceUri: "ws-file://P/a.md" };
  const controller = new AbortController();
  const result = await resolveLinkMetadata(
    {
      targets: [
        "member://alice",
        "thread://hidden",
        file.resourceUri,
        "https://example.test/x",
        "app://calendar",
        "member://alice",
        "javascript:bad",
        "#/thread/hidden",
      ],
    },
    "view",
    "https://work.test",
    controller.signal,
    async (raw) => boundLink(raw, file),
    async (targets) => {
      assert.deepEqual(
        targets.map((t) => t.kind),
        ["member", "thread", "app", "member", "thread"],
      );
      return {
        items: targets.map((t) =>
          t.kind === "thread"
            ? { found: false }
            : { found: true, kind: t.kind, name: t.id, icon: "test" },
        ),
      };
    },
  );
  assert.deepEqual(
    result.items.map((i) => (i.found ? i.name : null)),
    ["alice", null, "a.md", "example.test", "calendar", "alice", null, null],
  );
  assert.deepEqual(result.items[1], { found: false, conversation: true });
  assert.deepEqual(result.items[6], { found: false });
  await assert.rejects(
    resolveLinkMetadata(
      { targets: Array(201).fill("app://a") },
      "view",
      "https://work.test",
      controller.signal,
      async () => ({ found: false }),
    ),
  );
});

test("relative file metadata keeps project and PR ref, while local-only paths do not query the default branch", () => {
  const sha = "b".repeat(64);
  const file = {
    path: "docs/notes.md",
    name: "notes.md",
    resourceUri: `ws-file://PRJ/docs/notes.md?ref=${sha}`,
  };
  assert.deepEqual(fileMetadataTarget("../people/A%20B.md#L3", file, false), {
    kind: "file",
    id: `ws-file://PRJ/people/A%20B.md?ref=${sha}`,
  });
  assert.deepEqual(fileMetadataTarget("../../outside", file, false), {
    found: false,
  });
  assert.deepEqual(fileMetadataTarget("../people/A.md", file, true), {
    found: false,
  });
  assert.deepEqual(fileMetadataTarget("#heading", file, false), {
    kind: "file",
    id: file.resourceUri,
  });
});
