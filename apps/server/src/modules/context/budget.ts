import { project } from "./grounded-memory.ts";
import { maxDeliveredIds } from "./limits.ts";
import { attr, type Piece, renderPieces } from "./representation.ts";
import { importance } from "./scope.ts";
import { completeFrames, SharedFrames } from "./shared-frames.ts";

export type Section = { tag: string; items: Piece[]; skipped?: number };
export const fullRoot = 'work_system_context version="1"';
const tagName = (tag: string) => tag.split(" ")[0];
export const render = (root: string, sections: Section[]) =>
  `<${root}>\n${sections.map((s) => `<${s.tag}>\n${renderPieces(s.items)}\n</${tagName(s.tag)}>`).join("\n")}\n</${tagName(root)}>`;

function prefix(text: string, n: number) {
  return text.slice(0, n).replace(/[\uD800-\uDBFF]$/, "");
}
function suffix(text: string, n: number) {
  return n ? text.slice(-n).replace(/^[\uDC00-\uDFFF]/, "") : "";
}

// Reserve both ends, and a passage around a decision in a long middle.
// Every extract is literal. No inference is used to fill omitted material.
function abridge(
  piece: Piece,
  limit: number,
  anchor?: string,
): Piece | undefined {
  if (piece.text.length <= limit) return piece;
  if (!piece.content) return;
  const { start, end } = piece.content;
  // Sparse coverage cites only displayed evidence. A tight fit can drop
  // complete rows, never half a quotation or the ID of a missing row.
  if (piece.selectedFacts) {
    const room = limit - start - (piece.text.length - end);
    if (room <= 0) return;
    const { text, facts } = project(piece.selectedFacts, room);
    if (!text) return;
    const selected = new Set(facts.map((f) => f.id));
    const dropped = new Set(piece.ids.filter((id) => !selected.has(id)));
    return {
      ...piece,
      text: piece.text.slice(0, start) + text + piece.text.slice(end),
      content: { start, end: start + text.length },
      selectedFacts: facts,
      ids: piece.ids.filter((id) => selected.has(id)),
      protectedIds: piece.protectedIds?.filter((id) => !dropped.has(id)),
    };
  }
  const body = piece.text.slice(start, end);
  const tool =
    piece.kind === "channel" ? "context_get_channel" : "context_get_thread";
  // Shared excerpts must be re-resolved through the original destination.
  const single = piece.ids.length === 1 && piece.ids[0];
  const hint =
    single && piece.kind !== "channel" && piece.kind !== "discussion"
      ? piece.shared && anchor
        ? ` threadId="${attr(anchor)}" excerpt.sourceThreadId="${attr(single)}" excerpt.offset="0"`
        : ' excerpt.offset="0"'
      : "";
  const mark = (n: number) =>
    `\n<omitted read="${tool}"${hint}>${n} characters</omitted>\n`;
  const space =
    limit - start - (piece.text.length - end) - mark(body.length).length;
  if (space < 56) return;
  const passage =
    space > 3 * (mark(body.length).length + 64) ? Math.floor(space / 3) : 0;
  let center = "";
  let offset = 0;
  if (passage) {
    for (let i = body.length - space; i >= space; i -= 180) {
      const window = body.slice(i - 190, i + 10);
      if (importance(window) !== 2) continue;
      offset = i - 190;
      if (offset < space / 2) break;
      center = prefix(body.slice(offset), passage - mark(body.length).length);
      if (/^[\uDC00-\uDFFF]/.test(center)) {
        center = center.slice(1);
        offset++;
      }
      break;
    }
  }
  const keep = space - (center ? passage : 0);
  const head = prefix(body, Math.ceil(keep * 0.6));
  const tail = suffix(body, Math.floor(keep * 0.4));
  const middle = center
    ? mark(offset - head.length) +
      center +
      mark(body.length - offset - center.length - tail.length)
    : mark(body.length - head.length - tail.length);
  return {
    ...piece,
    // Only references with actual visible characters survive clipping.
    links: piece.links?.filter(
      (link) =>
        link.start < head.length ||
        link.end > body.length - tail.length ||
        (!!center && link.start < offset + center.length && link.end > offset),
    ),
    abridged: true,
    text:
      piece.text.slice(0, start) + head + middle + tail + piece.text.slice(end),
  };
}

