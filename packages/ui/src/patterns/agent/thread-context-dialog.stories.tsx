import type { Meta, StoryObj } from "@storybook/react-vite";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import * as React from "react";
import {
  ThreadContextDialogContent,
  type ThreadContextDialogContentProps,
  type ThreadContextPart,
} from "./thread-context-dialog";

// Example context of a reply under "Dashboard redesign" in Project A > # 잡담 (vault docs/디자인/예시 데이터.md).

const earlierSource = [
  "Jinsu Choi started the thread to redesign the client dashboard for mobile (PRA-001).",
  "",
  "- Anna proposed daily and weekly metric widgets.",
  "- James asked to keep the current navigation until feedback comes in.",
].join("\n");

const earlier = (
  <>
    <p>
      Jinsu Choi started the thread to redesign the client dashboard for mobile
      (PRA-001).
    </p>
    <ul>
      <li>Anna proposed daily and weekly metric widgets.</li>
      <li>
        James asked to keep the current navigation until feedback comes in.
      </li>
    </ul>
  </>
);

const replies = (
  <>
    <p>The team agreed on the widget list and split the work.</p>
    <ul>
      <li>Anna takes the daily metrics widget, due Nov 20.</li>
      <li>James takes the weekly metrics widget, due Nov 27.</li>
      <li>Dark mode waits until the navigation change ships (PRA-005).</li>
    </ul>
  </>
);

const baseArgs: ThreadContextDialogContentProps = {
  part: "earlier",
  canEdit: true,
  earlier: {
    content: earlier,
    updatedAt: "2 hours ago",
    editedBy: "Anna",
    builtFrom: [{ label: "Dashboard redesign" }, { label: "# 잡담" }],
    changesSinceEdit: 1,
  },
  body: { updatedAt: "2 hours ago" },
  replies: {
    content: replies,
    updatedAt: "12 minutes ago",
    coversUntil: "Nov 19, 3:42 PM",
  },
};

function ControlledDialog(args: ThreadContextDialogContentProps) {
  const [part, setPart] = React.useState<ThreadContextPart>(args.part);
  return (
    <Dialog open>
      <ThreadContextDialogContent
        {...args}
        part={part}
        onPartChange={setPart}
      />
    </Dialog>
  );
}

const meta = {
  title: "Patterns/Agent/Thread Context Dialog",
  component: ThreadContextDialogContent,
  parameters: { layout: "fullscreen" },
  args: baseArgs,
  render: (args) => <ControlledDialog {...args} />,
} satisfies Meta<typeof ThreadContextDialogContent>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The earlier context with its sources. Anna edited it, and a parent post changed since (rule 8-14). */
export const Earlier: Story = {};

/** A body without a summary is sent as written, so there is nothing to edit. */
export const Body: Story = { args: { part: "body" } };

/** The replies summary and the last reply it covers. */
export const Replies: Story = { args: { part: "replies" } };

/** Members who can't reply only read it. */
export const Viewer: Story = { args: { canEdit: false } };

export const Editing: Story = {
  render: function EditingStory(args) {
    const [value, setValue] = React.useState(earlierSource);
    return (
      <Dialog open>
        <ThreadContextDialogContent
          {...args}
          editing={{
            value,
            onValueChange: setValue,
            onSave: () => {},
            onCancel: () => setValue(earlierSource),
          }}
        />
      </Dialog>
    );
  },
};

export const Loading: Story = {
  args: { part: "replies", replies: { state: "loading" } },
};

export const Updating: Story = {
  args: {
    part: "replies",
    replies: { ...baseArgs.replies, state: "updating" },
  },
};

export const UpdateFailed: Story = {
  args: {
    part: "replies",
    replies: { ...baseArgs.replies, state: "failed" },
  },
};
