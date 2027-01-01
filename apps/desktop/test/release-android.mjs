import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { androidInfo, verifyAndroid } from "../../../ops/release-android.mjs";

const apk = "Work-System-Android-0.1.1-3-Test.apk";
const notices = "THIRD-PARTY-NOTICES.txt";
const files = [apk, "LICENSE", "NOTICE", notices, "SHA256SUMS"];
const cert = "03219be6eed5c12a4d8071f601626c0cf1eed10d260144b3a4de56eec5c01e11";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "Android release "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "output");
  const app = join(root, "apps/mobile/android/app");
  await mkdir(dir);
  await mkdir(app, { recursive: true });
  const gradle = join(app, "build.gradle");
  await writeFile(gradle, "versionName = '0.1.1'\nversionCode = 3\n");
  const data = {
    [apk]: "test binary",
    LICENSE: "project license",
    NOTICE: "project notice",
    [notices]:
      "Licenses\n\nAndroid push notifications\n\nplay-services-base-18.9.0.aar\n",
  };
  for (const name of ["LICENSE", "NOTICE"])
    await writeFile(join(root, name), data[name]);
  async function stage() {
    const lines = [];
    for (const [name, bytes] of Object.entries(data)) {
      await writeFile(join(dir, name), bytes);
      lines.unshift(hash(bytes) + "  " + name);
    }
    const sums = lines.join("\n") + "\n";
    await writeFile(join(dir, "SHA256SUMS"), sums);
    return sums;
  }
  const sums = await stage();
  const output = {
    signature: `Verified using v2 scheme (APK Signature Scheme v2): true
Number of signers: 1
V2 Signer: certificate SHA-256 digest: ${cert}
`,
    badge: `package: name='app.worksystem.mobile.debug' versionCode='3' versionName='0.1.1-test' platformBuildVersionCode='37'
uses-permission: name='android.permission.POST_NOTIFICATIONS'
`,
    xml: `      E: service (line=10)
        A: android:name(0x01010003)="app.worksystem.mobile.WorkspaceMessagingService"
        A: android:exported(0x01010010)=(type 0x12)0x0
        E: intent-filter (line=11)
          E: action (line=12)
            A: android:name(0x01010003)="com.google.firebase.MESSAGING_EVENT"
`,
    notices: data[notices],
  };
  const file = join(dir, apk);
  t.mock.method(childProcess, "execFileSync", (tool, args) => {
    if (tool === "apksigner") {
      assert.deepEqual(args, ["verify", "--verbose", "--print-certs", file]);
      if (!output.signature) throw Error("APK signature verification failed");
      return Buffer.from(output.signature);
    }
    if (tool === "unzip") {
      assert.deepEqual(args, ["-p", file, "assets/notices.txt"]);
      return Buffer.from(output.notices);
    }
    assert.equal(tool, "aapt");
    if (args[1] === "badging") {
      assert.deepEqual(args, ["dump", "badging", file]);
      return Buffer.from(output.badge);
    }
    assert.deepEqual(args, ["dump", "xmltree", file, "AndroidManifest.xml"]);
    return Buffer.from(output.xml);
  });
  return {
    root,
    dir,
    gradle,
    data,
    stage,
    sums,
    output,
    verify: () => verifyAndroid(root, dir),
  };
}

test("Android test metadata follows Gradle and links only to pinned release assets", async (t) => {
  const { root, gradle } = await fixture(t);
  const info = androidInfo(root);
  assert.equal(info.tag, "android-v0.1.1-test.3");
  assert.equal(info.prerelease, true);
  assert.deepEqual(info.files, files);
  assert.match(info.title, /Android.*0\.1\.1.*3/);
  assert.match(info.body, /testing only/i);
  assert.match(info.body, /Android prerelease/i);
  const base =
    "https://github.com/dalphakr/work-system/releases/download/" +
    info.tag +
    "/";
  assert.deepEqual(info.body.match(/https:\/\/[^)\s]+/g), [
    base + apk,
    base + "SHA256SUMS",
  ]);
  assert.doesNotMatch(info.body, /firebase|invite/i);
  await writeFile(gradle, 'versionName = "0.2.0"\nversionCode = 17\n');
  assert.equal(androidInfo(root).tag, "android-v0.2.0-test.17");
  await writeFile(
    gradle,
    "versionName = '0.1.1'\nversionCode = 3\nversionCode = 4\n",
  );
  assert.throws(() => androidInfo(root), /native versions/);
});

