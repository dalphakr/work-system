import type { Meta, StoryObj } from "@storybook/react-vite";
import { Toaster, toast } from "@work-system/ui/components/ui/toast";
import { fileExtensionOf } from "@work-system/ui/patterns/files/file-format";
import { RUNTIME_DISCONNECTED_HINT } from "@work-system/ui/patterns/files/file-tree-menu";
import {
  projectA,
  projectB,
} from "@work-system/ui/patterns/files/files.fixtures";
import { CrmCompanies } from "@work-system/ui/patterns/plugin/crm-example";
import {
  type BuiltInPackageKey,
  CustomAppsMenu,
  type CustomAppsMenuProps,
  type CustomAppsPlugin,
} from "@work-system/ui/patterns/plugin/custom-apps-menu";
import {
  builtInDetailsFor,
  builtInInstallations,
  builtInPlugins,
  calendarPlugin,
  crmCompanies,
  crmPlugin,
  customAppsActions,
  customAppsPlugins,
  markdownPlugin,
  mediaPlugin,
  pdfPlugin,
  slidesPlugin,
  textEditorPlugin,
  useTextEditorSettings,
} from "@work-system/ui/patterns/plugin/plugin.fixtures";
import {
  AddPluginDialog,
  type AddPluginReview,
  type AddPluginSourceValues,
  initialAddPluginValues,
  type PluginRunOn,
} from "@work-system/ui/patterns/plugin/plugin-dialogs";
import { PluginIcon } from "@work-system/ui/patterns/plugin/plugin-icon";
import { PluginSidebarMenu } from "@work-system/ui/patterns/plugin/plugin-sidebar-menu";
import { PluginTabHeader } from "@work-system/ui/patterns/plugin/plugin-tab-header";
import { AppShell } from "@work-system/ui/shell/app-shell";
import { Sidebar } from "@work-system/ui/shell/sidebar";
import {
  account,
  channelTab,
  exampleFloatingTabs,
  StoryWindow,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import { TabFrame } from "@work-system/ui/shell/tab-frame";
import { useState } from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { viewerSamples } from "./builtin-views.fixtures";
import {
  PluginDetailsScreen,
  type PluginDetailsSection,
  PluginDetailsTabHeader,
} from "./plugin-details-screen";
import {
  createPluginListFile,
  createProjectSourceGrant,
} from "./plugin-files.fixtures";
import {
  type PluginFileOpenRequest,
  type PluginFilesContent,
  PluginFilesScreen,
  type PluginListFile,
} from "./plugin-files-screen";
import { PluginScreen } from "./plugin-screen";

// 07 Custom Apps 메뉴 in the Sidebar, beside CRM's Global screen. There is no
// Figma reference screen, so it sits in the 1728×1084 shell of the AppShell stories.

type CatalogLocation = { id?: string; details: boolean };

const meta = {
  title: "Screens/Plugin/Custom Apps",
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <StoryWindow>
        <Story />
      </StoryWindow>
    ),
  ],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

// This member reads Project A through its local connection and Project B on its default branch.
const readableSources = [
  createProjectSourceGrant(projectA),
  createProjectSourceGrant(projectB),
];

const markdownGuide = createPluginListFile(
  projectA,
  "docs/안내.md",
  "2026-11-27T09:40:00Z",
);
const recording = createPluginListFile(
  projectB,
  viewerSamples.audio.path,
  "2026-11-26T05:15:00Z",
);
const pdfGuide = createPluginListFile(
  projectA,
  viewerSamples.pdf.path,
  "2026-11-27T10:15:00Z",
);
const sourceFile = createPluginListFile(
  projectA,
  "src/app.ts",
  "2026-11-27T10:30:00Z",
);
const flowImage = createPluginListFile(
  projectA,
  viewerSamples.image.path,
  "2026-11-27T08:30:00Z",
);

function fileList(
  plugin: (typeof builtInPlugins)[number],
  files: readonly PluginListFile[],
): PluginFilesContent {
  const { fileTypes } = builtInDetailsFor(plugin).overview;
  return {
    state: "ready",
    queries: fileTypes.map(({ extension }) => ({
      extension,
      state: "ready",
      sources: readableSources,
      items: files.filter((file) => fileExtensionOf(file.path) === extension),
    })),
  };
}

