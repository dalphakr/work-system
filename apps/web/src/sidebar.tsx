import { useQuery } from "@tanstack/react-query";
import type { conversationCommands } from "@work-system/protocol/conversations";
import { pluginCommands } from "@work-system/protocol/plugins";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { Separator } from "@work-system/ui/components/ui/separator";
import { AccountMenuContent } from "@work-system/ui/patterns/account/account-menu";
import {
  WorkspaceMenuContent,
  type WorkspaceRegistration,
} from "@work-system/ui/patterns/account/workspace-menu";
import { BuiltInAppsOnly } from "@work-system/ui/patterns/plugin/custom-apps-menu";
import { PluginIcon } from "@work-system/ui/patterns/plugin/plugin-icon";
import { PluginSidebarMenu } from "@work-system/ui/patterns/plugin/plugin-sidebar-menu";
import type { SettingsSection } from "@work-system/ui/screens/settings/settings-dialog";
import type { AppUpdateReady } from "@work-system/ui/shell/app-update-button";
import {
  Sidebar as ShellSidebar,
  TAB_LIST_APP_ID,
} from "@work-system/ui/shell/sidebar";
import {
  Bot,
  Box,
  Database,
  FolderClosed,
  GitBranch,
  House,
  LayoutGrid,
  PanelsTopLeft,
  Send,
} from "lucide-react";
import {
  type AriaAttributes,
  cloneElement,
  isValidElement,
  type PointerEventHandler,
  type ReactElement,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { callCommand } from "./api";
import { copyText } from "./clipboard";
import { newMessageEvent } from "./dm-shell";
import type {
  AppId,
  Feature,
  MenuItem,
  ScreenLocation,
  Session,
  SidebarProps,
} from "./feature";
import { AccountInviteDialog } from "./features/account";
import { UpdateServerAddressDialog } from "./features/account/update-server-address-dialog";
import { useChannels } from "./features/conversations/data";
import { hasLocalRuntime } from "./features/local/client";
import { catalogKey, pluginKey } from "./features/plugins/catalog-data";
import { useDeviceHomes } from "./features/plugins/device-homes";
import { opensGlobal } from "./features/plugins/home-status";
import { AppIcon } from "./features/plugins/installed-app-icon";
import { decodePlugin, pluginLocation } from "./features/plugins/location";
import { usePluginPins } from "./features/plugins/pins";
import type { Edit } from "./frame";
import { historySteps } from "./history-access";
import { HistoryButton } from "./history-button";
import { WorkspaceHome } from "./home-menu";
import { iPadBuiltin } from "./ipad/builtins";
import { TabletRecovery } from "./ipad/recovery-context";
import { tabletLayout, tabletViewport } from "./ipad/shell";
import { TabletAgentNavigation } from "./ipad/shell-navigation";
import {
  activeTab,
  clearHistory,
  current,
  jump,
  type Layout,
  mainFrameAt,
  navigate,
  openSidebar,
  pinPreview,
  type SidebarMode,
  selectApp,
} from "./layout";
import { workspaceOrigin } from "./registered-workspaces";
import { RemoveRegistrationDialog } from "./remove-registration-dialog";
import { SidebarResize, sidebarWidth } from "./sidebar-resize";
import {
  appUnread,
  type Registration,
  registrationsInOrder,
  sameRegistration,
} from "./unread";

export const apps = [
  { id: "home", label: "Home", icon: House },
  { id: "dm", label: "DM", icon: Send },
  { id: "files", label: "Project Files", icon: FolderClosed },
  { id: "data", label: "Structured Data", icon: Database },
  { id: "agents", label: "AI Models & Agents", icon: Bot },
  { id: "custom", label: "Custom Apps", icon: LayoutGrid },
] satisfies { id: AppId; label: string; icon: typeof House }[];
const appChosenEvent = "work-system:app-chosen";
/** An app chosen outside the rail (⌃1 to ⌃6, Open models) shows its menu like a rail click (05 NT-12). */
export function announceAppChosen() {
  window.dispatchEvent(new Event(appChosenEvent));
}
const menuIcons = {
  box: Box,
  "folder-closed": FolderClosed,
  bot: Bot,
  "git-branch": GitBranch,
};
const builtInMenuIcons: Partial<Record<string, NonNullable<MenuItem["icon"]>>> =
  {
    "workspace-models": "box",
    "project-files": "folder-closed",
    agents: "bot",
    "github-app": "git-branch",
  };

function _initials(name: string) {
  const words = name.trim().split(/\s+/);
  return (
    words.length > 1
      ? words
          .slice(0, 2)
          .map((w) => w[0])
          .join("")
      : name.slice(0, 2)
  ).toUpperCase();
}
function labelled(button: ReactElement, label: string) {
  return isValidElement<AriaAttributes>(button)
    ? cloneElement(button, { "aria-label": label })
    : button;
}
const portraitSidebar = "(orientation: portrait), (max-width: 1279px)";

function sidebarViewport() {
  return {
    portrait: window.matchMedia(portraitSidebar).matches,
    width: window.innerWidth,
  };
}

function sidebarLimit(
  split: boolean,
  viewport: ReturnType<typeof sidebarViewport>,
) {
  // S-35: leave two 480px panes, the 4px divider, and the 4px Tab Area inset.
  return sidebarWidth(
    split && !viewport.portrait ? viewport.width - 968 : Infinity,
  );
}

export function Sidebar({
  state,
  collapsed,
  rail,
  tablet,
  previewApp,
  onPreviewApp,
  onKeepApp,
  narrow,
  preview,
  reveal,
  onToggle,
  onTogglePointerEnter,
  onTogglePointerLeave,
  onPointerLeave,
  onDestination: dismiss,
  openNotifications,
  edit,
  session,
  features,
  tabs,
  vertical,
  settings,
  history,
  historyButton,
  historyTitle,
  signOut,
  disconnected,
  unread,
  registrations,
  sidebarMode,
  appUpdate,
  markAllNotificationsRead,
  markingAllNotificationsRead,
}: {
  appUpdate?: AppUpdateReady;
  state: Layout;
  collapsed: boolean;
  rail: boolean;
  tablet?: ReturnType<typeof tabletLayout>;
  previewApp?: string;
  onPreviewApp: (
    id: string,
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => void;
  onKeepApp: (id: string) => void;
  narrow: boolean;
  preview: boolean;
  reveal: () => void;
  onToggle: () => void;
  onTogglePointerEnter: PointerEventHandler<HTMLButtonElement>;
  onTogglePointerLeave: PointerEventHandler<HTMLButtonElement>;
  onPointerLeave: () => void;
  onDestination: () => void;
  openNotifications: () => void;
  edit: Edit;
  session: Session;
  features: readonly Feature[];
  tabs: ReactNode;
  vertical: boolean;
  settings: (section?: SettingsSection) => void;
  history: () => void;
  historyButton: (button: ReactElement) => ReactElement;
  historyTitle: (location: ScreenLocation) => string;
  signOut: () => void;
  disconnected: boolean;
  unread?: ReturnType<typeof conversationCommands.summary.output.parse>;
  sidebarMode: SidebarMode;
  registrations: Registration[];
  markAllNotificationsRead: () => void;
  markingAllNotificationsRead: boolean;
}) {
  const list = useChannels({ session, command: callCommand });
  const marks = appUnread(unread, list.data ?? []);
  const menuClick = useRef<MouseEvent | null>(null);
  const pluginPins = usePluginPins(session);
  const installations = useQuery({
    queryKey: [...catalogKey(session), "installed"],
    queryFn: async ({ signal }) =>
      (await callCommand(pluginCommands.list, {}, signal)).plugins,
    enabled: pluginPins.pins.length > 0,
  });
  const deviceHomes = useDeviceHomes(
    session,
    (installations.data ?? []).filter((row) =>
      pluginPins.pins.includes(row.id),
    ),
  );
  const pinned = pluginPins.pins.flatMap(
    (id) =>
      installations.data?.filter(
        (row) =>
          row.id === id &&
          row.status !== "disabled" &&
          (!tablet || !!iPadBuiltin(row)) &&
          opensGlobal(
            row,
            "installed",
            deviceHomes.get(row.id),
            hasLocalRuntime(),
          ),
      ) ?? [],
  );
  const shellId = (id: AppId) =>
    ({
      home: "home",
      dm: "dm",
      files: "project-files",
      agents: "agents",
      data: "structured-data",
      custom: "custom-apps",
    })[id];
  const [pinnedId, selectPinned] = useState<string>();
  const [showTabs, setShowTabs] = useState(true);
  // A hover only changes the menu being shown. Persist the app on selection.
  const previewBuiltin = apps.find((app) => shellId(app.id) === previewApp);
  const menuApp = previewBuiltin?.id ?? state.app;
  const selectedPlugin =
    state.app === "custom"
      ? pinned.find((row) => row.id === pinnedId)
      : undefined;
  const pinnedMenu = previewApp
    ? pinned.find((row) => row.id === previewApp)
    : selectedPlugin;
  const showingTabs =
    vertical && (previewApp ? previewApp === TAB_LIST_APP_ID : showTabs);
  const showingNotifications = !previewApp && state.notificationsOpen;
  function selectMenu(id: string) {
    const tabs = id === TAB_LIST_APP_ID;
    const app = apps.find((app) => shellId(app.id) === id);
    const plugin = pinned.find((row) => row.id === id);
    if (!tabs && !app && !plugin) return;
    setShowTabs(tabs);
    selectPinned(plugin?.id);
    edit((s) => {
      if (tabs) s.notificationsOpen = false;
      else selectApp(s, app?.id ?? "custom");
    });
  }
  function keepPreview() {
    if (previewApp) selectMenu(previewApp);
  }
  useEffect(() => {
    const show = () => {
      selectPinned(undefined);
      setShowTabs(false);
      edit((s) => {
        selectApp(s, "custom");
      });
      reveal();
    };
    window.addEventListener("work-system:open-custom-apps", show);
    // The empty Files tab sends people to the project list in the sidebar.
    const showProjectFiles = () => {
      selectPinned(undefined);
      setShowTabs(false);
      edit((s) => {
        selectApp(s, "files");
      });
      reveal();
    };
    window.addEventListener("work-system:open-project-files", showProjectFiles);
    // The layout already holds the chosen app. The vertical tab list and a
    // pinned app's menu would still cover it, so both step aside.
    const showChosen = () => {
      selectPinned(undefined);
      setShowTabs(false);
    };
    window.addEventListener(appChosenEvent, showChosen);
    const showVerticalTabs = () => {
      setShowTabs(true);
      edit((s) => {
        s.notificationsOpen = false;
      });
      reveal();
    };
    window.addEventListener(
      "work-system:focus-vertical-tabs",
      showVerticalTabs,
    );
    return () => {
      window.removeEventListener("work-system:open-custom-apps", show);
      window.removeEventListener(
        "work-system:open-project-files",
        showProjectFiles,
      );
      window.removeEventListener(appChosenEvent, showChosen);
      window.removeEventListener(
        "work-system:focus-vertical-tabs",
        showVerticalTabs,
      );
    };
  }, [edit, reveal]);
  const [viewport, setViewport] = useState(sidebarViewport);
  useEffect(() => {
    const change = () => setViewport(sidebarViewport());
    window.addEventListener("resize", change);
    return () => window.removeEventListener("resize", change);
  }, []);
  const portrait = tablet?.portrait ?? viewport.portrait;
  const [removing, setRemoving] = useState<Registration>();
  const [updatingAddress, setUpdatingAddress] = useState<Registration>();
  const [inviting, setInviting] = useState(false);
  const [dialog, setDialog] = useState<{
    render: Parameters<NonNullable<SidebarProps["showDialog"]>>[0];
    close: () => void;
  }>();
  const sidebar = useRef<HTMLDivElement>(null);
  const recovery = useContext(TabletRecovery);
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [error, setError] = useState("");
  function run(action: Promise<unknown> | undefined) {
    action?.catch((e: unknown) =>
      setError(e instanceof Error ? e.message : "Could not switch workspaces."),
    );
  }
  const tab = activeTab(state);
  const pane = state.frames[tab.selected];
  const frame = state.frames[state.focus];
  if (!pane || !frame) return null;
  const location = current(pane);
  const historyFrame = frame.id;
  function chooseVisit(index: number) {
    onDestination();
    edit((s) => jump(s, historyFrame, index));
  }
  function onDestination() {
    keepPreview();
    dismiss();
  }
  function open(place: ScreenLocation, background = false, keepMenu = false) {
    if (!keepMenu) onDestination();
    if (place.kind === "new-dm" && !background) {
      window.dispatchEvent(new Event(newMessageEvent));
      return;
    }
    const event = menuClick.current?.eventPhase ? menuClick.current : null;
    const newBackground =
      background || Boolean(event?.metaKey || event?.ctrlKey);
    const pinned = (event?.detail ?? 0) >= 2;
    edit((s) => {
      openSidebar(s, place, newBackground, sidebarMode);
      if (pinned && !newBackground && s.preview === s.focus)
        pinPreview(s, s.focus);
    });
  }
  const sidebarProps: SidebarProps = {
    session,
    location,
    command: callCommand,
    showDialog(render) {
      // The dialog is mounted outside the menu and owns input until closed.
      // A portalled dialog may swallow the pointer leave from the preview.
      if (preview) dismiss();
      const entry = {
        render,
        close() {
          setDialog((current) => (current === entry ? undefined : current));
          requestAnimationFrame(() => {
            if (document.activeElement === document.body)
              sidebar.current
                ?.querySelector<HTMLButtonElement>(
                  '[data-slot="app-menu"] button[aria-expanded]',
                )
                ?.focus({ preventScroll: true });
          });
        },
      };
      setDialog((current) => current ?? entry);
    },
    keepOpen(place) {
      onDestination();
      edit((s) => {
        openSidebar(s, place, false, sidebarMode);
        const id = mainFrameAt(s, place);
        if (id && s.preview === id) pinPreview(s, id);
      });
    },
    navigate(place, options) {
      // A thread in the sidebar (a notification, 05 NT-19) opens by 02 S-60 to S-64,
      // so its background tab goes next to the active tab. Menu rows keep S-06.
      if (
        options?.target &&
        (options.target !== "background" || options.element === "thread")
      ) {
        onDestination();
        edit((s) => navigate(s, activeTab(s).selected, place, options));
      } else open(place, options?.target === "background");
    },
  };
  const sections = features.flatMap((f) => f.sidebar ?? []);
  const Notifications = features.find((f) => f.notifications)?.notifications;
  const has = (kind: string) =>
    features.some((f) => f.screens.some((screen) => screen.kind === kind));
  const active = {
    workspaceId: session.workspace.id,
    memberId: session.member.id,
    origin: workspaceOrigin(),
    notifications: unread?.notifications ?? 0,
    workspaceName: session.workspace.name,
    memberEmail: session.member.email,
  };
  const otherUnread = registrations.some(
    (r) => !sameRegistration(r, active) && r.notifications > 0,
  );
  const registrationId = (row: Registration) =>
    JSON.stringify([row.origin, row.workspaceId, row.memberId]);
  const all = registrationsInOrder(active, registrations);
  const registrationRows: WorkspaceRegistration[] = all.map((row) => ({
    id: registrationId(row),
    workspaceName: row.workspaceName ?? new URL(row.origin).host,
    serverAddress: row.origin,
    email: row.memberEmail ?? "",
    unread: row.notifications > 0,
    signedIn: row.signedIn !== false,
  }));
  function extra(type: "accountMenu" | "workspaceMenu", defaults: string[]) {
    return features
      .flatMap((f) => f[type] ?? [])
      .filter(
        (i) =>
          !defaults.includes(i.id) &&
          (!i.roles || i.roles.includes(session.member.role)),
      )
      .map((item) => {
        const name = item.icon ?? builtInMenuIcons[item.id];
        const Icon =
          type === "workspaceMenu" && name ? menuIcons[name] : undefined;
        return (
          <DropdownMenuItem key={item.id} onClick={() => open(item.location)}>
            {Icon && <Icon aria-hidden />}
            {item.title}
          </DropdownMenuItem>
        );
      });
  }
  const resizable = !narrow && !collapsed && !preview && !(tablet && rail);
  const split = tab.panes.length === 2;
  const widthLimit = tablet
    ? sidebarWidth(tablet.sidebarLimit)
    : sidebarLimit(split, viewport);
  const width = sidebarWidth(
    tablet && rail ? undefined : state.sidebarWidth,
    preview || (tablet && rail) ? Infinity : widthLimit,
  );
  return (
    <div
      ref={sidebar}
      className={`ws-side ${collapsed ? "is-collapsed" : ""}`}
      data-rail-preview={(rail && preview) || undefined}
      style={
        (!narrow && !collapsed) || (rail && preview) ? { width } : undefined
      }
      onPointerLeave={rail ? undefined : onPointerLeave}
      onClickCapture={(event) => {
        menuClick.current = event.nativeEvent;
      }}
    >
      <ShellSidebar
        appUpdate={appUpdate}
        customAppsLabel={tablet ? "Built-in apps" : undefined}
        layout={!rail && portrait ? "portrait" : "landscape"}
        railOnly={rail && collapsed}
        onDismissOverlay={
          !collapsed && (narrow || preview || (tablet && rail))
            ? dismiss
            : undefined
        }
        onPreviewApp={rail ? onPreviewApp : undefined}
        onLeavePreview={rail ? onPointerLeave : undefined}
        collapsed={collapsed}
        preview={preview}
        previewAppId={previewApp}
        selectedAppId={
          vertical && showTabs
            ? TAB_LIST_APP_ID
            : (selectedPlugin?.id ?? shellId(state.app))
        }
        pinnedApps={pinned.map((row) => ({
          id: row.id,
          label: row.displayName,
          icon: <AppIcon session={session} plugin={row} />,
        }))}
        onReorderPinnedApps={pluginPins.reorder}
        onUnpinApp={(id) => pluginPins.set(id, false)}
        onShowPluginDetails={(id) => {
          const app = pinned.find((row) => row.id === id);
          open({
            kind: "plugin-details",
            id: pluginKey("installed", id),
            title: app ? `${app.displayName} details` : "Plugin details",
          });
        }}
        showTabListButton={vertical}
        onSwitchToHorizontalTabs={() =>
          window.dispatchEvent(new Event("work-system:horizontal-tabs"))
        }
        disabledAppIds={apps
          .filter(
            (app) =>
              app.id !== "home" && !sections.some((sec) => sec.app === app.id),
          )
          .map((app) => shellId(app.id))}
        disabledHeaderButtons={[
          ...(Notifications ? [] : ["notifications" as const]),
          ...(has("search") ? [] : ["search" as const]),
        ]}
        account={{
          name: session.member.name,
          email: session.member.email,
          avatarUrl: session.member.avatar ?? undefined,
        }}
        workspace={{ name: session.workspace.name }}
        notificationsUnread={Boolean(unread?.notifications)}
        notificationsOpen={Boolean(Notifications) && showingNotifications}
        otherWorkspacesUnread={otherUnread}
        appUnread={marks}
        onSelectApp={(id) => {
          selectMenu(id);
          const selected = pinned.find((row) => row.id === id);
          if (rail && !(tablet && selected)) onKeepApp(id);
          if (selected)
            open(
              pluginLocation(
                { pluginId: selected.id, entrypoint: "global" },
                selected.displayName,
              ),
              false,
              !tablet,
            );
        }}
        onToggleSidebar={() => {
          keepPreview();
          onToggle();
        }}
        onTogglePointerEnter={onTogglePointerEnter}
        onTogglePointerLeave={onTogglePointerLeave}
        onOpenHistory={history}
        renderHistoryButton={historyButton}
        onClearHistory={() => edit(clearHistory)}
        onOpenNotifications={() => {
          if (!collapsed && showingNotifications)
            edit((s) => {
              s.notificationsOpen = false;
            });
          else openNotifications();
        }}
        onMarkAllNotificationsAsRead={markAllNotificationsRead}
        markingAllNotificationsAsRead={markingAllNotificationsRead}
        onOpenNotificationSettings={() => settings("notifications")}
        onOpenSearch={() => open({ kind: "search" })}
        canGoBack={historySteps(frame, state.historyAccess, -1, 1).length > 0}
        canGoForward={historySteps(frame, state.historyAccess, 1, 1).length > 0}
        renderBackButton={(button) => (
          <HistoryButton
            frame={frame}
            access={state.historyAccess}
            step={-1}
            choose={chooseVisit}
            trigger={button}
            title={historyTitle}
          />
        )}
        renderForwardButton={(button) => (
          <HistoryButton
            frame={frame}
            access={state.historyAccess}
            step={1}
            choose={chooseVisit}
            trigger={button}
            title={historyTitle}
          />
        )}
        renderWorkspaceTrigger={(button) => (
          <DropdownMenu
            open={workspaceMenuOpen}
            onOpenChange={setWorkspaceMenuOpen}
          >
            <DropdownMenuTrigger
              aria-label="Workspace menu"
              render={labelled(button, "Workspace menu")}
              onContextMenu={(event) => {
                event.preventDefault();
                setWorkspaceMenuOpen(true);
              }}
              onKeyDown={(event) => {
                if (event.shiftKey && event.key === "F10") {
                  event.preventDefault();
                  setWorkspaceMenuOpen(true);
                }
              }}
            />
            <WorkspaceMenuContent
              workspaceName={session.workspace.name}
              serverAddress={workspaceOrigin()}
              canManage={session.member.role !== "member"}
              registrations={
                window.workSystemWorkspaces ? registrationRows : undefined
              }
              currentRegistrationId={registrationId(active)}
              extraItems={
                <>
                  {extra("workspaceMenu", [
                    "members",
                    "invite-people",
                    "workspace-settings",
                  ])}
                  {recovery && (
                    <DropdownMenuItem
                      onClick={() => run(window.workSystemWorkspaces?.manage())}
                    >
                      <PanelsTopLeft aria-hidden />
                      Manage workspaces
                    </DropdownMenuItem>
                  )}
                </>
              }
              onAction={(action) => {
                if (action === "workspace-settings")
                  settings(
                    session.member.role === "member"
                      ? "workspace-github"
                      : "workspace-general",
                  );
                else if (action === "add-workspace")
                  run(
                    recovery
                      ? window.workSystemWorkspaces?.openAddWorkspace?.("")
                      : window.workSystemWorkspaces?.manage(),
                  );
                else if (action === "invite") setInviting(true);
                else open({ kind: "members", title: "Members" });
              }}
              onRegistrationAction={(item, action) => {
                const row = all.find((r) => registrationId(r) === item.id);
                if (!row) return;
                if (recovery && action !== "copy-address")
                  recovery.onRegistrationAction(row, action);
                else if (action === "remove") setRemoving(row);
                else if (action === "update-address") setUpdatingAddress(row);
                else if (action === "copy-address") run(copyText(row.origin));
                else run(window.workSystemWorkspaces?.select(row));
              }}
            />
          </DropdownMenu>
        )}
        renderAccountTrigger={(button) => (
          <DropdownMenu
            open={accountMenuOpen}
            onOpenChange={setAccountMenuOpen}
          >
            <DropdownMenuTrigger
              aria-label="Account menu"
              render={labelled(button, "Account menu")}
              onContextMenu={(event) => {
                event.preventDefault();
                setAccountMenuOpen(true);
              }}
              onKeyDown={(event) => {
                if (event.shiftKey && event.key === "F10") {
                  event.preventDefault();
                  setAccountMenuOpen(true);
                }
              }}
            />
            <AccountMenuContent
              name={session.member.name}
              email={session.member.email}
              side={portrait && !rail ? "top" : "right"}
              extraItems={extra("accountMenu", [
                "profile",
                "settings",
                "sign-out",
              ])}
              onAction={(action) => {
                if (action === "sign-out") signOut();
                else settings(action === "profile" ? "profile" : "navigation");
              }}
            />
          </DropdownMenu>
        )}
      >
        {disconnected && (
          <p role="status" className="px-2 py-1 text-xs text-muted-foreground">
            Reconnecting…
          </p>
        )}
        <div
          className={
            // The Structured Data menu scrolls only its table list, so it takes the menu's height.
            menuApp === "data"
              ? "flex h-full min-w-0 flex-col px-1"
              : "flex min-h-full min-w-0 flex-col px-1"
          }
        >
          {Notifications && showingNotifications ? (
            <div className="-mx-1 flex flex-1 flex-col">
              <Notifications
                {...sidebarProps}
                markAllAsRead={markAllNotificationsRead}
                markingAllAsRead={markingAllNotificationsRead}
              />
            </div>
          ) : showingTabs ? (
            tabs
          ) : pinnedMenu ? (
            <PluginSidebarMenu
              entries={pinnedMenu.menu.map((item) => ({
                icon: <PluginIcon />,
                path: item.path,
                title: item.title,
              }))}
              activePath={
                decodePlugin(location)?.pluginId === pinnedMenu.id
                  ? (decodePlugin(location)?.path ?? "")
                  : undefined
              }
              onSelect={(path) =>
                open(
                  pluginLocation(
                    {
                      pluginId: pinnedMenu.id,
                      entrypoint: "global",
                      path: path || "/",
                    },
                    pinnedMenu.displayName,
                  ),
                )
              }
              onKeep={(path) =>
                sidebarProps.keepOpen?.(
                  pluginLocation(
                    {
                      pluginId: pinnedMenu.id,
                      entrypoint: "global",
                      path: path || "/",
                    },
                    pinnedMenu.displayName,
                  ),
                )
              }
              onOpenDetails={() =>
                open({
                  kind: "plugin-details",
                  id: pluginKey("installed", pinnedMenu.id),
                  title: `${pinnedMenu.displayName} details`,
                })
              }
            />
          ) : (
            <>
              {menuApp === "home" && (
                <div className="-mx-1 flex flex-1 flex-col">
                  <WorkspaceHome
                    {...sidebarProps}
                    threadsUnreadCount={unread?.threads ?? 0}
                    ProjectProvider={
                      features.find((f) => f.homeProjects)?.homeProjects
                    }
                  />
                </div>
              )}
              {sections
                .filter(
                  (sec) =>
                    sec.app === menuApp &&
                    !(
                      sec.app === "home" &&
                      ["projects", "workspace-channels"].includes(sec.id)
                    ),
                )
                .map(({ id, title, ownHeading, component: Section }, index) => (
                  <section
                    key={id}
                    className={
                      // These menus center their empty state in the height left below them.
                      id === "project-folders" || id === "direct-messages"
                        ? "flex flex-1 flex-col"
                        : id === "databases"
                          ? "flex min-h-0 flex-1 flex-col"
                          : id === "custom-apps" ||
                              (tablet && id === "private-agents")
                            ? "-mx-1"
                            : undefined
                    }
                  >
                    {/* No divider below the menu header (design 03). The AI Models & Agents
                        menu lists its items without dividers. */}
                    {index > 0 && menuApp !== "agents" && (
                      <Separator className="my-2" />
                    )}
                    {!ownHeading && (
                      <h2 className="px-2 py-1 text-xs font-medium text-muted-foreground">
                        {title}
                      </h2>
                    )}
                    {tablet && id === "private-agents" ? (
                      <TabletAgentNavigation {...sidebarProps} />
                    ) : tablet && id === "custom-apps" ? (
                      <BuiltInAppsOnly value>
                        <Section {...sidebarProps} />
                      </BuiltInAppsOnly>
                    ) : (
                      <Section {...sidebarProps} />
                    )}
                  </section>
                ))}
            </>
          )}
        </div>
      </ShellSidebar>
      {resizable && (
        <SidebarResize
          width={width}
          limit={widthLimit}
          preferredWidth={state.sidebarWidth}
          readLimit={() => {
            if (!tablet) return sidebarLimit(split, sidebarViewport());
            const { width, height } = tabletViewport();
            return sidebarWidth(
              tabletLayout(width, height, split).sidebarLimit,
            );
          }}
          onResize={(next) =>
            edit((s) => {
              s.sidebarWidth = next;
            })
          }
        />
      )}
      {error && <p role="alert">{error}</p>}
      {dialog?.render(dialog.close, sidebarProps)}
      {inviting && (
        <AccountInviteDialog
          session={session}
          command={callCommand}
          onClose={() => setInviting(false)}
        />
      )}
      {removing && (
        <RemoveRegistrationDialog
          key={registrationId(removing)}
          registration={removing}
          close={() => setRemoving(undefined)}
        />
      )}
      {updatingAddress && window.workSystemWorkspaces?.updateAddress && (
        <UpdateServerAddressDialog
          key={registrationId(updatingAddress)}
          open
          target={{
            origin: updatingAddress.origin,
            workspaceId: updatingAddress.workspaceId,
            memberId: updatingAddress.memberId,
            workspaceName:
              updatingAddress.workspaceName ??
              new URL(updatingAddress.origin).host,
            memberEmail: updatingAddress.memberEmail ?? "",
          }}
          onOpenChange={(open) => {
            if (!open) setUpdatingAddress(undefined);
          }}
          onVerify={(newAddress) => {
            const update = window.workSystemWorkspaces?.updateAddress;
            if (!update)
              return Promise.resolve({
                ok: false,
                code: "unavailable",
                reason: "Updating the server address requires the desktop app.",
              });
            return update(
              {
                origin: updatingAddress.origin,
                workspaceId: updatingAddress.workspaceId,
                memberId: updatingAddress.memberId,
              },
              newAddress,
            );
          }}
          onAddWorkspace={(address) => {
            run(window.workSystemWorkspaces?.openAddWorkspace?.(address));
          }}
        />
      )}
    </div>
  );
}
