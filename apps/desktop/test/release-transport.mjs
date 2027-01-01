import assert from "node:assert/strict";
import childProcess from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { organizationId, repository } from "../../../ops/release-assets.mjs";
import { githubRelease } from "../../../ops/release-github.mjs";

const repo = `repos/${repository}`;
const tag = "v0.1.1712";
const commit = "a".repeat(40);
const sha = "b".repeat(40);
const user = { login: "publisher", id: 42 };
const actor = { permission: "write", user };
const membership = "user/memberships/orgs/dalphakr";
const draft = {
  id: 5,
  draft: true,
  prerelease: false,
  tag_name: tag,
  target_commitish: commit,
  upload_url: `https://uploads.github.com/${repo}/releases/5/assets{?name,label}`,
};

function fixture(t, respond, actions = false, name = tag) {
  const output = mkdtempSync(join(tmpdir(), "transport test "));
  const env = process.env;
  process.env = actions
    ? {
        GITHUB_ACTIONS: "true",
        GITHUB_REPOSITORY: repository,
        GH_TOKEN: "fixture",
      }
    : {};
  t.after(() => {
    process.env = env;
    rmSync(output, { recursive: true, force: true });
  });
  const calls = [];
  t.mock.method(childProcess, "execFileSync", (cmd, args, options) => {
    assert.equal(cmd, "gh");
    assert.equal(args.includes("fixture"), false);
    const endpoint = args[0] === "workflow" ? "workflow" : args[3];
    const body = options.input && JSON.parse(options.input);
    calls.push(endpoint);
    if (endpoint === membership) {
      assert.equal(actions, false);
      return JSON.stringify({
        user,
        state: "active",
        organization: { id: organizationId },
      });
    }
    return JSON.stringify(respond(endpoint, body, args, options));
  });
  return {
    github: githubRelease({ tag: name, commit }, output, actions),
    calls,
    output,
  };
}

test("reserve creates only an annotated tag and dispatch is a separate main workflow invocation", (t) => {
  const message = "Work System release v0.1.1712\n\nDraft 5 by 42";
  const object = {
    tag,
    sha,
    message: message + "\n",
    object: { sha: commit, type: "commit" },
  };
  const ref = { ref: `refs/tags/${tag}`, object: { type: "tag", sha } };
  const { github, calls } = fixture(t, (path, body, args) => {
    if (path === `${repo}/git/tags`) {
      assert.equal(body.message, message);
      assert.equal(body.object, commit);
      assert.equal(body.type, "commit");
      assert.equal(body.tagger.email, "42+publisher@users.noreply.github.com");
      return object;
    }
    if (path === `${repo}/git/refs`) {
      assert.deepEqual(body, { ref: ref.ref, sha });
      assert.ok(args.includes("POST"));
      return ref;
    }
    if (path === `${repo}/git/ref/tags/${tag}`) return ref;
    if (path === `${repo}/git/tags/${sha}`) return object;
    assert.deepEqual(args, [
      "workflow",
      "run",
      "release.yml",
      "--repo",
      `github.com/${repository}`,
      "--ref",
      "main",
      "--raw-field",
      `tag=${tag}`,
    ]);
  });
  github.reserve(message);
  assert.ok(!calls.includes("workflow"));
  assert.equal(github.reservation(), message);
  github.dispatch();
  assert.deepEqual(calls.slice(-2), [membership, "workflow"]);
  object.object.type = "tag";
  assert.throws(() => github.reservation(), /annotated/);
  object.object = { type: "commit", sha };
  assert.throws(() => github.reservation(), /reservation/);
  ref.object.type = "commit";
  assert.equal(github.tagCommit(tag), sha);
  assert.throws(() => github.reservation(), /annotated/);
  assert.throws(() => github.promote(5), /Actions runner/);
});

test("a reserved tag does not excuse a competing draft or an actor without write access", (t) => {
  const releases = [draft];
  let permission = actor;
  let outside = [];
  const { github } = fixture(
    t,
    (path) => {
      if (path.endsWith("/permission")) return permission;
      if (path.includes("affiliation=outside")) return [[], outside];
      if (path.includes("affiliation=all")) return [[], [user]];
      if (path.includes("matching-refs")) return [{ ref: `refs/tags/${tag}` }];
      if (path.includes("per_page")) return [releases];
      if (path.endsWith("/commits/main")) return { sha: commit };
      return { tag_name: "v0.1.1711" };
    },
    true,
  );
  assert.equal(github.target(5).existing, true);
  assert.equal(github.target(5, true).existing, false);
  releases.push({ ...draft, id: 6 });
  assert.equal(github.target(5, true).existing, true);
  github.assertActor(user.login, user.id);
  outside = [user];
  assert.throws(
    () => github.assertActor(user.login, user.id),
    /organization member/,
  );
  outside = [];
  for (const change of [
    { permission: "read" },
    { user: { ...user, id: 43 } },
    { user: { ...user, login: "other" } },
  ]) {
    permission = { ...actor, ...change };
    assert.throws(
      () => github.assertActor(user.login, user.id),
      /write access/,
    );
  }
});

