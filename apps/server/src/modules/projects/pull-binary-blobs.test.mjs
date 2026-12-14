import assert from "node:assert/strict";
import test from "node:test";
import { changedPullFiles } from "./pulls.ts";

test("only a confirmed matching Git blob marks a patchless PR file", async (t) => {
  const ids = ["1", "2", "3", "4", "5"].map((v) => v.repeat(40));
  const names = [
    "logo.png",
    "large.png",
    "unknown",
    "unavailable",
    "wrong-oid",
  ];
  const rows = names.map((filename, i) => ({
    filename,
    sha: ids[i],
    status: "added",
    additions: 0,
    deletions: 0,
  }));
  rows.push({ ...rows[0], filename: "copy" });
  const patched = {
    ...rows[0],
    filename: "profile.json",
    patch: "@@ -1 +1 @@\n-Lead\n+Active",
  };
  const input = [...rows, patched, { ...rows[0], sha: "", isBinary: true }];
  const calls = t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url.endsWith("/pulls/7/files?per_page=100&page=1"))
      return Response.json(input);
    assert.equal(url, "https://api.github.com/graphql");
    const { query, variables } = JSON.parse(init.body);
    assert.deepEqual(variables, { owner: "team", name: "project" });
    assert.deepEqual(
      [...query.matchAll(/object\(oid: "([a-f0-9]+)"\)/g)].map((m) => m[1]),
      ids,
    );
    return Response.json({
      data: {
        repository: {
          f0: { oid: ids[0], isBinary: true },
          f1: { oid: ids[1], isBinary: false },
          f2: { oid: ids[2], isBinary: null },
          f3: null,
          f4: { oid: ids[0], isBinary: true },
        },
      },
    });
  });
  const output = await changedPullFiles("team/project", 7, "fixture", true);
  assert.equal(calls.mock.callCount(), 2);
  assert.deepEqual(
    output.filter((f) => f.isBinary).map((f) => f.filename),
    ["logo.png", "copy"],
  );
  assert.equal(output.at(-2).patch, patched.patch);
  for (const file of output) assert.equal("sha" in file, false);
  for (const file of output.filter((f) => !f.isBinary))
    assert.equal("isBinary" in file, false);
});

test("unavailable blob classification keeps the original file list", async (t) => {
  const file = {
    filename: "asset",
    status: "added",
    additions: 0,
    deletions: 0,
  };
  const calls = t.mock.method(globalThis, "fetch", async (url) =>
    url.endsWith("/graphql")
      ? new Response(null, { status: 503 })
      : Response.json([{ ...file, sha: "e".repeat(40) }]),
  );
  assert.deepEqual(await changedPullFiles("team/project", 2, "fixture", true), [
    file,
  ]);
  assert.equal(calls.mock.callCount(), 2);
  assert.deepEqual(await changedPullFiles("team/project", 2, "fixture"), [
    file,
  ]);
  assert.equal(calls.mock.callCount(), 3);
});
