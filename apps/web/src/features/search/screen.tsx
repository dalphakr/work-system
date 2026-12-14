import { searchQuery, searchQueryLimit } from "@work-system/protocol/search";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import {
  type SearchScreenContent,
  SearchTabHeader,
  SearchScreen as SearchView,
} from "@work-system/ui/screens/search/search-screen";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import type { ScreenProps } from "../../feature";
import {
  FrameHeader,
  frameLayouts,
  useFramePlacement,
} from "../../frame-header";
import { LoadErrorLine } from "../../load-error";
import { usePRReplySummaries } from "../conversations/issue-pr-reply";
import { checkedSearchData, searchReadPending } from "./access";
import { SearchFilters } from "./filters";
import { useSearchResults } from "./queries";
import {
  ChannelRow,
  GroupRow,
  PersonRow,
  ProjectRow,
  ThreadRow,
} from "./results";
import {
  readRecents,
  recentWith,
  type SearchState,
  searchLocation,
  searchState,
  writeRecents,
} from "./state";

function searchCount({
  count,
  countCapped,
}: {
  count: number;
  countCapped: boolean;
}) {
  return { count, capped: countCapped };
}

export function SearchScreen(access: ScreenProps) {
  const id = access.location.id;
  const state = useMemo(() => searchState({ kind: "search", id }), [id]);
  const [draft, setDraft] = useState(state.query);
  const [composing, setComposing] = useState(false);
  // Back/Forward can restore a different term. A result for the current
  // draft must leave its caret, selection and trailing space intact.
  useLayoutEffect(() => {
    setDraft((value) => (value.trim() === state.query ? value : state.query));
  }, [state.query]);
  const [recent, setRecent] = useState(() => readRecents(access.session));
  const placement = useFramePlacement();
  const layout = frameLayouts(placement).header;
  const size: ThreadSize =
    placement === "floating"
      ? "floating"
      : placement === "main"
        ? "standard"
        : "compact";
  const query = draft.trim();
  const actionable = searchQuery.safeParse(query).success;
  const ready = actionable && query === state.query;
  const search = useSearchResults(access, state, ready);
  const active = search[state.target];
  const threadPages = checkedSearchData(search.threads)?.pages;
  const threadCount = threadPages?.[0];
  const channelCount = checkedSearchData(search.channels);
  const peopleCount = checkedSearchData(search.people);
  const projectCount = checkedSearchData(search.projects);
  const counts = ready
    ? {
        threads: threadCount && searchCount(threadCount),
        channels: channelCount && searchCount(channelCount),
        people: peopleCount && searchCount(peopleCount),
        projects: projectCount && searchCount(projectCount),
      }
    : undefined;

  function saveRecents(values: string[]) {
    setRecent(values);
    writeRecents(access.session, values);
  }

  function remember(term = query) {
    if (searchQuery.safeParse(term).success)
      saveRecents(recentWith(readRecents(access.session), term));
  }

  const { navigate, setTitle } = access;
  const commit = useCallback(
    (patch: Partial<SearchState>, newRun = true) => {
      const next = { ...state, query, ...patch };
      if (newRun)
        next.run = next.query
          ? crypto.getRandomValues(new Uint32Array(2)).join("-")
          : undefined;
      navigate(searchLocation(next), { target: "current" });
    },
    [navigate, query, state],
  );

  useEffect(() => {
    setTitle(state.query ? `Search: ${state.query}` : "Search");
  }, [setTitle, state.query]);

  useEffect(() => {
    if (composing || query === state.query) return;
    const timer = window.setTimeout(() => commit({ query }), 200);
    return () => window.clearTimeout(timer);
  }, [commit, composing, query, state.query]);

  const rowProps = { access, remember: () => remember() };
  function refreshMembership() {
    void search.channels.refetch();
    void search.projects.refetch();
  }
  const {
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
  } = search.threads;
  // 03 PT-08: a PR row shows the same status and reviewers as elsewhere.
  const prSummary = usePRReplySummaries(
    access,
    [
      ...new Set(
        threadPages?.flatMap(({ results }) =>
          results.flatMap((row) =>
            row.pull && row.parent ? [row.parent.id] : [],
          ),
        ),
      ),
    ],
    true,
  );
  let results: ReactNode[];
  switch (state.target) {
    case "threads":
      results =
        threadPages?.flatMap(({ results }) =>
          results.map((row) => (
            <ThreadRow
              key={row.id}
              row={row}
              size={size}
              summary={
                row.pull
                  ? prSummary({
                      id: row.id,
                      type: "pr",
                      deletedAt: null,
                      parentThreadId: row.parent?.id ?? null,
                      isPrivate: row.isPrivate,
                    })
                  : undefined
              }
              {...rowProps}
            />
          )),
        ) ?? [];
      if (threadPages && isFetchNextPageError) {
        results.push(
          <LoadErrorLine
            key="retry-page"
            message="Couldn't load more results."
            error={search.threads.error}
            onRetry={() => void fetchNextPage()}
            className="px-4"
          />,
        );
      }
      break;
    case "channels":
      results =
        channelCount?.results.map((row) => (
          <ChannelRow
            key={row.id}
            row={row}
            refresh={refreshMembership}
            {...rowProps}
          />
        )) ?? [];
      break;
    case "people":
      results = [
        ...(peopleCount?.members ?? []).map((person) => (
          <PersonRow key={person.id} person={person} {...rowProps} />
        )),
        ...(peopleCount?.groups ?? []).map((group) => (
          <GroupRow key={group.id} group={group} {...rowProps} />
        )),
      ];
      break;
    case "projects":
      results =
        projectCount?.results.map((project) => (
          <ProjectRow
            key={project.id}
            project={project}
            refresh={refreshMembership}
            {...rowProps}
          />
        )) ?? [];
      break;
  }

  let content: SearchScreenContent;
  if (!actionable && query) {
    content = { state: "ready", results: [] };
  } else if (!ready || searchReadPending(active)) {
    content = { state: "loading" };
  } else if (active.isError && !results.length) {
    content = { state: "error", onRetry: () => void active.refetch() };
  } else {
    content = {
      state: "ready",
      results,
      hasMore:
        state.target === "threads" &&
        !!threadPages &&
        hasNextPage &&
        !isFetchNextPageError,
      loadingMore: isFetchingNextPage,
      onLoadMore: () => void fetchNextPage(),
    };
  }

  const filtered = Boolean(
    state.channel ||
      state.project ||
      state.author ||
      state.type !== "all" ||
      state.date !== "any" ||
      state.sort !== "relevance",
  );

  return (
    <search
      aria-label="Workspace search"
      className="flex size-full min-h-0 flex-col"
      onCompositionStart={() => setComposing(true)}
      onCompositionEnd={() => setComposing(false)}
      onKeyDownCapture={(event) => {
        if (composing || event.nativeEvent.isComposing) event.stopPropagation();
      }}
    >
      <SearchView
        size={size}
        header={
          placement !== "floating" && (
            <FrameHeader>
              <SearchTabHeader layout={layout} query={state.query} />
            </FrameHeader>
          )
        }
        query={draft}
        onQueryChange={(value) => {
          setDraft(value.slice(0, searchQueryLimit));
          if (!composing && !value && state.query) commit({ query: "" });
        }}
        onSubmit={() => {
          if (!actionable) return;
          remember();
          commit({});
        }}
        target={state.target}
        onTargetChange={(target) => commit({ target }, false)}
        counts={counts}
        filters={
          actionable &&
          state.target === "threads" && (
            <SearchFilters state={state} access={access} update={commit} />
          )
        }
        hasFilters={state.target === "threads" && filtered}
        onClearFilters={() =>
          commit({
            channel: undefined,
            project: undefined,
            author: undefined,
            type: "all",
            date: "any",
            sort: "relevance",
          })
        }
        content={content}
        recents={recent}
        onSelectRecent={(term) => {
          remember(term);
          setDraft(term);
          commit({ query: term });
        }}
        onRemoveRecent={(term) =>
          saveRecents(
            readRecents(access.session).filter((value) => value !== term),
          )
        }
      />
    </search>
  );
}
