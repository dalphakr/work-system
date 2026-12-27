import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "@work-system/ui/components/ui/button";
import { CustomAppsMenu } from "@work-system/ui/patterns/plugin/custom-apps-menu";
import {
  builtInDetailsFor,
  calendarPlugin,
  companyIcon,
  crmPlugin,
  customAppsActions,
  customAppsPlugins,
  finderTagsPlugin,
  markdownPlugin,
  mediaPlugin,
  pdfPlugin,
  textEditorPlugin,
  useTextEditorSettings,
} from "@work-system/ui/patterns/plugin/plugin.fixtures";
import { PluginIcon } from "@work-system/ui/patterns/plugin/plugin-icon";
import type { PluginConnection } from "@work-system/ui/patterns/plugin/plugin-types";
import { AppShell } from "@work-system/ui/shell/app-shell";
import { Sidebar } from "@work-system/ui/shell/sidebar";
import {
  account,
  channelTab,
  exampleFloatingTabs,
  StoryWindow,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import { FloatingTabDialog, TabFrame } from "@work-system/ui/shell/tab-frame";
import { useState } from "react";
import { expect, fireEvent, fn, userEvent, within } from "storybook/test";
import {
  type AddedPluginDetails,
  type PluginDetails,
  type PluginDetailsContent,
  PluginDetailsHeading,
  PluginDetailsScreen,
  type PluginDetailsScreenProps,
  type PluginDetailsSection,
  PluginDetailsTabHeader,
  type PluginRelease,
} from "./plugin-details-screen";

// 07 플러그인 상세. There is no Figma reference screen, so the tab sits in the
// 1728×1084 shell with the Custom Apps menu.

const meta = {
  title: "Screens/Plugin/Plugin details",
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story, { parameters }) =>
      parameters.standaloneFrame ? (
        <Story />
      ) : (
        <StoryWindow>
          <Story />
        </StoryWindow>
      ),
  ],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const crmTools = [
  [
    "Get company",
    "crm_get_company",
    "Reads a company's profile, deals, and notes.",
    true,
  ],
  [
    "List companies",
    "crm_list_companies",
    "Lists companies by status and owner.",
    true,
  ],
  [
    "Search notes",
    "crm_search_notes",
    "Finds notes that mention a word.",
    true,
  ],
  [
    "Update company",
    "crm_update_company",
    "Changes a company's status, owner, or contacts.",
    false,
  ],
  ["Add note", "crm_add_note", "Adds a dated note to a company.", false],
  [
    "Create company",
    "crm_create_company",
    "Creates a .company file from the template.",
    false,
  ],
  [
    "Log activity",
    "log_activity",
    "Records what changed in the thread.",
    false,
  ],
  [
    "Get pipeline",
    "crm_get_pipeline",
    "Counts companies in each status.",
    true,
  ],
  [
    "Assign owner",
    "crm_assign_owner",
    "Makes a member the owner of a company.",
    false,
  ],
  ["Export companies", "crm_export", "Writes the pipeline as CSV.", true],
] as const;

/** CRM's releases from commits of plugins/crm. */
function crmReleases(): PluginRelease[] {
  return [
    {
      id: "r3",
      version: "1.2.0",
      source: { kind: "commit", sha: "4f9c2ab81d0e6f3a" },
      createdBy: "Jinsu Choi",
      createdAt: "Nov 27, 2026",
      active: true,
    },
    {
      id: "r2",
      version: "1.1.0",
      source: { kind: "commit", sha: "a07d31e5c9b2f804" },
      createdBy: "Anna",
      createdAt: "Nov 26, 2026",
      active: false,
    },
    {
      id: "r1",
      version: "1.0.0",
      source: { kind: "commit", sha: "c3e8b0f2a6d41957" },
      createdBy: "Jinsu Choi",
      createdAt: "Nov 25, 2026",
      active: false,
    },
  ];
}

