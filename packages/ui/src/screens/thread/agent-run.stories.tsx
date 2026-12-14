import type { Meta, StoryObj } from "@storybook/react-vite";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import {
  ApprovalCard,
  type ApprovalDecision,
} from "@work-system/ui/patterns/agent/approval-card";
import {
  type AgentQuestionAnswers,
  QuestionRequestCard,
} from "@work-system/ui/patterns/agent/request-input";
import type { WorkLogItem } from "@work-system/ui/patterns/agent/work-log";
import { Composer } from "@work-system/ui/patterns/composer/composer";
import {
  AgentReply,
  type AgentRunStatus,
} from "@work-system/ui/patterns/thread/agent-reply";
import {
  AgentRunBadge,
  type PendingRequestCounts,
} from "@work-system/ui/patterns/thread/agent-run-badge";
import { jinsu } from "@work-system/ui/patterns/thread/thread.fixtures";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { TabFrame } from "@work-system/ui/shell/tab-frame";
import { type ReactNode, useState } from "react";
import { expect, userEvent, within } from "storybook/test";
import { threadContextBar } from "./reference-window.fixtures";
import { ThreadDetailFrame } from "./thread-detail-frame.fixtures";

const meta = {
  title: "Screens/Thread/Agent run",
  parameters: { layout: "fullscreen" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const prompt = "Check the remote branch and update the installation guide.";
const question = [
  {
    id: "format",
    header: "Installation guide",
    question: "Which package manager should the guide use?",
    options: [
      { label: "pnpm", description: "Match the workspace lockfile." },
      { label: "npm", description: "Use the default Node.js installer." },
    ],
    isOther: true,
  },
];
const permissionOptions = [
  { id: "accept", intent: "allow", label: "Allow" },
  { id: "decline", intent: "deny", label: "Deny" },
] as const;

function RunThread({ size = "standard" }: { size?: ThreadSize }) {
  const [decision, setDecision] = useState<ApprovalDecision>();
  const [answers, setAnswers] = useState<AgentQuestionAnswers>();
  const [stopped, setStopped] = useState(false);
  const status: AgentRunStatus = stopped
    ? "interrupted"
    : !decision
      ? "waiting_approval"
      : !answers
        ? "waiting_input"
        : "completed";
  const pending = {
    approvals: !stopped && !decision ? 1 : 0,
    questions: !stopped && !answers ? 1 : 0,
  };
  const approvalStatus = decision
    ? "answered"
    : stopped
      ? "expired"
      : "pending";
  const questionStatus = answers ? "answered" : stopped ? "expired" : "pending";
  const items: WorkLogItem[] = [
    {
      id: "read-config",
      type: "command",
      command: "pnpm --version",
      cwd: "/Projects/project-a",
      output: "9.15.0",
      exitCode: 0,
      duration: "1s",
    },
    {
      id: "network",
      type: "request",
      status: approvalStatus,
      card: (
        <ApprovalCard
          id="network"
          source="Codex"
          status={approvalStatus}
          request={{
            type: "permissions",
            reason: "Check the remote branch with git ls-remote.",
            permissions: [{ id: "network", kind: "network" }],
            offerStrictAutoReview: true,
          }}
          choices={permissionOptions}
          onDecide={setDecision}
          record={
            decision && {
              ...decision,
              label: decision.choiceId === "accept" ? "Allow" : "Deny",
            }
          }
          resolution={decision?.choiceId === "accept" ? "Allowed" : "Denied"}
          respondedAt={decision && "4:27 AM"}
        />
      ),
    },
    {
      id: "package-manager",
      type: "request",
      status: questionStatus,
      card: (
        <QuestionRequestCard
          id="package-manager"
          status={questionStatus}
          questions={question}
          answers={answers}
          onSubmit={(_response, journal) => setAnswers(journal)}
        />
      ),
    },
  ];
  return (
    <RunScreen status={status} pending={pending} size={size} text={prompt}>
      <AgentReply
        runId="install-guide"
        size={size}
        status={status}
        duration={status === "completed" ? "1m 44s" : "18s"}
        items={items}
        onStop={
          stopped || status === "completed" ? undefined : () => setStopped(true)
        }
      >
        {status === "completed" && (
          <p>The guide now uses {answers?.format?.answers.join(", ")}.</p>
        )}
      </AgentReply>
    </RunScreen>
  );
}

function RunScreen({
  size,
  status,
  pending,
  origin = "side-chat",
  text,
  children,
}: {
  size: ThreadSize;
  status: AgentRunStatus;
  pending?: PendingRequestCounts;
  origin?: "channel" | "side-chat";
  text: string;
  children: ReactNode;
}) {
  const inDrawer = size === "floating";
  const detail = (
    <ThreadDetailFrame
      frame={inDrawer ? "drawer" : "main"}
      channel="general"
      badges={<AgentRunBadge status={status} pending={pending} />}
      parentIsPrivate={origin === "side-chat"}
      post={{
        size,
        author: jinsu,
        timestamp: "4:26 AM",
        withAgent: true,
        status: "private",
        sectionCounts: {
          replies: origin === "channel" ? 2 : 1,
          shares: 0,
          issues: 0,
          files: 0,
        },
        body: origin === "channel" ? "" : text,
        children:
          origin === "channel" ? (
            <div
              role="status"
              aria-label="Preparing thread body"
              className="flex max-w-2xl flex-col gap-2"
            >
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-4 w-1/2" />
            </div>
          ) : undefined,
      }}
      composer={
        <Composer
          size={size}
          placeholder="Reply..."
          contextBar={threadContextBar}
          isPrivate
          privateDisabled
        />
      }
    >
      {origin === "channel" && (
        <ThreadRow size={size} author={jinsu} timestamp="4:26 AM">
          <p>{text}</p>
        </ThreadRow>
      )}
      {children}
    </ThreadDetailFrame>
  );
  return (
    <div className="h-dvh bg-background">
      {inDrawer ? <TabFrame>{detail}</TabFrame> : detail}
    </div>
  );
}

export const MainTab: Story = {
  render: () => <RunThread />,
  globals: { viewport: { value: "wide" } },
};
export const SplitTab: Story = {
  render: () => <RunThread size="compact" />,
  globals: { viewport: { value: "medium" } },
};
export const Drawer: Story = {
  render: () => <RunThread size="floating" />,
  globals: { viewport: { value: "narrow" } },
};
export const ChannelRow: Story = {
  render: () => (
    <ThreadRow
      author={jinsu}
      withAgent
      timestamp="4:26 AM"
      status="private"
      runStatus="waiting_approval"
      pendingRequests={{ approvals: 1, questions: 1 }}
    >
      <p>{prompt}</p>
    </ThreadRow>
  ),
};

export const CompleteRun: Story = {
  ...SplitTab,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Allow" }));
    await expect(canvas.getByText("Waiting for your answer")).toBeVisible();
    await userEvent.click(canvas.getByRole("radio", { name: "pnpm" }));
    await userEvent.click(
      canvas.getByRole("button", { name: "Submit answers" }),
    );
    const trace = canvas.getByRole("button", { name: "Worked for 1m 44s" });
    await expect(trace).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(trace);
    await expect(canvas.getByText("The guide now uses pnpm.")).toBeVisible();
  },
};

const researchItems: readonly WorkLogItem[] = [
  {
    id: "layout",
    type: "subagent",
    name: "Layout reviewer",
    status: "Completed",
    result: "The navigation fits when the columns stack.",
    defaultOpen: true,
    items: [
      {
        id: "reflow",
        type: "web-search",
        query: "mobile dashboard reflow",
        defaultOpen: true,
        openedPages: [
          {
            title: "Understanding Reflow",
            url: "https://www.w3.org/WAI/WCAG22/Understanding/reflow.html",
          },
        ],
        sources: [
          {
            title: "CSS Grid Layout",
            url: "https://www.w3.org/TR/css-grid-2/",
          },
        ],
      },
    ],
  },
  {
    id: "work",
    type: "reasoning",
    title: "Updating the dashboard layout",
    summary: "Stack the dashboard columns on narrow screens.",
    streaming: true,
  },
];

function WorkingWithTasks({ size }: { size: ThreadSize }) {
  return (
    <RunScreen
      size={size}
      status="running"
      origin="channel"
      text="Redesign the client dashboard for mobile."
    >
      <AgentReply
        size={size}
        status="running"
        duration="32s"
        items={researchItems}
        tasks={[
          { step: "Inspect the dashboard", status: "completed" },
          { step: "Update the narrow layout", status: "in-progress" },
          { step: "Verify navigation", status: "pending" },
        ]}
      />
    </RunScreen>
  );
}

export const WorkInMainTab: Story = {
  render: () => <WorkingWithTasks size="standard" />,
  globals: { viewport: { value: "wide" } },
};
export const WorkInSplitTab: Story = {
  render: () => <WorkingWithTasks size="compact" />,
  globals: { viewport: { value: "medium" } },
};
export const WorkInDrawer: Story = {
  render: () => <WorkingWithTasks size="floating" />,
  globals: { viewport: { value: "narrow" } },
};

/** 04 §2-5, §2-9. A channel run begins with an empty root, a human prompt, and a separate Agent reply. */
export const ChannelStartedRun: Story = {
  ...WorkInSplitTab,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const root = canvas.getByRole("status", { name: "Preparing thread body" });
    await expect(root.querySelectorAll("[data-slot=skeleton]")).toHaveLength(2);
    const rows = canvasElement.querySelectorAll(
      "[data-slot=reply-list] article",
    );
    await expect(rows).toHaveLength(2);
    await expect(rows[0]).toHaveAttribute("data-slot", "thread-row");
    await expect(rows[0]?.querySelector("[data-slot=avatar-badge]")).toBeNull();
    await expect(rows[1]).toHaveAttribute("data-slot", "agent-reply");
  },
};
