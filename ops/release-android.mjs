import childProcess from "node:child_process";
import {
  createReadStream,
  existsSync,
  readdirSync,
  readFileSync,
} from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import { delimiter, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { checksums, downloadUrl, sha256 } from "./release-assets.mjs";
import { nativeVersion } from "./release-products.mjs";

// Public signing certificate of the installed Android test APK, 0.1.0 (2).
const signer =
  "03219be6eed5c12a4d8071f601626c0cf1eed10d260144b3a4de56eec5c01e11";
const notices = "THIRD-PARTY-NOTICES.txt";

function current(root) {
  const source = join(root, "apps/mobile/android/app/build.gradle");
  const { version, build } = nativeVersion(readFileSync(source, "utf8"));
  const apk = `Work-System-Android-${version}-${build}-Test.apk`;
  return {
    version,
    build,
    files: [apk, "LICENSE", "NOTICE", notices, checksums],
  };
}

export function androidInfo(root) {
  const { version, build, files } = current(root);
  const tag = `android-v${version}-test.${build}`;
  return {
    tag,
    title: `Work System for Android ${version} (build ${build}, test)`,
    body: [
      "Android prerelease for testing only.",
      `[Download the test APK](${downloadUrl(tag, files[0])}) · [SHA-256 checksums](${downloadUrl(tag, checksums)})`,
    ].join("\n\n"),
    prerelease: true,
    files,
  };
}

function toolPath() {
  const paths = [process.env.PATH];
  for (const sdk of [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT]) {
    if (!sdk) continue;
    const dir = join(sdk, "build-tools");
    if (!existsSync(dir)) continue;
    const versions = readdirSync(dir).sort((a, b) =>
      b.localeCompare(a, "en", { numeric: true }),
    );
    for (const version of versions) paths.push(join(dir, version));
  }
  return paths.filter(Boolean).join(delimiter);
}

function checkApk(apk, version, build, publishedNotices) {
  const env = { ...process.env, PATH: toolPath() };
  const run = (tool, ...args) =>
    childProcess.execFileSync(tool, args, {
      env,
      stdio: "pipe",
      maxBuffer: 16 * 1024 * 1024,
    });
  const signature = run(
    "apksigner",
    "verify",
    "--verbose",
    "--print-certs",
    apk,
  ).toString();
  // Newer SDKs identify the signature scheme instead of numbering the signer.
  const certs = [
    ...signature.matchAll(
      /^(?:V[123](?:\.\d+)? Signer:|Signer #\d+) certificate SHA-256 digest: ([a-f0-9]{64})$/gm,
    ),
  ];
  if (
    !/^Number of signers: 1$/m.test(signature) ||
    !/^Verified using v[23].*: true$/m.test(signature) ||
    !certs.length ||
    certs.some(([, digest]) => digest !== signer)
  )
    throw Error("Unexpected Android test APK signer.");

  const badge = run("aapt", "dump", "badging", apk).toString();
  const identity = `package: name='app.worksystem.mobile.debug' versionCode='${build}' versionName='${version}-test'`;
  if (!badge.startsWith(identity) || /^application-debuggable\b/m.test(badge))
    throw Error("Wrong Android test package, version or debugging mode.");

  const xml = run(
    "aapt",
    "dump",
    "xmltree",
    apk,
    "AndroidManifest.xml",
  ).toString();
  const services =
    xml.match(/^([ \t]*)E: service\b.*(?:\r?\n\1[ \t]+.*)*/gm) ?? [];
  if (
    !badge.includes(
      "uses-permission: name='android.permission.POST_NOTIFICATIONS'",
    ) ||
    !services.some(
      (s) =>
        s.includes('"app.worksystem.mobile.WorkspaceMessagingService"') &&
        s.includes('"com.google.firebase.MESSAGING_EVENT"') &&
        /android:exported\(0x\w+\)=\(type 0x12\)0x0\b/.test(s),
    )
  )
    throw Error(
      "Missing Android notification permission or private messaging service.",
    );

  const embedded = run("unzip", "-p", apk, "assets/notices.txt");
  if (
    !embedded.equals(publishedNotices) ||
    !embedded.includes("\nAndroid push notifications\n") ||
    !embedded.includes("play-services-base-")
  )
    throw Error("Missing or mismatched Android third-party notices.");
}

export async function verifyAndroid(root, directory) {
  const { version, build, files } = current(root);
  const dir = resolve(directory);
  if (!(await lstat(dir)).isDirectory())
    throw Error("Expected an Android release directory.");
  const entries = await readdir(dir, { withFileTypes: true });
  if (
    entries.length !== files.length ||
    entries.some((entry) => !entry.isFile() || !files.includes(entry.name))
  )
    throw Error("Unexpected Android release files.");

  const assets = [];
  for (const name of files) {
    const file = join(dir, name);
    const { size } = await lstat(file);
    if (!size) throw Error("Empty Android release file: " + name);
    const digest = await sha256(createReadStream(file));
    assets.push({ name, size, digest: "sha256:" + digest });
  }
  const expected = assets
    .slice(0, -1)
    .map(({ name, digest }) => digest.slice(7) + "  " + name);
  const sums = await readFile(join(dir, checksums), "utf8");
  const lines = sums.replace(/\r?\n$/, "").split(/\r?\n/);
  if (!isDeepStrictEqual(lines.sort(), expected.sort()))
    throw Error("Invalid Android SHA256SUMS.");

  for (const name of ["LICENSE", "NOTICE"]) {
    const source = await readFile(join(root, name));
    if (!source.equals(await readFile(join(dir, name))))
      throw Error("Mismatched Android release " + name);
  }
  checkApk(
    join(dir, files[0]),
    version,
    build,
    await readFile(join(dir, notices)),
  );
  return assets;
}
