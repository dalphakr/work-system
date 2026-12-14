import type { Meta, StoryObj } from "@storybook/react-vite";
import { IssueItem } from "@work-system/ui/patterns/issue/issue-item";
import { expect, userEvent, within } from "storybook/test";
import { ParentThread } from "./parent-thread";
import { RootPost } from "./root-post";
import {
  DashboardBody,
  DocumentBlocksBody,
  issuePra001,
  jinsu,
} from "./thread.fixtures";

const meta = {
  title: "Patterns/Thread/Root Post",
  component: RootPost,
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
    reactions: [
      { emoji: "👍", count: 3 },
      { emoji: "✅", count: 3 },
    ],
    sectionCounts: { replies: 1, shares: 1, issues: 1, files: 0 },
  },
} satisfies Meta<typeof RootPost>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Figma: 스레드 상세의 원글 (180:6344). */
export const Default: Story = {};

/** Saved on this device and waiting to reach the server: cloud-off after the time (04 13-4). */
export const NotSynced: Story = {
  args: { notSynced: true },
  play: async ({ canvasElement }) => {
    within(canvasElement).getByRole("img", { name: "Not synced" }).focus();
    await expect(
      await within(canvasElement.ownerDocument.body).findByRole("tooltip"),
    ).toHaveTextContent("Not synced yet");
  },
};

/**
 * 01 T-31 and T-32. The viewer's reactions are pressed, and hovering a reaction names the
 * people who left it: three names, then the rest as a count.
 */
export const ReactionsMine: Story = {
  args: {
    reactions: [
      {
        emoji: "👍",
        count: 5,
        mine: true,
        names: ["Anna", "You", "Dot", "Ben", "Chris"],
      },
      { emoji: "✅", count: 2, names: ["Ben", "Chris"] },
      { emoji: "🎉", count: 1, mine: true, names: ["You"] },
    ],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const thumbsUp = canvas.getByRole("button", { name: "👍 5" });
    await expect(thumbsUp).toHaveAttribute("aria-pressed", "true");
    await expect(
      canvas.getByRole("button", { name: "✅ 2" }),
    ).not.toHaveAttribute("aria-pressed");
    await userEvent.hover(thumbsUp);
    await expect(
      await within(document.body).findByRole("tooltip"),
    ).toHaveTextContent("Anna, You, Dot and 2 others");
  },
};

/** A private thread with the local Agent and no reactions. Figma: 319:26039. */
export const PrivateWithAgent: Story = {
  args: {
    withAgent: "Codex",
    timestamp: "1 day ago",
    status: "private",
    reactions: [],
    sectionCounts: { replies: 10, shares: 0, issues: 0, files: 0 },
    children: <p>Private AI Chat example 🧵</p>,
  },
};

/** An Issue thread keeps its Issue item under the body. */
export const WithIssue: Story = {
  args: { attachments: <IssueItem issue={issuePra001} /> },
};

/** The Files section is selected (P-043). */
export const WithFilesTab: Story = {
  args: {
    section: "files",
    sectionCounts: { replies: 1, shares: 1, issues: 1, files: 5 },
  },
};

/** Under a collapsed parent. Figma: 374:18987. */
export const AfterParentThread: Story = {
  args: { afterParentThread: true },
  render: (args) => (
    <>
      <ParentThread author={jinsu} timestamp="January 9, 2024">
        <DashboardBody />
      </ParentThread>
      <RootPost {...args} />
    </>
  ),
};

/** Floating tab (480). Figma: 180:3332. */
export const Floating: Story = {
  args: { size: "floating" },
  decorators: [
    (Story) => (
      <div className="w-120 bg-background">
        <Story />
      </div>
    ),
  ],
};

/**
 * A post written with the same block editor as documents: every block of
 * 11 마크다운 문법 (P-061 confirmation).
 */
export const DocumentBlocks: Story = {
  args: { children: <DocumentBlocksBody /> },
};

export const OutsideProject: Story = {
  args: { showIssues: false },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("tab", { name: /Issues/ })).toBeNull();
    await expect(canvas.getAllByRole("tab")).toHaveLength(3);
  },
};
