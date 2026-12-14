import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  FileSelectDialog,
  type FileSelectDialogFile,
  type FileSelectDialogProps,
} from "@work-system/ui/patterns/files/file-select-dialog";
import { useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";

// 07 PB-08 window.openai.selectFiles: project files chosen for an app.

const projectFiles: FileSelectDialogFile[] = [
  { id: "ws-file://FLOW/docs/spec.md", path: "docs/spec.md" },
  { id: "ws-file://FLOW/README.md", path: "README.md" },
  { id: "ws-file://FLOW/docs/고객 현황.md", path: "docs/고객 현황.md" },
  {
    id: "ws-file://FLOW/apps/web/src/dashboard/analytics/daily-metrics-widget.tsx",
    path: "apps/web/src/dashboard/analytics/daily-metrics-widget.tsx",
  },
  { id: "ws-file://FLOW/docs/img/diagram.png", path: "docs/img/diagram.png" },
  { id: "ws-file://FLOW/docs/guide.pdf", path: "docs/guide.pdf" },
];

const allProjectFiles: FileSelectDialogFile[] = [
  { id: "ws-file://FLOW/docs/spec.md", path: "docs/spec.md", project: "Flow" },
  {
    id: "ws-file://PRA/docs/notification-settings.md",
    path: "docs/notification-settings.md",
    project: "Project A",
  },
  {
    id: "ws-file://PRB/quarterly-customer-retention-analysis-and-renewal-forecast.md",
    path: "reports/2026/quarterly-customer-retention-analysis-and-renewal-forecast.md",
    project: "Customer Success Operations",
  },
  { id: "ws-file://PRB/README.md", path: "README.md", project: "Project B" },
];

// Keeps the search and the checks in React state as the app does. The app filters the files.
function SelectFiles({
  files,
  initialSelected = [],
  initialQuery = "",
  ...props
}: Pick<FileSelectDialogProps, "state" | "onSelect" | "onCancel"> & {
  files: readonly FileSelectDialogFile[];
  initialSelected?: string[];
  initialQuery?: string;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [retried, setRetried] = useState(false);
  const [selectedIds, setSelectedIds] = useState(initialSelected);
  const term = query.toLocaleLowerCase();
  return (
    <FileSelectDialog
      {...props}
      state={retried ? "ready" : props.state}
      onRetry={() => setRetried(true)}
      open
      files={files.filter((file) =>
        file.path.toLocaleLowerCase().includes(term),
      )}
      query={query}
      onQueryChange={setQuery}
      selectedIds={selectedIds}
      onSelectedIdsChange={setSelectedIds}
    />
  );
}

const meta = {
  title: "Patterns/Files/File Select Dialog",
  component: FileSelectDialog,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof FileSelectDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

const defaultArgs = {
  open: true,
  state: "ready",
  files: [],
  query: "",
  selectedIds: [],
} satisfies FileSelectDialogProps;

/** Nothing chosen yet, so Select is off. Choosing a row toggles its check. */
export const Default: Story = {
  args: { ...defaultArgs, onSelect: fn(), onCancel: fn() },
  render: (args) => (
    <SelectFiles
      state="ready"
      files={projectFiles}
      onSelect={args.onSelect}
      onCancel={args.onCancel}
    />
  ),
  play: async ({ args }) => {
    const body = within(document.body);
    const select = body.getByRole("button", { name: "Select" });
    await expect(select).toBeDisabled();
    await userEvent.click(body.getByRole("option", { name: /spec\.md/ }));
    await userEvent.click(body.getByRole("option", { name: /README\.md/ }));
    await expect(body.getByText("2 selected")).toBeVisible();
    await expect(select).toBeEnabled();
    await userEvent.click(select);
    await expect(args.onSelect).toHaveBeenCalled();
  },
};

/** Two files chosen. A chosen file stays chosen while the search hides it. */
export const Chosen: Story = {
  args: defaultArgs,
  render: () => (
    <SelectFiles
      state="ready"
      files={projectFiles}
      initialSelected={[
        "ws-file://FLOW/docs/spec.md",
        "ws-file://FLOW/docs/고객 현황.md",
      ]}
    />
  ),
};

/** Searching `고객`. */
export const Search: Story = {
  args: defaultArgs,
  render: () => (
    <SelectFiles
      state="ready"
      files={projectFiles}
      initialQuery="고객"
      initialSelected={["ws-file://FLOW/docs/고객 현황.md"]}
    />
  ),
};

/** Outside a project (06 FN-04) the project name goes before the folder. Long names truncate. */
export const AllProjects: Story = {
  args: defaultArgs,
  render: () => <SelectFiles state="ready" files={allProjectFiles} />,
};

export const NoResults: Story = {
  args: defaultArgs,
  render: () => (
    <SelectFiles state="ready" files={projectFiles} initialQuery="roadmap" />
  ),
};

export const Loading: Story = {
  args: defaultArgs,
  render: () => <SelectFiles state="loading" files={[]} />,
};

export const LoadFailed: Story = {
  args: defaultArgs,
  render: () => <SelectFiles state="error" files={projectFiles} />,
};
