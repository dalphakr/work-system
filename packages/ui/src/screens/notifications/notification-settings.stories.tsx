import type { Meta, StoryObj } from "@storybook/react-vite";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import {
  SettingsDialogContent,
  type SettingsSection,
} from "@work-system/ui/screens/settings/settings-dialog";
import { useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";
import {
  ConversationNotifications,
  conversationSummary,
  type NotificationConversation,
  useConversationPage,
} from "./conversation-notifications";
import type { BannerPermission } from "./device-settings";
import {
  type BannerSetting,
  NotificationSettings,
  type NotificationSettingsProps,
} from "./notification-settings";

const meta = {
  title: "Screens/Settings/Notifications",
  component: NotificationSettings,
  parameters: { layout: "fullscreen" },
  render: (args) => <SettingsWithNotifications {...args} />,
} satisfies Meta<typeof NotificationSettings>;

export default meta;
type Story = StoryObj<typeof meta>;

const example: NotificationConversation[] = [
  {
    id: "1",
    kind: "channel",
    name: "Announcements",
    project: "Workspace",
    level: "mentions",
  },
  {
    id: "2",
    kind: "channel",
    name: "General",
    project: "Workspace",
    level: "all",
  },
  {
    id: "3",
    kind: "channel",
    name: "Launch",
    project: "Spring Sale",
    level: "all",
  },
  {
    id: "4",
    kind: "channel",
    name: "Creative",
    project: "Spring Sale",
    level: "mentions",
  },
  {
    id: "5",
    kind: "channel",
    name: "Budget",
    project: "Spring Sale",
    level: "muted",
  },
  {
    id: "6",
    kind: "channel",
    name: "Launch",
    project: "Website",
    level: "muted",
  },
  {
    id: "7",
    kind: "channel",
    name: "Design",
    project: "Website",
    level: "mentions",
  },
  { id: "8", kind: "dm", name: "Alex", level: "all" },
  { id: "9", kind: "dm", name: "Mina", level: "muted" },
  { id: "10", kind: "group", name: "James, Mina, Sam", level: "all" },
  { id: "11", kind: "dm", name: "Sam", level: "all" },
];

interface ExampleProps extends NotificationSettingsProps {
  browser?: boolean;
  permission?: BannerPermission;
  quiet?: boolean;
  empty?: boolean;
  failDevice?: boolean;
  failConversation?: boolean;
}

function Example({
  value,
  saveState,
  onValueChange,
  browser,
  permission = "granted",
  quiet,
  empty,
  failDevice,
  failConversation,
}: ExampleProps) {
  const page = useConversationPage();
  const [banner, setBanner] = useState<BannerSetting>(value);
  const [save, setSave] = useState(saveState);
  const [status, setStatus] = useState(permission);
  const [fail, setFail] = useState(failDevice);
  const [preferences, setPreferences] = useState({
    pauseUntil: 0,
    quietHours: !!quiet,
    quietStart: "22:00",
    quietEnd: "08:00",
    sound: false,
    previews: true,
    dockBadge: true,
  });
  const [rows, setRows] = useState<NotificationConversation[]>(() =>
    empty
      ? []
      : example.map((item) =>
          failConversation && item.id === "6"
            ? { ...item, failed: "mentions" }
            : item,
        ),
  );
  if (page.active)
    return (
      <ConversationNotifications
        conversations={rows}
        onLevelChange={(id, level) =>
          setRows(
            rows.map((item) =>
              item.id === id ? { ...item, level, failed: undefined } : item,
            ),
          )
        }
      />
    );
  return (
    <NotificationSettings
      value={banner}
      saveState={save}
      onValueChange={(next) => {
        onValueChange?.(next);
        setBanner(next);
        setSave(undefined);
      }}
      conversations={{ ...page, summary: conversationSummary(rows) }}
      device={{
        workspace: "TeamName",
        account: "jinsu-choi",
        client: browser ? "browser" : "mac",
        permission: status,
        soundAvailable: !browser,
        onAllow: () => setStatus("granted"),
        onOpenSystemSettings: () => setStatus("granted"),
        preferences,
        update: (patch) => {
          if (fail) {
            setFail(false);
            return false;
          }
          setPreferences((current) => ({ ...current, ...patch }));
          return true;
        },
      }}
    />
  );
}

function SettingsWithNotifications(props: ExampleProps) {
  const [section, setSection] = useState<SettingsSection>("notifications");
  return (
    <div className="h-screen w-screen bg-background">
      <Dialog open>
        <SettingsDialogContent
          section={section}
          onSectionChange={setSection}
          canManageWorkspace
          showArchivedDatabases
          showWorkspaceServer
        >
          {section === "notifications" && <Example {...props} />}
        </SettingsDialogContent>
      </Dialog>
    </div>
  );
}

export const Default: Story = { args: { value: "all" } };
export const Saving: Story = {
  args: { value: "mentions_replies_dms", saveState: { state: "saving" } },
};
export const SaveFailed: Story = {
  args: {
    value: "all",
    saveState: { state: "error", attemptedValue: "off" },
    onValueChange: fn(),
  },
};
export const DesktopPermissionOff: Story = {
  ...Default,
  render: (args) => <SettingsWithNotifications {...args} permission="denied" />,
};
export const DesktopPermissionOffAndSaveFailed: Story = {
  ...SaveFailed,
  render: DesktopPermissionOff.render,
};
export const DesktopUndecided: Story = {
  ...Default,
  render: (args) => (
    <SettingsWithNotifications {...args} permission="undecided" />
  ),
};
export const BrowserBlocked: Story = {
  ...Default,
  render: (args) => (
    <SettingsWithNotifications {...args} browser permission="denied" />
  ),
};
export const BrowserUndecided: Story = {
  ...Default,
  render: (args) => (
    <SettingsWithNotifications {...args} browser permission="undecided" />
  ),
};
export const BrowserUnavailable: Story = {
  ...Default,
  render: (args) => (
    <SettingsWithNotifications {...args} browser permission="unavailable" />
  ),
};
export const QuietHours: Story = {
  ...Default,
  render: (args) => <SettingsWithNotifications {...args} quiet />,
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

async function openConversations(canvasElement: HTMLElement) {
  const dialog = within(
    await within(canvasElement.ownerDocument.body).findByRole("dialog"),
  );
  await userEvent.click(
    dialog.getByRole("button", { name: "Choose for each conversation" }),
  );
  return dialog;
}

export const Conversations: Story = {
  ...Default,
  play: async ({ canvasElement }) => {
    const dialog = await openConversations(canvasElement);
    await expect(dialog.getByRole("searchbox")).toHaveFocus();
    await userEvent.type(dialog.getByRole("searchbox"), "Website");
    await expect(
      dialog.getByRole("combobox", {
        name: "Notifications for #Launch in Website",
      }),
    ).toHaveTextContent("Mute");
    await expect(dialog.queryByText("Spring Sale")).not.toBeInTheDocument();
  },
};
export const EmptyConversations: Story = {
  ...Default,
  render: (args) => <SettingsWithNotifications {...args} empty />,
  play: async ({ canvasElement }) => {
    const dialog = await openConversations(canvasElement);
    await expect(dialog.queryByRole("searchbox")).not.toBeInTheDocument();
  },
};
export const ConversationFailure: Story = {
  ...Default,
  render: (args) => <SettingsWithNotifications {...args} failConversation />,
  play: async ({ canvasElement }) => {
    const dialog = await openConversations(canvasElement);
    await expect(dialog.getByRole("alert")).toHaveTextContent(
      "Couldn't update notifications.",
    );
  },
};
export const DeviceFailure: Story = {
  ...Default,
  render: (args) => <SettingsWithNotifications {...args} failDevice />,
  play: async ({ canvasElement }) => {
    const dialog = within(
      await within(canvasElement.ownerDocument.body).findByRole("dialog"),
    );
    const sound = dialog.getByRole("switch", { name: "Play a sound" });
    await userEvent.click(sound);
    await expect(sound).not.toBeChecked();
    await expect(dialog.getByRole("alert")).toHaveTextContent(
      "Couldn't save this setting on this Mac.",
    );
  },
};
