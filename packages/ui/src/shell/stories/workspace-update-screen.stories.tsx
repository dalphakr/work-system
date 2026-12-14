import type { Meta, StoryObj } from "@storybook/react-vite";
import { cn } from "@work-system/ui/lib/utils";
import {
  FrameUpdateNotice,
  WorkspaceUpdateScreen,
  type WorkspaceUpdateScreenProps,
} from "@work-system/ui/shell/workspace-update-screen";
import { type ReactNode, useId } from "react";
import { expect, fn, within } from "storybook/test";

const meta = {
  title: "Shell/Workspace Update Screen",
  component: WorkspaceUpdateScreen,
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div className="flex h-dvh min-w-0 flex-col bg-background">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof WorkspaceUpdateScreen>;

export default meta;

type WorkspaceStory<State extends WorkspaceUpdateScreenProps["state"]> =
  StoryObj<Extract<WorkspaceUpdateScreenProps, { state: State }>>;

const workspaceName = "TeamName";

export const Downloading: WorkspaceStory<"downloading"> = {
  args: { state: "downloading", workspaceName },
  play: async ({ canvas, args }) => {
    await expect(
      canvas.getByRole("heading", { level: 1, name: "Update Work System" }),
    ).toBeVisible();
    await expect(
      canvas.getByText(
        `${args.workspaceName} needs a newer version of the app.`,
      ),
    ).toBeVisible();
    const progress = canvas.getByText("Downloading update…");
    await expect(progress).toBeVisible();
    await expect(progress.closest('[aria-live="polite"]')).toBeInTheDocument();
    await expect(canvas.queryByRole("button")).not.toBeInTheDocument();
  },
};

export const Ready: WorkspaceStory<"ready"> = {
  args: { state: "ready", workspaceName, onRestart: fn() },
  play: async ({ canvas, args, userEvent }) => {
    const restart = canvas.getByRole("button", { name: "Restart to update" });
    await userEvent.tab();
    await expect(restart).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(args.onRestart).toHaveBeenCalledTimes(1);
  },
};

export const DownloadFailed: WorkspaceStory<"download-failed"> = {
  args: { state: "download-failed", workspaceName, onRetry: fn() },
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent(
      "Couldn't download the update.",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Try again" }));
    await expect(args.onRetry).toHaveBeenCalledTimes(1);
  },
};

export const BackingUp: WorkspaceStory<"backing-up"> = {
  args: { state: "backing-up", workspaceName },
};
export const CheckingUpdate: WorkspaceStory<"checking-update"> = {
  args: { state: "checking-update", workspaceName },
};
export const PreflightFailed: WorkspaceStory<"backup-failed"> = {
  args: {
    state: "backup-failed",
    workspaceName,
    failureStage: "preflight",
    failureReason: "The trial server did not start.",
    onRetry: fn(),
  },
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent(
      "Couldn't start the new version.",
    );
    await expect(canvas.getByRole("alert")).toHaveTextContent(
      "The trial server did not start.",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Try again" }));
    await expect(args.onRetry).toHaveBeenCalledTimes(1);
  },
};
export const InstallFailed: WorkspaceStory<"install-failed"> = {
  args: { state: "install-failed", workspaceName, onDownloadInstaller: fn() },
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent(
      "Couldn't install the update. Download the installer and replace the app.",
    );
    await userEvent.click(
      canvas.getByRole("button", { name: "Download installer" }),
    );
    await expect(args.onDownloadInstaller).toHaveBeenCalledTimes(1);
  },
};

export const ServerUpdateRequired: WorkspaceStory<"server-update-required"> = {
  args: { state: "server-update-required" },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("heading", {
        level: 1,
        name: "This workspace needs a server update",
      }),
    ).toBeVisible();
    await expect(
      canvas.getByText("Ask a workspace admin to update the server."),
    ).toBeVisible();
    await expect(canvas.queryByRole("button")).not.toBeInTheDocument();
  },
};

export const MissingFrame: StoryObj<typeof FrameUpdateNotice> = {
  args: { onReload: fn() },
  render: (args) => <FrameUpdateNotice {...args} />,
  play: async ({ canvas, args, userEvent }) => {
    await expect(
      canvas.getByRole("heading", {
        level: 2,
        name: "A new version is available",
      }),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Reload" }));
    await expect(args.onReload).toHaveBeenCalledTimes(1);
  },
};

const widths = [
  { pixels: 480, className: "w-120" },
  { pixels: 710, className: "w-177.5" },
  { pixels: 1424, className: "w-356" },
];

function WidthExamples({ children }: { children: ReactNode }) {
  const captionId = useId();
  return (
    <div className="flex min-h-0 flex-1 flex-col items-start gap-4 overflow-auto bg-sidebar p-4">
      {widths.map(({ pixels, className }) => (
        <figure
          key={pixels}
          aria-labelledby={`${captionId}-${pixels}`}
          className={cn("shrink-0", className)}
        >
          <figcaption
            id={`${captionId}-${pixels}`}
            className="mb-1 text-xs text-muted-foreground"
          >
            {pixels} px
          </figcaption>
          <div className="flex h-80 min-w-0 flex-col bg-background">
            {children}
          </div>
        </figure>
      ))}
    </div>
  );
}

async function checkWidths(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  for (const { pixels } of widths) {
    const figure = canvas.getByRole("figure", { name: `${pixels} px` });
    const frame = figure.getBoundingClientRect();
    await expect(frame.width).toBe(pixels);
    const contents = within(figure);
    for (const element of [
      contents.getByRole("heading"),
      contents.getByRole("button"),
      ...figure.querySelectorAll(
        "[data-slot='empty-description'], [data-slot='alert-description']",
      ),
    ]) {
      await expect(element.scrollWidth).toBeLessThanOrEqual(
        element.clientWidth,
      );
      const bounds = element.getBoundingClientRect();
      await expect(bounds.top).toBeGreaterThanOrEqual(frame.top);
      await expect(bounds.left).toBeGreaterThanOrEqual(frame.left);
      await expect(bounds.right).toBeLessThanOrEqual(frame.right);
      await expect(bounds.bottom).toBeLessThanOrEqual(frame.bottom);
    }
  }
}

/** The longest recovery message and an unbroken 50-character workspace name (02 A-04). */
export const WorkspaceWidths: WorkspaceStory<"install-failed"> = {
  args: {
    state: "install-failed",
    workspaceName: workspaceName.padEnd(50, "W"),
    onDownloadInstaller: fn(),
  },
  render: (args) => (
    <WidthExamples>
      <WorkspaceUpdateScreen {...args} />
    </WidthExamples>
  ),
  play: ({ canvasElement }) => checkWidths(canvasElement),
};

export const FrameWidths: StoryObj<typeof FrameUpdateNotice> = {
  args: { onReload: fn() },
  render: (args) => (
    <WidthExamples>
      <FrameUpdateNotice {...args} />
    </WidthExamples>
  ),
  play: ({ canvasElement }) => checkWidths(canvasElement),
};
