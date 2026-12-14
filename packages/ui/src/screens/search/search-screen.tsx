import { Button } from "@work-system/ui/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@work-system/ui/components/ui/input-group";
import { Separator } from "@work-system/ui/components/ui/separator";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import {
  Tabs,
  TabsCounter,
  TabsList,
  TabsTrigger,
} from "@work-system/ui/components/ui/tabs";
import { cn } from "@work-system/ui/lib/utils";
import { FeedEmpty } from "@work-system/ui/patterns/feed/feed-empty";
import { LoadMore } from "@work-system/ui/patterns/feed/load-more";
import { ThreadRowSkeletons } from "@work-system/ui/patterns/feed/thread-row-skeletons";
import { searchResultOpenSelector } from "@work-system/ui/patterns/search/search-results";
import {
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import {
  TabHeader,
  type TabHeaderLayout,
} from "@work-system/ui/shell/tab-header";
import {
  HistoryIcon,
  RotateCwIcon,
  SearchIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import type * as React from "react";
import { useEffect, useRef } from "react";

export type SearchTarget = "threads" | "channels" | "people" | "projects";

/** Matches counted up to 100 (05 search.threads). */
export interface SearchCount {
  count: number;
  /** More than 100 matched. */
  capped?: boolean;
}

export type SearchScreenContent =
  | { state: "loading" }
  | { state: "error"; onRetry?: () => void }
  | {
      state: "ready";
      /** Rows of the chosen section: SearchThreadResult, SearchChannelResult, SearchPersonResult, or SearchProjectResult. */
      results: React.ReactNode[];
      /** The next 20 load when the end of the list scrolls into view (05 SR-07). */
      hasMore?: boolean;
      loadingMore?: boolean;
      onLoadMore?: () => void;
    };

export interface SearchScreenProps {
  size?: ThreadSize;
  /** SearchTabHeader. Leave it out in a floating tab, where the Dialog header shows it. */
  header?: React.ReactNode;
  query: string;
  onQueryChange?: (query: string) => void;
  /** Enter in the input. Search also runs 200ms after typing stops (05 SR-14). */
  onSubmit?: () => void;
  target: SearchTarget;
  onTargetChange?: (target: SearchTarget) => void;
  /** Counters of the section tabs. Hidden while loading. */
  counts?: Partial<Record<SearchTarget, SearchCount>>;
  /** SearchFilters, shown in the Threads section. */
  filters?: React.ReactNode;
  /** A filter is set: no results offers Clear filters. */
  hasFilters?: boolean;
  onClearFilters?: () => void;
  /** Results of the query. Ignored while the query is empty. */
  content: SearchScreenContent;
  /** Up to 10 recent searches, shown while the query is empty (05 SR-16). */
  recents?: string[];
  onSelectRecent?: (query: string) => void;
  onRemoveRecent?: (query: string) => void;
  className?: string;
}

const targets: { value: SearchTarget; label: string }[] = [
  { value: "threads", label: "Threads" },
  { value: "channels", label: "Channels" },
  { value: "people", label: "People" },
  { value: "projects", label: "Projects" },
];

function formatCount({ count, capped }: SearchCount) {
  return capped || count > 99 ? "99+" : String(count);
}

/** The search screen (05 검색 화면, SR-11~SR-16). */
export function SearchScreen({
  size = "standard",
  header,
  query,
  onQueryChange,
  onSubmit,
  target,
  onTargetChange,
  counts,
  filters,
  hasFilters = false,
  onClearFilters,
  content,
  recents = [],
  onSelectRecent,
  onRemoveRecent,
  className,
}: SearchScreenProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLElement>(null);
  const hasQuery = query.trim() !== "";

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  function resultControls() {
    return Array.from(
      resultsRef.current?.querySelectorAll<HTMLElement>(
        searchResultOpenSelector,
      ) ?? [],
    );
  }

  function handleInputKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      onSubmit?.();
    } else if (event.key === "ArrowDown") {
      const first = resultControls()[0];
      if (first) {
        event.preventDefault();
        first.focus();
      }
    } else if (event.key === "Escape" && query !== "") {
      event.preventDefault();
      onQueryChange?.("");
    }
  }

  function handleResultsKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      inputRef.current?.focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const controls = resultControls();
    const index = controls.findIndex((control) =>
      control.contains(document.activeElement),
    );
    if (index === -1) return;
    event.preventDefault();
    const next = event.key === "ArrowDown" ? index + 1 : index - 1;
    if (next < 0) {
      inputRef.current?.focus();
    } else {
      controls[Math.min(next, controls.length - 1)]?.focus();
    }
  }

  return (
    <div
      data-slot="search-screen"
      className={cn("flex size-full min-h-0 flex-col", className)}
    >
      {header}
      <div data-slot="tab-body" className="flex min-h-0 flex-1 flex-col">
        <div className={cn("shrink-0 pt-4", threadPaddingX[size])}>
          <InputGroup>
            <InputGroupAddon>
              <SearchIcon />
            </InputGroupAddon>
            <InputGroupInput
              ref={inputRef}
              aria-label="Search query"
              placeholder="Search threads, channels, people, and projects"
              value={query}
              onChange={(event) => onQueryChange?.(event.target.value)}
              onKeyDown={handleInputKeyDown}
            />
            {query !== "" && (
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  size="icon-xs"
                  aria-label="Clear search"
                  onClick={() => {
                    onQueryChange?.("");
                    inputRef.current?.focus();
                  }}
                >
                  <XIcon />
                </InputGroupButton>
              </InputGroupAddon>
            )}
          </InputGroup>
        </div>
        {hasQuery ? (
          <>
            <div
              data-slot="section-tabs"
              className={cn("flex shrink-0 pt-4", threadPaddingX[size])}
            >
              <Tabs
                value={target}
                onValueChange={(next) => {
                  const selected = targets.find(
                    (candidate) => candidate.value === next,
                  );
                  if (selected) onTargetChange?.(selected.value);
                }}
              >
                <TabsList variant="line">
                  {targets.map((item) => {
                    const count = counts?.[item.value];
                    return (
                      <TabsTrigger key={item.value} value={item.value}>
                        {item.label}
                        {count && (
                          <TabsCounter>{formatCount(count)}</TabsCounter>
                        )}
                      </TabsTrigger>
                    );
                  })}
                </TabsList>
              </Tabs>
            </div>
            <Separator />
            {target === "threads" && filters && (
              <div
                data-slot="search-filter-row"
                className={cn("shrink-0 border-b py-3", threadPaddingX[size])}
              >
                {filters}
              </div>
            )}
            {content.state === "loading" &&
              (target === "threads" ? (
                <div
                  aria-busy="true"
                  className="min-h-0 flex-1 overflow-hidden"
                >
                  <ThreadRowSkeletons size={size} count={3} />
                </div>
              ) : (
                <ItemSkeletons size={size} />
              ))}
            {content.state === "error" && (
              <FeedEmpty
                media={<TriangleAlertIcon />}
                title="Search failed."
                action={
                  <Button variant="outline" onClick={content.onRetry}>
                    <RotateCwIcon data-icon="inline-start" />
                    Try again
                  </Button>
                }
              />
            )}
            {content.state === "ready" && content.results.length === 0 && (
              <FeedEmpty
                media={<SearchIcon />}
                title={`No results for "${query.trim()}"`}
                titleClassName="line-clamp-2 max-w-full wrap-anywhere"
                action={
                  hasFilters && target === "threads" ? (
                    <Button variant="outline" onClick={onClearFilters}>
                      <XIcon data-icon="inline-start" />
                      Clear filters
                    </Button>
                  ) : undefined
                }
              />
            )}
            {content.state === "ready" && content.results.length > 0 && (
              <section
                ref={resultsRef}
                aria-label="Search results"
                data-slot="search-results"
                className="min-h-0 flex-1 overflow-y-auto"
                onKeyDown={handleResultsKeyDown}
              >
                <div
                  className={cn(
                    "flex flex-col",
                    target === "threads"
                      ? "[&>*+*]:border-t"
                      : cn("py-2", threadPaddingX[size]),
                  )}
                >
                  {content.results}
                </div>
                {content.hasMore && (
                  <LoadMore
                    loading={content.loadingMore ?? false}
                    onLoadMore={content.onLoadMore}
                    label="Loading more results"
                  />
                )}
              </section>
            )}
          </>
        ) : (
          <RecentSearches
            size={size}
            recents={recents}
            onSelect={onSelectRecent}
            onRemove={onRemoveRecent}
          />
        )}
      </div>
    </div>
  );
}