const crmDetails: AddedPluginDetails = {
  ...crmPlugin,
  description: "Companies, deals, and notes kept as .company files.",
  version: "1.2.0",
  addedBy: "Jinsu Choi",
  addedAt: "Nov 27, 2026",
  source: {
    kind: "project",
    projectName: "Project A",
    folderPath: "plugins/crm",
  },
  hasHome: true,
  pinned: true,
  status: "enabled",
  banner: { kind: "update", version: "1.3.0" },
  overview: {
    entryPoints: [
      { type: "global" },
      { type: "thread" },
      { type: "file", extensions: ["company"] },
      { type: "preview", extensions: ["company"] },
    ],
    fileTypes: [
      {
        extension: "company",
        kind: "folder",
        name: "Company",
        icon: companyIcon,
        isDefault: true,
      },
    ],
    tools: crmTools.map(([title, name, description, readOnly]) => ({
      title,
      name,
      description,
      readOnly,
    })),
    skills: [
      {
        name: "crm-companies",
        description:
          "Reads and updates .company files for questions about customers.",
      },
    ],
    domains: ["api.hanbit.example"],
  },
  releases: { kind: "local", items: crmReleases() },
  settings: {
    runOn: "server",
    secretKeys: ["CRM_API_KEY"],
    memberSecretKeys: [],
  },
};

const finderTagsDetails: AddedPluginDetails = {
  ...finderTagsPlugin,
  description: "Reads Finder tags of files on your Mac.",
  version: "0.3.0",
  addedBy: "Anna",
  addedAt: "Nov 27, 2026",
  source: {
    kind: "project",
    projectName: "Project A",
    folderPath: "plugins/finder-tags",
  },
  hasHome: true,
  pinned: false,
  status: "enabled",
  overview: {
    entryPoints: [{ type: "global" }],
    fileTypes: [],
    tools: [
      {
        title: "Get tags",
        name: "finder_get_tags",
        description: "Reads the Finder tags of a file.",
        readOnly: true,
      },
    ],
    skills: [],
    domains: [],
  },
  releases: {
    kind: "local",
    items: [
      {
        id: "f1",
        version: "0.3.0",
        source: { kind: "commit", sha: "9b1c4d7e2f0a8c65" },
        createdBy: "Anna",
        createdAt: "Nov 27, 2026",
        active: true,
      },
    ],
  },
  settings: {
    runOn: "device",
    secretKeys: [],
    memberSecretKeys: ["TAG_PREFIX"],
  },
};

const calendarDetails: AddedPluginDetails = {
  ...calendarPlugin,
  description: "Your meetings and free time from your calendar.",
  version: "2.4.1",
  addedBy: "Jinsu Choi",
  addedAt: "Nov 20, 2026",
  source: { kind: "remote", url: "https://mcp.calendar.example/mcp" },
  hasHome: true,
  pinned: false,
  status: "enabled",
  overview: {
    entryPoints: [{ type: "global" }, { type: "thread" }],
    fileTypes: [],
    tools: [
      {
        title: "Find free time",
        name: "calendar_free_time",
        description: "Finds times when everyone is free.",
        readOnly: true,
      },
    ],
    skills: [],
    domains: ["calendar.example"],
    connection: { account: null },
  },
  releases: {
    kind: "remote",
    items: [
      { id: "c2", createdAt: "Nov 26, 2026", toolCount: 6, active: true },
      { id: "c1", createdAt: "Nov 20, 2026", toolCount: 5, active: false },
    ],
  },
  settings: { secretKeys: [], memberSecretKeys: [] },
};

type DetailsStoryProps = Omit<
  PluginDetailsScreenProps,
  "content" | "section"
> & {
  content: PluginDetailsContent;
  section?: PluginDetailsSection;
  /** The plugin the tab is for, while it loads or fails. */
  plugin?: PluginDetails;
};

function detailsTab(plugin: PluginDetails): ShellTab {
  return {
    id: `plugin-details-${plugin.name}`,
    title: `${plugin.displayName} details`,
    icon: <PluginIcon icon={plugin.icon} />,
  };
}

