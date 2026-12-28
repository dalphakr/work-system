import type { Meta, StoryObj } from "@storybook/react-vite";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import * as React from "react";
import {
  ThreadContextDialogContent,
  type ThreadContextDialogContentProps,
  ThreadContextDiscardDialog,
  type ThreadContextExcerpt,
  type ThreadContextPart,
} from "./thread-context-dialog";

const markdown = {
  earlier: "Keep the current navigation until feedback comes in.",
  body: "Check the dashboard on a small screen.",
  replies: "The team agreed to show daily and weekly metrics.",
};
const source = { label: "Dashboard redesign", onOpen: () => {} };
const original: ThreadContextExcerpt = {
  id: "post",
  kind: "original",
  author: "Alex",
  at: "December 27, 2026",
  content: <p>{markdown.body}</p>,
  onOpen: source.onOpen,
};
const edit: ThreadContextExcerpt = {
  id: "saved",
  kind: "edited",
  content: <p>{markdown.earlier}</p>,
};
const change: ThreadContextExcerpt = {
  ...original,
  id: "revision",
  kind: "change",
  afterEdit: true,
  content: <p>The navigation labels passed the review.</p>,
};
const summary: ThreadContextExcerpt = {
  id: "summary",
  kind: "summary",
  count: 36,
  coversReplies: true,
  content: <p>{markdown.replies}</p>,
  onOpen: source.onOpen,
};
const latest: ThreadContextExcerpt = {
  ...original,
  id: "latest",
  private: true,
  outsideSummary: true,
  at: "Dec 27, 2026 · 3:40 PM",
  content: <p>Check contrast in dark mode.</p>,
};
const baseArgs: ThreadContextDialogContentProps = {
  part: "earlier",
  canEdit: true,
  earlier: {
    excerpts: [edit, change],
    updatedAt: "just now",
    hasEdit: true,
    editedBy: "Anna",
    builtFrom: [source],
    changesSinceEdit: 1,
    hasEditableText: true,
  },
  body: { excerpts: [original] },
  replies: {
    excerpts: [summary, latest],
    updatedAt: "12 minutes ago",
    hasEditableText: true,
  },
};
const editedBody = {
  excerpts: [
    { ...edit, content: <p>{markdown.body}</p>, onOpen: source.onOpen },
  ],
  hasEditableText: true,
  hasEdit: true,
  editedBy: "Anna",
  updatedAt: "2 hours ago",
};
const editedReplies = {
  ...baseArgs.replies,
  hasEdit: true,
  editedBy: "Anna",
  excerpts: [{ ...summary, kind: "edited" as const }, latest],
};

