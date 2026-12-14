import type { Meta, StoryObj } from "@storybook/react-vite";
import * as React from "react";
import { expect, userEvent, within } from "storybook/test";
// packages/editor depends on packages/ui, so this story reads the editor source directly,
// as composer-editor.stories.tsx does. It is the editor apps/web puts in the edit.
import { MarkdownEditor } from "../../../../editor/src";
import { RootPost } from "./root-post";
import { anna, DashboardBody, jinsu } from "./thread.fixtures";
import { ThreadActions } from "./thread-actions";
import { ThreadEditor } from "./thread-editor";
import { ThreadList } from "./thread-list";
import { ThreadRow } from "./thread-row";

const body = [
  "## Dashboard redesign",
  "",
  "Client requested a **mobile-first** layout.",
  "",
  "- New analytics widgets for daily and weekly metrics",
  "- Simplified navigation menu",
].join("\n");

function Editing({
  initialValue = body,
  saving,
  error,
}: {
  initialValue?: string;
  saving?: boolean;
  error?: string;
}) {
  const [value, setValue] = React.useState(initialValue);
  return (
    <ThreadEditor
      // No text and no attachments: nothing to save (01 I-16).
      saveDisabled={value.trim() === ""}
      saving={saving}
      error={error}
      onCancel={() => setValue(initialValue)}
      onSave={() => {}}
    >
      <MarkdownEditor
        value={value}
        onChange={setValue}
        ariaLabel="Edit message"
        layout="message"
      />
    </ThreadEditor>
  );
}

const meta = {
  title: "Patterns/Thread/Thread Editor",
  component: ThreadEditor,
  parameters: { layout: "fullscreen" },
  args: { children: null, onCancel: () => {}, onSave: () => {} },
} satisfies Meta<typeof ThreadEditor>;

export default meta;
type Story = StoryObj<typeof meta>;

function Feed({ width, editor }: { width: number; editor: React.ReactNode }) {
  return (
    <div className="bg-background" style={{ width }}>
      <ThreadList>
        <ThreadRow
          author={anna}
          timestamp="January 9, 2024"
          actions={<ThreadActions context="channel" shares={1} />}
        >
          <p>Sharing the brief before the review on Friday.</p>
        </ThreadRow>
        <ThreadRow
          author={jinsu}
          timestamp="January 9, 2024"
          editor={editor}
          actions={<ThreadActions context="channel" shares={3} />}
        >
          <DashboardBody />
        </ThreadRow>
      </ThreadList>
    </div>
  );
}

/** A post in a channel feed while its author edits it: the editor takes the body's place (01 I-16). */
export const InFeed: Story = {
  render: () => <Feed width={1424} editor={<Editing />} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByRole("button", { name: "Save" }),
    ).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Cancel" })).toBeEnabled();
  },
};

/** Nothing left: no text and no attachments. Save waits until something is written. */
export const SaveDisabled: Story = {
  render: () => <Feed width={1424} editor={<Editing initialValue="" />} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByRole("button", { name: "Save" }),
    ).toBeDisabled();
  },
};

export const Saving: Story = {
  render: () => <Feed width={1424} editor={<Editing saving />} />,
};

/** The save failed. The first sentence and the reason stay beside the buttons, and the edit stays open (P-257). */
export const SaveFailed: Story = {
  render: () => (
    <Feed
      width={1424}
      editor={
        <Editing error="Couldn't save your changes. Can't reach the server." />
      }
    />
  ),
};

export const At710: Story = {
  render: () => <Feed width={710} editor={<Editing />} />,
};

export const At480: Story = {
  render: () => (
    <Feed
      width={480}
      editor={
        <Editing error="Couldn't save your changes. Can't reach the server." />
      }
    />
  ),
};

/** The thread's first post in its detail tab while its author edits it. */
export const RootPostEditing: Story = {
  render: () => (
    <div className="w-356 bg-background">
      <RootPost
        author={jinsu}
        timestamp="January 9, 2024"
        editor={<Editing />}
        reactions={[
          { emoji: "👍", count: 3 },
          { emoji: "✅", count: 3 },
        ]}
        sectionCounts={{ replies: 1, shares: 1, issues: 1, files: 0 }}
      >
        <DashboardBody />
      </RootPost>
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const save = await canvas.findByRole("button", { name: "Save" });
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    await expect(save).toBeEnabled();
  },
};
