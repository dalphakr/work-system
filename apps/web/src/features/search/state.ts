import {
  searchDate,
  searchQueryLimit,
  searchSort,
  searchType,
} from "@work-system/protocol/search";
import { z } from "zod";
import type { ScreenLocation, Session } from "../../feature";
import { readStorageJson, writeStorage } from "../../storage.ts";

export const searchTargets = [
  "threads",
  "channels",
  "people",
  "projects",
] as const;
export const searchTarget = z.enum(searchTargets);

const id = z.string().min(1).max(200);
const locationState = z
  .object({
    query: z.string().trim().max(searchQueryLimit).default(""),
    target: searchTarget.default("threads"),
    channel: id.optional(),
    project: id.optional(),
    author: id.optional(),
    type: searchType.default("all"),
    date: searchDate.default("any"),
    sort: searchSort.default("relevance"),
    run: z.string().max(80).optional(),
  })
  .refine((value) => !(value.channel && value.project));

export type SearchState = z.output<typeof locationState>;

export function searchLocation(
  input: z.input<typeof locationState> = {},
): ScreenLocation {
  const state = locationState.parse(input);
  const title = state.query ? `Search: ${state.query}` : "Search";
  const isDefault =
    !state.query &&
    !state.channel &&
    !state.project &&
    !state.author &&
    !state.run &&
    state.type === "all" &&
    state.date === "any" &&
    state.sort === "relevance" &&
    state.target === "threads";
  if (isDefault) return { kind: "search", title };
  return { kind: "search", id: JSON.stringify(state), title };
}

export function searchState(location: ScreenLocation): SearchState {
  try {
    const parsed = locationState.safeParse(JSON.parse(location.id ?? "{}"));
    if (parsed.success) return parsed.data;
  } catch {
    // An invalid deep link opens the empty search.
  }
  return locationState.parse({});
}

const recents = z.array(z.string().max(searchQueryLimit)).max(10);

function storageKey(session: Session) {
  return `work-system:recent-searches:${JSON.stringify([session.workspace.id, session.member.id])}`;
}

export function readRecents(session: Session): string[] {
  return recents.safeParse(readStorageJson(storageKey(session))).data ?? [];
}

export function writeRecents(session: Session, values: string[]) {
  writeStorage(storageKey(session), JSON.stringify(values));
}

export function recentWith(history: string[], query: string) {
  return [
    query,
    ...history.filter((item) => item.toLowerCase() !== query.toLowerCase()),
  ].slice(0, 10);
}
