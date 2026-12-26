import type { Meta, StoryObj } from "@storybook/react-vite";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import {
  SettingsDialogContent,
  type SettingsSection,
} from "@work-system/ui/screens/settings/settings-dialog";
import { useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";

import {
  type BannerPermission,
  type BannerSetting,
  NotificationSettings,
  type NotificationSettingsProps,
} from "./notification-settings";

// The Notifications section of the settings Dialog (05 설정의 Notifications, NS-04).
// The Dialog comes from the settings screens.

const meta = {
  title: "Screens/Settings/Notifications",
  component: NotificationSettings,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof NotificationSettings>;

export default meta;
type Story = StoryObj<typeof meta>;

function SettingsWithNotifications({
  permission,
  value = "all",
  saveState,
  onValueChange,
}: Partial<NotificationSettingsProps> & { permission: BannerPermission }) {
  const [section, setSection] = useState<SettingsSection>("notifications");
  const [banner, setBanner] = useState<BannerSetting>(value);
  const [save, setSave] = useState(saveState);
  return (
    <div className="h-screen w-screen bg-background">
      <Dialog open>
        <SettingsDialogContent
          section={section}
          onSectionChange={setSection}
          canManageWorkspace
        >
          {section === "notifications" && (
            <NotificationSettings
              value={banner}
              saveState={save}
              onValueChange={(next) => {
                onValueChange?.(next);
                setBanner(next);
                setSave(undefined);
              }}
              permission={permission}
            />
          )}
        </SettingsDialogContent>
      </Dialog>
    </div>
  );
}

/** All notifications is the default (05 NS-04). Choosing saves at once. */
export const Default: Story = {
  args: { value: "all" },
  render: () => <SettingsWithNotifications permission="granted" />,
};

/** The desktop app is turned off in System Settings. */
export const DesktopPermissionOff: Story = {
  args: { value: "all" },
  render: () => <SettingsWithNotifications permission="desktop-denied" />,
};

export const Saving: Story = {
  args: { value: "mentions_replies_dms", saveState: { state: "saving" } },
  render: (args) => (
    <SettingsWithNotifications {...args} permission="granted" />
  ),
};

/** The last saved value stays selected. Retry saves the failed choice. */
export const SaveFailed: Story = {
  args: {
    value: "all",
    saveState: { state: "error", attemptedValue: "off" },
    onValueChange: fn(),
  },
  render: (args) => (
    <SettingsWithNotifications {...args} permission="granted" />
  ),
};

export const DesktopPermissionOffAndSaveFailed: Story = {
  ...SaveFailed,
  render: (args) => (
    <SettingsWithNotifications {...args} permission="desktop-denied" />
  ),
};

export const RetrySave: Story = {
  ...SaveFailed,
  play: async ({ canvasElement, args }) => {
    const dialog = within(
      await within(canvasElement.ownerDocument.body).findByRole("dialog"),
    );
    await expect(
      dialog.getByRole("radio", { name: "All notifications" }),
    ).toBeChecked();
    await userEvent.click(dialog.getByRole("button", { name: "Try again" }));
    await expect(args.onValueChange).toHaveBeenCalledWith("off");
    await expect(dialog.getByRole("radio", { name: "Nothing" })).toBeChecked();
    await expect(
      dialog.queryByRole("button", { name: "Try again" }),
    ).not.toBeInTheDocument();
  },
};
