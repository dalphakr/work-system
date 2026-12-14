import type { Meta, StoryObj } from "@storybook/react-vite";
import * as React from "react";
import { ChannelContextSection } from "./channel-context-section";

// A channel context for # 잡담 in Project A. Each sentence ends with the thread it came from (v0.1 04, rule 8-2).
const summarySource = [
  "The channel is where Project A talks through day-to-day work on the client dashboard.",
  "",
  "- The mobile redesign of the client dashboard is in progress as PRA-001, with a draft PR open (T-0412).",
  "- Anna asked to hold the dark mode work (PRA-005) until the navigation change ships (T-0415).",
  "- James is collecting feedback on the new navigation this week (T-0420).",
].join("\n");

const summary = (
  <>
    <p>
      The channel is where Project A talks through day-to-day work on the client
      dashboard.
    </p>
    <ul>
      <li>
        The mobile redesign of the client dashboard is in progress as PRA-001,
        with a draft PR open (T-0412).
      </li>
      <li>
        Anna asked to hold the dark mode work (PRA-005) until the navigation
        change ships (T-0415).
      </li>
      <li>
        James is collecting feedback on the new navigation this week (T-0420).
      </li>
    </ul>
  </>
);

const meta = {
  title: "Patterns/Agent/Channel Context Section",
  component: ChannelContextSection,
  decorators: [
    (Story) => (
      // The body of the Channel details dialog, which the thread patterns own.
      <div className="w-112 rounded-xl bg-popover p-4 ring-1 ring-border">
        <Story />
      </div>
    ),
  ],
  args: {
    summary,
    updatedAt: "2 hours ago",
    eventCount: 12,
    onRefresh: () => {},
    onRetry: () => {},
    onEdit: () => {},
  },
} satisfies Meta<typeof ChannelContextSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A channel participant sees `Edit`. */
export const Participant: Story = {};

/** Members who can see the channel but don't take part can read and refresh it. */
export const Viewer: Story = { args: { onEdit: undefined } };

export const NoSummary: Story = {
  args: { summary: undefined, updatedAt: undefined, eventCount: undefined },
};

export const Updating: Story = { args: { updating: true } };

export const UpdateFailed: Story = { args: { failed: true } };

/** `Edit` turns the summary into its Markdown source until `Save` or `Cancel`. */
export const Editing: Story = {
  render: function EditingStory(args) {
    const [value, setValue] = React.useState(summarySource);
    return (
      <ChannelContextSection
        {...args}
        editing={{
          value,
          onValueChange: setValue,
          onSave: () => {},
          onCancel: () => setValue(summarySource),
        }}
      />
    );
  },
};
