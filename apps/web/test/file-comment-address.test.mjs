import assert from "node:assert/strict";
import test from "node:test";
import { resolveRenamedCommentPath } from "../src/features/local/file-comment-address.ts";

test("renamed files keep the origin discussion until the server default branch moves", async () => {
  const file = { projectId: "project", path: "new.md" },
    original = { ...file, path: "old.md" };
  const lookup = (old, current) => async (address) => ({
    channelId: address.path === original.path ? old : current,
  });
  assert.deepEqual(
    await resolveRenamedCommentPath(
      file,
      original.path,
      lookup("original", null),
      assert.fail,
    ),
    original,
  );
  for (const [old, current] of [
    [null, "original"],
    ["original", "occupied"],
    [null, "occupied"],
    [null, null],
  ]) {
    assert.deepEqual(
      await resolveRenamedCommentPath(
        file,
        original.path,
        lookup(old, current),
        async () => [original.path],
      ),
      original,
    );
    assert.deepEqual(
      await resolveRenamedCommentPath(
        file,
        original.path,
        lookup(old, current),
        async () => [file.path],
      ),
      file,
    );
  }
  await assert.rejects(
    resolveRenamedCommentPath(
      file,
      original.path,
      async () => {
        throw Error("no access");
      },
      async () => [],
    ),
    /no access/,
  );
});
