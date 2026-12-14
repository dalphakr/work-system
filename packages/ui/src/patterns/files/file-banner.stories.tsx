import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  type FileBanner,
  FileBannerArea,
} from "@work-system/ui/patterns/files/file-banner";
import { FileTabBody } from "@work-system/ui/patterns/files/file-tab-body";
import { FileTabHeader } from "@work-system/ui/patterns/files/file-tab-header";
import {
  markdownFileContent,
  projectA,
} from "@work-system/ui/patterns/files/files.fixtures";
import { markdownPlugin } from "@work-system/ui/patterns/plugin/plugin.fixtures";
import { PluginUnavailableSaveBanner } from "@work-system/ui/patterns/plugin/plugin-file-tab-body";
import { PluginReleaseBanner } from "@work-system/ui/patterns/plugin/plugin-view";
import { expect, fn } from "storybook/test";

const meta = {
  title: "Patterns/Files/File Banners",
  parameters: { layout: "fullscreen" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const path = "docs/spec.md";
const guidance: FileBanner = {
  kind: "editing-without-issue",
  branch: "main",
  defaultBranch: true,
};
const update: FileBanner = {
  kind: "plugin-release",
  alert: <PluginReleaseBanner plugin={markdownPlugin} />,
};

function FileWithBanners({ banners }: { banners: FileBanner[] }) {
  return (
    <section className="flex h-dvh min-w-0 flex-col bg-background">
      <FileTabHeader
        layout="wide"
        projectName={projectA.name}
        path={path}
        source="local"
        client="desktop"
        branch="main"
        hasCurrentIssue={false}
        commentCount={2}
      />
      <FileTabBody
        path={path}
        source="local"
        banners={banners}
        content={markdownFileContent()}
      />
    </section>
  );
}

export const OriginalWorkingCopy: Story = {
  play: async ({ mount, userEvent }) => {
    const onResolve = fn();
    const canvas = await mount(
      <FileWithBanners
        banners={[
          update,
          guidance,
          { kind: "save-failed" },
          { kind: "changed-on-disk" },
          {
            kind: "source-changed",
            branch: projectA.branch,
            folder: projectA.name,
            onResolve,
          },
        ]}
      />,
    );
    await expect(canvas.getAllByRole("alert")).toHaveLength(1);
    await expect(canvas.getByRole("alert")).toHaveTextContent(
      `Your changes were made on ${projectA.branch} in ${projectA.name}.`,
    );
    await userEvent.click(canvas.getByRole("button", { name: "Keep editing" }));
    await userEvent.click(
      canvas.getByRole("button", { name: "Reload from disk" }),
    );
    await expect(onResolve.mock.calls).toEqual([["keepEditing"], ["reload"]]);
  },
};

export const PluginSaveFailed: Story = {
  play: async ({ mount, userEvent }) => {
    const onRetry = fn();
    const onDiscard = fn();
    const banner: FileBanner = {
      kind: "plugin-save-failed",
      alert: (
        <PluginUnavailableSaveBanner
          plugin={markdownPlugin}
          fileSync
          onRetry={onRetry}
          onDiscard={onDiscard}
        />
      ),
    };
    const canvas = await mount(
      <FileWithBanners
        banners={[guidance, update, { kind: "save-failed" }, banner]}
      />,
    );
    const frame = canvas.getByTitle("Markdown File");
    await expect(canvas.getAllByRole("alert")).toHaveLength(1);
    await expect(canvas.getByRole("alert")).toHaveTextContent(
      "Markdown is no longer available.",
    );
    const retry = canvas.getByRole("button", { name: "Try again" });
    await expect(retry).toHaveAccessibleDescription(
      "Retry saving your changes",
    );
    await userEvent.click(retry);
    await expect(onRetry).toHaveBeenCalledTimes(1);
    await expect(canvas.getByTitle("Markdown File")).toBe(frame);
    await userEvent.click(
      canvas.getByRole("button", { name: "Discard changes" }),
    );
    await expect(onDiscard).toHaveBeenCalledTimes(1);
  },
};

export const DiskConflictBeforeRetry: Story = {
  render: () => (
    <FileWithBanners
      banners={[
        { kind: "save-failed" },
        guidance,
        update,
        { kind: "changed-on-disk" },
      ]}
    />
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole("alert")).toHaveLength(1);
    await expect(canvas.getByRole("alert")).toHaveTextContent(
      "This file changed on disk while you were editing.",
    );
    await expect(
      canvas.queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  },
};

export const NarrowConflict: Story = {
  render: () => (
    <div className="mx-auto max-w-120">
      <FileWithBanners
        banners={[
          update,
          guidance,
          { kind: "save-failed" },
          { kind: "changed-on-disk" },
        ]}
      />
    </div>
  ),
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("button", { name: "Reload from disk" }),
    ).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "Keep my changes" }),
    ).toBeVisible();
    await expect(
      canvas.queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  },
};

export const MinimumWidthConflict: Story = {
  render: () => (
    <div className="w-44">
      <FileBannerArea banners={[{ kind: "changed-on-disk" }]} />
    </div>
  ),
  play: async ({ canvas }) => {
    const alert = canvas.getByRole("alert");
    const bounds = alert.getBoundingClientRect();
    for (const name of ["Reload from disk", "Keep my changes"]) {
      const action = canvas.getByRole("button", { name });
      await expect(action).toBeVisible();
      const { left, right } = action.getBoundingClientRect();
      expect(left).toBeGreaterThanOrEqual(bounds.left);
      expect(right).toBeLessThanOrEqual(bounds.right);
    }
  },
};
