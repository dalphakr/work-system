import type { Meta, StoryObj } from "@storybook/react-vite";
import { localChanges } from "@work-system/ui/patterns/project/project.fixtures";
import { AgentReply } from "@work-system/ui/patterns/thread/agent-reply";
import { useArgs } from "storybook/preview-api";
import { expect, fn, within } from "storybook/test";
import {
  type AgentChangedFile,
  AgentChangeSummary,
  type AgentChangeSummaryProps,
  AgentFileDiff,
  type AgentFileDiffProps,
} from "./agent-file-diff";

// The widget edit and the added design note are the PR's Local change diff examples.
const widget: AgentChangedFile = {
  path: "apps/web/src/dashboard/analytics/daily-metrics-widget.tsx",
  kind: "modified",
  additions: 1,
  deletions: 1,
  patch: `@@ -1,5 +1,5 @@
 export function DailyMetricsWidget() {
   return (
-    <MetricCard title="Daily metrics" />
+    <MetricCard title="Daily metrics" compact />
   );
 }
`,
};

const designNote: AgentChangedFile = {
  path: "docs/dashboard-redesign.md",
  kind: "added",
  additions: 2,
  deletions: 0,
  patch: `diff --git a/docs/dashboard-redesign.md b/docs/dashboard-redesign.md
new file mode 100644
--- /dev/null
+++ b/docs/dashboard-redesign.md
@@ -0,0 +1,2 @@
+# Dashboard redesign
+Keep navigation in the bottom bar on phones.
`,
};

const unsupportedRestore = "File restore unavailable for this harness.";
const missingCheckpoint = "The checkpoint for this run is gone.";
type StoryArgs = AgentFileDiffProps &
  Pick<
    AgentChangeSummaryProps,
    | "onOpenChanges"
    | "restoreUnavailableReason"
    | "onUndoFileChanges"
    | "restoredAt"
  >;

const meta = {
  title: "Patterns/Agent/File diff",
  component: AgentFileDiff,
  args: {
    files: [widget, designNote],
    view: "split",
    onOpenFile: fn(),
    onOpenChanges: fn(),
    onUndoFileChanges: fn(),
    onViewChange: fn(),
  },
  globals: { viewport: { value: "wide", isRotated: false } },
  render: function Render({ files, view, onOpenFile, onViewChange }) {
    const [, updateArgs] = useArgs<StoryArgs>();
    return (
      <AgentFileDiff
        files={files}
        view={view}
        onOpenFile={onOpenFile}
        onViewChange={(next) => {
          onViewChange?.(next);
          updateArgs({ view: next });
        }}
      />
    );
  },
} satisfies Meta<StoryArgs>;

export default meta;
type Story = StoryObj<typeof meta>;

export const MainTab1424: Story = {
  name: "Main tab (1424px)",
  play: async ({ args, canvas, userEvent }) => {
    const first = within(canvas.getByRole("region", { name: widget.path }));
    const second = within(
      canvas.getByRole("region", { name: designNote.path }),
    );
    const toggle = first.getByRole("button", { name: /^(Collapse|Expand) / });
    const otherToggle = second.getByRole("button", {
      name: /^(Collapse|Expand) /,
    });
    toggle.focus();
    await userEvent.keyboard("{Enter}");
    await expect(toggle).toHaveFocus();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(otherToggle).toHaveAttribute("aria-expanded", "true");
    await expect(args.onOpenFile).not.toHaveBeenCalled();
    await userEvent.click(
      first.getByRole("button", { name: "daily-metrics-widget.tsx" }),
    );
    await expect(args.onOpenFile).toHaveBeenCalledWith(widget.path);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(canvas.getByRole("button", { name: "Collapse all" }));
    await expect(otherToggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(canvas.getByRole("button", { name: "Expand all" }));
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(otherToggle).toHaveAttribute("aria-expanded", "true");
  },
};

export const SplitTab710: Story = {
  name: "Split tab (710px)",
  globals: { viewport: { value: "medium", isRotated: false } },
};

export const Drawer480: Story = {
  name: "Drawer (480px)",
  globals: { viewport: { value: "narrow", isRotated: false } },
};

export const MetadataOnly: Story = {
  args: { files: localChanges },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByText("Diff not available")).toHaveLength(
      localChanges.length,
    );
  },
};

