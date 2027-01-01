import type { Meta, StoryObj } from "@storybook/react-vite";
import { AlertDialog } from "@work-system/ui/components/ui/alert-dialog";
import { Button } from "@work-system/ui/components/ui/button";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { formatExactDateTime } from "@work-system/ui/lib/date-time";
import {
  AccountMenuContent,
  SignOutDialogContent,
} from "@work-system/ui/patterns/account/account-menu";
import {
  RemoveWorkspaceDialogContent,
  UpdateServerAddressDialogContent,
  WorkspaceMenuContent,
  type WorkspaceRegistration,
} from "@work-system/ui/patterns/account/workspace-menu";
import { AccountGitHubSettings } from "@work-system/ui/patterns/github/account-github-settings";
import {
  AppAddressesExample,
  jinsuGitHub,
  longWorkspaceAddress,
  memberConnections,
  organizationInstallation,
  WebhookExample,
  webhookUrl,
} from "@work-system/ui/patterns/github/github.fixtures";
import { WorkspaceGitHubSettings } from "@work-system/ui/patterns/github/workspace-github-settings";
import {
  replicaDatabase,
  warehouseDatabase,
} from "@work-system/ui/patterns/structured-data/structured-data.fixtures";
import {
  type BannerSetting,
  NotificationSettings,
} from "@work-system/ui/screens/notifications/notification-settings";
import { useState } from "react";
import { expect, userEvent, within } from "storybook/test";
import { AboutSettings, type AboutSettingsProps } from "./about-settings";
import {
  ChangeEmailDialogContent,
  ChangePasswordDialogContent,
  ProfileSettings,
  type SessionRowData,
  type SessionsContent,
  SessionsSettings,
  SignInSettings,
} from "./account-settings";
import {
  NavigationSettingsContent,
  type NavigationSettingsContentProps,
} from "./navigation-settings";
import { AppearanceSettings, type TabListLayout } from "./preference-settings";
import { RecordingSettings } from "./recording-settings";
import { ServerSettings, type ServerSettingsProps } from "./server-settings";
import { SettingsDialogContent, type SettingsSection } from "./settings-dialog";
import {
  type ArchivedDatabasesContent,
  ArchivedDatabasesSettings,
  type ArchivedDatabasesSettingsProps,
  WorkspaceGeneralSettings,
} from "./workspace-settings";

