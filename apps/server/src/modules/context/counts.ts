import type { contextComposition } from "@work-system/protocol/context";
import type { z } from "zod";
import type { Piece } from "./representation.ts";

type Parts = NonNullable<z.output<typeof contextComposition>["parts"]>;
type Detail = "asWritten" | "summarized" | "abridged";

function sourceTypes(pieces: Piece[]) {
  const types = new Map<string, Detail>();
  for (const piece of pieces) {
    if (
      piece.kind === "file" ||
      piece.kind === "event" ||
      piece.excerptKind === "removed"
    )
      continue;
    const changed = new Set(piece.changedSummaries);
    for (const id of piece.ids) {
      const kind = piece.abridged
        ? "abridged"
        : piece.summarized || changed.has(id)
          ? "summarized"
          : "asWritten";
      // Current material takes precedence over its earlier edited version.
      if (!types.has(id) || piece.changes) types.set(id, kind);
    }
  }
  return types;
}

// A count is evidence of a delivered representation. Events and omission
// notices do not imply that the corresponding post was supplied in full.
export function deliveryCounts(pieces: Piece[]) {
  const parts: Parts = {};
  const shared = new Set<string>();
  for (const piece of pieces)
    if (piece.shared && piece.ids.length && piece.excerptKind !== "removed")
      shared.add(piece.shared);
  for (const part of ["earlier", "body", "replies"] as const) {
    const items = pieces.filter((p) => p.part === part && !p.shared);
    const sources = sourceTypes(items);
    const edited = items.some((p) => p.excerptKind === "edited");
    const changes = items.reduce((n, p) => n + (p.changes?.length ?? 0), 0);
    if (!sources.size && !edited && !changes) continue;
    const counts = { asWritten: 0, summarized: 0, abridged: 0 };
    for (const detail of sources.values()) counts[detail]++;
    parts[part] = {
      asWritten: counts.asWritten,
      summarized: counts.summarized,
      ...(counts.abridged && { abridged: counts.abridged }),
      ...(edited && { edited: true }),
      ...(changes && { changesSinceEdit: changes }),
    };
  }
  const types = sourceTypes(pieces);
  const ids = (kind: Detail) =>
    [...types].flatMap(([id, type]) => (type === kind ? [id] : []));
  return {
    parts,
    sharedOriginals: { included: shared.size },
    summarizedThreadIds: ids("summarized"),
    abridgedThreadIds: ids("abridged"),
  };
}
