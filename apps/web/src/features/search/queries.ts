import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { projectCommands } from "@work-system/protocol/projects";
import {
  searchCommands,
  searchSuggestionQuery,
  searchTerms,
} from "@work-system/protocol/search";
import type { ScreenProps } from "../../feature";
import { checkedSearchData, useSearchAccess } from "./access";
import type { SearchState } from "./state";

type Access = Pick<ScreenProps, "session" | "command">;

export function searchScope({ session }: Access) {
  return ["workspace-search", session.workspace.id, session.member.id] as const;
}

export const checkSearchOnMount = {
  refetchOnMount: "always",
  refetchOnReconnect: false,
} as const;

export function useSearchProjects(access: Access, enabled: boolean) {
  return useQuery({
    ...checkSearchOnMount,
    queryKey: [...searchScope(access), "visible-projects"],
    queryFn: ({ signal }) => access.command(projectCommands.browse, {}, signal),
    enabled,
    staleTime: 0,
  });
}

export function matchingProjects(
  projects: NonNullable<
    ReturnType<typeof useSearchProjects>["data"]
  >["projects"],
  query: string,
) {
  const words = searchTerms(query).map((word) => word.toLowerCase());
  return projects.filter((project) => {
    const fields = [
      project.name.toLowerCase(),
      project.identifier.toLowerCase(),
    ];
    return words.every((word) => fields.some((value) => value.includes(word)));
  });
}

export function useSearchSuggestions(
  access: Access,
  query: string,
  enabled = searchSuggestionQuery.safeParse(query).success,
) {
  useSearchAccess(access.session);
  const people = useQuery({
    ...checkSearchOnMount,
    queryKey: [...searchScope(access), "suggest-members", query],
    queryFn: ({ signal }) =>
      access.command(searchCommands.members, { query }, signal),
    enabled,
  });
  const projects = useSearchProjects(access, enabled);
  return {
    peopleQuery: people,
    projectsQuery: projects,
    people: enabled
      ? (checkedSearchData(people)?.members ?? []).slice(0, 5)
      : [],
    projects: enabled
      ? matchingProjects(
          checkedSearchData(projects)?.projects ?? [],
          query,
        ).slice(0, 5)
      : [],
  };
}

export function useSearchResults(
  access: Access,
  { target: _target, run, ...state }: SearchState,
  enabled: boolean,
) {
  useSearchAccess(access.session);
  const key = [...searchScope(access), state.query, run];
  const options = {
    ...checkSearchOnMount,
    enabled,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  } as const;
  const threads = useInfiniteQuery({
    ...options,
    queryKey: [...key, "threads", state],
    queryFn: ({ pageParam, signal }) =>
      access.command(
        searchCommands.threads,
        { ...state, offset: pageParam },
        signal,
      ),
    initialPageParam: 0,
    getNextPageParam: (page) => page.nextOffset ?? undefined,
  });
  const channels = useQuery({
    ...options,
    queryKey: [...key, "channels"],
    queryFn: ({ signal }) =>
      access.command(searchCommands.channels, { query: state.query }, signal),
  });
  const people = useQuery({
    ...options,
    queryKey: [...key, "people"],
    queryFn: ({ signal }) =>
      access.command(searchCommands.members, { query: state.query }, signal),
  });
  const projects = useQuery({
    ...options,
    queryKey: [...key, "projects"],
    queryFn: async ({ signal }) => {
      const response = await access.command(projectCommands.browse, {}, signal);
      const results = matchingProjects(response.projects, state.query);
      return {
        results,
        count: Math.min(results.length, 100),
        countCapped: results.length > 100,
      };
    },
  });
  return { threads, channels, people, projects };
}
