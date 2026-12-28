import { neutralMarkdown } from "./conversation-content.ts";
import type { Post } from "./data.ts";
import { publicBody } from "./memory-sources.ts";

export type Peer = {
  post: Post;
  // Last common ancestor, then the first node off the requested path.
  ancestor: Post;
  branch: string;
  later: boolean;
  important: boolean;
};

// Bound work on pasted logs. Include issue titles and identifiers and allow
// the same word with an inflected ending to match in Korean. Longer tokens
// can yield a single matching stem, never multiple votes for one word.
function terms(p: Post) {
  const text = neutralMarkdown(publicBody(p));
  const content =
    text.length <= 4096 ? text : `${text.slice(0, 3072)} ${text.slice(-1024)}`;
  const words = new Set<string>();
  const source =
    `${neutralMarkdown(p.issueTitle ?? "")} ${neutralMarkdown(p.prTitle ?? "")} ${content}`
      .normalize("NFKC")
      .toLowerCase();
  for (const [word] of source.matchAll(
    /[\p{L}\p{N}]+(?:[-_][\p{L}\p{N}]+)*/gu,
  )) {
    const hangul = /^\p{Script=Hangul}+$/u.test(word);
    if (
      word.length < (hangul ? 2 : 4) ||
      word.length > 64 ||
      /^\d+$/u.test(word)
    )
      continue;
    words.add(hangul ? word.slice(0, 3) : word);
    if (words.size >= 128) break;
  }
  return words;
}

// Compare with the actual task rather than the umbrella post that all
// projects share. A term used across many peer branches has little value.
function relatedness(chain: Post[], following: Post[], peers: Peer[]) {
  const focus = new Set<string>();
  const intent = chain.length > 1 ? chain.slice(1) : chain;
  for (const row of new Set([
    ...intent.slice(0, 2),
    ...intent.slice(-4),
    ...following.slice(0, 2),
    ...following.slice(-2),
  ])) {
    if (!row.deletedAt) for (const word of terms(row)) focus.add(word);
  }
  const matches = new Map<string, string[]>();
  const frequency = new Map<string, number>();
  for (const { post } of peers) {
    if (post.deletedAt) continue;
    const common = [...terms(post)].filter((w) => focus.has(w));
    if (!common.length) continue;
    matches.set(post.id, common);
    for (const w of common) frequency.set(w, (frequency.get(w) ?? 0) + 1);
  }
  const size = peers.length + 1;
  const rarity = (word: string) =>
    Math.log(size / (1 + (frequency.get(word) ?? 0))) / Math.log(size);
  return (id: string) => {
    let total = 0;
    for (const word of matches.get(id) ?? []) {
      const weight = rarity(word);
      if (weight < 0.35) continue;
      const specific =
        word.length >= 6 ||
        /^\p{Script=Hangul}{3}$/u.test(word) ||
        /\d/u.test(word);
      total += specific ? weight : weight * 0.6;
    }
    return total;
  };
}

export function choosePeers(chain: Post[], following: Post[], peers: Peer[]) {
  const included = new Set<string>();
  const linked = new Set<string>();
  const byAncestor = new Map<string, Peer[]>();
  for (const p of peers) {
    const group = byAncestor.get(p.ancestor.id) ?? [];
    group.push(p);
    byAncestor.set(p.ancestor.id, group);
  }
  // A short discussion, or ordinary flat updates to one task, retain their
  // previous scope. The material planner can summarize their older history.
  let score: ReturnType<typeof relatedness> | undefined;
  for (const group of byAncestor.values()) {
    const branches = new Map<string, number>();
    let nested = 0;
    let changes = 0;
    for (const p of group) {
      branches.set(p.branch, (branches.get(p.branch) ?? 0) + 1);
      if (p.branch !== p.post.id) nested++;
      if (p.later && p.important) changes++;
    }
    const threaded = nested >= 12;
    const crowded = changes > 16;
    if (!threaded && !crowded) {
      for (const p of group)
        if (!p.later || p.important) included.add(p.post.id);
      continue;
    }
    score ??= relatedness(chain, following, peers);
    const remote: Array<{ peer: Peer; rank: number }> = [];
    for (const peer of group) {
      const { post, branch, important, later } = peer;
      const independent = threaded && (branches.get(branch) ?? 0) > 1;
      if (!independent && (!later || !crowded)) {
        if (!later || important) included.add(post.id);
        continue;
      }
      const overlap = score(post.id);
      const heading = score(branch);
      // A correction in a different project may refer directly to this
      // task. Admit that evidence, not the whole surrounding project.
      if (overlap >= 0.7 || (heading >= 0.7 && important)) {
        remote.push({
          peer,
          rank: overlap + Math.min(heading, 1) * 0.5 + Number(important) * 0.3,
        });
      } else if (!independent && important) {
        // Keep some root-wide changes even when they omit the topic name.
        remote.push({ peer, rank: 0 });
      }
    }
    const perBranch = new Map<string, number>();
    let generic = 0,
      kept = 0;
    for (const { peer, rank } of remote
      .reverse()
      .sort((a, b) => b.rank - a.rank)) {
      if (kept >= 8) break;
      if (rank === 0 && generic++ >= 2) continue;
      const n = perBranch.get(peer.branch) ?? 0;
      if (n >= 3) continue;
      perBranch.set(peer.branch, n + 1);
      included.add(peer.post.id);
      if (rank > 0) linked.add(peer.post.id);
      kept++;
    }
  }
  return { included, linked };
}