const globalLists = {
  markdown: fileList(markdownPlugin, [markdownGuide]),
  media: fileList(mediaPlugin, [
    {
      ...flowImage,
      thumbnail: {
        url: viewerSamples.image.src,
        renew: async (uri, signal) =>
          uri === flowImage.resourceUri && !signal.aborted
            ? viewerSamples.image.src
            : null,
      },
    },
    createPluginListFile(
      projectA,
      viewerSamples.video.path,
      "2026-11-25T04:10:00Z",
    ),
    recording,
  ]),
  pdf: fileList(pdfPlugin, [pdfGuide]),
  "text-editor": fileList(textEditorPlugin, [sourceFile]),
} satisfies Record<BuiltInPackageKey, PluginFilesContent>;

const openFile = fn<(request: PluginFileOpenRequest) => void>();

function GlobalBody({ kind }: { kind: BuiltInPackageKey | "crm" }) {
  const [query, setQuery] = useState("");
  if (kind === "crm")
    return <CrmCompanies companies={crmCompanies} view="list" />;
  return (
    <PluginFilesScreen
      kind={kind === "text-editor" ? "document" : kind}
      content={globalLists[kind]}
      query={query}
      onQueryChange={setQuery}
      onOpenFile={openFile}
    />
  );
}

function CustomAppsWindow({
  plugins = customAppsPlugins,
  activePluginName = crmPlugin.name,
  activePluginId,
  initialPinnedIds,
  navigation,
  onSelect,
  onOpenDetails,
  onPinnedChange,
  ...props
}: Partial<CustomAppsMenuProps> & {
  initialPinnedIds?: readonly string[];
  navigation?: {
    location: CatalogLocation;
    onChange: (next: CatalogLocation) => void;
  };
}) {
  const [localLocation, setLocalLocation] = useState<CatalogLocation>({
    id:
      activePluginId ??
      plugins.find((row) => row.name === activePluginName)?.id,
    details: false,
  });
  const location = navigation?.location ?? localLocation;
  const setLocation = navigation?.onChange ?? setLocalLocation;
  const [pinnedIds, setPinnedIds] = useState<readonly string[]>(
    () =>
      initialPinnedIds ??
      plugins.filter((plugin) => plugin.pinned).map((plugin) => plugin.id),
  );
  const [menuAppId, setMenuAppId] = useState("custom-apps");
  const [section, setSection] = useState<PluginDetailsSection>("overview");
  const textSettings = useTextEditorSettings();
  const rows = plugins.map((entry) => ({
    ...entry,
    pinned: pinnedIds.includes(entry.id),
  }));
  const shown =
    rows.find((row) => row.id === location.id) ??
    rows.find((row) => row.source === "included") ??
    rows[0];
  if (!shown)
    return (
      <CustomAppsMenu
        {...customAppsActions}
        state="ready"
        client="desktop"
        {...props}
        plugins={rows}
      />
    );

  // Only the known package or installation fixture selects the story body.
  const verifiedKey =
    shown.source === "included"
      ? (shown.packageKey ??
        builtInInstallations.find(
          (installation) => installation.id === shown.id,
        )?.packageKey)
      : undefined;
  const builtIn = builtInPlugins.find((plugin) => plugin.name === verifiedKey);
  const bodyKind =
    builtIn?.name ?? (shown.id === "install-crm" ? "crm" : undefined);
  const select = (
    name: string,
    destination: "global" | "details",
    id: string,
  ) => {
    setLocation({ id, details: destination === "details" });
    onSelect?.(name, destination, id);
  };
  const details = (name: string, id: string) => {
    setSection("overview");
    setLocation({ id, details: true });
    onOpenDetails?.(name, id);
  };
  const pin = (name: string, pinned: boolean, id: string) => {
    setPinnedIds((previous) => {
      if (!pinned) return previous.filter((entry) => entry !== id);
      return previous.includes(id) ? previous : [...previous, id];
    });
    if (!pinned && menuAppId === id) setMenuAppId("custom-apps");
    onPinnedChange?.(name, pinned, id);
  };
  const tab = {
    id: location.details ? `${shown.id}-details` : shown.id,
    title: location.details
      ? `${shown.displayName} details`
      : shown.displayName,
    icon: <PluginIcon icon={shown.icon} />,
  };
  const pinnedRows = pinnedIds.flatMap((id) => {
    const row = rows.find((entry) => entry.id === id);
    return row?.hasHome && row.status !== "disabled" ? [row] : [];
  });
  const pinnedApps = pinnedRows.map((row) => ({
    id: row.id,
    label: row.displayName,
    icon: row.icon,
  }));
  const menuPlugin = pinnedRows.find((row) => row.id === menuAppId);
  return (
    <AppShell
      sidebar={
        <Sidebar
          selectedAppId={menuPlugin?.id ?? "custom-apps"}
          pinnedApps={pinnedApps}
          onReorderPinnedApps={(ids) => {
            const moved = new Map(
              pinnedApps.map((app, index) => [app.id, ids[index] ?? app.id]),
            );
            setPinnedIds((previous) =>
              previous.map((id) => moved.get(id) ?? id),
            );
          }}
          onSelectApp={(id) => {
            if (id === "custom-apps") {
              setMenuAppId(id);
              return;
            }
            const row = pinnedRows.find((entry) => entry.id === id);
            if (row) {
              setMenuAppId(id);
              select(row.name, "global", id);
            }
          }}
          onUnpinApp={(id) => {
            const row = pinnedRows.find((entry) => entry.id === id);
            if (row) pin(row.name, false, id);
          }}
          onShowPluginDetails={(id) => {
            const row = pinnedRows.find((entry) => entry.id === id);
            if (row) details(row.name, id);
          }}
          account={account}
          workspace={workspace}
        >
          {menuPlugin ? (
            <PluginSidebarMenu
              entries={[]}
              activePath={
                shown.id === menuPlugin.id && !location.details ? "" : undefined
              }
              onSelect={() => select(menuPlugin.name, "global", menuPlugin.id)}
              onOpenDetails={() => details(menuPlugin.name, menuPlugin.id)}
            />
          ) : (
            <CustomAppsMenu
              {...customAppsActions}
              state="ready"
              client="desktop"
              {...props}
              plugins={rows}
              activePluginId={shown.id}
              onSelect={select}
              onPinnedChange={pin}
              onOpenDetails={details}
            />
          )}
        </Sidebar>
      }
      tabs={[channelTab, tab]}
      activeTabId={tab.id}
      floatingTabs={exampleFloatingTabs}
    >
      <TabFrame>
        {location.details ? (
          <PluginDetailsScreen
            header={
              <PluginDetailsTabHeader
                layout="wide"
                plugin={shown}
                source={shown.source === "dev" ? "project" : shown.source}
                hasServer={false}
                status={shown.status}
                canManage={shown.canManage}
              />
            }
            content={
              builtIn
                ? {
                    state: "ready",
                    plugin: {
                      ...builtInDetailsFor(builtIn),
                      name: shown.name,
                      pinned: shown.pinned,
                    },
                  }
                : { state: "loading" }
            }
            section={section}
            onSectionChange={setSection}
            displaySettings={
              builtIn === textEditorPlugin ? textSettings : undefined
            }
            onOpen={() => setLocation({ id: shown.id, details: false })}
            onPinnedChange={(pinned) => pin(shown.name, pinned, shown.id)}
          />
        ) : (
          <PluginScreen
            plugin={shown}
            header={
              <PluginTabHeader
                layout="wide"
                plugin={shown}
                pinned={shown.pinned}
                onOpenParent={() => setMenuAppId("custom-apps")}
                onOpenDetails={() => details(shown.name, shown.id)}
                onPinnedChange={(pinned) => pin(shown.name, pinned, shown.id)}
              />
            }
            content={{
              state:
                shown.status === "error"
                  ? "error"
                  : bodyKind
                    ? "ready"
                    : "loading",
            }}
          >
            {bodyKind && <GlobalBody key={shown.id} kind={bodyKind} />}
          </PluginScreen>
        )}
      </TabFrame>
    </AppShell>
  );
}

