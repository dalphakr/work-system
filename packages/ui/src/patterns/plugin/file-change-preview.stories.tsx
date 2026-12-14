import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn } from "storybook/test";
import { FileEmbedChip } from "./app-chip";
import { type CrmCompany, CrmCompanyPreview } from "./crm-example";
import {
  FileChangePreview,
  type FileChangePreviewSide,
} from "./file-change-preview";
import { companyIcon, crmPlugin, hanbit, mediaPlugin } from "./plugin.fixtures";
import { flowSvg } from "./svg-change.fixtures";

// 07 커스텀 파일과 일반 파일의 변경 비교: Before and After under a changed
// file's header. The plugin draws each Preview in its iframe.

/** 한빛.company at the merge base, before B changed the status and added a contact. */
const hanbitBefore: CrmCompany = {
  ...hanbit,
  status: "Lead",
  contacts: hanbit.contacts.slice(0, 1),
};

function crmPreview(company: CrmCompany): FileChangePreviewSide {
  return {
    content: { state: "ready", height: 64 },
    view: <CrmCompanyPreview company={company} />,
  };
}

/** Stands in for the Media Preview of one version of flow.svg. */
function svgPreview(src: string): FileChangePreviewSide {
  return {
    content: { state: "ready", height: 160 },
    view: (
      <div className="flex h-40 items-center justify-center bg-muted">
        <img src={src} alt="" className="max-h-full" />
      </div>
    ),
  };
}

const chip: FileChangePreviewSide = {
  content: {
    state: "chip",
    chip: (
      <FileEmbedChip
        resource="project"
        frame="main"
        path={hanbit.path}
        icon={companyIcon}
        onOpen={fn()}
        onLongPress={fn()}
      />
    ),
  },
};

const meta = {
  title: "Patterns/Plugin/File Change Preview",
  component: FileChangePreview,
  parameters: { layout: "padded" },
  args: {
    plugin: crmPlugin,
    frame: "main",
    before: crmPreview(hanbitBefore),
    after: crmPreview(hanbit),
    onOpen: fn(),
    onLongPress: fn(),
    className: "w-310.5",
  },
  decorators: [
    (Story) => (
      <div className="w-fit rounded-lg border">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof FileChangePreview>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A Diff area from 900px: Before and After side by side. A click opens the compare tab. */
export const SideBySide: Story = {
  play: async ({ canvas, args, userEvent }) => {
    await userEvent.click(
      canvas.getByRole("button", { name: "Compare Before and After: After" }),
    );
    await expect(args.onOpen).toHaveBeenCalledWith("default");
  },
};

/** A Diff area under 900px, such as a split tab: After under Before. */
export const Stacked710: Story = {
  name: "Stacked (710px)",
  args: { className: "w-177.5" },
};

export const Stacked480: Story = {
  name: "Stacked (480px)",
  args: { className: "w-120" },
};

/** Added: After only, in its column. A click opens that version (PD-57). */
export const Added: Story = {
  args: { before: undefined },
  play: async ({ canvas }) => {
    await expect(canvas.queryByText("Before")).toBeNull();
    await expect(
      canvas.getByRole("button", { name: "Open this version: After" }),
    ).toBeVisible();
  },
};

/** Deleted: Before only. */
export const Deleted: Story = { args: { after: undefined } };

/** The type has no Preview (P-060): a file chip in both places (PD-56). */
export const NoPreview: Story = { args: { before: chip, after: chip } };

export const Loading: Story = {
  args: {
    before: { ...crmPreview(hanbitBefore), content: { state: "loading" } },
    after: { ...crmPreview(hanbit), content: { state: "loading" } },
  },
};

/** One side failed to load: the widget's error line with Try again. */
export const LoadError: Story = {
  args: { after: { content: { state: "error", onRetry: fn() } } },
};

/** One version is over the size limit (CF-22). */
export const TooLarge: Story = {
  args: { after: { content: { state: "too-large" } } },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("This file is too large to preview"),
    ).toBeVisible();
  },
};

/** An SVG: Media's Preview of each version. Its text diff stays folded below (PD-59). */
export const Svg: Story = {
  name: "SVG",
  args: {
    plugin: mediaPlugin,
    before: svgPreview(flowSvg.before.src),
    after: svgPreview(flowSvg.after.src),
  },
};

/**
 * No local folder on this device, and the server can't preview the file:
 * one line in place of both Previews (CF-26, PD-64).
 */
export const NeedsLocalFolder: Story = {
  args: { needsLocalFolder: true, onLinkFolder: fn() },
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.queryByText("Before")).toBeNull();
    await userEvent.click(
      canvas.getByRole("button", { name: "Link local folder" }),
    );
    await expect(args.onLinkFolder).toHaveBeenCalledOnce();
  },
};

/** A device plugin with the local runtime disconnected: the same lines as a widget. */
export const RuntimeDisconnected: Story = {
  args: {
    before: { content: { state: "runtime-disconnected" } },
    after: { content: { state: "runtime-disconnected" } },
  },
};
