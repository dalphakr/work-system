import git from "isomorphic-git";
import { z } from "zod";
import { LocalCommandError } from "../../../features/local/client.ts";
import { createUuid } from "../../../uuid.ts";
import {
  changed,
  digest,
  errorCode,
  missing,
  pathSchema,
  stale,
  text,
} from "../../files/access.ts";
import { absolute, type Checkout, refSha, stat } from "../../files/checkout.ts";
import { workingTree } from "../../files/status.ts";
import { ancestor, assigned } from "./branches.ts";
import { fetchBranches, push, remoteTip } from "./network.ts";
import { apply, type Metadata, readRecord, refPath } from "./transaction.ts";
import {
  type BlobEntry,
  blob,
  branchName,
  bytes,
  type Conflict,
  commitObject,
  dirty,
  indexBytes,
  oid,
  same,
  snapshot,
  type Tree,
  validateTree,
  workEntry,
  wrongBranch,
} from "./tree.ts";

const target = z.object({
  projectId: z.string(),
  pullId: z.uuid(),
  expectedMemberId: z.string().min(1),
  branch: branchName,
  expectedHeadSha: oid,
  expectedBaseSha: oid,
});
const receipt = z.object({
  mergeId: z.uuid(),
  target,
  baseBranch: branchName,
  local: z.boolean(),
  files: z.array(pathSchema),
  remaining: z.array(pathSchema),
  plan: z.array(z.tuple([pathSchema, blob])),
  ancestor: oid,
  commit: oid.optional(),
  pushed: z.boolean(),
});
type Receipt = z.infer<typeof receipt>;
const record = ".git/work-system-merge";
const merging = () =>
  new LocalCommandError(
    "merge_in_progress",
    "Finish or cancel the current merge first.",
  );
const outdated = () =>
  new LocalCommandError(
    "pull_request_changed",
    "The pull request changed. Refresh it and try again.",
  );
const unfinished = () =>
  new LocalCommandError(
    "merge_conflicts_remain",
    "Resolve all conflicts before completing the merge.",
  );
const limit = 65536;
const view = (s: Receipt) => ({
  mergeId: s.mergeId,
  state: "merging",
  files: s.remaining,
});
const title = (s: Receipt) => `Merge ${s.baseBranch} into ${s.target.branch}`;
const get = (c: Checkout) => readRecord(c.repo, record, receipt);
const metadata = (s: Receipt): Metadata =>
  new Map([[record, JSON.stringify(s)]]);

export async function requireIdle(c: Checkout) {
  const saved = await get(c);
  if (saved && !saved.pushed) throw merging();
  for (const op of [
    "MERGE_HEAD",
    "rebase-merge",
    "rebase-apply",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "sequencer",
    "index.lock",
  ]) {
    if (await stat(c.repo, `.git/${op}`)) throw merging();
  }
}

async function readText(c: Checkout, entry?: BlobEntry) {
  if (!entry) return null;
  const data = await bytes(c.repo, entry);
  return decode(data);
}
function decode(data: Uint8Array) {
  if (data.length > limit || data.includes(0)) return;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      data,
    );
  } catch {
    return;
  }
}

async function store(
  c: Checkout,
  content: string,
  mode: BlobEntry["mode"],
): Promise<BlobEntry> {
  const { fs, dir } = c.repo;
  return {
    mode,
    oid: await git.writeBlob({ fs, dir, blob: text.encode(content) }),
  };
}
const update = (files: Tree, path: string, entry?: BlobEntry) => {
  if (entry) files.set(path, entry);
  else files.delete(path);
};

async function inputs(c: Checkout, s: Receipt) {
  const cache = {};
  const ours = await snapshot(c.repo, s.target.expectedHeadSha, cache);
  const base = await snapshot(c.repo, s.ancestor, cache);
  const theirs = await snapshot(c.repo, s.target.expectedBaseSha, cache);
  const conflicts = new Map<string, Conflict>();
  for (const path of s.remaining)
    conflicts.set(path, {
      ancestor: base.get(path),
      ours: ours.get(path),
      theirs: theirs.get(path),
    });
  return { ours, base, theirs, conflicts };
}

