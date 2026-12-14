import type { Meta, StoryObj } from "@storybook/react-vite";
import { AttachmentTabHeader } from "@work-system/ui/patterns/plugin/plugin-attachment-tab";
import { PluginFileTabBody } from "@work-system/ui/patterns/plugin/plugin-file-tab-body";
import { TabFrame } from "@work-system/ui/shell/tab-frame";
import { expect, fn, within } from "storybook/test";

type Args = {
  state: "too-large" | "no-preview" | "error";
  onDownload: () => void;
  onRetry: () => void;
  narrow: boolean;
};

function AttachmentState({ state, onDownload, onRetry, narrow }: Args) {
  const name = state === "no-preview" ? "design.sketch" : "guide.pdf";
  return (
    <div
      className={
        narrow
          ? "mx-auto flex h-screen w-full max-w-120 flex-col"
          : "flex h-screen flex-col"
      }
    >
      <TabFrame>
        <PluginFileTabBody
          access="read-only"
          resource="attachment"
          source="remote"
          path={name}
          viewKey={name}
          narrow={narrow}
          header={
            <AttachmentTabHeader
              layout={narrow ? "drawer" : "wide"}
              path={["Project A", "general"]}
              name={name}
              onDownload={onDownload}
              onOpenThread={fn()}
              onCopyLink={fn()}
            />
          }
          readOnlyContent={
            state === "error"
              ? { kind: state, onRetry }
              : {
                  kind: state,
                  size: state === "too-large" ? 64 * 1024 * 1024 : 245 * 1024,
                  onDownload,
                }
          }
        />
      </TabFrame>
    </div>
  );
}

const meta = {
  title: "Screens/Plugin/Attachment states",
  parameters: { layout: "fullscreen" },
  component: AttachmentState,
  args: { state: "too-large", onDownload: fn(), onRetry: fn(), narrow: false },
} satisfies Meta<typeof AttachmentState>;
export default meta;
type Story = StoryObj<typeof meta>;

export const TooLarge: Story = {
  play: async ({ canvas, args, userEvent }) => {
    const body = within(canvas.getByRole("status"));
    await expect(
      body.getByText("This file is too large to preview"),
    ).toBeVisible();
    await userEvent.click(body.getByRole("button", { name: "Download" }));
    await expect(args.onDownload).toHaveBeenCalledTimes(1);
  },
};

export const RestoredWithoutViewer: Story = {
  args: { state: "no-preview", narrow: true },
  play: async ({ canvas, args, userEvent }) => {
    const body = within(canvas.getByRole("status"));
    await expect(body.getByText("No preview available")).toBeVisible();
    await expect(args.onDownload).not.toHaveBeenCalled();
    await expect(
      canvas.queryByRole("button", { name: /GitHub|Comments|Connect/ }),
    ).toBeNull();
    await userEvent.click(body.getByRole("button", { name: "Download" }));
    await expect(args.onDownload).toHaveBeenCalledTimes(1);
  },
};

export const LoadError: Story = {
  args: { state: "error", narrow: true },
  play: async ({ canvas, args, userEvent }) => {
    const body = within(canvas.getByRole("status"));
    await expect(body.getByText("Couldn't load this file.")).toBeVisible();
    await userEvent.click(body.getByRole("button", { name: "Try again" }));
    await expect(args.onRetry).toHaveBeenCalledTimes(1);
  },
};