/** The details with the section tabs kept in story state. */
function Details({
  content,
  section = "overview",
  plugin = crmDetails,
  layout = "wide",
  ...props
}: DetailsStoryProps) {
  const [current, setCurrent] = useState(section);
  const shown = content.state === "ready" ? content.plugin : plugin;
  return (
    <PluginDetailsScreen
      layout={layout}
      header={
        content.state !== "no-access" &&
        layout === "wide" && (
          <PluginDetailsTabHeader
            layout="wide"
            plugin={shown}
            source={shown.source.kind}
            hasServer={
              "settings" in shown && shown.settings.runOn !== undefined
            }
            canManage={props.canManage}
            status={shown.status}
          />
        )
      }
      content={content}
      section={current}
      onSectionChange={setCurrent}
      {...props}
    />
  );
}

function DetailsWindow(props: DetailsStoryProps) {
  const plugin =
    props.content.state === "ready"
      ? props.content.plugin
      : (props.plugin ?? crmDetails);
  const tab = detailsTab(plugin);
  return (
    <AppShell
      sidebar={
        <Sidebar
          selectedAppId="custom-apps"
          pinnedApps={[]}
          account={account}
          workspace={workspace}
        >
          <CustomAppsMenu
            {...customAppsActions}
            state="ready"
            plugins={customAppsPlugins}
            activePluginName={plugin.name}
            client="desktop"
          />
        </Sidebar>
      }
      tabs={[channelTab, tab]}
      activeTabId={tab.id}
      floatingTabs={exampleFloatingTabs}
    >
      <TabFrame>
        <Details {...props} />
      </TabFrame>
    </AppShell>
  );
}

const ready = (plugin: PluginDetails): PluginDetailsContent => ({
  state: "ready",
  plugin,
});

/** As a plugin admin sees CRM: the update banner and ten tools behind Show all. */
export const Overview: Story = {
  render: () => (
    <DetailsWindow canManage canSetDefault content={ready(crmDetails)} />
  ),
};

/** A member sees no banner and no Settings. */
export const OverviewAsMember: Story = {
  render: () => <DetailsWindow content={ready(crmDetails)} />,
};

const fileOnlyWarning =
  "This plugin has no home screen, so members can't browse all .company files.";

function DeviceFileOverview({ homeWarning }: { homeWarning?: string }) {
  const plugin: AddedPluginDetails = {
    ...crmDetails,
    pinned: false,
    hasHome: false,
    settings: { ...crmDetails.settings, runOn: "device" },
    overview: {
      ...crmDetails.overview,
      entryPoints: [{ type: "file", extensions: ["company"] }],
      homeWarning,
    },
  };
  return (
    <TabFrame>
      <Details content={ready(plugin)} />
    </TabFrame>
  );
}

export const OverviewWithoutGlobal: Story = {
  render: () => <DeviceFileOverview homeWarning={fileOnlyWarning} />,
  play: async ({ canvas }) => {
    const warning = canvas.getByText(fileOnlyWarning);
    await expect(warning).toBeVisible();
    await expect(warning.previousElementSibling).toContainElement(
      canvas.getByText("File", { selector: '[data-slot="item-title"]' }),
    );
  },
};

export const OverviewBeforeDeviceCheck: Story = {
  render: () => <DeviceFileOverview />,
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("heading", { name: "File types" }),
    ).toBeVisible();
    await expect(canvas.queryByText(fileOnlyWarning)).not.toBeInTheDocument();
  },
};

export const Releases: Story = {
  render: () => (
    <DetailsWindow canManage content={ready(crmDetails)} section="releases" />
  ),
};

/** A package source uploads its next version. */
export const ReleasesOfPackage: Story = {
  render: () => (
    <DetailsWindow
      canManage
      section="releases"
      content={ready({
        ...crmDetails,
        banner: undefined,
        source: { kind: "package", fileName: "crm-1.2.0.zip" },
        releases: {
          kind: "local",
          items: crmReleases().map((release) => ({
            ...release,
            source: {
              kind: "package",
              hash: "e3b0c44298fc1c149afbf4c8996fb924",
            },
          })),
        },
      })}
    />
  ),
};

