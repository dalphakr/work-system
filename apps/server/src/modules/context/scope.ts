import { neutralMarkdown } from "./conversation-content.ts";
import type { Post } from "./data.ts";
import {
  commitment,
  constraint,
  revision,
  tentative,
  workState,
} from "./signals.ts";
import { choosePeers, type Peer } from "./topics.ts";

export type Part = "preceding" | "body" | "following";
export type Role =
  | "root"
  | "parent"
  | "path"
  | "prior"
  | "later"
  | "current"
  | "following"
  | "recent";
export type Slice = {
  anchor: Post;
  part: Part;
  role: Role;
  rows: Post[];
};

// Keep source text and timestamps. A match is a retrieval hint, never a
// classification of a suggestion as an approved decision.
export function importance(source: string) {
  const body = neutralMarkdown(source);
  if (
    constraint.test(body) ||
    revision.test(body) ||
    tentative.test(body) ||
    commitment.test(body)
  )
    return 2;
  return workState.test(body) ? 1 : 0;
}

// Protect original intent and the closest commitments before distant
// changes, regardless of their publication order or choice of words.
export function priority(role: Role, p: Post, direct = false) {
  if (role === "current") return 0;
  if (role === "root" || role === "parent") return 1;
  if (role === "recent") return 9;
  if (direct) return role === "path" ? 1 : 2;
  const signal = importance(p.body);
  if (role === "later" || signal === 2) return 3;
  if (signal) return 4;
  return role === "following" || role === "path" ? 5 : 7;
}

// Each row belongs to at most one slice. The DB returns publication order
// (including sub-millisecond ordering), so no JS timestamp rounding is needed.
export function planScope(
  posts: Post[],
  target: Post | undefined,
  recent: string[],
  requested: ReadonlySet<Part>,
  excluded: ReadonlySet<string>,
) {
  const byId = new Map(posts.map((post) => [post.id, post]));
  const chain = target
    ? [...target.path, target.id].flatMap((id) => byId.get(id) ?? [])
    : [];
  const earlier = requested.has("preceding");
  const slices: Slice[] = [];
  const direct = new Set<string>();
  const add = (part: Part, role: Role, anchor: Post, rows: Post[]) => {
    if (!requested.has(part)) return;
    const selected = rows.filter((p) => !excluded.has(p.id));
    if (selected.length) slices.push({ part, role, anchor, rows: selected });
  };
  const roots = new Map(recent.map((id) => [id, [] as Post[]]));
  const prior = new Map<string, Post[]>();
  const later: Post[] = [];
  const following: Post[] = [];
  const path = new Set(chain.map((p) => p.id));
  const peers: Peer[] = [];
  let passed = false;
  for (const row of posts) {
    if (row.id === target?.id) passed = true;
    if (path.has(row.id) || excluded.has(row.id)) continue;
    if (!target || row.rootId !== target.rootId) {
      if (earlier) roots.get(row.rootId)?.push(row);
      continue;
    }
    if (row.path.includes(target.id)) {
      following.push(row);
      continue;
    }
    if (!earlier) continue;
    const common = row.path.findLast((id) => path.has(id));
    const ancestor = common ? byId.get(common) : undefined;
    if (!ancestor || (passed && row.deletedAt)) continue;
    const branch = row.path[ancestor.path.length + 1] ?? row.id;
    peers.push({
      post: row,
      ancestor,
      branch,
      later: passed,
      important: !row.deletedAt && importance(row.body) === 2,
    });
  }
  const { included, linked } = choosePeers(
    chain.filter((p) => !excluded.has(p.id)),
    following,
    peers,
  );
  const nearby: Post[] = [];
  for (const { post, ancestor, later: after, important } of peers) {
    if (!included.has(post.id)) continue;
    const distance = (target?.path.length ?? 0) - ancestor.path.length;
    if (linked.has(post.id)) direct.add(post.id);
    if (distance <= 2 && important) nearby.push(post);
    if (after) later.push(post);
    else {
      const bucket = prior.get(ancestor.id) ?? [];
      bucket.push(post);
      prior.set(ancestor.id, bucket);
    }
  }
  // Repetition of strong wording in a long sequence of status reports
  // cannot reserve the whole delivery. Keep the first and latest examples
  // per signal. Older updates are still eligible for grounded summaries.
  if (nearby.length <= 12) {
    for (const p of nearby) direct.add(p.id);
  } else {
    for (const cue of [tentative, constraint, revision, commitment]) {
      const matches = nearby.filter((p) => cue.test(neutralMarkdown(p.body)));
      for (const p of [...matches.slice(0, 1), ...matches.slice(-2)])
        direct.add(p.id);
    }
  }
  // Keep the first task below a broad root and the exact branch of a
  // junction. Never let repacking into a segment erase the local objective.
  const task = chain.find((p) => p.path.length === 1);
  if (task) direct.add(task.id);
  // A fork at every depth must still leave room for the root and parent.
  const junctions = chain.filter(
    (p) =>
      p.id !== target?.id &&
      p.id !== target?.parentId &&
      p.parentId &&
      prior.has(p.parentId),
  );
  for (const p of junctions.slice(-2)) direct.add(p.id);
  for (const p of [...following.slice(0, 2), ...following.slice(-2)])
    direct.add(p.id);
  for (const [id, rows] of roots) {
    const root = byId.get(id);
    if (!root) continue;
    add("preceding", "recent", root, [root]);
    add(
      "preceding",
      "recent",
      root,
      rows.filter((p) => p.id !== id),
    );
  }
  if (target) {
    for (const p of chain) {
      if (p.id === target.id) break;
      const role =
        p.id === target.rootId
          ? "root"
          : p.id === target.parentId
            ? "parent"
            : "path";
      add("preceding", role, p, [p]);
      add("preceding", "prior", p, prior.get(p.id) ?? []);
    }
    add("preceding", "later", target, later);
    add("body", "current", target, [target]);
    add("following", "following", target, following);
  }
  return { slices, chain, direct };
}
