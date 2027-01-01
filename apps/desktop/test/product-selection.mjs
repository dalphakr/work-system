import assert from "node:assert/strict";
import test from "node:test";
import {
  nativeVersion,
  selection,
  testedArtifact,
} from "../../../ops/release-products.mjs";

test("release selection keeps public products and internal test inputs separate", () => {
  const targets = [
    "desktop",
    "integrated",
    "docker",
    "iphone",
    "ipad",
    "android",
  ];
  for (let i = 1; i < 64; i++) {
    const group = targets.filter((_, index) => i & (1 << index));
    const result = selection(["--targets=" + group.join(",")]);
    assert.equal(result.mode, "--plan");
    assert.deepEqual(
      result.macAndServer,
      group.filter((v) => targets.indexOf(v) < 3),
    );
    assert.deepEqual(
      result.testBuilds,
      group.filter((v) => targets.indexOf(v) >= 3),
    );
  }
  for (const args of [
    [],
    ["--publish"],
    ["--targets="],
    ["--targets=ipad,ipad"],
    ["--targets=all"],
    ["--targets=android", "--targets=iphone"],
    ["--targets=iphone", "--stage", "--publish"],
  ])
    assert.throws(() => selection(args));
});
test("native targets have their own marketing version and build number", () => {
  assert.deepEqual(
    nativeVersion(
      "CURRENT_PROJECT_VERSION = 5;\n MARKETING_VERSION = 1.0.1;\n CURRENT_PROJECT_VERSION = 5;",
    ),
    { version: "1.0.1", build: 5 },
  );
  assert.deepEqual(nativeVersion(" versionCode = 9\n versionName = '0.2.3'"), {
    version: "0.2.3",
    build: 9,
  });
  assert.throws(() =>
    nativeVersion("versionCode = 1\nversionCode = 2\nversionName = '0.1.1'"),
  );
});
test("collect only a successful main build with an unexpired artifact from the same source", () => {
  const sha = "b".repeat(40);
  const run = {
    id: 48,
    head_sha: sha,
    head_branch: "main",
    head_repository: { full_name: "dalphakr/work-system" },
    event: "push",
    conclusion: "success",
    path: ".github/workflows/ipad.yml",
  };
  const file = {
    id: 501,
    name: "Work-System-iPad",
    expired: false,
    digest: "sha256:" + "d".repeat(64),
    workflow_run: { id: 48, head_sha: sha },
  };
  const collect = (change = {}, asset = {}) =>
    testedArtifact("ipad", sha, (path) =>
      path.startsWith("actions/workflows/")
        ? { workflow_runs: [{ ...run, ...change }] }
        : { artifacts: [{ ...file, ...asset }] },
    );
  assert.equal(collect().id, 501);
  for (const change of [
    { head_sha: "c".repeat(40) },
    { event: "pull_request" },
    { head_branch: "test" },
    { conclusion: "failure" },
    { path: ".github/workflows/mobile.yml" },
    { head_repository: { full_name: "other/repo" } },
  ])
    assert.throws(() => collect(change));
  for (const asset of [
    { expired: true },
    { name: "Work-System-Android-debug" },
    { digest: null },
    { workflow_run: { id: 45, head_sha: sha } },
  ])
    assert.throws(() => collect({}, asset));
});