function ControlledDialog({
  initialDrafts = {},
  initialDiscard = false,
  initialError = false,
  ...args
}: ThreadContextDialogContentProps & {
  initialDrafts?: Partial<typeof markdown>;
  initialDiscard?: boolean;
  initialError?: boolean;
}) {
  const [part, setPart] = React.useState(args.part);
  const [parts, setParts] = React.useState({
    earlier: args.earlier,
    body: args.body,
    replies: args.replies,
  });
  const [drafts, setDrafts] = React.useState(initialDrafts);
  const [saved, setSaved] = React.useState(markdown);
  const [open, setOpen] = React.useState(true);
  const [discard, setDiscard] = React.useState(initialDiscard);
  const [error, setError] = React.useState(initialError);
  const tabs: ThreadContextPart[] = ["earlier", "body", "replies"];
  const dirty = tabs.filter(
    (tab) => drafts[tab] !== undefined && drafts[tab] !== saved[tab],
  );
  const value = drafts[part];
  const setDraft = (value?: string) => {
    setError(false);
    setDrafts({ ...drafts, [part]: value });
  };
  function restore() {
    setParts({
      ...parts,
      [part]:
        part === "earlier"
          ? { builtFrom: [source], excerpts: [original], hasEditableText: true }
          : part === "body"
            ? {
                ...editedBody,
                hasEdit: false,
                excerpts: [{ ...original, kind: "summary" }],
              }
            : baseArgs.replies,
    });
    setSaved({
      ...saved,
      [part]: part === "earlier" ? markdown.body : markdown[part],
    });
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (args.editing?.saving || discard) return;
        if (!next && dirty.length) setDiscard(true);
        else setOpen(next);
      }}
    >
      <ThreadContextDialogContent
        {...args}
        {...parts}
        part={part}
        onPartChange={setPart}
        onEdit={() => setDraft(saved[part])}
        dirtyParts={args.dirtyParts ?? dirty}
        onReset={restore}
        onRetry={() => setParts({ ...parts, [part]: baseArgs[part] })}
        onRefresh={() =>
          setParts({
            ...parts,
            [part]: { ...parts[part], updatedAt: "just now" },
          })
        }
        editing={
          args.editing ??
          (value === undefined
            ? undefined
            : {
                value,
                error:
                  error && part === args.part
                    ? "Your draft is still here."
                    : undefined,
                onValueChange: setDraft,
                onCancel: () => setDraft(),
                onSave: () => {
                  const [first, ...rest] = parts[part].excerpts ?? [];
                  setParts({
                    ...parts,
                    [part]: {
                      ...parts[part],
                      updatedAt: "just now",
                      editedBy: "Alex",
                      hasEdit: true,
                      excerpts: [
                        {
                          ...first,
                          id: "saved",
                          kind: "edited",
                          content: <p>{value}</p>,
                        },
                        ...rest,
                      ],
                    },
                  });
                  setSaved({ ...saved, [part]: value });
                  setDraft();
                },
              })
        }
      />
      {discard && (
        <ThreadContextDiscardDialog
          parts={dirty}
          onKeepEditing={() => setDiscard(false)}
          onDiscard={() => {
            setDiscard(false);
            setDrafts({});
            setOpen(false);
          }}
        />
      )}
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
export const Earlier: Story = {};
export const Body: Story = { args: { part: "body" } };
export const Replies: Story = { args: { part: "replies" } };
export const BodySummary: Story = {
  args: {
    part: "body",
    body: {
      hasEditableText: true,
      updatedAt: "2 hours ago",
      excerpts: [{ ...original, kind: "summary" }],
    },
  },
};
export const EditedBody: Story = { args: { part: "body", body: editedBody } };
export const EditedReplies: Story = {
  args: { part: "replies", replies: editedReplies },
};
export const Viewer: Story = { args: { canEdit: false } };
export const Empty: Story = {
  args: { part: "replies", replies: { excerpts: [] } },
};
export const Loading: Story = {
  args: { earlier: { builtFrom: [source], state: "loading" } },
};
export const Unavailable: Story = {
  args: {
    earlier: {
      builtFrom: [],
      excerpts: [{ kind: "removed", id: "gone", protectedOrigin: true }],
    },
  },
};
export const LoadError: Story = {
  args: { earlier: { builtFrom: [], state: "error" } },
};
export const Updating: Story = {
  args: {
    part: "replies",
    replies: { ...baseArgs.replies, state: "updating" },
  },
};
export const UpdateFailed: Story = {
  args: { part: "replies", replies: { ...baseArgs.replies, state: "failed" } },
};
export const ResetFailed: Story = {
  args: { earlier: { ...baseArgs.earlier, resetFailed: true } },
};
export const ResetWithoutSources: Story = {
  args: { earlier: { ...baseArgs.earlier, builtFrom: [] } },
};
export const Minimal: Story = {
  args: {
    part: "replies",
    replies: {
      excerpts: [{ kind: "summary", id: "legacy", content: summary.content }],
    },
  },
};
export const MixedHistory: Story = {
  args: {
    earlier: {
      ...baseArgs.earlier,
      excerpts: [
        edit,
        change,
        { kind: "removed", id: "removed", afterEdit: true },
        {
          ...original,
          shared: true,
          author: "Alexandra Richardson-Wood",
          content: <p>{"Review notes ".repeat(60)}</p>,
        },
        { kind: "removed", id: "unresolved" },
      ],
    },
  },
};
export const AggregateOnly: Story = {
  args: {
    earlier: {
      ...baseArgs.earlier,
      excerpts: [edit, { ...change, afterEdit: undefined }],
    },
  },
};
export const Editing: Story = {
  render: (args) => (
    <ControlledDialog {...args} initialDrafts={{ earlier: markdown.earlier }} />
  ),
};
const unsaved = {
  earlier: "Keep only daily metrics.",
  replies: "Review the labels together.",
};
export const Saving: Story = {
  args: {
    dirtyParts: ["earlier"],
    editing: {
      value: unsaved.earlier,
      saving: true,
      onValueChange: () => {},
      onCancel: () => {},
      onSave: () => {},
    },
  },
};
export const SaveFailed: Story = {
  render: (args) => (
    <ControlledDialog {...args} initialDrafts={unsaved} initialError />
  ),
};
export const DiscardDrafts: Story = {
  render: (args) => (
    <ControlledDialog {...args} initialDrafts={unsaved} initialDiscard />
  ),
};