export const PatchAvailability: Story = {
  args: {
    files: [
      { ...widget, patch: undefined, patchState: "pending" },
      { ...designNote, patch: undefined, patchState: "unavailable" },
    ],
  },
  play: async ({ canvas }) => {
    const pending = within(canvas.getByRole("region", { name: widget.path }));
    const unavailable = within(
      canvas.getByRole("region", { name: designNote.path }),
    );
    await expect(pending.getByRole("status")).toHaveTextContent(
      "Waiting for diff…",
    );
    await expect(pending.getByText("+1")).not.toBeVisible();
    await expect(pending.getByText("-1")).not.toBeVisible();
    await expect(canvas.getByText("+3")).not.toBeVisible();
    await expect(unavailable.getByText("+2")).toBeVisible();
    await expect(unavailable.getByText("Diff not available")).toBeVisible();
    await expect(canvas.getByText("Modified")).toBeVisible();
    await expect(canvas.getByText("Added")).toBeVisible();
  },
};

export const CompletedRun: Story = {
  render: ({ files, onOpenFile, onOpenChanges }) => (
    <AgentChangeSummary
      files={files}
      onOpenFile={onOpenFile}
      onOpenChanges={onOpenChanges}
    />
  ),
  play: async ({ args, canvas, userEvent }) => {
    await expect(canvas.queryByText(unsupportedRestore)).toBeNull();
    await userEvent.click(
      canvas.getByRole("button", { name: "dashboard-redesign.md" }),
    );
    await expect(args.onOpenFile).toHaveBeenCalledWith(designNote.path);
    await userEvent.click(
      canvas.getByRole("button", { name: "View local changes" }),
    );
    await expect(args.onOpenChanges).toHaveBeenCalledTimes(1);
    await expect(args.onOpenChanges).toHaveBeenCalledWith();
  },
};

/** A genuine preview problem still provides a reason and access to local changes. */
export const RestoreUnavailable: Story = {
  args: { restoreUnavailableReason: missingCheckpoint },
  globals: { viewport: { value: "narrow", isRotated: false } },
  parameters: { layout: "fullscreen" },
  render: ({ files, restoreUnavailableReason, onOpenFile, onOpenChanges }) => (
    <AgentReply
      size="floating"
      status="completed"
      duration="1m 44s"
      changedFiles={files}
      restoreUnavailableReason={restoreUnavailableReason}
      onOpenFile={onOpenFile}
      onOpenChanges={onOpenChanges}
    />
  ),
  play: async ({ args, canvas, userEvent }) => {
    const summary = within(
      canvas.getByRole("region", { name: "Files changed" }),
    );
    await expect(summary.getByText(missingCheckpoint)).toBeVisible();
    const changes = summary.getByRole("button", { name: "View local changes" });
    changes.focus();
    await userEvent.keyboard("{Enter}");
    await expect(args.onOpenChanges).toHaveBeenCalledTimes(1);
    await expect(args.onOpenChanges).toHaveBeenCalledWith();
  },
};

/** A command can change the worktree without emitting per-file change records. */
export const RestoreUnavailableWithoutFileList: Story = {
  ...RestoreUnavailable,
  args: { ...RestoreUnavailable.args, files: [] },
};

/** The device that ran the Agent kept a checkpoint of the run's files (04 §4-14). */
export const UndoFileChanges: Story = {
  globals: { viewport: { value: "narrow", isRotated: false } },
  parameters: { layout: "fullscreen" },
  render: ({ files, onOpenFile, onOpenChanges, onUndoFileChanges }) => (
    <AgentReply
      size="floating"
      status="completed"
      duration="1m 44s"
      changedFiles={files}
      onOpenFile={onOpenFile}
      onOpenChanges={onOpenChanges}
      onUndoFileChanges={onUndoFileChanges}
    />
  ),
  play: async ({ args, canvas, userEvent }) => {
    const summary = within(
      canvas.getByRole("region", { name: "Files changed" }),
    );
    await userEvent.click(
      summary.getByRole("button", { name: "Undo file changes" }),
    );
    await expect(args.onUndoFileChanges).toHaveBeenCalledTimes(1);
  },
};

/** After Restore files, the summary records when the files went back. */
export const FilesRestored: Story = {
  ...UndoFileChanges,
  args: { restoredAt: "4:27 AM" },
  render: ({
    files,
    onOpenFile,
    onOpenChanges,
    onUndoFileChanges,
    restoredAt,
  }) => (
    <AgentReply
      size="floating"
      status="completed"
      duration="1m 44s"
      changedFiles={files}
      onOpenFile={onOpenFile}
      onOpenChanges={onOpenChanges}
      onUndoFileChanges={onUndoFileChanges}
      restoredAt={restoredAt}
    />
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Files restored · 4:27 AM")).toBeVisible();
    await expect(
      canvas.queryByRole("button", { name: "Undo file changes" }),
    ).toBeNull();
  },
};