function menuRow(canvasElement: HTMLElement, name: string) {
  const list = canvasElement.querySelector<HTMLElement>(
    "[data-slot=menu-list]",
  );
  if (!list) throw new Error("Missing Custom Apps menu");
  const button = within(list)
    .getByText(name, { selector: '[data-slot="sidebar-menu-item"] span' })
    .closest("button");
  if (!button) throw new Error(`Missing plugin button for ${name}`);
  return button;
}

async function rightClick(canvasElement: HTMLElement, name: string) {
  const label = menuRow(canvasElement, name);
  const bounds = label.getBoundingClientRect();
  await userEvent.pointer({
    keys: "[MouseRight]",
    target: label,
    coords: {
      clientX: bounds.left + bounds.width / 2,
      clientY: bounds.top + bounds.height / 2,
    },
  });
}

/** As a plugin admin sees it: one Badge per plugin, Error first. */
export const Default: Story = {
  render: () => <CustomAppsWindow />,
};

/** A member who doesn't manage the plugins doesn't see Disabled or Update. */
export const AsMember: Story = {
  render: () => (
    <CustomAppsWindow
      plugins={customAppsPlugins
        .filter((plugin) => plugin.status !== "disabled")
        .map((plugin) => ({
          ...plugin,
          canManage: false,
        }))}
    />
  ),
  play: async ({ canvasElement }) => {
    await rightClick(canvasElement, slidesPlugin.displayName);
    const menu = within(
      await within(canvasElement.ownerDocument.body).findByRole("menu"),
    );
    // The menu fades in from opacity 0, so wait until it has shown.
    await waitFor(() =>
      expect(
        menu.getByRole("menuitem", { name: "Unpin from app list" }),
      ).toBeVisible(),
    );
    await expect(
      menu.queryByRole("menuitem", { name: /disable|remove/i }),
    ).not.toBeInTheDocument();
  },
};