/** A remote MCP server keeps a record of its tool lists (PA-08). */
export const ReleasesOfRemoteServer: Story = {
  render: () => (
    <DetailsWindow
      canManage
      section="releases"
      content={ready(calendarDetails)}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByText(
        "This plugin is hosted at https://mcp.calendar.example/mcp. The service manages its versions.",
      ),
    ).toBeVisible();
    const table = within(canvas.getByRole("table"));
    await expect(
      table.getByRole("row", { name: "Nov 26, 2026 6 Active" }),
    ).toBeVisible();
    await expect(
      table.getByRole("row", { name: "Nov 20, 2026 5" }),
    ).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Restore" })).toBeNull();
  },
};

export const Settings: Story = {
  render: () => (
    <DetailsWindow canManage section="settings" content={ready(crmDetails)} />
  ),
};

/** A plugin saved on Workspace server when this server can't run plugin servers (PX-19). */
export const SettingsServerUnavailable: Story = {
  render: () => (
    <DetailsWindow
      canManage
      section="settings"
      content={ready(crmDetails)}
      serverUnavailableReason="This server can't run plugin servers. It needs a container runtime."
    />
  ),
};

/** Finder Tags runs on each member's computer: a member sees only Your values (PX-16). */
export const SettingsOfDevicePlugin: Story = {
  render: () => (
    <DetailsWindow section="settings" content={ready(finderTagsDetails)} />
  ),
};

function RemoteOverview({ initial }: { initial: PluginConnection }) {
  const [connection, setConnection] = useState(initial);
  return (
    <DetailsWindow
      canManage
      content={ready({
        ...calendarDetails,
        overview: { ...calendarDetails.overview, connection },
      })}
      onConnect={() =>
        setConnection({ connected: true, account: initial.account })
      }
      onDisconnect={() => setConnection({ connected: false, account: null })}
    />
  );
}

function remoteOverviewStory(
  initial: PluginConnection,
  connectedLabel: string | null,
): Story {
  return {
    render: () => <RemoteOverview initial={initial} />,
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      await expect(
        canvas.getByText(connectedLabel ?? "Not connected"),
      ).toBeVisible();
      if (connectedLabel === null) {
        await expect(
          canvas.queryByRole("button", { name: "Disconnect" }),
        ).toBeNull();
        await userEvent.click(canvas.getByRole("button", { name: "Connect" }));
      }
      await userEvent.click(canvas.getByRole("button", { name: "Disconnect" }));
      await expect(canvas.getByText("Not connected")).toBeVisible();
      if (connectedLabel !== null) {
        await userEvent.click(canvas.getByRole("button", { name: "Connect" }));
        await expect(canvas.getByText(connectedLabel)).toBeVisible();
      }
    },
  };
}

/** Existing hosts can still supply just the account label. */
export const RemoteConnection = remoteOverviewStory({ account: null }, null);

export const RemoteConnectedWithoutAccount = remoteOverviewStory(
  { connected: true, account: null },
  "Connected",
);

export const RemoteConnectedWithAccount = remoteOverviewStory(
  { connected: true, account: "Anna" },
  "Connected as Anna",
);

export const RemoteDisconnectedWithPreviousAccount = remoteOverviewStory(
  { connected: false, account: "Anna" },
  null,
);

export const RemoteConnectionLegacyAccount = remoteOverviewStory(
  { account: "Anna" },
  "Connected as Anna",
);

export const Stopped: Story = {
  render: () => (
    <DetailsWindow
      canManage
      content={ready({
        ...crmDetails,
        status: "error",
        banner: { kind: "stopped" },
      })}
    />
  ),
};

