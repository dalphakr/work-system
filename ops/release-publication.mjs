import { createHash } from "node:crypto";
import {
  allTargets,
  assetNames,
  checksums,
  checkTarget,
  installers,
  manifest,
  targetFiles,
  targetsFile,
  verifyAssets,
} from "./release-assets.mjs";
import { preparePrevious } from "./release-bundle.mjs";
import { releaseNotes } from "./release-github.mjs";

// The repository's tag rules allow only release publishers to create a tag
// and prohibit subsequent changes. The tag binds a single verified draft,
// including the exact bytes that the runner has to retrieve independently.
const bot = 41898282;
const title = "Work System release";
function digest(assets) {
  const files = assets.map(({ name, size, digest }) => [name, size, digest]);
  return createHash("sha256").update(JSON.stringify(files)).digest("hex");
}
function ticket({ tag, id, publisher, baseTag, selected }, assets) {
  return [
    title + " " + tag,
    "",
    "Draft " + id + " by " + publisher,
    "From " + baseTag,
    "Products " + selected.join(","),
    "SHA256 " + digest(assets),
  ].join("\n");
}

function carriedNames(selected) {
  const names = new Set();
  for (const key of allTargets) {
    if (selected.includes(key)) continue;
    names.add(targetFiles[key]);
    const app = installers.find((a) => a.target === key);
    if (app) names.add(app.updateFile);
  }
  return names;
}

function checkState(state, plan) {
  if (!plan.android) return checkTarget(state, plan);
  if (
    plan.tag !== plan.android.tag ||
    state.main !== plan.commit ||
    state.existing
  )
    throw Error("Android release target or Latest changed.");
}

function verifyIdentity(release, plan, draft) {
  const { id, tag, commit, publisher, android, carried } = plan;
  if (
    release.id !== id ||
    release.draft !== draft ||
    release.prerelease !== Boolean(android) ||
    release.author?.id !== publisher ||
    release.tag_name !== tag ||
    release.target_commitish !== commit ||
    release.name !== (android?.title ?? "Work System " + tag.slice(1)) ||
    release.body?.replaceAll("\r\n", "\n") !==
      (android?.body ?? releaseNotes(tag, carried))
  )
    throw Error("Release identity, author or notes changed.");
}
function verifyFiles(release, plan, files, partial) {
  // A rerun may find some correct carried assets from a failed first attempt.
  const saved = new Set(release.assets.map((a) => a.name));
  const selected = files.filter(
    (f) => !partial || !plan.carry.has(f.name) || saved.has(f.name),
  );
  verifyAssets(release.assets, selected);
  for (const a of release.assets) {
    const expected = plan.carry.has(a.name) ? bot : plan.publisher;
    if (a.uploader?.id !== expected)
      throw Error("Unexpected uploader for " + a.name);
  }
}

// Stage only new files. No code on the signing machine promotes a draft.
export async function handoff(github, candidate, files) {
  const { android, carried = {} } = candidate;
  const required = android?.files ?? assetNames(true);
  if (
    files.length !== required.length ||
    files.some(
      (a, i) =>
        a.name !== required[i] ||
        !Number.isSafeInteger(a.size) ||
        a.size < 1 ||
        !/^sha256:[a-f0-9]{64}$/.test(a.digest),
    )
  )
    throw Error("Incomplete public distribution");
  const selected = android
    ? ["android"]
    : allTargets.filter((key) => !Object.hasOwn(carried, key));
  if (!selected.length) throw Error("No products selected");
  const publisher = await github.publisher();
  const state = await github.target();
  const plan = {
    ...candidate,
    publisher,
    selected,
    baseTag: candidate.baseTag ?? state.latest,
    carry: android ? new Set() : carriedNames(selected),
  };
  checkState(state, plan);
  const id = await github.create(carried, android);
  if (!Number.isSafeInteger(id) || id < 1) throw Error("Invalid draft id");
  plan.id = id;
  const fresh = files.filter((a) => !plan.carry.has(a.name));
  for (const file of fresh) await github.upload(id, file.name);
  const draft = await github.release(id);
  verifyIdentity(draft, plan, true);
  verifyFiles(draft, plan, fresh, false);
  if ((await github.publisher()) !== publisher)
    throw Error("The GitHub publisher changed during release.");
  await github.checkPolicy();
  checkState(await github.target(id), plan);
  const message = ticket(plan, files);
  await github.reserve(message);
  if ((await github.reservation()) !== message)
    throw Error("Release tag mismatch");
  await github.dispatch();
  return id;
}