async function checkAppsLayout(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  const label = (name: string) =>
    canvas.getByText(name, {
      selector: '[data-slot="sidebar-group-label"] span',
    });
  const apps = label("Apps");
  const builtIn = label("Built-in");
  await expect(apps).toBeVisible();
  await expect(builtIn).toBeVisible();
  await expect(
    builtIn.getBoundingClientRect().top - apps.getBoundingClientRect().top,
  ).toBeCloseTo(32 + 2 + 135 + 16);
  await expect(
    canvas.queryByRole("button", { name: /Browse plugins|Load from folder/ }),
  ).not.toBeInTheDocument();
}

async function openAddMenu(canvasElement: HTMLElement) {
  const body = within(canvasElement.ownerDocument.body);
  await userEvent.click(
    within(canvasElement).getByRole("button", { name: "Add to Apps" }),
  );
  const menu = await body.findByRole("menu");
  await waitFor(() => expect(menu).toBeVisible());
  return within(menu);
}

/** The first installation can start from either the card or the Apps menu. */
export const Empty: Story = {
  render: () => <CustomAppsWindow plugins={builtInInstallations} />,
  play: async ({ canvasElement, canvas }) => {
    await checkAppsLayout(canvasElement);
    await expect(canvas.getByText("No plugins added yet")).toBeVisible();
    await expect(
      canvas.getByText(
        "Add a plugin from a project folder, a package, or an MCP server.",
      ),
    ).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "Add to Apps" }),
    ).toBeVisible();
    const add = canvas.getByRole("button", { name: /Add plugin/ });
    await expect(add.closest('[data-slot="empty"]')).toBeVisible();
  },
};

export const Loading: Story = {
  render: () => (
    <CustomAppsWindow state="loading" plugins={builtInInstallations} />
  ),
  play: async ({ canvasElement }) => {
    await checkAppsLayout(canvasElement);
    for (const plugin of builtInInstallations)
      await expect(menuRow(canvasElement, plugin.displayName)).toBeVisible();
    await expect(
      canvasElement.querySelectorAll('[data-slot="sidebar-items-skeleton"]'),
    ).toHaveLength(4);
  },
};

export const LoadError: Story = {
  render: function Render() {
    const [failed, setFailed] = useState(true);
    return (
      <CustomAppsWindow
        state={failed ? "error" : "ready"}
        plugins={builtInInstallations}
        onRetry={() => setFailed(false)}
      />
    );
  },
  play: async ({ canvas, canvasElement }) => {
    await checkAppsLayout(canvasElement);
    for (const plugin of builtInInstallations)
      await expect(menuRow(canvasElement, plugin.displayName)).toBeVisible();
    await expect(menuRow(canvasElement, "Markdown")).toHaveAttribute(
      "aria-current",
      "page",
    );
    const error = canvas.getByText("Couldn't load plugins.");
    const retry = canvas.getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible();
    await expect(error.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      retry.getBoundingClientRect().top,
    );
  },
};

/** After installation the Apps menu is the only entry to Add plugin. */
export const AddMenu: Story = {
  render: () => <CustomAppsWindow />,
  play: async ({ canvasElement, canvas }) => {
    await expect(
      canvas.queryByRole("button", {
        name: /Add plugin|Browse plugins|Load from folder/,
      }),
    ).not.toBeInTheDocument();
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.hover(canvas.getByRole("button", { name: "Add to Apps" }));
    await body.findByRole("tooltip", { name: "Add to Apps" });
    const menu = await openAddMenu(canvasElement);
    await expect(
      menu.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Add plugin…", "Load from folder…"]);
    await userEvent.click(menu.getByRole("menuitem", { name: "Add plugin…" }));
    await expect(customAppsActions.onAddPlugin).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(body.queryByRole("menu")).toBeNull());
    const reopened = await openAddMenu(canvasElement);
    await userEvent.click(
      reopened.getByRole("menuitem", { name: "Load from folder…" }),
    );
    await expect(customAppsActions.onLoadFromFolder).toHaveBeenCalledTimes(1);
  },
};

