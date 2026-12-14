import type { Meta, StoryObj } from "@storybook/react-vite";
import { LaterCompletionButton } from "@work-system/ui/patterns/feed/later-completion";
import { IssueItem } from "@work-system/ui/patterns/issue/issue-item";
import { DateDivider } from "./date-divider";
import {
  agent,
  anna,
  DashboardBody,
  DocumentBlocksBody,
  issuePra001,
  james,
  jinsu,
} from "./thread.fixtures";
import { ThreadActions } from "./thread-actions";
import { ThreadList } from "./thread-list";
import type { ThreadPerson, ThreadSize } from "./thread-parts";
import { ThreadRow } from "./thread-row";

const meta = {
  title: "Patterns/Thread/Thread Row",
  component: ThreadRow,
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div className="w-356 bg-background">
        <Story />
      </div>
    ),
  ],
  args: {
    author: jinsu,
    timestamp: "January 9, 2024",
    children: <DashboardBody />,
    actions: <ThreadActions context="channel" shares={3} />,
  },
} satisfies Meta<typeof ThreadRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Figma: 기본 행 (178:2694). */
export const Default: Story = {};

/** An Issue item attached to the post. Figma: Issue가 붙은 행 (178:2646). */
export const WithIssue: Story = {
  args: { attachments: <IssueItem issue={issuePra001} /> },
};

/** Reactions, replies, and linked pull requests. Figma: 반응과 답글이 쌓인 행 (178:2675). */
export const Stacked: Story = {
  args: {
    actions: (
      <ThreadActions
        context="channel"
        reactions={{ count: 6, people: [anna, james] }}
        replies={{ count: 10, people: [anna, james, jinsu] }}
        shares={6}
        links={{
          issues: 1,
          draftPullRequests: 1,
          openPullRequests: 2,
          mergedPullRequests: 0,
        }}
      />
    ),
  },
};

/**
 * Saved for later, with unread replies below (05 HV-07, UR-05). The bookmark
 * follows the time and the dot sits on the replier avatars.
 */
export const SavedWithUnreadReplies: Story = {
  args: {
    saved: true,
    actions: (
      <ThreadActions
        context="channel"
        reactions={{ count: 6, people: [anna, james] }}
        replies={{ count: 10, people: [anna, james, jinsu] }}
        unreadReplies
        shares={6}
      />
    ),
  },
};

/** A button at the right end of the header line, such as Mark as completed on a Later row (05). */
export const HeaderAction: Story = {
  args: {
    saved: true,
    headerAction: <LaterCompletionButton completed={false} />,
  },
};

/**
 * A private review row in a Drawer (480) with a long timestamp (03 RV, 08 DR).
 * The action moves under the header, so the name and the Private Badge stay readable.
 */
export const HeaderActionNarrow: Story = {
  decorators: [
    (Story) => (
      <div className="w-120 border-e bg-background">
        <Story />
      </div>
    ),
  ],
  args: {
    size: "compact",
    timestamp: "December 7, 2026 (edited)",
    status: "private",
    children: <p>Both rows checked.</p>,
    actions: undefined,
    headerAction: (
      <span className="text-sm text-muted-foreground">
        Approve · Data version 2
      </span>
    ),
  },
};

/** A reply with every document block, in the indented body of a row. */
export const DocumentBlocks: Story = {
  args: { children: <DocumentBlocksBody /> },
};

/** A private thread written with the local Agent. Figma: 319:26013. */
export const PrivateWithAgent: Story = {
  args: {
    withAgent: "Codex",
    timestamp: "1 day ago",
    status: "private",
    children: <p>Private AI Chat example 🧵</p>,
    actions: (
      <ThreadActions
        context="channel"
        replies={{ count: 10, people: [jinsu, agent] }}
      />
    ),
  },
};

/** The thread is open in the other tab of a split. Figma: 319:26013. */
export const Selected: Story = {
  args: { ...PrivateWithAgent.args, selected: true },
};

/** Review results and other status badges after the time. */
export const StatusBadges: Story = {
  render: (args) => (
    <>
      <ThreadRow
        {...args}
        author={anna}
        timestamp="1 day ago"
        status="changes-requested"
        actions={<ThreadActions context="review" />}
      >
        <p>Few comments that need to be fixed.</p>
      </ThreadRow>
      <ThreadRow
        {...args}
        author={anna}
        timestamp="1 day ago"
        status="approved"
        actions={<ThreadActions context="review" />}
      >
        <p>LGTM 😄</p>
      </ThreadRow>
      <ThreadRow
        {...args}
        author={anna}
        timestamp="1 day ago"
        status="outdated"
        actions={<ThreadActions context="review" />}
      >
        <p>Fix this please</p>
      </ThreadRow>
    </>
  ),
};

