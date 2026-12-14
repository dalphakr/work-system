import type { Meta, StoryObj } from "@storybook/react-vite";
import { IssueItem } from "@work-system/ui/patterns/issue/issue-item";
import { ParentThread } from "./parent-thread";
import { DashboardBody, issuePra002, jinsu } from "./thread.fixtures";

const meta = {
  title: "Patterns/Thread/Parent Thread",
  component: ParentThread,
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
  },
} satisfies Meta<typeof ParentThread>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Figma: 상위 스레드 (180:8125). */
export const Default: Story = {};

/** Figma: Issue 항목이 붙은 상위 스레드 (180:8498). */
export const WithIssue: Story = {
  args: { attachments: <IssueItem issue={issuePra002} /> },
};

/** Two ancestor levels above the opened thread. Figma: 180:7346. */
export const Stacked: Story = {
  render: (args) => (
    <>
      <ParentThread {...args} />
      <ParentThread {...args} attachments={<IssueItem issue={issuePra002} />} />
    </>
  ),
};