// Start from immutable object IDs. Only allow the text driver when all
// overlapping blobs decode losslessly. Binary sides stay available by ID.
async function plan(c: Checkout, s: Receipt) {
  const { ours, base, theirs, conflicts } = await inputs(c, s);
  let result = new Map(ours);
  let textOnly = true;
  for (const path of new Set([
    ...ours.keys(),
    ...base.keys(),
    ...theirs.keys(),
  ])) {
    const a = base.get(path),
      b = ours.get(path),
      d = theirs.get(path);
    if (same(b, d) || same(a, d)) continue;
    if (same(a, b)) {
      update(result, path, d);
      continue;
    }
    if (
      b &&
      d &&
      a &&
      (b.oid === a.oid || d.oid === a.oid || b.oid === d.oid)
    ) {
      result.set(path, {
        oid: b.oid === a.oid ? d.oid : b.oid,
        mode: b.mode === a.mode ? d.mode : b.mode,
      });
      continue;
    }
    conflicts.set(path, { ancestor: a, ours: b, theirs: d });
    const [old, left, right] = await Promise.all([
      readText(c, a),
      readText(c, b),
      readText(c, d),
    ]);
    if (
      !b ||
      !d ||
      !a ||
      left === undefined ||
      right === undefined ||
      old === undefined
    )
      textOnly = false;
    if (left != null && right != null && old !== undefined && b && d) {
      const line = (v: string) => (v.endsWith("\n") ? v : `${v}\n`);
      const markers =
        "<<<<<<< " +
        c.branch +
        "\n" +
        line(left) +
        "=======\n" +
        line(right) +
        ">>>>>>> " +
        s.baseBranch +
        "\n";
      if (text.encode(markers).length <= limit)
        result.set(path, await store(c, markers, b.mode));
    } else update(result, path, b ?? d);
  }
  validateTree(result);
  if (textOnly && conflicts.size) {
    const { fs, dir, author } = c.repo;
    try {
      const auto = await git.merge({
        fs,
        dir,
        ours: s.target.expectedHeadSha,
        theirs: s.target.expectedBaseSha,
        abortOnConflict: true,
        noUpdateBranch: true,
        author,
        message: title(s),
      });
      if (!auto.oid) throw stale();
      const merged = await snapshot(c.repo, auto.oid);
      if (merged.size !== result.size) throw stale();
      for (const [path, entry] of result) {
        if (
          !merged.has(path) ||
          (!conflicts.has(path) && !same(entry, merged.get(path)))
        )
          throw stale();
      }
      result = merged;
      conflicts.clear();
    } catch (error) {
      if (errorCode(error) !== "MergeConflictError") throw error;
    }
  }
  s.files = [...conflicts.keys()].sort();
  s.remaining = [...s.files];
  s.plan = [...result];
  return { ours, result, conflicts };
}

async function verify(c: Checkout, s: Receipt) {
  if (
    c.branch !== s.target.branch ||
    c.headSha !== (s.commit ?? s.target.expectedHeadSha)
  )
    throw stale();
  if (s.commit) {
    const { commit } = await git.readCommit({
      fs: c.repo.fs,
      dir: c.repo.dir,
      oid: s.commit,
    });
    if (
      commit.parent.length !== 2 ||
      commit.parent[0] !== s.target.expectedHeadSha ||
      commit.parent[1] !== s.target.expectedBaseSha
    )
      throw stale();
    return;
  }
  const fs = c.repo.fs.promises;
  const mergeHead = await fs.readFile(
    absolute(c.repo, ".git/MERGE_HEAD"),
    "utf8",
  );
  const message = await fs.readFile(absolute(c.repo, ".git/MERGE_MSG"), "utf8");
  if (
    mergeHead !== `${s.target.expectedBaseSha}\n` ||
    message !== `${title(s)}\n`
  )
    throw merging();
}

async function verifyIndex(
  c: Checkout,
  s: Receipt,
  conflicts: Map<string, Conflict>,
) {
  const expected = indexBytes(new Map(s.plan), conflicts);
  const current = await c.repo.fs.promises.readFile(
    absolute(c.repo, ".git/index"),
  );
  if (
    expected.length !== current.length ||
    !expected.every((v, i) => v === current[i])
  )
    throw dirty();
}

