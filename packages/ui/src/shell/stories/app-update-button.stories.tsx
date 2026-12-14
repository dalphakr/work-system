import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "@work-system/ui/components/ui/button";
import {
  AppUpdateAnnouncement,
  AppUpdateButton,
  type AppUpdateButtonProps,
  type AppUpdateReady,
} from "@work-system/ui/shell/app-update-button";
import { StrictMode, useState } from "react";
import { expect, fn, waitFor, within } from "storybook/test";

const meta = {
  title: "Shell/App Update Button",
  component: AppUpdateButton,
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div className="flex min-h-dvh flex-wrap content-center items-center gap-2 bg-sidebar p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AppUpdateButton>;

export default meta;
type Story = StoryObj<typeof meta>;

const desktop = {
  version: "0.1.1",
  onRestart: fn(),
  onLater: fn(),
} satisfies AppUpdateReady;

const triggerName = "Update Work System";
const desktopTitle = "Update ready";
const desktopDescription = "Restart Work System to update to 0.1.1.";

export const DesktopPopover: Story = {
  args: { update: desktop, side: "top" },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body);
    const trigger = canvas.getByRole("button", { name: triggerName });
    await userEvent.click(trigger);
    const popup = await page.findByRole("dialog", { name: desktopTitle });
    await expect(popup).toHaveAccessibleDescription(desktopDescription);
    await userEvent.click(within(popup).getByRole("button", { name: "Later" }));
    await expect(desktop.onLater).toHaveBeenCalledTimes(1);
    await expect(desktop.onRestart).not.toHaveBeenCalled();
    await waitFor(() => expect(trigger).toHaveFocus());
    await userEvent.keyboard("{Enter}");
    await waitFor(() =>
      expect(page.getByRole("button", { name: "Restart now" })).toHaveFocus(),
    );
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
    await userEvent.keyboard("{Enter}");
    await waitFor(() =>
      expect(page.getByRole("dialog", { name: desktopTitle })).toBeVisible(),
    );
  },
};

function UpdateWithToast(props: AppUpdateButtonProps) {
  return (
    <StrictMode>
      <AppUpdateAnnouncement update={props.update} />
      <AppUpdateButton {...props} />
    </StrictMode>
  );
}

export const UpdateButtonMenu: Story = {
  args: { update: desktop },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const trigger = canvas.getByRole("button", { name: triggerName });
    trigger.focus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    const menu = await within(canvasElement.ownerDocument.body).findByRole(
      "menu",
    );
    await waitFor(() =>
      expect(
        within(menu).getByRole("menuitem", { name: "Show update" }),
      ).toBeVisible(),
    );
  },
};

export const DesktopToast: Story = {
  args: { update: desktop },
  render: (props) => <UpdateWithToast {...props} />,
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body);
    const toast = await page.findByRole("dialog", { name: desktopTitle });
    await expect(toast).toHaveAccessibleDescription(desktopDescription);
    await expect(
      within(toast).getByRole("button", { name: "Restart now" }),
    ).toBeVisible();
    await expect(
      within(toast).getByRole("button", { name: "Later" }),
    ).toBeVisible();
    await userEvent.hover(toast);
  },
};

function ReleaseChanges({ update }: AppUpdateButtonProps) {
  const [visible, setVisible] = useState(false);
  const [next, setNext] = useState(false);
  const ready: AppUpdateReady = {
    ...update,
    version: next ? "0.1.2" : update.version,
  };

  return (
    <StrictMode>
      <AppUpdateAnnouncement update={ready} visible={visible} />
      {visible && <AppUpdateButton update={ready} />}
      <Button variant="outline" onClick={() => setVisible(!visible)}>
        {visible ? "Collapse sidebar" : "Expand sidebar"}
      </Button>
      <Button variant="outline" onClick={() => setNext(!next)}>
        {next ? "Previous release" : "Next release"}
      </Button>
    </StrictMode>
  );
}

export const DesktopReleaseChanges: Story = {
  args: { update: { ...desktop, onRestart: fn(), onLater: fn() } },
  render: (props) => <ReleaseChanges {...props} />,
  play: async ({ args: { update }, canvas, canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body);
    const title = desktopTitle;
    const toast = () => page.queryByRole("dialog", { name: title });
    const toggle = (name: string) =>
      userEvent.click(canvas.getByRole("button", { name }));

    await expect(toast()).not.toBeInTheDocument();
    await toggle("Expand sidebar");
    const first = await page.findByRole("dialog", { name: title });
    await toggle("Collapse sidebar");
    await expect(toast()).toBe(first);
    await toggle("Expand sidebar");
    await expect(toast()).toBe(first);

    await userEvent.click(within(first).getByRole("button", { name: "Later" }));
    await expect(update.onLater).toHaveBeenCalledTimes(1);
    await expect(update.onRestart).not.toHaveBeenCalled();
    await waitFor(() => expect(toast()).not.toBeInTheDocument());
    await expect(
      canvas.getByRole("button", { name: triggerName }),
    ).toBeVisible();
    await toggle("Collapse sidebar");
    await toggle("Expand sidebar");
    await expect(toast()).not.toBeInTheDocument();

    await toggle("Next release");
    const next = await page.findByRole("dialog", { name: title });
    await userEvent.click(
      within(next).getByRole("button", { name: "Restart now" }),
    );
    await expect(update.onRestart).toHaveBeenCalledTimes(1);
    await toggle("Previous release");
    await expect(toast()).not.toBeInTheDocument();
  },
};