/** Long names and words wrap or truncate inside the content column. */
export const LongContent: Story = {
  args: {
    author: {
      ...james,
      name: "James Alexander Montgomery-Whitfield the Third",
    },
    children: (
      <p>
        Investigate why CSV export times out on workspaces with more than 50,000
        rows and document the fix for the support team so they can answer
        related tickets without escalating:
        https://example.com/workspaces/project-a/exports/csv/very/long/path/that/does/not/break/naturally
      </p>
    ),
  },
};

/** 01 T-09: a body taller than 20 lines folds behind Show more in feeds and reply lists. */
export const FoldedLongBody: Story = {
  args: {
    collapseLongBody: true,
    children: (
      <>
        {Array.from({ length: 30 }, (_, index) => (
          <p key={index}>Release checklist step {index + 1}.</p>
        ))}
      </>
    ),
  },
};

/** Rows in a list with a date divider. Figma: Thread List (178:2645). */
export const InList: Story = {
  render: (args) => (
    <ThreadList>
      <ThreadRow {...args} key="a" />
      <DateDivider key="date" label="Tuesday, November 10th" />
      <ThreadRow {...args} key="b" />
      <ThreadRow {...args} key="c" />
    </ThreadList>
  ),
};

/** Split tab (710) and floating tab (480) sizes. */
export const Narrow: Story = {
  decorators: [
    (Story) => (
      <div className="flex items-start gap-4 bg-sidebar p-4">
        <Story />
      </div>
    ),
  ],
  render: (args) => (
    <>
      {/* token-check-ignore-next-line: split tab width 710. */}
      <div className="w-[710px] bg-background">
        <ThreadRow
          {...args}
          size="compact"
          attachments={<IssueItem issue={issuePra001} />}
        />
      </div>
      <div className="w-120 bg-background">
        <ThreadRow
          {...args}
          size="floating"
          attachments={<IssueItem issue={issuePra001} />}
        />
      </div>
    </>
  ),
};

const dot: ThreadPerson = {
  name: "Dot",
  cloudAgent: { service: "ChatGPT Dot", connectedBy: "Jinsu Choi" },
};

const longAliasDot: ThreadPerson = {
  name: "Customer feedback summarizer for PRA",
  cloudAgent: {
    service: "ChatGPT Dot",
    connectedBy: "Anna",
    disconnected: true,
  },
};

function CloudAgentConversation({ size }: { size: ThreadSize }) {
  return (
    <ThreadList>
      <ThreadRow
        author={jinsu}
        size={size}
        timestamp="10:02 AM"
        actions={<ThreadActions context="channel" />}
      >
        <p>@Dot Can you summarize the feedback on the mobile dashboard?</p>
      </ThreadRow>
      <ThreadRow
        author={dot}
        size={size}
        timestamp="10:04 AM"
        actions={<ThreadActions context="channel" />}
      >
        <p>
          Most feedback asks for a denser chart view and a faster filter. I
          listed the threads below.
        </p>
      </ThreadRow>
      <ThreadRow
        author={longAliasDot}
        size={size}
        timestamp="Yesterday"
        actions={<ThreadActions context="channel" />}
      >
        <p>Weekly summary for Project A is ready.</p>
      </ThreadRow>
    </ThreadList>
  );
}

/**
 * Posts of cloud agents (P-249): the alias, the `Agent` Badge with the service and
 * who connected it in its Tooltip, and the cloud avatar. A disconnected agent's post stays.
 */
export const CloudAgentAuthor: Story = {
  decorators: [
    (Story) => (
      <div className="flex items-start gap-4 bg-sidebar p-4">
        <Story />
      </div>
    ),
  ],
  render: () => (
    <>
      <div className="w-356 shrink-0 bg-background">
        <CloudAgentConversation size="standard" />
      </div>
      {/* token-check-ignore-next-line: split tab width 710. */}
      <div className="w-[710px] shrink-0 bg-background">
        <CloudAgentConversation size="compact" />
      </div>
      <div className="w-120 shrink-0 bg-background">
        <CloudAgentConversation size="floating" />
      </div>
    </>
  ),
};