function readTicket(message, actor, { tag, commit, android }) {
  const match =
    /^Work System release ([\w.-]+)\n\nDraft ([1-9]\d*) by ([1-9]\d*)\nFrom (v0\.1\.\d+)\nProducts ([a-z,]+)\nSHA256 [a-f0-9]{64}$/.exec(
      message,
    );
  if (
    !match ||
    match[1] !== tag ||
    match[3] !== String(actor.id) ||
    !Number.isSafeInteger(+match[2])
  )
    throw Error("Wrong publisher or protected tag");
  const selected = match[5].split(",");
  if (
    android
      ? match[5] !== "android"
      : allTargets.filter((k) => selected.includes(k)).join(",") !== match[5]
  )
    throw Error("Invalid release products");
  return {
    id: +match[2],
    publisher: actor.id,
    tag,
    commit,
    baseTag: match[4],
    selected,
    android,
    carry: android ? new Set() : carriedNames(selected),
  };
}

// A stable publication can finish while an Android draft waits in the queue.
// Pin the actual stable release during the run, independent of staging time.
function stableIdentity(release) {
  const values = installers.map(
    (app) => release.assets.find((a) => a.name === app.updateFile)?.digest,
  );
  if (
    !release.immutable ||
    !Number.isSafeInteger(release.id) ||
    values.some((d) => !/^sha256:[a-f0-9]{64}$/.test(d))
  )
    throw Error("Unknown stable release");
  return [release.id, release.tag_name, ...values].join("/");
}

// Recompute the complete set on GitHub before uploading anything. Only the
// immutable source of each unchanged product can supply its installer or feed.
export async function finish(
  github,
  candidate,
  actor,
  { stage, output, publicKey, request, checkAndroid },
) {
  const message = await github.reservation();
  const plan = readTicket(message, actor, candidate);
  const { id, baseTag, selected, android, carry } = plan;
  const stable = android ? stableIdentity(await github.latest()) : undefined;
  async function recheck() {
    await github.assertActor(actor.login, actor.id);
    if ((await github.reservation()) !== message)
      throw Error("Release tag changed");
    checkState(await github.target(id, true), plan);
  }
  await recheck();
  if (!android) {
    const result = await preparePrevious({
      github,
      baseTag,
      stage,
      output,
      selected,
      publishing: true,
      carryOnly: true,
      publicKey,
      request,
    });
    plan.carried = result.carried;
  }
  const draft = await github.release(id);
  verifyIdentity(draft, plan, true);
  const names = android?.files ?? assetNames(true);
  const allowed = new Set(names);
  const uploads = new Map(draft.assets.map((a) => [a.name, a]));
  if (
    uploads.size !== draft.assets.length ||
    draft.assets.some((a) => !allowed.has(a.name))
  )
    throw Error("Unexpected draft file");
  // Authenticate the file list before processing archives on the runner.
  const originals = new Map(
    Object.values(plan.carried ?? {}).flatMap((v) =>
      v.assets.map((a) => [a.name, a]),
    ),
  );
  const pinned = names.map((name) => originals.get(name) ?? uploads.get(name));
  if (pinned.some((a) => !a) || ticket(plan, pinned) !== message)
    throw Error("Draft differs from protected tag");
  // A failed GitHub upload can leave a zero-byte starter occupying its name.
  // Recover only our own partial uploads of files from immutable releases.
  for (const name of carry) {
    const item = uploads.get(name);
    if (
      item?.state === "starter" &&
      item.size === 0 &&
      item.uploader?.id === bot
    ) {
      await github.removeStarter(id, item);
      uploads.delete(name);
    }
  }
  draft.assets = [...uploads.values()];
  verifyFiles(draft, plan, pinned, true);
  for (const name of names) {
    if (
      carry.has(name) ||
      (!android && (name === targetsFile || name === checksums))
    )
      continue;
    await github.download(id, uploads.get(name));
  }
  const files = android
    ? await checkAndroid(output)
    : await manifest(
        output,
        { ...candidate, publicKey, carried: plan.carried },
        selected,
      );
  if (ticket(plan, files) !== message)
    throw Error("Downloaded files differ from protected tag");
  for (const name of carry)
    if (!uploads.has(name)) await github.upload(id, name);
  await recheck();
  if (android && stableIdentity(await github.latest()) !== stable)
    throw Error("Latest changed during test publication.");
  await github.promote(id, Boolean(android), (complete) => {
    verifyIdentity(complete, plan, true);
    verifyFiles(complete, plan, files, false);
  });
  const latest = await github.latest();
  const release = android ? await github.release(id) : latest;
  if (
    release.immutable !== true ||
    release.id !== id ||
    (android && stableIdentity(latest) !== stable)
  )
    throw Error(
      "Publication or Latest mismatch. Inspect GitHub before retrying.",
    );
  verifyIdentity(release, plan, false);
  verifyFiles(release, plan, files, false);
  return { url: release.html_url, files, carried: plan.carried };
}