const meta = {
  title: "Screens/Settings",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const exampleNow = new Date("2026-11-19T09:00:00+09:00");
const hoursAgo = (hours: number) =>
  new Date(exampleNow.getTime() - hours * 3_600_000).toISOString();

const exampleSessions: SessionRowData[] = [
  {
    id: "macbook",
    client: "desktop",
    deviceName: "Jinsu's MacBook Pro",
    lastUsedAt: hoursAgo(0),
    current: true,
  },
  {
    id: "chrome",
    client: "web",
    deviceName: "Chrome on macOS",
    lastUsedAt: hoursAgo(3),
    current: false,
  },
  {
    id: "mac-mini",
    client: "desktop",
    deviceName: "Mac mini",
    lastUsedAt: hoursAgo(50),
    current: false,
  },
];

const exampleArchivedDatabases = [warehouseDatabase, replicaDatabase].map(
  ({ name, displayName, visibility }) => ({
    id: `rdb-${name}`,
    name,
    displayName,
    visibility,
  }),
);

const archivedDatabasesReady: ArchivedDatabasesContent = {
  state: "ready",
  databases: exampleArchivedDatabases,
};

type ServerExample = Partial<
  Omit<ServerSettingsProps, "localNetwork" | "publicAddress">
> & {
  localNetwork?: Partial<ServerSettingsProps["localNetwork"]>;
  publicAddress?: Partial<ServerSettingsProps["publicAddress"]>;
};

/** The host Mac's server settings (02 A-60~A-62), with the draft and the switch kept in state. */
function ServerSection({ example }: { example: ServerExample }) {
  const [allowed, setAllowed] = useState(example.localNetwork?.allowed ?? true);
  const [copied, setCopied] = useState<string>();
  const [draft, setDraft] = useState(
    example.publicAddress?.draft ?? example.publicAddress?.saved ?? "",
  );
  const addresses = example.localNetwork?.addresses ?? [
    "http://studio-mac.local:43123",
    "http://192.168.0.24:43123",
  ];
  return (
    <ServerSettings
      status="running"
      onRestart={() => {}}
      shareAddress={allowed ? (addresses[0] ?? null) : null}
      onCopy={setCopied}
      copied={copied}
      {...example}
      localNetwork={{
        onAllowedChange: setAllowed,
        onRetry: () => {},
        ...example.localNetwork,
        allowed,
        addresses,
      }}
      publicAddress={{
        saved: null,
        onTest: () => {},
        onSave: () => {},
        onClear: () => {},
        ...example.publicAddress,
        draft,
        onDraftChange: setDraft,
      }}
    />
  );
}

type NavigationExample =
  | "defaults"
  | "long"
  | "failed"
  | "frame-failed"
  | "reset-failed"
  | "pending";
type ActionFor = NavigationSettingsContentProps["actionFor"];
type Area = Parameters<ActionFor>[0];
type Gesture = Parameters<ActionFor>[1];
type Action = ReturnType<ActionFor>;

// S-61 defaults for the fixture only. The app resolves its own saved preferences.
const main = {
  button: "newTab",
  thread: "split",
  link: "split",
  file: "split",
  longPress: "drawer",
} as const;
const left = { ...main, link: "newTab", file: "newTab" } as const;
const navigationDefaults: Record<Area, Record<Gesture, Action>> = {
  main,
  mainSplitLeft: left,
  mainSplitRight: { ...left, thread: "inPlace" },
  floating: { ...left, thread: "inPlace" },
  drawer: {
    button: "inPlace",
    thread: "inPlace",
    link: "inPlace",
    file: "inPlace",
    longPress: "none",
  },
};

function NavigationSection({ example }: { example: NavigationExample }) {
  const [sidebar, setSidebar] = useState<
    NavigationSettingsContentProps["sidebarMode"]
  >(example === "long" ? "tab_per_item" : "preview");
  const [outside, setOutside] =
    useState<NavigationSettingsContentProps["floatingClickOutside"]>(
      "keepOpen",
    );
  const [actions, setActions] = useState<
    Partial<Record<`${Area}.${Gesture}`, Action>>
  >(
    example === "long"
      ? {
          "main.thread": "floating",
          "mainSplitLeft.link": "floating",
          "drawer.button": "floating",
        }
      : example === "pending"
        ? { "main.thread": "floating" }
        : {},
  );
  const [error, setError] = useState<NavigationSettingsContentProps["error"]>(
    () => {
      const message = "Couldn't save this setting. Can't reach the server.";
      if (example === "failed") return { field: "sidebar-mode", message };
      if (example === "frame-failed")
        return { field: "mainSplitLeft.link", message };
      if (example === "reset-failed") {
        return {
          field: "reset",
          message:
            "Couldn't reset navigation settings. Can't reach the server.",
        };
      }
      return undefined;
    },
  );
  return (
    <NavigationSettingsContent
      sidebarMode={sidebar}
      floatingClickOutside={outside}
      actionFor={(area, gesture) =>
        actions[`${area}.${gesture}`] ?? navigationDefaults[area][gesture]
      }
      pending={example === "pending"}
      error={error}
      onChange={(edit) => {
        setError(undefined);
        switch (edit.field) {
          case "reset":
            setSidebar("preview");
            setOutside("keepOpen");
            setActions({});
            break;
          case "sidebar-mode":
            setSidebar(edit.value);
            break;
          case "floating-click-outside":
            setOutside(edit.value);
            break;
          default:
            setActions((previous) => ({
              ...previous,
              [edit.field]: edit.value,
            }));
        }
      }}
    />
  );
}

const aboutRelease = { version: "0.1.1681", build: "7e4aa0fdcc81" };
const appIconUrl = new URL(
  "../../../../../apps/web/public/work-system-mark.svg",
  import.meta.url,
).href;

function Section({
  navigation,
  section,
  canManageWorkspace,
  sessions,
  archivedDatabases,
  about,
  server,
}: {
  section: SettingsSection;
  navigation: NavigationExample;
  canManageWorkspace: boolean;
  sessions: SessionsContent;
  archivedDatabases: ArchivedDatabasesSettingsProps;
  about?: Partial<AboutSettingsProps>;
  server?: ServerExample;
}) {
  const [name, setName] = useState("Jinsu Choi");
  const [workspaceName, setWorkspaceName] = useState("TeamName");
  const [tabList, setTabList] = useState<TabListLayout>("horizontal");
  const [banner, setBanner] = useState<BannerSetting>("all");
  const [deleteAfterOrganizing, setDeleteAfterOrganizing] = useState(false);
  switch (section) {
    case "profile":
      return (
        <ProfileSettings
          name="Jinsu Choi"
          draftName={name}
          onDraftNameChange={setName}
        />
      );
    case "sign-in":
      return <SignInSettings email="jinsu@example.com" />;
    case "sessions":
      return <SessionsSettings content={sessions} now={exampleNow} />;
    case "navigation":
      return <NavigationSection example={navigation} />;
    case "appearance":
      return (
        <AppearanceSettings tabList={tabList} onTabListChange={setTabList} />
      );
    case "workspace-general":
      return (
        <WorkspaceGeneralSettings
          workspaceName="TeamName"
          draftName={workspaceName}
          onDraftNameChange={setWorkspaceName}
        />
      );
    case "archived-databases":
      return <ArchivedDatabasesSettings {...archivedDatabases} />;
    case "workspace-server":
      return <ServerSection example={server ?? {}} />;
    case "about":
      return (
        <AboutSettings
          appIconUrl={appIconUrl}
          app={aboutRelease}
          server={aboutRelease}
          {...about}
        />
      );
    case "recordings":
      return (
        <RecordingSettings
          platform="mac"
          settings={{
            state: { archive: { deleteAfterOrganizing, originals: [] } },
            setPreference: async (enabled) => {
              setDeleteAfterOrganizing(enabled);
              return true;
            },
            refresh: async () => {},
            select: () => {},
            cancel: () => {},
            confirm: async () => false,
          }}
        />
      );
    case "notifications":
      return <NotificationSettings value={banner} onValueChange={setBanner} />;
    case "github":
      return (
        <AccountGitHubSettings
          content={{ state: "ready", appInstalled: true, account: jinsuGitHub }}
          canManageWorkspace={canManageWorkspace}
        />
      );
    case "workspace-github":
      return (
        <WorkspaceGitHubSettings
          canManage={canManageWorkspace}
          accountType="organization"
          organization={organizationInstallation.account.login}
          appAddresses={canManageWorkspace && <AppAddressesExample verified />}
          webhookControls={<WebhookExample verified />}
          content={{
            state: "ready",
            app: { name: "Work System TeamName" },
            installations: [organizationInstallation],
            delivery: "webhooks",
            webhookUrl,
            webhookSecretConfigured: true,
            members: memberConnections,
          }}
        />
      );
  }
}

function Settings({
  initialSection = "profile",
  navigation = "defaults",
  canManageWorkspace = true,
  sessions = { state: "ready", sessions: exampleSessions },
  initialArchivedDatabases = archivedDatabasesReady,
  about,
  server,
}: {
  initialSection?: SettingsSection;
  navigation?: NavigationExample;
  canManageWorkspace?: boolean;
  sessions?: SessionsContent;
  initialArchivedDatabases?: ArchivedDatabasesContent;
  about?: Partial<AboutSettingsProps>;
  /** Shows Workspace › Server, as on the Mac that runs the integrated server. */
  server?: ServerExample;
}) {
  const [section, setSection] = useState(initialSection);
  const [archivedDatabases, setArchivedDatabases] = useState(
    initialArchivedDatabases,
  );
  function reconnect(databaseId: string) {
    setArchivedDatabases((current) => {
      if (current.state !== "ready") return current;
      return {
        state: "ready",
        databases: current.databases.filter(
          (database) => database.id !== databaseId,
        ),
      };
    });
  }
  return (
    <div className="h-screen w-screen bg-background">
      <Dialog open>
        <SettingsDialogContent
          section={section}
          onSectionChange={setSection}
          canManageWorkspace={canManageWorkspace}
          showArchivedDatabases
          showWorkspaceServer={server !== undefined}
        >
          <Section
            navigation={navigation}
            key={section}
            section={section}
            canManageWorkspace={canManageWorkspace}
            sessions={sessions}
            archivedDatabases={{
              content: archivedDatabases,
              onRetry: () => setArchivedDatabases(archivedDatabasesReady),
              onReconnect: reconnect,
            }}
            about={about}
            server={server}
          />
        </SettingsDialogContent>
      </Dialog>
    </div>
  );
}

export const Profile: Story = { render: () => <Settings /> };
/** A Member sees Workspace › GitHub but not General. */
export const ProfileAsMember: Story = {
  render: () => <Settings canManageWorkspace={false} />,
};
export const SignIn: Story = {
  render: () => <Settings initialSection="sign-in" />,
};
export const Sessions: Story = {
  render: () => <Settings initialSection="sessions" />,
};
export const SessionActivityTooltip: Story = {
  ...Sessions,
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body);
    const activity = page.getByText("3 hours ago");
    page.getByRole("button", { name: "Sign out Chrome on macOS" }).focus();
    await userEvent.tab({ shift: true });
    await expect(activity).toHaveFocus();
    const tooltip = await page.findByRole("tooltip");
    await expect(tooltip).toHaveTextContent(formatExactDateTime(hoursAgo(3)));
  },
};
export const SessionsLoading: Story = {
  render: () => (
    <Settings initialSection="sessions" sessions={{ state: "loading" }} />
  ),
};
export const SessionsLoadFailed: Story = {
  render: () => (
    <Settings initialSection="sessions" sessions={{ state: "error" }} />
  ),
};
export const Navigation: Story = {
  render: () => <Settings initialSection="navigation" />,
};
export const NavigationLongValues: Story = {
  parameters: {
    viewport: {
      options: {
        settingsWindow: {
          name: "Settings 800 × 720",
          styles: { width: "800px", height: "720px" },
          type: "desktop",
        },
      },
    },
  },
  globals: { viewport: { value: "settingsWindow", isRotated: false } },
  render: () => <Settings initialSection="navigation" navigation="long" />,
};
export const NavigationSaving: Story = {
  render: () => <Settings initialSection="navigation" navigation="pending" />,
};
export const NavigationSaveFailed: Story = {
  render: () => <Settings initialSection="navigation" navigation="failed" />,
};
export const NavigationFrameSaveFailed: Story = {
  render: () => (
    <Settings initialSection="navigation" navigation="frame-failed" />
  ),
};
export const NavigationFrameErrorAway: Story = {
  ...NavigationFrameSaveFailed,
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body);
    const failed = await page.findByRole("tab", {
      name: /First split frame.*has an error/,
    });
    await expect(failed).toHaveAttribute("aria-selected", "true");
    await expect(page.getByLabelText("Link")).toHaveAccessibleDescription(
      /Couldn't save this setting/,
    );
    await userEvent.click(page.getByRole("tab", { name: "Main frame" }));
    await expect(failed).toHaveAttribute("aria-selected", "false");
    await expect(failed).toHaveAccessibleName(/has an error/);
    await expect(page.queryByRole("alert")).not.toBeInTheDocument();
  },
};
export const NavigationResetFailed: Story = {
  render: () => (
    <Settings initialSection="navigation" navigation="reset-failed" />
  ),
};
export const NavigationRecovery: Story = {
  ...NavigationSaveFailed,
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body);
    const first = await page.findByLabelText("Open sidebar items");
    await expect(first).toHaveAccessibleDescription(
      /Couldn't save this setting/,
    );
    await userEvent.selectOptions(first, "current_tab");
    await expect(first).toHaveValue("current_tab");
    await expect(first).not.toHaveAttribute("aria-invalid");
    await userEvent.click(page.getByRole("tab", { name: "Drawer" }));
    const drawer = within(page.getByRole("tabpanel", { name: "Drawer" }));
    await expect(drawer.getByLabelText("Long press")).toBeDisabled();
    await userEvent.click(
      page.getByRole("button", { name: "Reset to defaults" }),
    );
    await expect(first).toHaveValue("preview");
  },
};
export const Appearance: Story = {
  render: () => <Settings initialSection="appearance" />,
};
export const WorkspaceGeneral: Story = {
  render: () => <Settings initialSection="workspace-general" />,
};
export const WorkspaceGitHub: Story = {
  render: () => <Settings initialSection="workspace-github" />,
};
export const ArchivedDatabases: Story = {
  render: () => <Settings initialSection="archived-databases" />,
};
export const ArchivedDatabasesLoading: Story = {
  render: () => (
    <Settings
      initialSection="archived-databases"
      initialArchivedDatabases={{ state: "loading" }}
    />
  ),
};
export const ArchivedDatabasesLoadFailed: Story = {
  render: () => (
    <Settings
      initialSection="archived-databases"
      initialArchivedDatabases={{ state: "error" }}
    />
  ),
};
export const ArchivedDatabasesEmpty: Story = {
  render: () => (
    <Settings
      initialSection="archived-databases"
      initialArchivedDatabases={{ state: "ready", databases: [] }}
    />
  ),
};
/** A workspace Member owns Analytics replica and cannot see the private Warehouse. */
export const ArchivedDatabasesNarrow: Story = {
  globals: { viewport: { value: "narrow", isRotated: false } },
  render: () => (
    <Settings
      initialSection="archived-databases"
      canManageWorkspace={false}
      initialArchivedDatabases={{
        state: "ready",
        databases: exampleArchivedDatabases.filter(
          (database) => database.name === replicaDatabase.name,
        ),
      }}
    />
  ),
};
export const ArchivedDatabasesRetryAndReconnect: Story = {
  ...ArchivedDatabasesLoadFailed,
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    const dialog = within(
      await page.findByRole("dialog", { name: "Settings" }),
    );
    await userEvent.click(dialog.getByRole("button", { name: "Try again" }));
    const replica = { name: `Reconnect ${replicaDatabase.displayName}` };
    const warehouse = { name: `Reconnect ${warehouseDatabase.displayName}` };
    await userEvent.click(await dialog.findByRole("button", replica));
    await expect(dialog.queryByRole("button", replica)).not.toBeInTheDocument();
    await expect(dialog.getByRole("button", warehouse)).toBeEnabled();
  },
};
/** About in the installed app and the browser (R-08, R-09, R-11). */
function renderAbout(about: Partial<AboutSettingsProps>) {
  return () => <Settings initialSection="about" about={about} server={{}} />;
}