/** Only loading a development plugin needs the local runtime (PA-12). */
export const AddMenuRuntimeDisconnected: Story = {
  render: () => <CustomAppsWindow client="runtime-disconnected" />,
  play: async ({ canvasElement }) => {
    const menu = await openAddMenu(canvasElement);
    await expect(
      menu.getByRole("menuitem", { name: "Add plugin…" }),
    ).not.toHaveAttribute("aria-disabled", "true");
    const load = menu.getByRole("menuitem", { name: "Load from folder…" });
    await expect(load).toHaveAttribute("aria-disabled", "true");
    const trigger = load.closest<HTMLElement>('[data-slot="tooltip-trigger"]');
    if (!trigger) throw new Error("Missing disconnected runtime tooltip");
    await userEvent.hover(trigger);
    await within(canvasElement.ownerDocument.body).findByRole("tooltip", {
      name: RUNTIME_DISCONNECTED_HINT,
    });
  },
};

export const AddMenuWithoutFolderHandler: Story = {
  render: () => <CustomAppsWindow onLoadFromFolder={undefined} />,
  play: async ({ canvasElement }) => {
    const menu = await openAddMenu(canvasElement);
    await expect(menu.getAllByRole("menuitem")).toHaveLength(1);
    await expect(
      menu.getByRole("menuitem", { name: "Add plugin…" }),
    ).toBeVisible();
  },
};

/** Right-click on a plugin its admin manages. */
export const PluginMenu: Story = {
  render: () => <CustomAppsWindow />,
  play: async ({ canvasElement }) => {
    await rightClick(canvasElement, slidesPlugin.displayName);
    const menu = within(
      await within(canvasElement.ownerDocument.body).findByRole("menu"),
    );
    // The menu fades in from opacity 0, so wait until it has shown.
    await waitFor(() =>
      expect(menu.getByRole("menuitem", { name: "Disable" })).toBeVisible(),
    );
    await expect(menu.getByRole("menuitem", { name: "Remove…" })).toBeVisible();
  },
};

const selectPlugin = fn();
const openDetails = fn();

export const BuiltInGlobals: Story = {
  render: () => (
    <CustomAppsWindow plugins={builtInInstallations} onSelect={selectPlugin} />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole("button", { name: "Add plugin" }),
    ).toBeVisible();
    await expect(canvas.getByText("Built-in")).toBeVisible();
    for (const [plugin, file, folder] of [
      [markdownPlugin, markdownGuide, "docs"],
      [mediaPlugin, recording, "docs/assets"],
      [pdfPlugin, pdfGuide, "docs"],
      [textEditorPlugin, sourceFile, "src"],
    ] as const) {
      const row = menuRow(canvasElement, plugin.displayName);
      await userEvent.click(row);
      await expect(selectPlugin).toHaveBeenLastCalledWith(
        plugin.name,
        "global",
        `official-${plugin.name}`,
      );
      await expect(row).toHaveAttribute("aria-current", "page");
      const breadcrumb = within(
        canvas.getByRole("navigation", { name: "Breadcrumb" }),
      );
      await expect(
        breadcrumb.getByRole("button", { name: plugin.displayName }),
      ).toHaveAttribute("aria-current", "page");
      const project = within(
        canvas.getByRole("region", { name: file.projectName }),
      );
      const link = project.getByRole("link", { name: file.name });
      await expect(within(link).getByText(file.name)).toBeVisible();
      await expect(within(link).getByText(folder)).toBeVisible();
      await expect(link).toHaveAttribute("href", file.resourceUri);
      await userEvent.click(link);
      await expect(openFile).toHaveBeenLastCalledWith({
        target: file.location,
        element: "fileRow",
        gesture: "click",
      });
    }
  },
};

