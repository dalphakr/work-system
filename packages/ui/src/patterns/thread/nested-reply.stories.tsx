import type { Meta, StoryObj } from "@storybook/react-vite";
import { NestedReply } from "./nested-reply";
import { ReplyList } from "./reply-list";
import { anna } from "./thread.fixtures";
import { ThreadActions } from "./thread-actions";
import { ThreadRow } from "./thread-row";

const meta = {
  title: "Patterns/Thread/Nested Reply",
  component: NestedReply,
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div className="w-356 bg-background">
        <Story />
      </div>
    ),
  ],
  args: {
    author: anna,
    timestamp: "1 day ago",
    status: "outdated",
    actions: <ThreadActions context="review" />,
    children: (
      <>
        <p>(Code block and apply suggestion will be here)</p>
        <p>Fix this please</p>
      </>
    ),
  },
} satisfies Meta<typeof NestedReply>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A review with two comments indented under it. Figma: 리뷰 글 (180:8154), 중첩된 코멘트 (200:10363). */
export const UnderReview: Story = {
  render: (args) => (
    <ReplyList>
      <ThreadRow
        size={args.size}
        author={anna}
        timestamp="1 day ago"
        status="changes-requested"
        actions={<ThreadActions context="review" />}
        nestedReplies={
          <>
            <NestedReply {...args} />
            <NestedReply {...args} last />
          </>
        }
      >
        <p>Few comments that need to be fixed.</p>
      </ThreadRow>
      <ThreadRow
        size={args.size}
        author={anna}
        timestamp="1 day ago"
        status="approved"
        actions={<ThreadActions context="review" />}
      >
        <p>LGTM 😄</p>
      </ThreadRow>
    </ReplyList>
  ),
};

/** Split tab (710). */
export const Compact: Story = {
  args: { size: "compact", last: true },
  decorators: [
    (Story) => (
      // token-check-ignore-next-line: split tab width 710.
      <div className="w-[710px] bg-background">
        <Story />
      </div>
    ),
  ],
};

/** Floating tab and Drawer (480). The avatar is 24px, so the connector column narrows with it. */
export const Floating: Story = {
  ...UnderReview,
  args: { size: "floating" },
  decorators: [
    (Story) => (
      <div className="w-120 bg-background">
        <Story />
      </div>
    ),
  ],
};
