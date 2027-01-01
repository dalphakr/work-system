import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { androidInfo, verifyAndroid } from "./release-android.mjs";
import {
  downloadUrl,
  organizationId,
  repository,
  sha256,
} from "./release-assets.mjs";
import { githubRelease, verifyDownloads } from "./release-github.mjs";
import { finish, handoff } from "./release-publication.mjs";
import { releaseVersion } from "./release-version.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const git = (...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

export function workflowActor(env, commit) {
  if (
    env.GITHUB_ACTIONS !== "true" ||
    env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
    env.GITHUB_REPOSITORY !== repository ||
    env.GITHUB_REPOSITORY_OWNER_ID !== String(organizationId) ||
    env.GITHUB_REPOSITORY_ID !== "1496471536" ||
    env.GITHUB_REF !== "refs/heads/main" ||
    env.GITHUB_WORKFLOW_REF !==
      repository + "/.github/workflows/release.yml@refs/heads/main" ||
    env.GITHUB_SHA !== commit ||
    !env.GITHUB_ACTOR ||
    env.GITHUB_ACTOR !== env.GITHUB_TRIGGERING_ACTOR ||
    !/^[1-9]\d*$/.test(env.GITHUB_ACTOR_ID) ||
    !Number.isSafeInteger(Number(env.GITHUB_ACTOR_ID))
  )
    throw Error(
      "Use the release workflow on the original repository's main branch.",
    );
  return { login: env.GITHUB_ACTOR, id: Number(env.GITHUB_ACTOR_ID) };
}

async function run(args) {
  const commit = git("rev-parse", "HEAD");
  if (git("status", "--porcelain")) throw Error("Use a clean checkout.");
  const phone = androidInfo(root);
  if (args.length === 2 && args[0] === "--stage-android") {
    const output = resolve(args[1]);
    const candidate = { tag: phone.tag, commit, android: phone };
    const github = githubRelease(candidate, output);
    github.publisher();
    github.checkPolicy();
    const files = await verifyAndroid(root, output);
    await handoff(github, candidate, files);
    console.log("Sent to GitHub Actions for test publication:", phone.tag);
    return;
  }
  if (args.length !== 1 || args[0] !== "--finish")
    throw Error("Use --stage-android DIRECTORY or --finish");
  const actor = workflowActor(process.env, commit);
  const tag = process.env.RELEASE_TAG;
  const android = tag === phone.tag ? phone : undefined;
  if (!android && tag !== "v" + releaseVersion(root, commit, true))
    throw Error("Unexpected release tag");
  const stage = await mkdtemp(join(tmpdir(), "release-"));
  try {
    const output = join(stage, "assets");
    await mkdir(output);
    const candidate = { tag, commit, android };
    const github = githubRelease(candidate, output, true);
    const publicKey = await readFile(
      join(root, "apps/desktop/release/public.pem"),
    );
    const { url, files, carried } = await finish(github, candidate, actor, {
      stage,
      output,
      publicKey,
      checkAndroid: (folder) => verifyAndroid(root, folder),
    });
    console.log("Published", url);
    if (android) {
      for (const file of files) {
        const address = downloadUrl(tag, file.name);
        const response = await fetch(address, {
          signal: AbortSignal.timeout(300000),
        });
        if (
          !response.ok ||
          !response.body ||
          "sha256:" + (await sha256(response.body)) !== file.digest
        )
          throw Error("Public download mismatch: " + file.name);
        console.log("Verified", address);
      }
    } else await verifyDownloads(files, tag, carried);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await run(process.argv.slice(2));