export const UpdateFailed: Story = {
  render: () => (
    <DetailsWindow
      canManage
      content={ready({
        ...crmDetails,
        banner: {
          kind: "update-failed",
          reason: "The .company file type adds a required path.",
        },
      })}
    />
  ),
};

const setDefault = fn();

/** A stale management-tab selection opens Overview even for a workspace admin. */
export const BuiltInMarkdown: Story = {
  render: () => (
    <DetailsWindow
      canManage
      canSetDefault
      section="settings"
      content={ready(builtInDetailsFor(markdownPlugin))}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByText("Built-in", { selector: '[data-slot="badge"]' }),
    ).toBeVisible();
    await expect(canvas.getByText("Built into Work System")).toBeVisible();
    await expect(canvas.getByRole("tab", { name: "Overview" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(
      canvas.queryByRole("tab", { name: "Settings" }),
    ).not.toBeInTheDocument();
    await expect(
      canvas.queryByRole("tab", { name: "Releases" }),
    ).not.toBeInTheDocument();
    await expect(
      canvas.queryByRole("button", {
        name: /^(More|Update|Restore|Disable|Remove plugin)$/,
      }),
    ).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole("tab", { name: "Overview" }));
    await expect(canvas.getByText("Entry points")).toBeVisible();
  },
};

export const BuiltInMedia: Story = {
  render: () => (
    <DetailsWindow content={ready(builtInDetailsFor(mediaPlugin))} />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    for (const extension of [".png", ".mp4", ".mp3"]) {
      await expect(canvas.getByText(extension)).toBeInTheDocument();
    }
  },
};

function TextEditorSettings({ minimap = true }: { minimap?: boolean }) {
  const settings = useTextEditorSettings({ minimap });
  return (
    <DetailsWindow
      content={ready(builtInDetailsFor(textEditorPlugin))}
      section="settings"
      displaySettings={settings}
    />
  );
}

export const BuiltInTextEditor: Story = {
  render: () => <TextEditorSettings />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("tab", { name: "Settings" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(
      canvas.queryByRole("tab", { name: "Releases" }),
    ).not.toBeInTheDocument();
    const numbers = canvas.getByRole("switch", { name: "Line numbers" });
    const map = canvas.getByRole("switch", { name: "Minimap" });
    await expect(numbers).toBeChecked();
    await expect(map).toBeChecked();
    await userEvent.click(numbers);
    await expect(numbers).not.toBeChecked();
    await expect(map).toBeChecked();
    await userEvent.click(numbers);
  },
};

export const BuiltInTextEditorMinimapOff: Story = {
  render: () => <TextEditorSettings minimap={false} />,
};

function pdfDetails(isDefault: boolean) {
  const pdf = builtInDetailsFor(pdfPlugin);
  return {
    ...pdf,
    overview: {
      ...pdf.overview,
      fileTypes: pdf.overview.fileTypes.map((type) => ({ ...type, isDefault })),
    },
  };
}

function PdfDefaultChoice() {
  const [isDefault, setIsDefault] = useState(false);
  return (
    <DetailsWindow
      canSetDefault
      section="releases"
      content={ready(pdfDetails(isDefault))}
      onSetDefault={(extension, kind) => {
        setDefault(extension, kind);
        setIsDefault(true);
      }}
    />
  );
}

/** Setting a file default is independent of package management rights. */
export const BuiltInPdf: Story = {
  render: () => <PdfDefaultChoice />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByText("Built-in", { selector: '[data-slot="badge"]' }),
    ).toBeVisible();
    await expect(canvas.getByText("Built into Work System")).toBeVisible();
    await expect(
      canvas.queryByRole("button", { name: "Restore" }),
    ).not.toBeInTheDocument();
    await userEvent.click(
      canvas.getByRole("button", { name: "Set as default" }),
    );
    await expect(setDefault).toHaveBeenLastCalledWith("pdf", "file");
    await expect(
      canvas.getByText("Default", { selector: '[data-slot="badge"]' }),
    ).toBeVisible();
    await expect(
      canvas.queryByRole("button", { name: "Set as default" }),
    ).not.toBeInTheDocument();
  },
};