async function begin(
  c: Checkout,
  request: unknown,
  local: boolean,
  pull: boolean,
) {
  const { repo, branch, headSha } = c;
  if (!headSha) throw stale();
  const baseBranch = local
    ? z.object({ branch: branchName.default(branch) }).parse(request).branch
    : repo.identity.defaultBranch;
  const source = local
    ? z
        .object({ source: z.enum(["local", "origin"]).default("origin") })
        .parse(request).source
    : "origin";
  if (pull && source !== "origin") throw stale();
  const pr = local ? undefined : target.parse(request);
  if (pr) {
    if (
      pr.branch !== branch ||
      pr.branch === baseBranch ||
      !assigned.test(branch) ||
      branch.includes("--")
    )
      throw wrongBranch();
    const prior = await get(c);
    if (
      prior &&
      !prior.local &&
      !prior.pushed &&
      digest([prior.target]) === digest([pr])
    ) {
      await verify(c, prior);
      return view(prior);
    }
    if (headSha !== pr.expectedHeadSha) throw outdated();
  }
  await requireIdle(c);
  const work = await workingTree(c);
  if (work.changes.length || work.staged.size) throw dirty();
  if (pr || pull) await fetchBranches(repo);
  const tip =
    source === "local"
      ? await refSha(repo, `refs/heads/${baseBranch}`)
      : await remoteTip(repo, baseBranch);
  if (!tip)
    throw new LocalCommandError(
      "branch_missing",
      "Fetch the branch before merging.",
    );
  if (
    pr &&
    (tip !== pr.expectedBaseSha || (await remoteTip(repo, branch)) !== headSha)
  )
    throw outdated();
  const { fs, dir } = repo;
  const bases = await git.findMergeBase({ fs, dir, oids: [headSha, tip] });
  const base = bases[0];
  if (!base || bases.length !== 1)
    throw new LocalCommandError(
      "merge_not_supported",
      "These branches need a single common ancestor.",
    );
  if (base === tip) {
    if (pr) throw outdated();
    return { branch, sha: headSha, alreadyMerged: true };
  }
  const s: Receipt = {
    target: pr ?? {
      branch,
      expectedHeadSha: headSha,
      expectedBaseSha: tip,
      projectId: repo.identity.projectId,
      expectedMemberId: repo.identity.memberId,
      pullId: createUuid(),
    },
    local,
    baseBranch,
    ancestor: base,
    files: [],
    remaining: [],
    plan: [],
    mergeId: createUuid(),
    pushed: false,
  };
  const { ours, result, conflicts } = await plan(c, s);
  const index = indexBytes(result, conflicts);
  if (local && !conflicts.size) {
    const sha =
      base === headSha ? tip : await commitObject(c, result, title(s), tip);
    const meta: Metadata = new Map();
    meta.set(".git/index", index);
    meta.set(refPath(branch), `${sha}\n`);
    await apply(repo, meta, ours, result);
    return { branch, sha, fastForward: base === headSha };
  }
  const meta = metadata(s);
  meta.set(".git/index", index);
  meta.set(".git/MERGE_HEAD", `${tip}\n`);
  meta.set(".git/MERGE_MSG", `${title(s)}\n`);
  await apply(repo, meta, ours, result);
  return view(s);
}

async function conflictFile(c: Checkout, s: Receipt, path: string) {
  if (!s.files.includes(path)) throw missing();
  if (!s.remaining.includes(path)) return { path, state: "resolved" };
  const { conflicts } = await inputs(c, s);
  const item = conflicts.get(path);
  if (!item) throw stale();
  const live = await workEntry(c.repo, path);
  const revision = digest([s.mergeId, path, item, live]);
  const current = live
    ? decode(await c.repo.fs.promises.readFile(absolute(c.repo, path)))
    : null;
  const [ancestor, issue, base] = await Promise.all(
    [item.ancestor, item.ours, item.theirs].map((entry) => readText(c, entry)),
  );
  if (
    ancestor === undefined ||
    issue === undefined ||
    base === undefined ||
    current == null
  )
    return { path, state: "manual", revision };
  return { path, state: "unmerged", revision, ancestor, issue, base, current };
}

async function resolve(
  c: Checkout,
  s: Receipt,
  input: unknown,
  explicit: boolean,
) {
  const { path, revision, content, side } = z
    .object({
      path: pathSchema,
      revision: z.hex().length(64),
      content: z.string().optional(),
      side: z.enum(["ours", "theirs", "delete"]).optional(),
    })
    .parse(input);
  const file = await conflictFile(c, s, path);
  if (!file.revision || file.revision !== revision) throw changed();
  const { conflicts } = await inputs(c, s);
  await verifyIndex(c, s, conflicts);
  const item = conflicts.get(path);
  if (!item) throw stale();
  const before = new Map(s.plan);
  const current = await workEntry(c.repo, path);
  update(before, path, current);
  let value: BlobEntry | undefined;
  if (explicit && side && content === undefined)
    value = side === "delete" ? undefined : item[side];
  else if (
    side === undefined &&
    content !== undefined &&
    file.state === "unmerged" &&
    current &&
    !content.includes("\0") &&
    text.encode(content).length <= limit
  )
    value = await store(c, content, current.mode);
  else throw changed();
  const after = new Map(before);
  update(after, path, value);
  conflicts.delete(path);
  s.remaining = s.remaining.filter((x) => x !== path);
  s.plan = [...after];
  const meta = metadata(s);
  meta.set(".git/index", indexBytes(after, conflicts));
  await apply(c.repo, meta, before, after);
  return view(s);
}