test("verification returns ordered digests for all five assets with either signer format", async (t) => {
  const { dir, output, verify } = await fixture(t);
  const expected = await Promise.all(
    files.map(async (name) => {
      const bytes = await readFile(join(dir, name));
      return { name, size: bytes.length, digest: "sha256:" + hash(bytes) };
    }),
  );
  assert.deepEqual(await verify(), expected);
  output.signature = output.signature.replace("V2 Signer:", "Signer #1");
  assert.deepEqual(await verify(), expected);
});

test("rejects a different signer, invalid signatures, wrong variants and missing push support", async (t) => {
  const { output, verify } = await fixture(t);
  for (const [field, from, to, error] of [
    ["signature", cert, "f".repeat(64), /signer/],
    ["signature", "signers: 1", "signers: 2", /signer/],
    ["signature", "true", "false", /signer/],
    ["signature", output.signature, "", /signature verification failed/],
    ["badge", ".debug", "", /package/],
    ["badge", "0.1.1-test", "0.1.1-debug", /version/],
    ["badge", "versionCode='3'", "versionCode='2'", /version/],
    ["badge", "\n", "\napplication-debuggable\n", /debugging/],
    ["badge", "POST_NOTIFICATIONS", "INTERNET", /notification/],
    ["xml", "WorkspaceMessagingService", "OtherService", /notification/],
    ["xml", "0x12)0x0", "0x12)0xffffffff", /notification/],
    [
      "xml",
      "        E: intent-filter",
      "      E: service\n        E: intent-filter",
      /notification/,
    ],
    ["notices", "Licenses", "Changed", /notices/],
  ]) {
    const original = output[field];
    output[field] = original.replace(from, to);
    await assert.rejects(verify(), error);
    output[field] = original;
  }
});

test("recomputed sums cannot authorize changed source notices or an offline APK", async (t) => {
  const { stage, data, output, verify } = await fixture(t);
  for (const name of ["LICENSE", "NOTICE"]) {
    const original = data[name];
    data[name] += " changed";
    await stage();
    await assert.rejects(verify(), new RegExp(name));
    data[name] = original;
  }
  data[notices] = "Licenses";
  output.notices = data[notices];
  await stage();
  await assert.rejects(verify(), /notices/);
});

test("requires exactly one conventional checksum per payload and only regular files", async (t) => {
  const { root, dir, sums, verify } = await fixture(t);
  const first = sums.split("\n")[0];
  for (const invalid of [
    sums.replace("  ", " "),
    sums.replace(first, ""),
    sums + first + "\n",
    sums.replace(hash("test binary"), "0".repeat(64)),
    sums + hash(sums) + "  SHA256SUMS\n",
  ]) {
    await writeFile(join(dir, "SHA256SUMS"), invalid);
    await assert.rejects(verify(), /SHA256SUMS/);
  }
  await writeFile(join(dir, "SHA256SUMS"), sums);
  const extra = join(dir, ".unexpected");
  await writeFile(extra, "extra");
  await assert.rejects(verify(), /release files/);
  await rm(extra);
  await rm(join(dir, "LICENSE"));
  await assert.rejects(verify(), /release files/);
  await symlink(join(root, "LICENSE"), join(dir, "LICENSE"));
  await assert.rejects(verify(), /release files/);
});