const backupFailure = {
  update: "backup-failed",
  failureStage: "backup",
  failureReason: "There isn’t enough disk space to save a workspace backup.",
} satisfies Partial<AboutSettingsProps>;
const checkFailure = {
  update: "up-to-date",
  error: "Couldn't check for updates.",
} satisfies Partial<AboutSettingsProps>;

export const About: Story = { render: renderAbout({ update: "idle" }) };
export const AboutBrowser: Story = { render: renderAbout({}) };
export const AboutChecking: Story = {
  render: renderAbout({ update: "checking" }),
};
export const AboutUpToDate: Story = {
  render: renderAbout({ update: "up-to-date" }),
};
export const AboutDownloading: Story = {
  render: renderAbout({ update: "downloading" }),
};
export const AboutUpdateReady: Story = {
  render: renderAbout({ update: "ready" }),
};
export const AboutDownloadFailed: Story = {
  render: renderAbout({ update: "download-failed" }),
};
export const AboutRetryPending: Story = {
  render: renderAbout({ update: "download-failed", retrying: true }),
};
export const AboutRetryChecking: Story = {
  render: renderAbout({ update: "checking", retrying: true }),
};
export const AboutRetryDownloading: Story = {
  render: renderAbout({ update: "downloading", retrying: true }),
};
export const AboutBackingUp: Story = {
  render: renderAbout({ update: "backing-up" }),
};
export const AboutCheckingUpdate: Story = {
  render: renderAbout({ update: "checking-update" }),
};
export const AboutBackupFailed: Story = {
  render: renderAbout(backupFailure),
};
export const AboutPreflightFailed: Story = {
  render: renderAbout({
    update: "backup-failed",
    failureStage: "preflight",
    failureReason:
      "The updated server couldn’t start with a copy of your workspace.",
  }),
};
export const AboutBackupRetryPending: Story = {
  render: renderAbout({ ...backupFailure, retrying: true }),
};
export const AboutRetryBackingUp: Story = {
  render: renderAbout({ update: "backing-up", retrying: true }),
};
export const AboutInstallFailed: Story = {
  render: renderAbout({ update: "install-failed" }),
};
export const AboutReadFailed: Story = {
  render: renderAbout({
    app: { version: "Unavailable", build: "Unavailable" },
    error: "Couldn't read the installed app's update status.",
  }),
};
export const AboutCheckFailed: Story = { render: renderAbout(checkFailure) };
export const AboutCheckRetryPending: Story = {
  render: renderAbout({ ...checkFailure, retrying: true }),
};
export const AboutRestartFailed: Story = {
  render: renderAbout({ update: "ready", error: "Couldn't restart the app." }),
};
export const AboutInstallerFailed: Story = {
  render: renderAbout({
    update: "install-failed",
    error: "Couldn't download the installer.",
  }),
};
export const AboutNarrow: Story = {
  globals: { viewport: { value: "narrow", isRotated: false } },
  render: renderAbout({ update: "install-failed" }),
};
export const Narrow: Story = {
  globals: { viewport: { value: "narrow", isRotated: false } },
  render: () => <Settings initialSection="profile" />,
};
/** Workspace › Server on the host Mac (02 A-60~A-62). */
export const Server: Story = {
  render: () => (
    <Settings
      initialSection="workspace-server"
      server={{
        publicAddress: { saved: "https://work.example.com" },
        shareAddress: "https://work.example.com",
      }}
    />
  ),
};
export const ServerRestarting: Story = {
  render: () => (
    <Settings initialSection="workspace-server" server={{ restarting: true }} />
  ),
};
export const ServerRestartFailed: Story = {
  render: () => (
    <Settings
      initialSection="workspace-server"
      server={{
        failure: {
          message:
            "Couldn't restart the server. Port 43123 is used by another app.",
          onTryAgain: () => {},
          onViewLog: () => {},
        },
      }}
    />
  ),
};
/** The server didn't start: no Restart server, the cause with Try again and View server log. */
export const ServerError: Story = {
  render: () => (
    <Settings
      initialSection="workspace-server"
      server={{
        status: "error",
        failure: {
          message:
            "Couldn't start the server. The database files are locked by another process.",
          onTryAgain: () => {},
          onViewLog: () => {},
        },
        localNetwork: { addresses: [] },
        shareAddress: null,
      }}
    />
  ),
};
export const ServerNoLocalNetworkAddress: Story = {
  render: () => (
    <Settings
      initialSection="workspace-server"
      server={{ localNetwork: { addresses: [] }, shareAddress: null }}
    />
  ),
};
export const ServerLocalNetworkOff: Story = {
  render: () => (
    <Settings
      initialSection="workspace-server"
      server={{ localNetwork: { allowed: false } }}
    />
  ),
};
/** Turning the switch failed: the cause under it (P-257). */
export const ServerLocalNetworkSwitchFailed: Story = {
  render: () => (
    <Settings
      initialSection="workspace-server"
      server={{
        localNetwork: {
          error:
            "Couldn't turn off local network access. The server didn't answer.",
        },
      }}
    />
  ),
};
export const ServerPublicAddressInvalid: Story = {
  render: () => (
    <Settings
      initialSection="workspace-server"
      server={{
        publicAddress: {
          draft: "http://workspace.example.com",
          error: "Enter an HTTPS address with a host and optional port.",
        },
      }}
    />
  ),
};
export const ServerPublicAddressTested: Story = {
  render: () => (
    <Settings
      initialSection="workspace-server"
      server={{
        publicAddress: {
          saved: "https://work.example.com",
          draft: "https://workspace.marketing.teamname.example.com",
          tested: true,
        },
        shareAddress: "https://work.example.com",
      }}
    />
  ),
};
/** A saved public address: Clear, and invites use it. */
export const ServerPublicAddressSaved: Story = {
  render: () => (
    <Settings
      initialSection="workspace-server"
      server={{
        publicAddress: { saved: "https://work.teamname.com" },
        shareAddress: "https://work.teamname.com",
        copied: "https://work.teamname.com",
      }}
    />
  ),
};
export const ServerCopyFailed: Story = {
  render: () => (
    <Settings
      initialSection="workspace-server"
      server={{ copyFailed: "http://192.168.0.24:43123" }}
    />
  ),
};
export const ServerLongAddress: Story = {
  render: () => (
    <Settings
      initialSection="workspace-server"
      server={{
        publicAddress: { saved: longWorkspaceAddress },
        shareAddress: longWorkspaceAddress,
      }}
    />
  ),
};
export const ServerNarrow: Story = {
  globals: { viewport: { value: "narrow", isRotated: false } },
  render: () => <Settings initialSection="workspace-server" server={{}} />,
};