function finishMeta(): Metadata {
  return new Map([
    [".git/MERGE_HEAD", null],
    [".git/MERGE_MSG", null],
    [record, null],
  ]);
}
async function finish(c: Checkout, s: Receipt, abort: boolean) {
  const { repo, branch } = c;
  const { expectedHeadSha: head, expectedBaseSha: base } = s.target;
  if (!s.commit) {
    const { ours, conflicts } = await inputs(c, s);
    await verifyIndex(c, s, conflicts);
    const files = new Map(s.plan);
    if (abort) {
      const meta = finishMeta();
      meta.set(".git/index", indexBytes(ours));
      await apply(repo, meta, files, ours);
      return { state: "aborted" };
    }
    if (conflicts.size) throw unfinished();
    for (const path of new Set([...ours.keys(), ...files.keys(), ...s.files])) {
      if (
        (s.files.includes(path) || !same(ours.get(path), files.get(path))) &&
        !same(files.get(path), await workEntry(repo, path))
      )
        throw dirty();
    }
  } else if (abort) throw merging();
  if (!s.local && !s.pushed) {
    await fetchBranches(repo);
    const remote = await remoteTip(repo, branch);
    if (s.commit && remote && (await ancestor(c, s.commit, remote)))
      s.pushed = true;
    else if (remote !== head || (await remoteTip(repo, s.baseBranch)) !== base)
      throw outdated();
  }
  if (!s.commit) {
    s.commit = await commitObject(c, new Map(s.plan), title(s), base);
    const meta = finishMeta();
    if (!s.local) meta.set(record, JSON.stringify(s));
    meta.set(refPath(branch), `${s.commit}\n`);
    await apply(repo, meta);
  }
  const sha = s.commit;
  if (s.local) return { branch, sha, state: "committed" };
  if (!s.pushed) await push(repo, branch, sha, head);
  s.pushed = true;
  await apply(repo, metadata(s));
  return { state: "pushed", sha };
}

export async function merge(c: Checkout, name: string, input: unknown) {
  const explicit = name === "resolve";
  const prResolution = explicit && target.safeParse(input).success;
  const local =
    !name.includes("Base") && name !== "writeResolution" && !prResolution;
  if (name === "merge" || name === "pull" || name === "startBaseMerge")
    return begin(c, input, local, name === "pull");
  const s = await get(c);
  const lookup = name === "getBaseMerge" || name === "getMerge";
  const valid =
    s &&
    s.local === local &&
    s.target.branch === c.branch &&
    s.target.expectedMemberId === c.repo.identity.memberId &&
    s.target.projectId === c.repo.identity.projectId &&
    (local || s.baseBranch === c.repo.identity.defaultBranch);
  if (lookup) {
    if (
      !valid ||
      (!local &&
        s.target.pullId !== target.pick({ pullId: true }).parse(input).pullId)
    )
      return null;
    if (s.commit && s.commit !== c.headSha) return null;
    await verify(c, s);
    return {
      target: s.target,
      mergeId: s.mergeId,
      baseBranch: s.baseBranch,
      files: s.files,
      remaining: s.remaining,
      pushed: s.pushed,
      committed: !!s.commit,
      commit: s.commit,
    };
  }
  if (
    !valid ||
    z.object({ mergeId: z.uuid() }).parse(input).mergeId !== s.mergeId ||
    (!local && digest([target.parse(input)]) !== digest([s.target]))
  )
    throw merging();
  await verify(c, s);
  if (name === "completeBaseMerge" || name === "completeMerge")
    return finish(c, s, false);
  if (s.commit) throw merging();
  if (name === "abortBaseMerge" || name === "abortMerge")
    return finish(c, s, true);
  if (name === "readBaseMergeFile" || name === "readMergeFile")
    return conflictFile(c, s, z.object({ path: pathSchema }).parse(input).path);
  return resolve(c, s, input, explicit);
}