function RecentSearches({
  size,
  recents,
  onSelect,
  onRemove,
}: {
  size: ThreadSize;
  recents: string[];
  onSelect?: (query: string) => void;
  onRemove?: (query: string) => void;
}) {
  if (recents.length === 0) {
    return (
      <FeedEmpty
        media={<SearchIcon />}
        title="Search your workspace"
        description="Find threads, channels, people, and projects."
      />
    );
  }
  return (
    <section
      aria-label="Recent searches"
      data-slot="recent-searches"
      className={cn("flex flex-col pt-4", threadPaddingX[size])}
    >
      <h3 className="px-2 py-1.5 text-paragraph-mini font-medium text-muted-foreground">
        Recent searches
      </h3>
      {recents.map((recent) => (
        <div
          key={recent}
          className="group/recent relative flex h-9 items-center gap-2 rounded-md px-2 hover:bg-muted has-[button:focus-visible]:bg-muted"
        >
          <HistoryIcon className="size-4 shrink-0 text-muted-foreground" />
          <button
            type="button"
            className="min-w-0 flex-1 truncate text-left text-paragraph-small outline-hidden after:absolute after:inset-0"
            onClick={() => onSelect?.(recent)}
          >
            {recent}
          </button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`Remove ${recent}`}
            className="relative text-muted-foreground"
            onClick={() => onRemove?.(recent)}
          >
            <XIcon />
          </Button>
        </div>
      ))}
    </section>
  );
}

const itemSkeletonWidths = [
  { title: "w-32", description: "w-56" },
  { title: "w-24", description: "w-44" },
  { title: "w-36", description: "w-52" },
];

/** Rows of the Channels, People, and Projects sections while they load. */
function ItemSkeletons({ size }: { size: ThreadSize }) {
  return (
    <div
      aria-busy="true"
      className={cn("flex flex-col py-2", threadPaddingX[size])}
    >
      {itemSkeletonWidths.map((row) => (
        <div key={row.title} className="flex items-center gap-2.5 px-3 py-2.5">
          <Skeleton className="size-6 rounded-full" />
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className={cn("h-4", row.title)} />
            <Skeleton className={cn("h-3", row.description)} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** The Tab Header of search: `Search`, or `Search: {query}`, and no actions. */
export function SearchTabHeader({
  layout,
  query,
}: {
  layout: TabHeaderLayout;
  /** The query the screen opened with or ran last. */
  query?: string;
}) {
  return (
    <TabHeader
      layout={layout}
      path={[]}
      current={{
        label: query ? `Search: ${query}` : "Search",
        icon: <SearchIcon />,
      }}
    />
  );
}