// A shared cap lets the planner reserve space before requesting any
// ranking. Unused room from short originals remains available to other rows.
export function itemLimit(limit: number, priority: number, shared: boolean) {
  return Math.max(
    shared ? 600 : 480,
    Math.floor(limit / (priority === 0 ? 4 : priority <= 2 ? 7 : 12)),
  );
}

export { maxDeliveredIds } from "./limits.ts";
export function contentLimit(limit: number, tags: string[]) {
  const empty = tags.map((tag) => ({ tag, items: [] }));
  return limit - render(fullRoot, empty).length - 96 * tags.length - 96;
}

export function pack(sections: Section[], limit: number, anchor?: string) {
  const candidates = sections.flatMap((s) => s.items);
  const ids = new Set<string>();
  const complete =
    candidates.reduce((n, p) => n + p.text.length + 1, 0) +
    completeFrames(candidates).cost;
  const frames = new SharedFrames();
  const retained = new Map<Piece, Piece>();
  const omitted: string[] = [];
  // Reserve closing tags, one omission notice per section and the longer
  // updates envelope. Charge wrappers and direct links as they become visible.
  let left = contentLimit(
    limit,
    sections.map((s) => s.tag),
  );
  const crowded = complete > left;
  const ranked = candidates
    .map((piece, index) => ({ piece, index }))
    .sort((a, b) => a.piece.priority - b.piece.priority || b.index - a.index);
  for (const { piece } of ranked) {
    const frame = frames.reserve(piece);
    const room = left - (frame?.cost ?? 0) - 1;
    if (room <= 0) continue;
    const exceeds =
      ids.size + piece.ids.filter((id) => !ids.has(id)).length >
      maxDeliveredIds;
    if (exceeds && piece.excerptKind !== "edited") continue;
    // An explicit edit is a single authored note. If its old source list
    // exceeds the wire limit, keep the entire authorization manifest private.
    // Never publish an arbitrary subset as the edit's full coverage.
    const candidate = exceeds
      ? {
          ...piece,
          ids: [],
          journalIds: piece.ids,
          protectedIds: [...(piece.protectedIds ?? []), ...piece.ids],
        }
      : piece;
    // No single large reply may starve the target, first objective or a
    // changed constraint. Short entries give their unused room back.
    // A saved file selection is atomic. Leave room for its line range and
    // both neighbors even at the minimum window, without starving the post.
    const cap = crowded
      ? piece.kind === "file"
        ? Math.floor(limit / 2)
        : itemLimit(limit, piece.priority, !!piece.shared)
      : limit;
    const kept = abridge(candidate, Math.min(room, cap), anchor);
    if (!kept) continue;
    retained.set(piece, kept);
    if (piece.omission) omitted.push(piece.omission);
    frame?.accept();
    for (const id of kept.ids) ids.add(id);
    left -= kept.text.length + (frame?.cost ?? 0) + 1;
    if (kept !== candidate && !piece.selectedFacts) {
      kept.omission = `Abridged ${piece.ids[0] ?? "channel context"}`;
      omitted.push(kept.omission);
    }
  }
  const packed = sections.map(({ tag, items, skipped = 0 }) => {
    const kept = items.flatMap((p) => retained.get(p) ?? []);
    // An omitted notice stands for its entries, never an extra entry.
    // Carry its typed weight even when the notice itself cannot fit.
    let count = skipped;
    for (const item of items) {
      const accepted = retained.get(item);
      if (item.selectedFacts)
        count += item.ids.length - (accepted?.ids.length ?? 0);
      else if (!accepted) count += item.leftOutCount ?? 1;
    }
    if (count) {
      const label = tagName(tag);
      omitted.push(`${count} entries in ${label}`);
      const tool =
        label === "events" ? "context_get_channel" : "context_get_thread";
      kept.unshift({
        kind: "summary",
        ids: [],
        priority: 10,
        leftOutCount: count,
        omission: `${count} entries in ${label}`,
        text: `<omitted read="${tool}">${count} entries</omitted>`,
      });
    }
    return { tag, items: kept };
  });
  frames.apply([...retained.values()]);
  return { sections: packed, omitted };
}
