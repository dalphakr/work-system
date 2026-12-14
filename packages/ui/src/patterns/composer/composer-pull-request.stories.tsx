import type { Meta, StoryObj } from "@storybook/react-vite";
import { IssueItem } from "@work-system/ui/patterns/issue/issue-item";
import type { IssueSummary } from "@work-system/ui/patterns/issue/issue-types";
import { ParentThread } from "@work-system/ui/patterns/thread/parent-thread";
import { RootPost } from "@work-system/ui/patterns/thread/root-post";
import {
  DashboardBody,
  jinsu,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import { channelThreads } from "@work-system/ui/screens/channel/channel.fixtures";
import { ChannelScreen } from "@work-system/ui/screens/channel/channel-screen";
import {
  issueThreadTab,
  issueThreadTabs,
} from "@work-system/ui/screens/issue/issue-thread.fixtures";
import {
  channelContextBar,
  FloatingTab,
  ReferenceWindow,
  referenceTabs,
  TabFrame,
  TabHeaderStandIn,
  threadFloatingTabs,
} from "@work-system/ui/screens/thread/reference-window.fixtures";
import { ThreadScreen } from "@work-system/ui/screens/thread/thread-screen";
import * as React from "react";
import {
  Composer,
  type ComposerProps,
  type ComposerPullRequest,
  type ComposerPullRequestStep,
  type ComposerSendKey,
  type ComposerSize,
} from "./composer";
import type { ComposerPRStatusValue } from "./composer-context";
import {
  analyticsChanges,
  analyticsDescription,
  dashboardChanges,
  manyAnalyticsChanges,
  replyPlaceholder,
} from "./story-data";

// Keeps the selection, the list's open state, and the other controls in React state
// so the stories behave as they will in the app.
function PullRequestComposer({
  pullRequest,
  contextBar,
  ...props
}: ComposerProps) {
  const [selectedPaths, setSelectedPaths] = React.useState(
    pullRequest?.selectedPaths ?? [],
  );
  const [open, setOpen] = React.useState(pullRequest?.open ?? true);
  const [prStatus, setPRStatus] = React.useState<ComposerPRStatusValue>(
    contextBar.prStatus?.value ?? "draft",
  );
  const [isPrivate, setIsPrivate] = React.useState(props.isPrivate ?? false);
  const [sendToChannel, setSendToChannel] = React.useState(false);
  const [sendKey, setSendKey] = React.useState<ComposerSendKey>("enter");

  return (
    <Composer
      {...props}
      isPrivate={isPrivate}
      onPrivateChange={setIsPrivate}
      sendToChannel={sendToChannel}
      onSendToChannelChange={setSendToChannel}
      sendKey={sendKey}
      onSendKeyChange={setSendKey}
      contextBar={{
        ...contextBar,
        prStatus: { value: prStatus, onValueChange: setPRStatus },
      }}
      pullRequest={
        pullRequest && {
          ...pullRequest,
          selectedPaths,
          onSelectedPathsChange: setSelectedPaths,
          open,
          onOpenChange: setOpen,
        }
      }
    />
  );
}

// The composer widths inside a main tab, a split tab, and a floating tab.
const widths: ReadonlyArray<{ size: ComposerSize; width: number }> = [
  { size: "standard", width: 1422 },
  { size: "compact", width: 708 },
  { size: "floating", width: 480 },
];

function AtThreeWidths(props: ComposerProps) {
  return (
    <div className="flex flex-col items-start gap-10 bg-sidebar p-4">
      {widths.map(({ size, width }) => (
        <div key={size} className="bg-background" style={{ width }}>
          <PullRequestComposer {...props} size={size} />
        </div>
      ))}
    </div>
  );
}

/** PRA-004 has no pull request yet and is the current issue of this device. */
const createContextBar: ComposerProps["contextBar"] = {
  context: "issue",
  compose: "pr",
  prStatus: { value: "draft" },
  currentIssue: { id: "PRA-004" },
};

const createPullRequest: ComposerPullRequest = {
  changes: analyticsChanges,
  selectedPaths: analyticsChanges.map((change) => change.path),
  onOpenFile: () => {},
  onRegenerateDescription: () => {},
};

const meta = {
  title: "Patterns/Composer/Composer Pull Request",
  component: Composer,
  parameters: { layout: "fullscreen" },
  args: {
    state: "focus",
    placeholder: replyPlaceholder,
    inputText: analyticsDescription,
    contextBar: createContextBar,
    pullRequest: createPullRequest,
  },
  render: (args) => <AtThreeWidths {...args} />,
} satisfies Meta<typeof Composer>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every local change starts selected, and the shared model drafted the description (PR-03, PR-05). */
export const Default: Story = {};

export const PartlySelected: Story = {
  args: {
    pullRequest: {
      ...createPullRequest,
      selectedPaths: analyticsChanges.slice(0, 3).map((change) => change.path),
    },
  },
};

/** More than five rows scroll inside the list. */
export const ManyChanges: Story = {
  args: {
    pullRequest: {
      ...createPullRequest,
      changes: manyAnalyticsChanges,
      selectedPaths: manyAnalyticsChanges.map((change) => change.path),
    },
  },
};

export const Collapsed: Story = {
  args: { pullRequest: { ...createPullRequest, open: false } },
};

/** The Issue branch has commits that aren't pushed yet (PR-03). */
export const UnpushedCommits: Story = {
  args: { pullRequest: { ...createPullRequest, unpushedCommits: 2 } },
};

/** PRA-001 has an open draft pull request, so the PR type adds commits to it (PR-11). */
export const UpdateOpenPullRequest: Story = {
  args: {
    placeholder: "Commit message",
    inputText: "Fix the summary card spacing on small screens",
    privateDisabled: true,
    showSendToChannel: false,
    contextBar: {
      ...createContextBar,
      currentIssue: { id: "PRA-001", prStage: "draft" },
    },
    pullRequest: {
      mode: "update",
      changes: dashboardChanges,
      selectedPaths: dashboardChanges.map((change) => change.path),
      onOpenFile: () => {},
    },
  },
};

/** The changes are on another issue's branch (PR-02). The button switches the current issue. */
export const NotCurrentIssue: Story = {
  args: {
    inputText: "",
    contextBar: {
      ...createContextBar,
      currentIssue: { id: "PRA-001", prStage: "draft" },
    },
    pullRequest: {
      ...createPullRequest,
      blocked: {
        message:
          "Your changes are on pra-001-redesign-the-client-dashboard-for-mobile. Set PRA-004 as current issue to include them",
        action: { label: "Set as current issue", onClick: () => {} },
      },
    },
  },
};

const blockedReasons: ReadonlyArray<ComposerPullRequest["blocked"]> = [
  { message: "Restart Work System and try again." },
  {
    message: "Connect GitHub to open a pull request",
    action: { label: "Connect GitHub", onClick: () => {} },
  },
  {
    message: "Link a local folder to open a pull request",
    action: { label: "Link folder", onClick: () => {} },
  },
  {
    message:
      "Your changes are on main. Set PRA-004 as current issue to include them",
    action: { label: "Set as current issue", onClick: () => {} },
  },
  { message: "Resolve merge conflicts in your editor first" },
  { message: "No changes to include" },
];

/** Every condition of PR-02 that turns off sending, in the floating width. */
export const BlockedReasons: Story = {
  args: { inputText: "" },
  render: (args) => (
    <div className="flex flex-col items-start gap-6 bg-sidebar py-4 sm:px-4">
      {blockedReasons.map((blocked) => (
        <div
          key={blocked?.message}
          className="bg-background"
          style={{ width: 480 }}
        >
          <Composer
            {...args}
            size="floating"
            pullRequest={{ ...createPullRequest, blocked }}
          />
        </div>
      ))}
    </div>
  ),
};

/** The shared model writes the description. Typing stops it (PR-05). */
export const GeneratingDescription: Story = {
  args: {
    inputText: "",
    pullRequest: {
      ...createPullRequest,
      generatingDescription: true,
      onStopGenerating: () => {},
    },
  },
};

const sendingSteps: ReadonlyArray<ComposerPullRequestStep> = [
  "committing",
  "pushing",
  "opening-pull-request",
];

/**
 * A main tab about 410px wide, as in a 710 window with the sidebar open. The PR status tabs turn
 * icon-only beside the current Issue and name themselves in a Tooltip.
 */
export const NarrowMainTab: Story = {
  render: (args) => (
    <div className="flex flex-col items-start gap-10 bg-sidebar p-4">
      {(["draft", "ready-for-review"] as const).map((value) => (
        <div key={value} className="bg-background" style={{ width: 410 }}>
          <PullRequestComposer
            {...args}
            size="standard"
            contextBar={{
              ...createContextBar,
              currentIssue: { id: "FLOW-001" },
              prStatus: { value },
            }}
          />
        </div>
      ))}
    </div>
  ),
};

/** The composer is locked, and the step replaces the send button (PR-06). One step per width. */
export const Sending: Story = {
  render: (args) => (
    <div className="flex flex-col items-start gap-10 bg-sidebar p-4">
      {widths.map(({ size, width }, index) => (
        <div key={size} className="bg-background" style={{ width }}>
          <Composer
            {...args}
            size={size}
            pullRequest={{
              ...createPullRequest,
              sendingStep: sendingSteps[index],
            }}
          />
        </div>
      ))}
    </div>
  ),
};

/** Push failed after the commit. Sending again starts from the push (PR-09). */
export const Failed: Story = {
  args: {
    pullRequest: {
      ...createPullRequest,
      failure: {
        step: "pushing",
        message: [
          "CONFLICT (content): Merge conflict in apps/web/src/analytics/widget-grid.tsx",
          "error: could not apply 3f2c1ab... PRA-004 Add daily and weekly metrics widgets to analytics",
        ].join("\n"),
      },
    },
  },
};

const pra004: IssueSummary = {
  id: "PRA-004",
  title: "Add daily and weekly metrics widgets to analytics",
  status: "in-progress",
  priority: "medium",
  due: { label: "Nov 18", state: "overdue" },
  assignee: { id: "member-jinsu", ...jinsu },
  isCurrent: true,
};

function Pra004RootPost({ size }: { size: "standard" | "floating" }) {
  return (
    <RootPost
      size={size}
      afterParentThread={size === "standard"}
      author={jinsu}
      timestamp="January 9, 2024"
      attachments={<IssueItem issue={pra004} />}
      sectionCounts={{ replies: 0, shares: 0, issues: 0 }}
    >
      <p>New analytics widgets for daily/weekly metrics</p>
    </RootPost>
  );
}

/** The PR type in the Issue thread of PRA-004, in the 1728×1084 window. */
export const InIssueThread: Story = {
  render: (args) => (
    <ReferenceWindow
      tabs={issueThreadTabs}
      activeTabId={issueThreadTab.id}
      floatingTabs={threadFloatingTabs}
    >
      <TabFrame>
        <ThreadScreen
          header={<TabHeaderStandIn kind="thread" />}
          parents={
            <ParentThread
              size="standard"
              author={jinsu}
              timestamp="January 9, 2024"
            >
              <DashboardBody />
            </ParentThread>
          }
          rootPost={<Pra004RootPost size="standard" />}
          composer={<PullRequestComposer {...args} size="standard" />}
        >
          {null}
        </ThreadScreen>
      </TabFrame>
    </ReferenceWindow>
  ),
};

/** The Issue thread in a floating tab over the channel. */
export const InFloatingTab: Story = {
  render: (args) => (
    <ReferenceWindow
      tabs={referenceTabs.channel}
      floatingTabs={threadFloatingTabs}
      floating={
        <FloatingTab footer={<PullRequestComposer {...args} size="floating" />}>
          <ThreadScreen rootPost={<Pra004RootPost size="floating" />}>
            {null}
          </ThreadScreen>
        </FloatingTab>
      }
    >
      <TabFrame>
        <ChannelScreen
          header={<TabHeaderStandIn kind="channel" />}
          composer={
            <Composer
              placeholder="Message Project A > # 잡담"
              contextBar={channelContextBar}
            />
          }
        >
          {channelThreads("standard")}
        </ChannelScreen>
      </TabFrame>
    </ReferenceWindow>
  ),
};