test("runner uploads to a matching draft without a local create call and rejects unexpected paths", (t) => {
  const file = "desktop-update.json";
  let url = draft.upload_url;
  const { github, output } = fixture(
    t,
    (path, body, args) => {
      if (path === repo) return { id: 123 };
      if (!body && path === `${repo}/releases/5`)
        return { ...draft, upload_url: url };
      if (body) {
        assert.equal(path, `${repo}/releases/5`);
        assert.ok(args.includes("PATCH"));
        assert.deepEqual(body, {
          draft: false,
          prerelease: false,
          make_latest: "true",
        });
        return {};
      }
      assert.equal(path, url.split("{")[0] + "?name=" + file);
      assert.equal(args.at(-1), join(output, file));
      return {};
    },
    true,
  );
  writeFileSync(join(output, file), "fixture");
  github.upload(5, file);
  url = "https://uploads.github.com/repositories/123/releases/5/assets";
  github.upload(5, file);
  for (const wrong of [
    url.replace("123", "456"),
    url.replace("/5/", "/6/"),
    url.replace("github.com", "github.com.invalid"),
    url + "?name=other",
  ]) {
    url = wrong;
    assert.throws(() => github.upload(5, file), /upload URL/);
  }
  github.promote(5, false, (record) => assert.equal(record.id, 5));
  delete process.env.GITHUB_ACTIONS;
  assert.throws(() => github.promote(5), /Actions runner/);
  assert.throws(() => github.upload(5, file), /Actions runner/);
});

test("draft downloads use only the matching asset ID and an exclusive binary file descriptor", (t) => {
  const asset = {
    id: 7,
    name: "test.apk",
    state: "uploaded",
    url: "https://example.invalid/untrusted",
  };
  const bytes = Buffer.from([0, 128, 255]);
  let fail = false;
  const { github, output } = fixture(
    t,
    (path, _, args, options) => {
      if (path === `${repo}/releases/5`) return { ...draft, assets: [asset] };
      assert.equal(path, `${repo}/releases/assets/7`);
      assert.ok(args.includes("Accept: application/octet-stream"));
      assert.equal(options.stdio[2], "ignore");
      writeFileSync(options.stdio[1], bytes);
      if (fail) throw Error("partial");
    },
    true,
  );
  assert.throws(
    () => github.download(5, { ...asset, name: "../outside" }),
    /filename/,
  );
  assert.throws(
    () => github.download(5, { ...asset, id: 8 }),
    /Unexpected release asset/,
  );
  const file = join(output, asset.name);
  fail = true;
  assert.throws(() => github.download(5, asset), /download failed/);
  assert.equal(existsSync(file), false);
  fail = false;
  github.download(5, asset);
  assert.throws(() => github.download(5, asset), { code: "EEXIST" });
  assert.deepEqual(readFileSync(file), bytes);
});

test("local Android drafts use the publisher and explicit prerelease notes", (t) => {
  const name = "android-v0.1.1-test.3";
  const details = {
    title: "Android test",
    body: "For testing only.",
    prerelease: true,
  };
  const { github, calls } = fixture(
    t,
    (path, body) => {
      assert.equal(path, `${repo}/releases`);
      assert.deepEqual(body, {
        tag_name: name,
        target_commitish: commit,
        name: details.title,
        body: details.body,
        draft: true,
        prerelease: true,
      });
      return { ...body, id: 5 };
    },
    false,
    name,
  );
  assert.equal(github.create({}, details), 5);
  assert.deepEqual(calls, [membership, `${repo}/releases`]);
  assert.throws(
    () => github.create({}, { ...details, prerelease: false }),
    /draft release details/,
  );
  assert.throws(() => github.promote(5, true), /Actions runner/);
});

test("Android promotions always keep the current Latest", (t) => {
  const name = "android-v0.1.1-test.3";
  const { github } = fixture(
    t,
    (path, body) => {
      assert.equal(path, `${repo}/releases/5`);
      if (body)
        assert.deepEqual(body, {
          draft: false,
          prerelease: true,
          make_latest: "false",
        });
      return { ...draft, prerelease: true, tag_name: name };
    },
    true,
    name,
  );
  assert.throws(() => github.promote(5), /channel/);
  github.promote(5, true, (record) => assert.equal(record.tag_name, name));
});
