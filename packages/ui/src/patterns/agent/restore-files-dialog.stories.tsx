import type { Meta, StoryObj } from "@storybook/react-vite";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import { expect, fn, within } from "storybook/test";
import {
  type RestoreFile,
  RestoreFilesDialogContent,
  type RestoreFilesDialogContentProps,
  restoreFilesChangedError,
} from "./restore-files-dialog";

const widget: RestoreFile = {
  path: "apps/web/src/dashboard/analytics/daily-metrics-widget.tsx",
  action: "restore",
};
const designNote: RestoreFile = {
  path: "docs/dashboard-redesign.md",
  action: "delete",
};
const files = [widget, designNote];

const meta = {
  title: "Patterns/Agent/Restore Files Dialog",
  component: RestoreFilesDialogContent,
  parameters: { layout: "fullscreen" },
  args: { files, onRestore: fn() },
  render: (args: RestoreFilesDialogContentProps) => (
    <Dialog open>
      <RestoreFilesDialogContent {...args} />
    </Dialog>
  ),
} satisfies Meta<typeof RestoreFilesDialogContent>;

export default meta;
type Story = StoryObj<typeof meta>;

/** No file changed after the run (04 §4-14). A file the run created is deleted. */
export const Default: Story = {
  play: async ({ args }) => {
    const dialog = within(document.body).getByRole("dialog");
    await expect(
      within(dialog).getByText(
        "These files go back to how they were before this run. Changes made by commands, the conversation, tool and approval side effects, and Structured Data stay as they are.",
      ),
    ).toBeVisible();
    await expect(within(dialog).getByText("Delete")).toBeVisible();
    await within(dialog).getByRole("button", { name: "Restore files" }).click();
    await expect(args.onRestore).toHaveBeenCalledTimes(1);
  },
};

/** A later run or a member changed a file, and restoring removes that change too. */
export const ChangedAfterRun: Story = {
  args: {
    files: [{ ...widget, changedAfterRun: true }, designNote],
  },
};

/** Restore files is running. */
export const Restoring: Story = {
  args: { restoring: true },
};

/** The files changed after the preview. The member reviews the new preview. */
export const FilesChanged: Story = {
  args: { error: restoreFilesChangedError },
};

/**
 * Claude Code goes back to before a prompt and can't tell which files changed since,
 * nor what each file's restore does. Two later prompts are undone too.
 */
export const BeforePrompt: Story = {
  args: {
    boundary: "prompt",
    laterCount: 2,
    laterEditsUnknown: true,
    lineChanges: { additions: 12, deletions: 31 },
    files: [{ path: widget.path }, { path: designNote.path }],
  },
};

/** The harness couldn't restore the files. View local changes opens what changed. */
export const RestoreFailed: Story = {
  args: {
    ...BeforePrompt.args,
    error: "Couldn't restore files. The checkpoint for this prompt is gone.",
    onViewChanges: fn(),
  },
  play: async ({ args }) => {
    const dialog = within(within(document.body).getByRole("dialog"));
    await dialog.getByRole("button", { name: "View local changes" }).click();
    await expect(args.onViewChanges).toHaveBeenCalledTimes(1);
  },
};

/** Long paths in a narrow window. */
export const LongPaths: Story = {
  globals: { viewport: { value: "narrow", isRotated: false } },
  args: {
    files: [
      {
        path: "apps/web/src/features/conversations/very-long-feature-folder-name/agent-run-restore-preview-with-a-long-name.tsx",
        action: "restore",
        changedAfterRun: true,
      },
      {
        path: "apps/web/src/features/conversations/very-long-feature-folder-archive/agent-run-restore-preview-with-a-long-name.tsx",
        action: "delete",
        changedAfterRun: true,
      },
      ...files,
    ],
  },
};
