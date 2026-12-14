import type { Meta, StoryObj } from "@storybook/react-vite";
import { Avatar, AvatarFallback } from "@work-system/ui/components/ui/avatar";
import { AppShell } from "@work-system/ui/shell/app-shell";
import { HomeMenu } from "@work-system/ui/shell/home-menu";
import {
  type NewTabItem,
  NewTabScreen,
  type NewTabScreenProps,
} from "@work-system/ui/shell/new-tab-screen";
import { type ShellAccount, Sidebar } from "@work-system/ui/shell/sidebar";
import {
  account,
  channelTab,
  exampleFloatingTabs,
  homeMenu,
  myIssuesTab,
  pinnedApps,
  StoryWindow,
  threadsMenuTab,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import { TabFrame } from "@work-system/ui/shell/tab-frame";
import {
  FileTextIcon,
  FolderClosedIcon,
  HashIcon,
  ListTodoIcon,
  MessageSquareTextIcon,
  PlusIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { expect, within } from "storybook/test";

// The new tab screen of 02 S-70. There is no Figma frame for it: the layout follows
// the proposal in 02 (a 560 wide input near the top, then Recent and Channels).

const meta = {
  title: "Shell/New Tab Screen",
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <StoryWindow>
        <Story />
      </StoryWindow>
    ),
  ],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const newTab: ShellTab = {
  id: "new-tab",
  title: "New tab",
  icon: <PlusIcon />,
};

const recent: NewTabItem[] = [
  { id: "project-a-discussion", title: "Project A | 논의", icon: <HashIcon /> },
  { id: "my-issues", title: "My issues", icon: <ListTodoIcon /> },
  {
    id: "thread-dashboard",
    title:
      "Client requested dashboard redesign with focus on mobile responsiveness.",
    icon: <PersonAvatar />,
  },
  { id: "file-docs-spec", title: "spec.md", icon: <FileTextIcon /> },
  { id: "threads", title: "Threads", icon: <MessageSquareTextIcon /> },
];

const channels: NewTabItem[] = [
  { id: "all-hands", title: "전체 공지", icon: <HashIcon /> },
  { id: "project-a-discussion", title: "Project A | 논의", icon: <HashIcon /> },
  { id: "project-a-notice", title: "Project A | 공지", icon: <HashIcon /> },
  { id: "project-a-chat", title: "Project A | 잡담", icon: <HashIcon /> },
];

function PersonAvatar() {
  return (
    <Avatar className="size-4">
      <AvatarFallback className="bg-muted-foreground" />
    </Avatar>
  );
}

/** Recent places and joined channels. The input has focus and the first row is highlighted. */
export const Default: Story = {
  render: () => (
    <NewTabShell>
      <NewTabScreen query="" recent={recent} channels={channels} />
    </NewTabShell>
  ),
};

/** First use: no Recent group yet. */
export const FirstUse: Story = {
  render: () => (
    <NewTabShell>
      <NewTabScreen query="" recent={[]} channels={channels} />
    </NewTabShell>
  ),
};

/** Typing filters both groups by title. */
export const Filtered: Story = {
  render: () => (
    <NewTabShell>
      <NewTabScreen
        query="논의"
        recent={recent.slice(0, 1)}
        channels={channels.slice(1, 2)}
      />
    </NewTabShell>
  ),
};

export const NoMatches: Story = {
  render: () => (
    <NewTabShell>
      <NewTabScreen query="roadmap" recent={[]} channels={[]} />
    </NewTabShell>
  ),
};

const anna: ShellAccount = { name: "Anna", email: "anna@example.com" };

/** An invited member without joined channels (02 A-06): Browse channels and Browse projects. */
export const NoJoinedChannels: Story = {
  render: () => (
    <NewTabShell signedIn={anna} noChannels>
      <NewTabScreen query="" recent={[]} channels={[]} noJoinedChannels />
    </NewTabShell>
  ),
};

/** Joined channels didn't load: the one-line notice takes the Channels group's place. */
export const ChannelsError: Story = {
  render: () => (
    <NewTabShell>
      <NewTabScreen query="" recent={recent} channels={[]} channelsError={{}} />
    </NewTabShell>
  ),
};

/** Opening the chosen row failed: the first sentence and the reason under the input. */
export const OpenError: Story = {
  render: () => (
    <NewTabShell>
      <NewTabScreen
        query="an"
        recent={[]}
        channels={[]}
        openError="Couldn't open this conversation. Anna is no longer in this workspace."
        search={{
          people: [
            { id: "anna", title: "Anna", icon: <PersonAvatar /> },
            { id: "ryan", title: "Ryan", icon: <PersonAvatar /> },
          ],
          projects: [],
        }}
      />
    </NewTabShell>
  ),
};

/** Flow 2: from two characters, People and Projects follow, then Search threads (05 SR-12). */
export const SearchPeople: Story = {
  render: () => (
    <NewTabShell>
      <NewTabScreen
        query="an"
        recent={[]}
        channels={[]}
        search={{
          people: [
            { id: "anna", title: "Anna", icon: <PersonAvatar /> },
            { id: "ryan", title: "Ryan", icon: <PersonAvatar /> },
          ],
          projects: [],
        }}
      />
    </NewTabShell>
  ),
};

export const PartialSearchFailure: Story = {
  render: () => (
    <NewTabShell>
      <NewTabScreen
        query="an"
        recent={[]}
        channels={[]}
        search={{
          people: [],
          peopleState: { state: "pending" },
          projects: [],
          projectsState: { state: "error", retry: () => {} },
        }}
      />
    </NewTabShell>
  ),
};

export const SearchProjects: Story = {
  render: () => (
    <NewTabShell>
      <NewTabScreen
        query="project"
        recent={recent.slice(0, 1)}
        channels={channels.slice(1)}
        search={{
          people: [],
          projects: [
            { id: "project-a", title: "Project A", icon: <FolderClosedIcon /> },
            { id: "project-b", title: "Project B", icon: <FolderClosedIcon /> },
          ],
        }}
      />
    </NewTabShell>
  ),
};

/**
 * People arrive after Search threads, as the app's debounced search does. The first row
 * becomes highlighted again, so Enter opens the person instead of the thread search.
 */
export const SearchPeopleArrivingLater: Story = {
  render: () => <LatePeopleNewTab />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const anna = await canvas.findByRole("option", { name: "Anna" });
    await expect(anna).toHaveAttribute("aria-selected", "true");
  },
};

