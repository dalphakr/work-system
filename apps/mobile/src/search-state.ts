import {
  type searchCommands,
  searchQueryLimit,
  searchTerms,
  type ThreadSearchResult,
} from "@work-system/protocol/search";
import type { Channel, CommandInput } from "./api";

export type SearchConditions = Omit<
  CommandInput<typeof searchCommands.threads>,
  "query" | "offset" | "excludePrivateThreads"
>;

export function hasSearchFilters(filter: SearchConditions) {
  return !!(
    filter.channel ||
    filter.project ||
    filter.author ||
    (filter.type && filter.type !== "all") ||
    (filter.date && filter.date !== "any") ||
    (filter.sort && filter.sort !== "relevance")
  );
}

// Delay requests, never the transition back to Recent or the length limit.
export function searchInput(term: string, settled: string, composing: boolean) {
  const text = term.trim();
  const tooLong = text.length > searchQueryLimit;
  const searching = !!text && !tooLong;
  const query = searching && !composing && text === settled ? text : "";
  return { query, searching, tooLong };
}

// Directory hits have no server spans. Mark the first occurrence of each
// literal term and leave server-supplied message offsets untouched.
export function directoryMatcher(query: string) {
  const terms = Array.from(
    new Set(searchTerms(query)),
    (term) => new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu"),
  );
  return (text: string) => {
    const spans: ThreadSearchResult["highlights"] = [];
    for (const pattern of terms) {
      const hit = pattern.exec(text);
      if (hit) spans.push({ start: hit.index, end: hit.index + hit[0].length });
    }
    spans.sort((a, b) => a.start - b.start);
    const merged: ThreadSearchResult["highlights"] = [];
    for (const span of spans) {
      const last = merged.at(-1);
      if (last && span.start <= last.end)
        last.end = Math.max(last.end, span.end);
      else merged.push(span);
    }
    return merged;
  };
}

export function groupContext(
  group: { id: string; name: string },
  room:
    | Pick<Channel, "id" | "joined" | "type" | "participants" | "groupName">
    | undefined,
  self: string,
) {
  if (room?.id !== group.id || !room.joined || room.type !== "group_dm")
    return "";
  const names = room.participants
    .filter((person) => person.id !== self)
    .map((person) => person.name)
    .join(", ");
  return !room.groupName || names === group.name ? "" : names;
}
