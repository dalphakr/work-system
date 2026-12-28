import type { Meta, StoryObj } from "@storybook/react-vite";
import { AgentReply } from "@work-system/ui/patterns/thread/agent-reply";
import { useState } from "react";
import { expect, fn } from "storybook/test";
import {
  WorkLogContextEntry,
  type WorkLogContextEntryProps,
  type WorkLogContextSent,
} from "./work-log-context";

const text = [
  "<context>",
  "Keep the design review private.",
  "The team approved the large print layout.",
  "Ask the printer for a test page before ordering copies.",
  "</context>",
].join("\n");

const openSource = fn();
const delivery = {
  state: "included",
  text,
  sources: [
    {
      id: "review",
      author: "Editor",
      firstLine: "Keep the design review private.",
      private: true,
      onOpen: openSource,
    },
    {
      id: "layout",
      author: "Print coordinator",
      firstLine: "The team approved the large print layout.",
      summarized: true,
      onOpen: openSource,
    },
    {
      id: "sample",
      firstLine: "Ask the printer for a test page before ordering copies.",
      shortened: true,
      onOpen: openSource,
    },
  ],
  unreadable: 0,
} satisfies WorkLogContextSent;
const counts = {
  characters: Array.from(text).length,
  defaultOpen: true,
  sourceCount: 3,
  parts: {
    earlier: {
      asWritten: 1,
      summarized: 1,
      abridged: 1,
      edited: true,
      changesSinceEdit: 1,
    },
  },
} satisfies WorkLogContextEntryProps;

function Example(props: WorkLogContextEntryProps) {
  const [sent, setSent] = useState(props.sent);
  const hide = () => {
    if (props.sent && props.sent.state !== "elsewhere" && !props.offline)
      setSent({ state: "available" });
  };
  return (
    <AgentReply
      status="completed"
      duration="32s"
      defaultOpen
      onOpenChange={(open) => {
        if (!open) hide();
      }}
      items={[
        {
          ...props,
          id: "context",
          type: "context",
          sent,
          onHideSent: hide,
          onShowSent: () =>
            setSent(props.sent?.state === "included" ? props.sent : delivery),
        },
      ]}
    />
  );
}

const meta = {
  title: "Patterns/Agent/Work Log Context",
  component: WorkLogContextEntry,
  parameters: { layout: "fullscreen" },
  args: counts,
  render: (args) => <Example {...args} />,
} satisfies Meta<typeof WorkLogContextEntry>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Counts: Story = {
  args: { sent: { state: "available" } },
  play: async ({ canvas, userEvent }) => {
    const button = canvas.getByRole("button", { name: "Show sent context" });
    await userEvent.click(button);
    await expect(
      canvas.getByLabelText("Context sent for this run"),
    ).toHaveTextContent(text, { normalizeWhitespace: false });
    const first = canvas.getByRole("button", { name: /Editor.*design review/ });
    first.focus();
    await userEvent.keyboard("{End}");
    await expect(
      canvas.getByRole("button", { name: /Ask the printer/ }),
    ).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect(button).toHaveFocus();
    await expect(
      canvas.queryByLabelText("Context sent for this run"),
    ).not.toBeInTheDocument();
  },
};
export const Checking: Story = { args: { sent: { state: "checking" } } };
export const Rebuilt: Story = {
  args: {
    sent: delivery,
    delivery: "rebuild",
    sharedOriginals: 1,
    leftOut: 12,
  },
};
export const EmptyDelta: Story = {
  args: {
    delivery: "delta",
    characters: 0,
    parts: undefined,
    sourceCount: 0,
    sent: { state: "included", text: "", sources: [], unreadable: 0 },
  },
};
export const PartialSources: Story = {
  args: {
    sent: { ...delivery, sources: delivery.sources.slice(0, 2), unreadable: 1 },
  },
};
export const LongSource: Story = {
  args: {
    sent: {
      ...delivery,
      sources: [
        {
          id: "review",
          private: true,
          onOpen: openSource,
          author: "Print production and paper procurement",
          firstLine:
            "Review the proof with the team before submitting the next order. ".repeat(
              5,
            ),
        },
        ...delivery.sources.slice(1),
      ],
    },
  },
};
export const Pending: Story = {
  args: { parts: undefined, sourceCount: undefined },
};
export const EarlierVersion: Story = {
  args: { textMissing: true, parts: undefined, sourceCount: undefined },
};
export const OtherDevice: Story = {
  args: {
    sent: { state: "elsewhere", device: "Studio laptop" },
    parts: undefined,
    sourceCount: undefined,
  },
};
export const Offline: Story = {
  args: { offline: true, sent: { state: "unavailable" } },
};
export const AccessDenied: Story = {
  args: { sent: { state: "unavailable", checked: true } },
};
export const Retry: Story = { args: { sent: { state: "error" } } };