function LatePeopleNewTab() {
  const [people, setPeople] = useState<NewTabItem[]>([]);
  useEffect(() => {
    const timer = setTimeout(
      () => setPeople([{ id: "anna", title: "Anna", icon: <PersonAvatar /> }]),
      300,
    );
    return () => clearTimeout(timer);
  }, []);
  return (
    <NewTabShell>
      <NewTabScreen
        query="an"
        recent={[]}
        channels={[]}
        search={{ people, projects: [] }}
      />
    </NewTabShell>
  );
}

/** The right frame of a split tab, 710 wide. */
export const InSplitView: Story = {
  render: () => (
    <NewTabShell split>
      <NewTabScreen
        query=""
        recent={recent}
        channels={channels}
        autoFocus={false}
      />
    </NewTabShell>
  ),
};

/** Type to filter, move with the arrow keys, and choose with Enter. */
export const Interactive: Story = {
  render: () => <InteractiveNewTab />,
};

function InteractiveNewTab() {
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string>();
  const matches = (items: NewTabItem[]) =>
    items.filter((item) =>
      item.title.toLowerCase().includes(query.toLowerCase()),
    );
  const props: NewTabScreenProps = {
    query,
    onQueryChange: setQuery,
    recent: matches(recent),
    channels: matches(channels),
    onSelectItem: (_group, item) => setChosen(item.title),
  };
  return (
    <NewTabShell>
      <NewTabScreen {...props} />
      {chosen && (
        <p className="pb-4 text-center text-sm text-muted-foreground">
          Chose {chosen}
        </p>
      )}
    </NewTabShell>
  );
}

function NewTabShell({
  children,
  split = false,
  signedIn = account,
  noChannels = false,
}: {
  children: ReactNode;
  split?: boolean;
  signedIn?: ShellAccount;
  noChannels?: boolean;
}) {
  const tabs: ShellTab[] = split
    ? [{ ...channelTab, split: newTab }, myIssuesTab]
    : [channelTab, threadsMenuTab, newTab];
  return (
    <AppShell
      sidebar={
        <Sidebar
          selectedAppId="home"
          pinnedApps={pinnedApps}
          account={signedIn}
          workspace={workspace}
        >
          <HomeMenu
            {...(noChannels
              ? { workspaceChannels: [], projects: [] }
              : homeMenu)}
          />
        </Sidebar>
      }
      tabs={noChannels ? [newTab] : tabs}
      activeTabId={split ? channelTab.id : newTab.id}
      floatingTabs={noChannels ? [] : exampleFloatingTabs}
    >
      {split && <TabFrame />}
      <TabFrame>{children}</TabFrame>
    </AppShell>
  );
}
