import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  CloseWithoutSavingDialog,
  DeleteFileDialog,
  DiscardChangesDialog,
  DiscardUnsavedFileDialog,
  NewFileDialog,
} from "@work-system/ui/patterns/files/file-dialogs";
import {
  projectA,
  projectAPaths,
} from "@work-system/ui/patterns/files/files.fixtures";
import { userEvent, within } from "storybook/test";

// 06 Dialog: New file, New folder, and the Alert Dialogs of files.

const meta = {
  title: "Patterns/Files/File Dialogs",
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div className="h-screen w-screen">
        <Story />
      </div>
    ),
  ],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const existing = new Set(
  projectAPaths.flatMap((path) => {
    const segments = path.replace(/\/$/, "").split("/");
    return segments.map((_, index) => segments.slice(0, index + 1).join("/"));
  }),
);

/** From the docs folder's menu: the path is filled in and Untitled is selected. */
export const NewFile: Story = {
  render: () => (
    <NewFileDialog
      open
      kind="file"
      folder="docs"
      branch={projectA.branch}
      isTaken={(path) => existing.has(path)}
    />
  ),
};

/** A path that is already in the tree turns off Create and shows the error. */
export const NewFileNameInUse: Story = {
  render: () => (
    <NewFileDialog
      open
      kind="file"
      folder="docs"
      branch={projectA.branch}
      isTaken={(path) => existing.has(path)}
    />
  ),
  play: async ({ canvasElement }) => {
    const input = await within(
      canvasElement.ownerDocument.body,
    ).findByLabelText("Path");
    await userEvent.clear(input);
    await userEvent.type(input, "docs/spec.md");
  },
};

export const NewFolder: Story = {
  render: () => (
    <NewFileDialog
      open
      kind="folder"
      folder=""
      branch="main"
      isTaken={(path) => existing.has(path)}
    />
  ),
};

export const DiscardModified: Story = {
  render: () => (
    <DiscardChangesDialog
      open
      fileName="README.md"
      parentPath="docs/engineering/runbooks"
      status="modified"
    />
  ),
};

export const DiscardAdded: Story = {
  render: () => (
    <DiscardChangesDialog
      open
      fileName="dashboard-redesign.md"
      status="added"
    />
  ),
};

export const DeleteFile: Story = {
  render: () => (
    <DeleteFileDialog
      open
      name="guide.pdf"
      kind="file"
      parentPath="docs/design"
    />
  ),
};

export const DeleteFolder: Story = {
  render: () => (
    <DeleteFileDialog open name="docs" kind="folder" itemCount={11} />
  ),
};

export const DiscardUnsavedEdits: Story = {
  render: () => (
    <DiscardUnsavedFileDialog
      open
      fileName="README.md"
      path="docs/engineering/production/incident-response/reference/README.md"
      onOpenChange={() => {}}
      onDiscard={() => {}}
    />
  ),
};

/** FE-11: closing a frame whose edits couldn't be saved. */
export const CloseWithoutSaving: Story = {
  render: () => <CloseWithoutSavingDialog open fileName="README.md" />,
};