/** A pre-existing package keeps its address. The server assigned the official Media installation a different one. */
export const BuiltInAddressCollision: Story = {
  render: () => {
    const legacy: CustomAppsPlugin = {
      ...mediaPlugin,
      id: "legacy-media",
      source: "package",
      hasHome: true,
      status: "enabled",
      pinned: true,
      canManage: true,
      updateAvailable: true,
    };
    return (
      <CustomAppsWindow
        activePluginId={legacy.id}
        onSelect={selectPlugin}
        plugins={[
          ...builtInInstallations.map((row) =>
            row.packageKey === "media"
              ? { ...row, name: "work-system-media-2" }
              : row,
          ),
          legacy,
          {
            ...legacy,
            id: "legacy-studio",
            name: "work-system-media",
            displayName: "Studio",
            pinned: false,
          },
        ]}
      />
    );
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    function group(label: string) {
      const items = canvas
        .getByText(label, {
          selector: '[data-slot="sidebar-group-label"] span',
        })
        .closest<HTMLElement>('[data-slot="sidebar-items"]');
      if (!items) throw new Error(`Missing ${label} group`);
      return within(items);
    }
    const apps = group("Apps");
    const builtIn = group("Built-in");
    await expect(
      builtIn.getAllByRole("button").map((row) => row.textContent),
    ).toEqual(["Markdown", "Media", "PDF", "Text Editor"]);
    const officialRow = builtIn.getByRole("button", { name: "Media" });
    const legacyRow = apps.getByRole("button", { name: /^Media/ });
    await userEvent.click(legacyRow);
    await expect(selectPlugin).toHaveBeenLastCalledWith(
      "media",
      "global",
      "legacy-media",
    );
    await expect(
      canvas.queryByRole("link", { name: recording.name }),
    ).not.toBeInTheDocument();
    await userEvent.click(officialRow);
    await expect(selectPlugin).toHaveBeenLastCalledWith(
      "work-system-media-2",
      "global",
      "official-media",
    );
    await expect(officialRow).toHaveAttribute("aria-current", "page");
    await expect(legacyRow).not.toHaveAttribute("aria-current");
    const remoteProject = within(
      canvas.getByRole("region", { name: projectB.name }),
    );
    await userEvent.click(
      remoteProject.getByRole("link", { name: recording.name }),
    );
    await expect(openFile).toHaveBeenLastCalledWith({
      target: recording.location,
      element: "fileRow",
      gesture: "click",
    });
  },
};

/** Server-owned packages retain their opening, pinning and details actions. */
export const BuiltInMenu: Story = {
  render: () => <CustomAppsWindow onOpenDetails={openDetails} />,
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await rightClick(canvasElement, pdfPlugin.displayName);
    const menu = within(await body.findByRole("menu"));
    // The menu fades in from opacity 0, so wait until it has shown.
    await waitFor(() =>
      expect(
        menu.getByRole("menuitem", { name: "Pin to app list" }),
      ).toBeVisible(),
    );
    await expect(
      menu.queryByRole("menuitem", { name: /disable|remove|update|restore/i }),
    ).not.toBeInTheDocument();
    await userEvent.click(
      menu.getByRole("menuitem", { name: "Plugin details" }),
    );
    await expect(openDetails).toHaveBeenLastCalledWith("pdf", "official-pdf");
    const detailsHeading = await body.findByRole("heading", { name: "PDF" });
    // The details open with a fade from opacity 0, so wait until they have shown.
    await waitFor(() => expect(detailsHeading).toBeVisible());
    await expect(body.getByText("Built into Work System")).toBeVisible();
    await userEvent.click(menuRow(canvasElement, "PDF"));
    await expect(
      await body.findByRole("link", { name: pdfGuide.name }),
    ).toHaveAttribute("href", pdfGuide.resourceUri);
  },
};

/** These list rows carry their verified source, assigned address and installation ID. */
export const PinAndOpenBuiltInApps: Story = {
  render: () => (
    <CustomAppsWindow
      plugins={builtInInstallations.map(({ packageKey, ...row }) => ({
        ...row,
        name: packageKey === "pdf" ? "work-system-pdf-2" : row.name,
      }))}
      onSelect={selectPlugin}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    for (const name of ["PDF", "Markdown"]) {
      await rightClick(canvasElement, name);
      const menu = within(await body.findByRole("menu"));
      await userEvent.click(
        menu.getByRole("menuitem", { name: "Pin to app list" }),
      );
    }
    const pinned = within(canvas.getByRole("list", { name: "Pinned apps" }));
    await expect(
      pinned
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["PDF", "Markdown"]);
    for (const [label, address, id] of [
      ["PDF", "work-system-pdf-2", "official-pdf"],
      ["Markdown", "markdown", "official-markdown"],
    ] as const) {
      const button = pinned.getByRole("button", { name: label });
      await userEvent.click(button);
      await expect(selectPlugin).toHaveBeenLastCalledWith(
        address,
        "global",
        id,
      );
      await expect(button).toHaveAttribute("aria-current", "page");
      await expect(menuRow(canvasElement, "Home")).toHaveAttribute(
        "aria-current",
        "page",
      );
      const header = within(
        canvas.getByRole("navigation", { name: "Breadcrumb" }),
      );
      await expect(header.getByRole("button", { name: label })).toHaveAttribute(
        "aria-current",
        "page",
      );
    }
  },
};

const submitSource = fn<(values: AddPluginSourceValues) => void>();
const directoryEntry = {
  name: crmPlugin.name,
  displayName: crmPlugin.displayName,
  version: "1.0.0",
  description: "Companies, deals, and notes kept as .company files.",
  extensions: ["company"],
  category: "Productivity",
  size: 482304,
};