/** A member viewing PDF details in the full 480px floating frame. */
export const BuiltInPdfNarrow: Story = {
  parameters: { standaloneFrame: true },
  globals: { viewport: { value: "narrow", isRotated: false } },
  render: () => {
    const pdf = pdfDetails(false);
    return (
      <div className="flex min-h-screen items-center justify-center bg-muted">
        <FloatingTabDialog
          title="PDF details"
          header={
            <PluginDetailsTabHeader
              layout="narrow"
              plugin={pdf}
              source={pdf.source.kind}
              hasServer={false}
              status={pdf.status}
            />
          }
        >
          <Details layout="narrow" content={ready(pdf)} />
        </FloatingTabDialog>
      </div>
    );
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const frame = within(canvas.getByRole("dialog", { name: "PDF details" }));
    await expect(canvas.queryByRole("complementary")).not.toBeInTheDocument();
    const header = within(
      frame.getByRole("navigation", { name: "Breadcrumb" }),
    );
    await expect(header.getByRole("button", { name: "PDF" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(frame.getByRole("heading", { name: "PDF" })).toBeVisible();
    await expect(
      frame.getByText(".pdf", { selector: '[data-slot="item-title"]' }),
    ).toBeVisible();
    await expect(
      frame.queryByRole("button", { name: "Set as default" }),
    ).not.toBeInTheDocument();
  },
};

export const MoreMenu: Story = {
  render: () => <DetailsWindow canManage content={ready(crmDetails)} />,
  play: ({ canvasElement }) => {
    const button = canvasElement.querySelector<HTMLElement>(
      "[data-slot=tab-header] button[aria-label=More]",
    );
    if (button) fireEvent.click(button);
  },
};

export const Loading: Story = {
  render: () => <DetailsWindow content={{ state: "loading" }} />,
};

export const LoadError: Story = {
  render: () => <DetailsWindow content={{ state: "error" }} />,
};

export const NoAccess: Story = {
  render: () => <DetailsWindow content={{ state: "no-access" }} />,
};

/** In a floating tab (480). */
export const FloatingTab: Story = {
  render: () => {
    const tab = detailsTab(crmDetails);
    const mainTab = detailsTab(finderTagsDetails);
    return (
      <AppShell
        sidebar={
          <Sidebar
            selectedAppId="custom-apps"
            pinnedApps={[]}
            account={account}
            workspace={workspace}
          >
            <CustomAppsMenu
              {...customAppsActions}
              state="ready"
              plugins={customAppsPlugins}
              client="desktop"
            />
          </Sidebar>
        }
        tabs={[channelTab, mainTab]}
        activeTabId={mainTab.id}
        floatingTabs={[tab, ...exampleFloatingTabs]}
        openFloatingTabId={tab.id}
        floatingTab={
          <FloatingTabDialog
            title={tab.title}
            header={
              <PluginDetailsTabHeader
                layout="narrow"
                plugin={crmDetails}
                source={crmDetails.source.kind}
                hasServer
                status="enabled"
              />
            }
          >
            <Details layout="narrow" canManage content={ready(crmDetails)} />
          </FloatingTabDialog>
        }
      >
        <TabFrame>
          <Details canManage content={ready(finderTagsDetails)} />
        </TabFrame>
      </AppShell>
    );
  },
};

export const DevelopmentPlugin: Story = {
  parameters: { standaloneFrame: true },
  render: () => (
    <div className="mx-auto max-w-120 p-4">
      <PluginDetailsHeading
        badge="Dev"
        displayName={crmPlugin.displayName}
        icon={crmPlugin.icon}
        description="Manage companies in a linked project folder."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline">Open</Button>
            <Button variant="outline">Unload</Button>
          </div>
        }
      >
        <p className="text-sm text-muted-foreground">Version 0.1.0</p>
      </PluginDetailsHeading>
    </div>
  ),
};
