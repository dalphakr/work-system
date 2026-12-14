import { PatchDiff } from "@pierre/diffs/react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { projectA } from "@work-system/ui/patterns/files/files.fixtures";
import type { LocalChange } from "@work-system/ui/patterns/files/files-types";
import { hanbit } from "@work-system/ui/patterns/plugin/plugin.fixtures";
import {
  DiffFile,
  diffOptions,
  diffThemeStyle,
} from "@work-system/ui/patterns/pr/diff";
import type { DiffView } from "@work-system/ui/patterns/pr/diff-view";
import type { ChangedFile } from "@work-system/ui/patterns/pr/pr-types";
import {
  TabHeader,
  type TabHeaderLayout,
} from "@work-system/ui/shell/tab-header";
import { FileDiff } from "lucide-react";
import { useArgs } from "storybook/preview-api";
import {
  LocalChangeDiff,
  type LocalChangeDiffProps,
} from "./local-change-diff";

type PatchFile = LocalChange & { hunk: string };
type ExampleChange =
  | PatchFile
  | (LocalChange & { files: (PatchFile & ChangedFile)[] });

const modified: PatchFile = {
  path: "apps/web/src/dashboard/analytics/daily-metrics-widget.tsx",
  status: "modified",
  hunk: `@@ -1,5 +1,5 @@
 export function DailyMetricsWidget() {
   return (
-    <MetricCard title="Daily metrics" />
+    <MetricCard title="Daily metrics" compact />
   );
 }`,
};

const renamed: PatchFile = {
  path: "docs/meeting-notes.md",
  originalPath: "docs/notes.md",
  status: "renamed",
  hunk: `@@ -1,2 +1,2 @@
-# Notes
+# Meeting notes
 Review the mobile dashboard with Anna.`,
};

const added: PatchFile = {
  path: "docs/dashboard-redesign.md",
  status: "added",
  hunk: `@@ -0,0 +1,2 @@
+# Dashboard redesign
+Keep navigation in the bottom bar on phones.`,
};

const deleted: PatchFile = {
  path: "docs/old-plan.md",
  status: "deleted",
  hunk: `@@ -1,3 +0,0 @@
-# Dashboard plan
-
-Keep the desktop sidebar on phones.`,
};

const company: ExampleChange = {
  path: hanbit.path,
  status: "modified",
  files: [
    {
      path: `${hanbit.path}/profile.json`,
      status: "modified",
      additions: 1,
      deletions: 1,
      hunk: `@@ -1,4 +1,4 @@
 {
   "name": "한빛",
-  "status": "Lead"
+  "status": "Active"
 }`,
    },
    {
      path: `${hanbit.path}/notes.md`,
      status: "modified",
      additions: 1,
      deletions: 0,
      hunk: `@@ -1 +1,2 @@
 Renewal is due on Dec 31.
+They want the dashboard redesign in the same contract.`,
    },
  ],
};

function FilePatch({
  file,
  diffStyle,
}: {
  file: PatchFile;
  diffStyle: DiffView;
}) {
  const before =
    file.status === "added" ? "/dev/null" : (file.originalPath ?? file.path);
  const after = file.status === "deleted" ? "/dev/null" : file.path;
  return (
    <PatchDiff
      patch={`--- ${before}\n+++ ${after}\n${file.hunk}\n`}
      style={diffThemeStyle}
      options={{ ...diffOptions, diffStyle, enableGutterUtility: false }}
    />
  );
}

function fileDiffs(change: ExampleChange, diffStyle: DiffView) {
  if (!("files" in change))
    return <FilePatch file={change} diffStyle={diffStyle} />;
  return (
    <div className="divide-y">
      {change.files.map((file) => (
        <DiffFile key={file.path} file={file} className="rounded-none border-0">
          <FilePatch file={file} diffStyle={diffStyle} />
        </DiffFile>
      ))}
    </div>
  );
}

type ExampleArgs = {
  change: ExampleChange;
  view: DiffView;
  state: NonNullable<LocalChangeDiffProps["state"]>;
  layout: TabHeaderLayout;
};

const meta = {
  title: "Screens/Local change diff",
  parameters: { layout: "fullscreen" },
  args: { change: modified, view: "unified", state: "ready", layout: "wide" },
  render: function Render({ change, view, state, layout }) {
    const [, updateArgs] = useArgs<ExampleArgs>();
    let content: LocalChangeDiffProps;
    switch (state) {
      case "error":
        content = {
          state,
          path: change.path,
          onRetry: () => updateArgs({ state: "ready" }),
        };
        break;
      case "empty":
      case "loading":
        content = { state, path: change.path };
        break;
      default:
        content = {
          change,
          view,
          onViewChange: (next) => updateArgs({ view: next }),
          children: (diffStyle) => fileDiffs(change, diffStyle),
        };
    }
    return (
      <div className="h-dvh bg-background">
        <LocalChangeDiff
          {...content}
          header={
            <TabHeader
              layout={layout}
              path={[projectA.name, "Local changes"]}
              current={{
                label: change.path.split("/").at(-1) ?? change.path,
                icon: <FileDiff />,
              }}
            />
          }
        />
      </div>
    );
  },
} satisfies Meta<ExampleArgs>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Unified: Story = {};
export const Split: Story = { args: { view: "split" } };
export const Added: Story = { args: { change: added } };
export const Renamed: Story = { args: { change: renamed } };
export const Deleted: Story = { args: { change: deleted } };

/** One choice controls both files in the custom file. */
export const GroupedFiles: Story = { args: { change: company } };

/** The saved Split preference is still in effect when this tab grows wide again. */
export const SplitTab710: Story = {
  name: "Split tab (710px)",
  args: { view: "split" },
  globals: { viewport: { value: "medium", isRotated: false } },
};

export const Drawer480: Story = {
  name: "Drawer (480px)",
  args: { change: renamed, view: "split", layout: "drawer" },
  globals: { viewport: { value: "narrow", isRotated: false } },
};

export const Loading: Story = { args: { state: "loading" } };
export const NoLocalChanges: Story = { args: { state: "empty" } };

/** Retry mounts the diff body after the initial error. */
export const LoadError: Story = { args: { state: "error", view: "split" } };