/** Add from the catalog goes through source inspection and review of a regular plugin. */
function AddFromCatalog() {
  const [plugins, setPlugins] = useState<CustomAppsPlugin[]>([]);
  const [step, setStep] = useState<"source" | "review" | null>(null);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [values, setValues] = useState(initialAddPluginValues);
  const [runOn, setRunOn] = useState<PluginRunOn>("device");
  const [location, setLocation] = useState<CatalogLocation>({ details: false });
  const [connected, setConnected] = useState(false);
  const directory = values.source === "browse";
  const plugin = values.source === "remote" ? calendarPlugin : crmPlugin;
  const review: AddPluginReview = {
    plugin,
    version: "1.0.0",
    kind: directory
      ? "screens"
      : values.source === "remote"
        ? "remote"
        : "package",
    entryPoints: ["Home", "Thread"],
    fileTypes: [],
    domains: [],
    skillCount: 0,
    secretKeys: [],
    connection:
      values.source === "remote"
        ? { account: connected ? "Anna" : null }
        : undefined,
  };
  return (
    <Toaster>
      <CustomAppsWindow
        navigation={{ location, onChange: setLocation }}
        plugins={[...builtInInstallations, ...plugins]}
        onAddPlugin={() => {
          setSearch("");
          setCategory("");
          setValues(initialAddPluginValues);
          setConnected(false);
          setRunOn("device");
          setStep("source");
        }}
      />
      {step && (
        <AddPluginDialog
          open
          workspaceName={workspace.name}
          onOpenChange={(open) => {
            if (!open) setStep(null);
          }}
          content={
            step === "source"
              ? {
                  step,
                  values,
                  projects: [{ id: projectA.id, name: projectA.name }],
                  folders:
                    values.projectId === projectA.id ? ["", "plugins/crm"] : [],
                }
              : { step, review, runOn, secrets: {} }
          }
          directory={{
            items: [directoryEntry],
            installed: plugins.map((row) => ({ ...row, version: "1.0.0" })),
            loading: false,
            search,
            category,
            onSearch: setSearch,
            onCategory: setCategory,
            onSelect: () => setStep("review"),
            onView: (name) => {
              setLocation({
                id: plugins.find((row) => row.name === name)?.id,
                details: true,
              });
              setStep(null);
            },
            onRetry: () => setSearch(""),
          }}
          onValuesChange={setValues}
          onChooseFile={() =>
            setValues({
              ...values,
              packageFile: { name: "crm-1.0.0.zip", size: 482304 },
            })
          }
          onDropFile={(file) =>
            setValues({
              ...values,
              packageFile: { name: file.name, size: file.size },
            })
          }
          onContinue={() => setStep("review")}
          onCancel={() => setStep(null)}
          onBack={() => setStep("source")}
          onRunOnChange={setRunOn}
          onConnect={() => setConnected(true)}
          onAdd={() => {
            const row = customAppsPlugins.find(
              (entry) => entry.name === plugin.name,
            );
            if (row) {
              if (!directory) submitSource(values);
              toast.add({
                type: "success",
                title: `${row.displayName} added`,
                actionProps: row.hasHome
                  ? {
                      children: "Open",
                      onClick: () =>
                        setLocation({ id: row.id, details: false }),
                    }
                  : undefined,
              });
              setPlugins((previous) => [
                ...previous.filter((entry) => entry.name !== row.name),
                row,
              ]);
            }
            setStep(null);
          }}
        />
      )}
    </Toaster>
  );
}