export const HeaderNarrow: Story = {
  ...Server,
  globals: { viewport: { value: "narrow", isRotated: false } },
};
export const HeaderMedium: Story = {
  ...Server,
  globals: { viewport: { value: "medium", isRotated: false } },
};
export const AccountGitHubNarrow: Story = {
  globals: HeaderNarrow.globals,
  render: () => <Settings initialSection="github" />,
};
export const WorkspaceGitHubNarrow: Story = {
  ...WorkspaceGitHub,
  globals: HeaderNarrow.globals,
};
export const AppearanceMedium: Story = {
  ...Appearance,
  globals: HeaderMedium.globals,
};
export const SectionListNarrow: Story = {
  ...HeaderNarrow,
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body);
    const dialog = within(
      await page.findByRole("dialog", { name: "Settings" }),
    );
    const back = dialog.queryByRole("button", { name: "Back to Settings" });
    if (back) await userEvent.click(back);
    const list = within(dialog.getByRole("navigation", { name: "Settings" }));
    await expect(list.getByRole("button", { name: "Server" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  },
};
export const SectionListMedium: Story = {
  ...SectionListNarrow,
  globals: HeaderMedium.globals,
};

export const ChangeEmail: Story = {
  render: function Render() {
    const [values, setValues] = useState({
      email: "jinsu.choi@example.com",
      currentPassword: "",
    });
    return (
      <Dialog open>
        <ChangeEmailDialogContent values={values} onValuesChange={setValues} />
      </Dialog>
    );
  },
};
export const ChangeEmailTaken: Story = {
  render: () => (
    <Dialog open>
      <ChangeEmailDialogContent
        values={{ email: "anna@example.com", currentPassword: "correct-horse" }}
        error="email_taken"
      />
    </Dialog>
  ),
};
export const ChangePassword: Story = {
  render: function Render() {
    const [values, setValues] = useState({
      currentPassword: "",
      newPassword: "",
    });
    return (
      <Dialog open>
        <ChangePasswordDialogContent
          values={values}
          onValuesChange={setValues}
        />
      </Dialog>
    );
  },
};
export const ChangePasswordWrongPassword: Story = {
  render: () => (
    <Dialog open>
      <ChangePasswordDialogContent
        values={{ currentPassword: "wrong-horse", newPassword: "new-horse-1" }}
        error="invalid_credentials"
      />
    </Dialog>
  ),
};

const registrations: WorkspaceRegistration[] = [
  {
    id: "teamname",
    workspaceName: "TeamName",
    serverAddress: "work.example.com",
    email: "jinsu@example.com",
    signedIn: true,
  },
  {
    id: "side-project",
    workspaceName: "Side Project",
    serverAddress: "side.example.com",
    email: "jinsu@side.example.com",
    signedIn: true,
    unread: true,
  },
  {
    id: "lab",
    workspaceName: "Lab",
    serverAddress: "192.168.0.17:60629",
    email: "jinsu@example.com",
    signedIn: false,
  },
];

function MenuStage({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-screen items-start justify-start p-12">
      {children}
    </div>
  );
}

/** Workspace menu of the desktop app as the Owner sees it. Only the items of 02 (P-256). Lab is signed out, so its row has no ⌃⇧ key. */
export const WorkspaceMenu: Story = {
  render: () => (
    <MenuStage>
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger render={<Button variant="ghost" />}>
          TeamName
        </DropdownMenuTrigger>
        <WorkspaceMenuContent
          workspaceName="TeamName"
          serverAddress="work.example.com"
          canManage
          registrations={registrations}
          currentRegistrationId="teamname"
        />
      </DropdownMenu>
    </MenuStage>
  ),
};
/** A signed-in Member has saved workspaces and no Invite people action (S-04). */
export const WorkspaceMenuMember: Story = {
  render: () => (
    <MenuStage>
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger render={<Button variant="ghost" />}>
          TeamName
        </DropdownMenuTrigger>
        <WorkspaceMenuContent
          workspaceName="TeamName"
          serverAddress="work.example.com"
          canManage={false}
          registrations={registrations}
          currentRegistrationId="teamname"
        />
      </DropdownMenu>
    </MenuStage>
  ),
};
export const RemoveWorkspace: Story = {
  render: () => (
    <AlertDialog open>
      <RemoveWorkspaceDialogContent workspaceName="Lab" />
    </AlertDialog>
  ),
};
/** The app counts local data changes and unsynced agent threads before Remove turns on (A-14). */
export const RemoveWorkspaceCounting: Story = {
  render: () => (
    <AlertDialog open>
      <RemoveWorkspaceDialogContent
        workspaceName="Side Project"
        localWork={{ state: "counting" }}
      />
    </AlertDialog>
  ),
};
export const RemoveWorkspaceLosesLocalWork: Story = {
  render: () => (
    <AlertDialog open>
      <RemoveWorkspaceDialogContent
        workspaceName="Side Project"
        localWork={{ state: "counted", dataChanges: 2, agentThreads: 1 }}
      />
    </AlertDialog>
  ),
};
export const RemoveWorkspaceCountChanged: Story = {
  render: () => (
    <AlertDialog open>
      <RemoveWorkspaceDialogContent
        workspaceName="Side Project"
        localWork={{
          state: "counted",
          dataChanges: 3,
          agentThreads: 0,
          changed: true,
        }}
      />
    </AlertDialog>
  ),
};
export const RemoveWorkspaceCountFailed: Story = {
  render: () => (
    <AlertDialog open>
      <RemoveWorkspaceDialogContent
        workspaceName="Side Project"
        localWork={{ state: "failed" }}
      />
    </AlertDialog>
  ),
};
function UpdateServerAddressStage({
  initialAddress = "",
  verifying,
  failure,
}: {
  initialAddress?: string;
  verifying?: boolean;
  failure?: { code?: string; reason?: string };
}) {
  const [address, setAddress] = useState(initialAddress);
  return (
    <Dialog open>
      <UpdateServerAddressDialogContent
        workspaceName="Side Project"
        email="jinsu@example.com"
        currentAddress="https://work.example.com"
        address={address}
        onAddressChange={setAddress}
        verifying={verifying}
        failure={failure}
        onAddWorkspace={failure ? () => {} : undefined}
      />
    </Dialog>
  );
}
/** Update server address from the workspace list's context menu (A-63). */
export const UpdateServerAddress: Story = {
  render: () => <UpdateServerAddressStage />,
};
export const UpdateServerAddressTyped: Story = {
  render: () => (
    <UpdateServerAddressStage initialAddress="https://work-system.example.org" />
  ),
};
export const UpdateServerAddressVerifying: Story = {
  render: () => (
    <UpdateServerAddressStage
      initialAddress="https://work-system.example.org"
      verifying
    />
  ),
};
/** The new address answered as a different server, so Add a workspace appears (A-63 4). */
export const UpdateServerAddressFailed: Story = {
  render: () => (
    <UpdateServerAddressStage
      initialAddress="https://work-system.example.org"
      failure={{
        code: "identity_mismatch",
        reason: "This address is a different Work System server.",
      }}
    />
  ),
};
/** Sign out on the desktop with an agent thread that isn't synced yet (A-23). */
export const SignOutUnsyncedAgentThread: Story = {
  render: () => (
    <AlertDialog open>
      <SignOutDialogContent unsyncedAgentThreads={1} />
    </AlertDialog>
  ),
};
export const SignOutUnsyncedAgentThreads: Story = {
  render: () => (
    <AlertDialog open>
      <SignOutDialogContent unsyncedAgentThreads={3} />
    </AlertDialog>
  ),
};
export const AccountMenu: Story = {
  render: () => (
    <div className="flex h-screen items-end p-12">
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger render={<Button variant="ghost" />}>
          JC
        </DropdownMenuTrigger>
        <AccountMenuContent name="Jinsu Choi" email="jinsu@example.com" />
      </DropdownMenu>
    </div>
  ),
};
