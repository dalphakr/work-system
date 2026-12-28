import { neutralMarkdown } from "./conversation-content.ts";
import type { Post } from "./data.ts";
import { candidates } from "./grounded-memory.ts";
import { publicBody, version } from "./memory-sources.ts";
import { attr, type Piece, wrapped } from "./representation.ts";
import { constraint, revision, tentative } from "./signals.ts";

function terms(text: string) {
  // Numbering and repeated status templates should not make a hundred
  // otherwise identical updates look like a hundred distinct topics.
  return new Set(text.toLowerCase().match(/[\p{L}]{2,48}/gu) ?? []);
}

const high = new Set([
  "Goal",
  "Requirement",
  "Constraint",
  "Decision",
  "Change",
]);
const cue =
  /\b(?:choose|chose|adopt|use|settle on|go with|switch to|select|retain|keep|prefer|opt for)\b|채택|택하|사용하|선택|정했|정하|유지하/iu;

// Only in memory for this request. The candidate extractor is local and emits
// literal quotes, including their original modality. No private row is sent
// to a provider or written to any reusable segment or public projection.
export function personalExtracts(rows: Post[], budget: number) {
  const index = new Map(rows.map((row, i) => [row.id, i]));
  const classified = candidates(rows);
  const byPost = new Map<string, Map<string, string>>();
  for (const f of classified) {
    const group = byPost.get(f.id) ?? new Map<string, string>();
    group.set(f.quote, f.kind);
    byPost.set(f.id, group);
  }
  // Keep short neighbouring sentences together. A check result without the
  // action immediately preceding it loses what was actually verified.
  const facts = rows.flatMap((p) => {
    const body = neutralMarkdown(publicBody(p));
    const quotes = byPost.get(p.id) ?? new Map<string, string>();
    const fragments = body.split(/\r?\n|(?<=[.!?。])\s+/u, 64);
    for (const part of fragments) {
      const text = part.trim();
      if (
        text.length >= 8 &&
        text.length <= 360 &&
        ![...quotes.keys()].some((quote) => quote.includes(text)) &&
        quotes.size < 32
      )
        quotes.set(text, "Discussion");
    }
    return [...quotes].flatMap(([quote, kind]) => {
      if (
        !quote ||
        (quote.length < 8 && kind === "Discussion" && quote !== body.trim())
      )
        return [];
      return [
        {
          id: p.id,
          kind,
          quote,
          at: new Date(
            p.editedAt ?? p.publishedAt ?? p.createdAt,
          ).toISOString(),
          index: index.get(p.id) ?? 0,
          words: terms(quote),
          position: body.indexOf(quote),
        },
      ];
    });
  });
  const frequency = new Map<string, number>();
  for (const fact of facts)
    for (const word of fact.words)
      frequency.set(word, (frequency.get(word) ?? 0) + 1);
  const weight = (word: string) =>
    Math.log((facts.length + 1) / (frequency.get(word) ?? 1));
  const changes = facts
    .filter((f) => f.kind === "Change" || revision.test(f.quote))
    .slice(-8);
  const ranked = facts
    .map((f) => {
      let novelty = 0;
      let connection = 0;
      for (const word of f.words) {
        const importance = weight(word);
        novelty += importance;
        if (changes.some((c) => c.index > f.index && c.words.has(word)))
          connection += importance;
      }
      // A past choice often has no "decision" label. Match distinctive words
      // referenced by a later revision, even across unrelated conversations.
      const related = connection > Math.log(facts.length + 1) * 0.55;
      const salient =
        high.has(f.kind) ||
        related ||
        cue.test(f.quote) ||
        constraint.test(f.quote) ||
        revision.test(f.quote) ||
        tentative.test(f.quote);
      const recent = f.index >= rows.length - 3;
      const score =
        (salient ? 20 : f.kind !== "Discussion" ? 10 : 0) +
        (f.index === 0 || recent ? 12 : 0) +
        Math.min(10, novelty / Math.max(1, f.words.size)) +
        Math.min(14, connection * 2);
      return { f, score, salient, recent };
    })
    .sort((a, b) => b.score - a.score || b.f.index - a.f.index);
  const companions = new Map<string, typeof facts>();
  for (const { f, score } of ranked) {
    if (
      f.kind === "Discussion" &&
      (score < 2 ||
        ![...f.words].some(
          (w) => (frequency.get(w) ?? 0) < Math.max(3, rows.length * 0.15),
        ))
    )
      continue;
    const lines = companions.get(f.id) ?? [];
    if (lines.length < 4) lines.push(f);
    companions.set(f.id, lines);
  }
  const chosen = new Map<string, Piece>();
  const seen = new Set<string>();
  let left = Math.min(10000, Math.max(1600, Math.floor(budget * 0.48)));
  for (const { f, score, salient, recent } of ranked) {
    if (left < 96 || chosen.size >= 36) break;
    if (chosen.has(f.id) || (score < 2 && !recent)) continue;
    const signature = [...f.words].join(" ");
    if (signature && seen.has(signature) && !recent && !salient) continue;
    const row = rows[f.index];
    if (!row) continue;
    // A verification and the unresolved follow-up often share one post.
    const retained = [f];
    let length = f.quote.length;
    for (const adjacent of companions.get(f.id) ?? []) {
      if (adjacent === f || length + adjacent.quote.length > 680) continue;
      retained.push(adjacent);
      length += adjacent.quote.length + 1;
    }
    const quote = retained
      .sort((a, b) => a.position - b.position)
      .map((line) => line.quote)
      .join("\n");
    const piece = wrapped(
      `<excerpt id="${attr(f.id)}" at="${f.at}" read="context_get_thread" excerpt.offset="0">\n`,
      quote,
      "\n</excerpt>",
      {
        kind: "summary",
        ids: [f.id],
        summarized: true,
        abridged: true,
        at: f.at,
        version: version(row),
        priority:
          salient || f.index === 0
            ? 2
            : recent || f.kind !== "Discussion"
              ? 4
              : 6,
      },
    );
    if (piece.text.length + 1 > left) continue;
    chosen.set(f.id, piece);
    seen.add(signature);
    left -= piece.text.length + 1;
  }
  return chosen;
}
