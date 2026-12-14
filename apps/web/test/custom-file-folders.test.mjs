import assert from "node:assert/strict";
import test from "node:test";
import { customFileFolders } from "../src/features/local/custom-file-folders.ts";

test("customFileFolders preserves a git-ignored initial folder absent from the tree listing", () => {
  assert.deepEqual(
    customFileFolders(
      ["docs/guide.md", "거래처/한빛.company/profile.md"],
      "tmp/scratch",
    ),
    ["", "docs", "tmp/scratch", "거래처", "거래처/한빛.company"].sort(),
  );
  assert.deepEqual(
    customFileFolders(["docs/guide.md"], ""),
    ["", "docs"].sort(),
  );
  assert.deepEqual(
    customFileFolders(undefined, "ignored"),
    ["", "ignored"].sort(),
  );
});
