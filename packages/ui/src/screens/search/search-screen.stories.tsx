import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  authorOptions,
  channelResultRows,
  personResultRows,
  projectResultRows,
  scopeOptions,
  threadResultRows,
} from "@work-system/ui/patterns/search/search.fixtures";
import {
  type SearchDate,
  SearchFilters,
  type SearchSort,
  type SearchThreadType,
} from "@work-system/ui/patterns/search/search-filters";
import { dashboardOriginal } from "@work-system/ui/patterns/thread/share.fixtures";
import {
  anna,
  DashboardBody,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { ComposerStandIn } from "@work-system/ui/screens/thread/reference-window.fixtures";
import { ThreadDetailFrame } from "@work-system/ui/screens/thread/thread-detail-frame.fixtures";
import { AppShell } from "@work-system/ui/shell/app-shell";
import { HomeMenu } from "@work-system/ui/shell/home-menu";
import { Sidebar } from "@work-system/ui/shell/sidebar";
import {
  account,
  channelTab,
  exampleFloatingTabs,
  homeMenu,
  myIssuesTab,
  pinnedApps,
  StoryWindow,
  threadTab,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import { TabFrame } from "@work-system/ui/shell/tab-frame";
import type { TabHeaderLayout } from "@work-system/ui/shell/tab-header";
import { SearchIcon } from "lucide-react";
import type * as React from "react";
import { useState } from "react";
import {
  expect,
  fireEvent,
  fn,
  userEvent,
  waitFor,
  within,
} from "storybook/test";

import {
  type SearchCount,
  SearchScreen,
  type SearchScreenContent,
  SearchTabHeader,
  type SearchTarget,
} from "./search-screen";

// The search screen (05 검색 화면). There is no Figma reference screen; the
// section tabs follow My issues, thread results follow the channel feed, and
// channel results reuse the Browse channels row. The stories keep the query,
// section, and filters, so the controls work.

const meta = {
  title: "Screens/Search",
  component: SearchScreen,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof SearchScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

const noArgs = {
  query: "",
  target: "threads",
  content: { state: "loading" },
} satisfies React.ComponentProps<typeof SearchScreen>;

const counts: Record<SearchTarget, SearchCount> = {
  threads: { count: 24 },
  channels: { count: 3 },
  people: { count: 3 },
  projects: { count: 2 },
};

const noCounts: Record<SearchTarget, SearchCount> = {
  threads: { count: 0 },
  channels: { count: 0 },
  people: { count: 0 },
  projects: { count: 0 },
};

const recents = ["dashboard", "PRA-002", "payments retry", "Anna"];

function resultsFor(target: SearchTarget, size: ThreadSize) {
  switch (target) {
    case "threads":
      return threadResultRows(size);
    case "channels":
      return channelResultRows();
    case "people":
      return personResultRows();
    case "projects":
      return projectResultRows();
  }
}

type SearchStoryProps = {
  size?: ThreadSize;
  layout?: TabHeaderLayout;
  initialQuery?: string;
  initialTarget?: SearchTarget;
  /** Leave it out to show the results of the section. */
  content?: SearchScreenContent;
  initialScope?: string;
  initialType?: SearchThreadType;
  recents?: string[];
};

function StatefulSearch({
  size = "standard",
  layout = "wide",
  initialQuery = "dashboard",
  initialTarget = "threads",
  content,
  initialScope,
  initialType = "all",
  recents: initialRecents = recents,
}: SearchStoryProps) {
  const [query, setQuery] = useState(initialQuery);
  const [target, setTarget] = useState(initialTarget);
  const [scopeId, setScopeId] = useState(initialScope);
  const [authorId, setAuthorId] = useState<string>();
  const [type, setType] = useState(initialType);
  const [date, setDate] = useState<SearchDate>("any");
  const [sort, setSort] = useState<SearchSort>("relevance");
  const [recentList, setRecentList] = useState(initialRecents);
  const hasFilters =
    scopeId !== undefined ||
    authorId !== undefined ||
    type !== "all" ||
    date !== "any";

  return (
    <SearchScreen
      size={size}
      header={<SearchTabHeader layout={layout} query={initialQuery} />}
      query={query}
      onQueryChange={setQuery}
      target={target}
      onTargetChange={setTarget}
      counts={
        content?.state === "ready" && content.results.length === 0
          ? noCounts
          : counts
      }
      filters={
        <SearchFilters
          scopeOptions={scopeOptions}
          scopeId={scopeId}
          onScopeChange={setScopeId}
          authorOptions={authorOptions}
          authorId={authorId}
          onAuthorChange={setAuthorId}
          type={type}
          onTypeChange={setType}
          date={date}
          onDateChange={setDate}
          sort={sort}
          onSortChange={setSort}
        />
      }
      hasFilters={hasFilters}
      onClearFilters={() => {
        setScopeId(undefined);
        setAuthorId(undefined);
        setType("all");
        setDate("any");
      }}
      content={content ?? { state: "ready", results: resultsFor(target, size) }}
      recents={recentList}
      onSelectRecent={setQuery}
      onRemoveRecent={(recent) =>
        setRecentList(recentList.filter((item) => item !== recent))
      }
    />
  );
}

function SearchWindow({
  query,
  children,
  split = false,
}: {
  query: string;
  children: React.ReactNode;
  split?: boolean;
}) {
  const searchTab = {
    id: "search",
    title: query ? `Search: ${query}` : "Search",
    icon: <SearchIcon />,
    preview: true,
    split: split ? threadTab : undefined,
  };
  return (
    <StoryWindow>
      <AppShell
        sidebar={
          <Sidebar
            selectedAppId="home"
            pinnedApps={pinnedApps}
            account={account}
            workspace={workspace}
          >
            <HomeMenu {...homeMenu} />
          </Sidebar>
        }
        tabs={[searchTab, channelTab, myIssuesTab]}
        activeTabId={searchTab.id}
        floatingTabs={exampleFloatingTabs}
      >
        <TabFrame>{children}</TabFrame>
        {split && (
          <ThreadDetailFrame
            channel="논의"
            post={{
              ...dashboardOriginal,
              size: "compact",
              children: <DashboardBody />,
              sectionCounts: { replies: 1, shares: 0, issues: 0, files: 0 },
            }}
            composer={<ComposerStandIn size="compact" placeholder="Reply..." />}
          >
            <ThreadRow
              size="compact"
              author={anna}
              timestamp={dashboardOriginal.timestamp}
            >
              <p>
                Could you look at the mobile breakpoints for the dashboard
                before Friday?
              </p>
            </ThreadRow>
          </ThreadDetailFrame>
        )}
      </AppShell>
    </StoryWindow>
  );
}

function windowStory(props: SearchStoryProps, split = false): Story {
  return {
    args: noArgs,
    render: () => (
      <SearchWindow query={props.initialQuery ?? "dashboard"} split={split}>
        <StatefulSearch {...props} size={split ? "compact" : props.size} />
      </SearchWindow>
    ),
  };
}

/** Thread results with the match marked. A reply has its Replied to line; an Issue thread has its Issue. */
export const Threads = windowStory({});

const openResult = fn();

/** SR-07: both date labels use the publication time (P-116). */
export const ResultTimestamp: Story = {
  ...windowStory({
    content: {
      state: "ready",
      results: threadResultRows("standard", openResult),
    },
  }),
  play: async ({ canvas, canvasElement }) => {
    openResult.mockClear();
    const time = canvas.getByText("January 9, 2024");
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.hover(time);
    await expect(await body.findByRole("tooltip")).toHaveTextContent(
      "January 9, 2024 at 10:05 AM",
    );
    await userEvent.click(time);
    await expect(openResult).toHaveBeenCalledTimes(1);
    await userEvent.unhover(time);
    time.blur();
    canvas.getByRole("button", { name: /^Project A > # 논의$/ }).focus();
    await userEvent.tab();
    await expect(time).toHaveFocus();
    await expect(await body.findByRole("tooltip")).toHaveTextContent(
      "January 9, 2024 at 10:05 AM",
    );
  },
};

/** A filter is set: In shows the channel and an x clears it. */
export const ThreadsFiltered = windowStory({
  initialScope: "project-a-discussion",
  initialType: "issue",
});

export const Channels = windowStory({ initialTarget: "channels" });

/** The selected thread stays open on the right while switching result types. */
export const SplitResults = windowStory({ initialTarget: "channels" }, true);

export const SplitNoResults = windowStory(
  {
    initialQuery: "roadmap",
    content: { state: "ready", results: [] },
  },
  true,
);

export const People = windowStory({
  initialQuery: "an",
  initialTarget: "people",
});

export const Projects = windowStory({
  initialQuery: "project",
  initialTarget: "projects",
});

/** No query: recent searches. */
export const Recent = windowStory({ initialQuery: "" });

/** No query and no recent searches. */
export const FirstSearch = windowStory({ initialQuery: "", recents: [] });

/** Counters are off while results load. */
export const Loading = windowStory({ content: { state: "loading" } });

export const LoadingChannels = windowStory({
  initialTarget: "channels",
  content: { state: "loading" },
});

/** With a filter set, no results offers Clear filters. */
export const NoResults = windowStory({
  initialQuery: "roadmap",
  initialType: "pr",
  content: { state: "ready", results: [] },
});

export const LongQueryNoResults = windowStory(
  {
    initialQuery: `엄청긴검색어가자료를찾을때도입력란에그대로남아야합니다 ${"UnbrokenSearchTerm".repeat(8)}`,
    initialType: "pr",
    content: { state: "ready", results: [] },
  },
  true,
);

export const LoadError = windowStory({ content: { state: "error" } });

export const LoadingMore: Story = {
  args: noArgs,
  render: () => (
    <SearchWindow query="dashboard">
      <StatefulSearch
        content={{
          state: "ready",
          results: threadResultRows("standard"),
          hasMore: true,
          loadingMore: true,
        }}
      />
    </SearchWindow>
  ),
};

/** The right-click menu of a thread result. */
export const ThreadContextMenu: Story = {
  ...windowStory({}),
  play: async ({ canvasElement }) => {
    const result = await within(canvasElement).findByText(
      /Could you look at the mobile breakpoints/,
    );
    fireEvent.contextMenu(result, { clientX: 900, clientY: 640 });
  },
};

/** 논의 is Project A's default channel. Members cannot leave it, so Leave channel is disabled. */
export const DefaultChannelContextMenu: Story = {
  ...windowStory({ initialTarget: "channels" }),
  play: async ({ canvasElement }) => {
    const result = await within(canvasElement).findByText(
      /Client dashboard redesign and weekly planning/,
    );
    fireEvent.contextMenu(result, { clientX: 900, clientY: 260 });
  },
};

/** After Join, Leave channel is enabled on 디자인. Choosing it turns the row back to Join. */
export const LeaveChannelContextMenu: Story = {
  ...windowStory({ initialTarget: "channels" }),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    fireEvent.click(await canvas.findByRole("button", { name: "Join" }));
    await waitFor(() => expect(canvas.getAllByText("Joined")).toHaveLength(2));
    fireEvent.contextMenu(canvas.getByText(/Specs for the dashboard/), {
      clientX: 900,
      clientY: 310,
    });
  },
};

/** The In filter's picker. */
export const InFilterOpen: Story = {
  ...windowStory({}),
  play: async ({ canvasElement }) => {
    const button = await within(canvasElement).findByRole("button", {
      name: "In",
    });
    fireEvent.click(button);
  },
};

const widths: {
  size: ThreadSize;
  layout: TabHeaderLayout;
  className: string;
}[] = [
  { size: "standard", layout: "wide", className: "w-356" },
  // token-check-ignore-next-line: tab frame widths 710 and 480 from the shell layout.
  { size: "compact", layout: "wide", className: "w-[710px]" },
  { size: "floating", layout: "narrow", className: "w-120" },
];

/** Thread results in a main tab (1424), a split tab (710), and a floating tab width (480). */
export const Widths: Story = {
  args: noArgs,
  render: () => (
    <div className="flex items-start gap-4 bg-sidebar p-4">
      {widths.map(({ size, layout, className }) => (
        // token-check-ignore-next-line: tab frame height 1002 from the shell layout.
        <div key={size} className={`flex h-[1002px] shrink-0 ${className}`}>
          <TabFrame>
            <StatefulSearch size={size} layout={layout} />
          </TabFrame>
        </div>
      ))}
    </div>
  ),
};

/** Channels, recent searches, and no results at the floating tab width (480). */
export const NarrowStates: Story = {
  args: noArgs,
  render: () => (
    <div className="flex items-start gap-4 bg-sidebar p-4">
      <div className="flex h-180 w-120 shrink-0">
        <TabFrame>
          <StatefulSearch
            size="floating"
            layout="narrow"
            initialTarget="channels"
          />
        </TabFrame>
      </div>
      <div className="flex h-180 w-120 shrink-0">
        <TabFrame>
          <StatefulSearch size="floating" layout="narrow" initialQuery="" />
        </TabFrame>
      </div>
      <div className="flex h-180 w-120 shrink-0">
        <TabFrame>
          <StatefulSearch
            size="floating"
            layout="narrow"
            initialQuery="roadmap"
            content={{ state: "ready", results: [] }}
          />
        </TabFrame>
      </div>
    </div>
  ),
};