export const AddPluginFromCatalog: Story = {
  render: () => <AddFromCatalog />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(canvas.getByRole("button", { name: "Add plugin" }));
    const projectDialog = within(
      await body.findByRole("dialog", { name: "Add plugin" }),
    );
    await userEvent.click(
      projectDialog.getByRole("tab", { name: "Project folder" }),
    );
    const next = projectDialog.getByRole("button", { name: "Continue" });
    await expect(next).toBeDisabled();
    await userEvent.click(
      projectDialog.getByRole("combobox", { name: "Project" }),
    );
    await userEvent.click(
      await body.findByRole("option", { name: projectA.name }),
    );
    const folder = projectDialog.getByRole("combobox", { name: "Folder" });
    await userEvent.click(folder);
    await userEvent.click(
      await body.findByRole("option", { name: "Project root" }),
    );
    await expect(folder).toHaveValue("Project root");
    await userEvent.click(next);
    const addCrm = await projectDialog.findByRole("heading", {
      name: "Add CRM",
    });
    // The dialog fades in from opacity 0, so wait until it has shown.
    await waitFor(() => expect(addCrm).toBeVisible());
    await userEvent.click(projectDialog.getByRole("button", { name: "Add" }));
    await expect(submitSource).toHaveBeenLastCalledWith(
      expect.objectContaining({
        source: "project",
        projectId: projectA.id,
        folderPath: "",
      }),
    );
    await expect(menuRow(canvasElement, "CRM")).toBeVisible();

    await expect(
      canvas.queryByRole("button", { name: /Add plugin/ }),
    ).toBeNull();
    const menu = await openAddMenu(canvasElement);
    await userEvent.click(menu.getByRole("menuitem", { name: "Add plugin…" }));
    const dialogRoot = await body.findByRole("dialog", { name: "Add plugin" });
    const dialog = within(dialogRoot);
    await expect(
      dialog.getByRole("tab", { name: "Browse plugins" }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(dialog.getAllByRole("tab")).toHaveLength(4);
    await userEvent.click(dialog.getByRole("tab", { name: "Package" }));
    // The reopened dialog fades in from opacity 0, so wait until it has shown.
    await waitFor(() =>
      expect(dialog.getByRole("button", { name: "Choose file" })).toBeVisible(),
    );
    await userEvent.click(dialog.getByRole("tab", { name: "MCP server" }));
    await userEvent.type(
      dialog.getByRole("textbox", { name: "Server URL" }),
      "https://mcp.calendar.example/mcp",
    );
    await userEvent.click(dialog.getByRole("button", { name: "Continue" }));
    const addCalendar = await dialog.findByRole("heading", {
      name: "Add Calendar",
    });
    await waitFor(() => expect(addCalendar).toBeVisible());
    const add = dialog.getByRole("button", { name: "Add" });
    await expect(add).toBeDisabled();
    await userEvent.click(dialog.getByRole("button", { name: "Connect" }));
    await expect(dialog.getByText("Connected as Anna")).toBeVisible();
    await expect(add).toBeEnabled();
    await userEvent.click(add);
    await waitFor(() => expect(dialogRoot).not.toBeInTheDocument());
    await expect(
      menuRow(canvasElement, calendarPlugin.displayName),
    ).toBeVisible();
    await expect(
      canvas.queryByRole("button", { name: "Browse plugins" }),
    ).toBeNull();
    const notification = await body.findByRole("dialog", {
      name: "Calendar added",
    });
    await userEvent.click(
      within(notification).getByRole("button", { name: "Open" }),
    );
    await expect(menuRow(canvasElement, "Calendar")).toHaveAttribute(
      "aria-current",
      "page",
    );
    for (const builtIn of builtInPlugins)
      await expect(menuRow(canvasElement, builtIn.displayName)).toBeVisible();
  },
};

export const BrowseFromApps: Story = {
  render: () => <AddFromCatalog />,
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    const menu = await openAddMenu(canvasElement);
    await userEvent.click(menu.getByRole("menuitem", { name: "Add plugin…" }));
    const directory = await body.findByRole("dialog", { name: "Add plugin" });
    const search = within(directory).getByRole("textbox", {
      name: "Search plugins or file types",
    });
    await waitFor(() => expect(search).toHaveFocus());
    await userEvent.keyboard("{Enter}{Enter}");
    await expect(body.getAllByRole("dialog")).toHaveLength(1);
    await expect(
      canvasElement.ownerDocument.querySelectorAll(
        '[data-slot="dialog-overlay"]',
      ),
    ).toHaveLength(1);
    await userEvent.type(search, "crm");
    await userEvent.click(
      within(directory).getByRole("tab", { name: "Package" }),
    );
    await userEvent.click(
      within(directory).getByRole("button", { name: "Choose file" }),
    );
    await userEvent.click(
      within(directory).getByRole("tab", { name: "Browse plugins" }),
    );
    await expect(search).toHaveValue("crm");
    const install = within(directory).getByRole("button", {
      name: "Install CRM",
    });
    await userEvent.click(install);
    await expect(within(directory).queryByRole("tablist")).toBeNull();
    await userEvent.click(await body.findByRole("button", { name: "Back" }));
    await expect(
      await body.findByRole("textbox", {
        name: "Search plugins or file types",
      }),
    ).toHaveValue("crm");
    await expect(install).toHaveFocus();
    await userEvent.click(
      within(directory).getByRole("tab", { name: "Package" }),
    );
    await expect(within(directory).getByText("crm-1.0.0.zip")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(body.queryByRole("dialog")).toBeNull());
  },
};
