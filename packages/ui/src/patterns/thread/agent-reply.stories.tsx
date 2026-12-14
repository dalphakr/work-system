import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  commandRequest,
  runningItems,
  workLogItems,
} from "@work-system/ui/patterns/agent/agent.fixtures";
import { ApprovalCard } from "@work-system/ui/patterns/agent/approval-card";
import { IssueItem } from "@work-system/ui/patterns/issue/issue-item";
import { expect, userEvent, within } from "storybook/test";
import { AgentReply } from "./agent-reply";
import { AgentAnswerBody, agentSteps, issuePra006 } from "./thread.fixtures";
import { ThreadActions } from "./thread-actions";

const meta = {
  title: "Patterns/Thread/Agent Reply",
  component: AgentReply,
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      // token-check-ignore-next-line: split tab width 710.
      <div className="w-[710px] max-w-full bg-background">
        <Story />
      </div>
    ),
  ],
  args: {
    size: "compact",
    status: "completed",
    duration: "1m 44s",
    avatarTooltip: "Codex · Anna · 2:14 PM",
    steps: agentSteps,
    children: <AgentAnswerBody />,
    actions: <ThreadActions />,
  },
} satisfies Meta<typeof AgentReply>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Hovering the Agent's avatar opens the Tooltip with the Agent, the member, and the time (04 3-3). */
const avatarTooltipOpensOnHover: Story["play"] = async ({ canvasElement }) => {
  const avatar = canvasElement.querySelector<HTMLElement>(
    "[data-slot=tooltip-trigger][aria-describedby]",
  );
  await expect(avatar).not.toBeNull();
  if (!avatar) return;
  await userEvent.hover(avatar);
  await expect(
    await within(canvasElement.ownerDocument.body).findByRole("tooltip"),
  ).toHaveTextContent("Codex · Anna · 2:14 PM");
  await userEvent.unhover(avatar);
};

/** The work trace is folded into one line. Figma: 319:26070. */
export const Done: Story = { play: avatarTooltipOpensOnHover };

/** The folded trace opened. */
export const DoneExpanded: Story = { args: { defaultOpen: true } };

/** The reply is saved on this device only: cloud-off after the status line (04 13-4). */
export const NotSynced: Story = {
  args: { notSynced: true },
  play: async ({ canvasElement }) => {
    within(canvasElement).getByRole("img", { name: "Not synced" }).focus();
    await expect(
      await within(canvasElement.ownerDocument.body).findByRole("tooltip"),
    ).toHaveTextContent("Not synced yet");
  },
};

/** The Agent is still answering, with the trace opened. Figma: 319:23024. */
export const Working: Story = {
  args: {
    status: "running",
    duration: "32s",
    defaultOpen: true,
    children: undefined,
  },
  play: avatarTooltipOpensOnHover,
};

/** The Agent created an Issue. Figma: 319:26916. */
export const WithIssue: Story = {
  args: {
    duration: "24s",
    children: <p>This is issue to do later.</p>,
    attachments: <IssueItem issue={issuePra006} />,
  },
};

/** Waiting for its turn (04 rule 3-4). */
export const Queued: Story = {
  args: {
    status: "queued",
    duration: "0s",
    steps: undefined,
    onStop: () => {},
    children: undefined,
  },
  play: async ({ canvas }) => {
    await expect(
      canvas
        .getByRole("button", { name: "Remove from queue" })
        .querySelector("svg"),
    ).toBeNull();
  },
};

/** The running work log opens automatically until the member chooses a state. */
export const Running: Story = {
  args: {
    status: "running",
    duration: "12s",
    steps: undefined,
    items: runningItems,
    onStop: () => {},
    children: undefined,
  },
};

/** The legacy approval slot follows the latest work item. */
export const WaitingForApproval: Story = {
  args: {
    status: "waiting_approval",
    duration: "18s",
    steps: undefined,
    items: runningItems,
    approval: (
      <ApprovalCard
        request={commandRequest}
        onDeny={() => {}}
        onAllow={() => {}}
        onAlwaysAllow={() => {}}
      />
    ),
    onStop: () => {},
    children: undefined,
  },
};

/** The full work log of a finished run, opened (04 rule 3-6). */
export const CompletedWithWorkLog: Story = {
  args: {
    steps: undefined,
    items: workLogItems,
    defaultOpen: true,
  },
};

/** Stopped by the owner. The answer so far stays and Retry starts again (04 rule 6-1, 6-3). */
export const Interrupted: Story = {
  args: {
    status: "interrupted",
    duration: "32s",
    steps: undefined,
    items: runningItems,
    onRetry: () => {},
    children: <p>I started on the install section of the README.</p>,
  },
};

/** The error sentence follows the status line (04 rule 6-2). */
export const Failed: Story = {
  args: {
    status: "failed",
    duration: "5s",
    steps: undefined,
    items: runningItems,
    error: "Codex stopped unexpectedly.",
    onRetry: () => {},
    children: undefined,
  },
};

/**
 * On the owner's other device, or for another member after the thread is
 * public: no Stop, Retry, or approval buttons (04 rule 3-12).
 */
export const RunningOnAnotherDevice: Story = {
  args: {
    status: "running",
    duration: "12s",
    steps: undefined,
    items: runningItems,
    children: undefined,
  },
};

/** Made public without work logs: the status line can't open (04 rule 11-3). */
export const PublishedWithoutWorkLog: Story = {
  args: { steps: undefined },
};

export const CanceledBeforeStart: Story = {
  args: {
    status: "interrupted",
    canceledBeforeStart: true,
    duration: "0s",
    steps: undefined,
    children: undefined,
    actions: undefined,
    onRetry: () => {},
  },
};
