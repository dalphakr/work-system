import "./focus.css";
import {
  Avatar,
  AvatarBadge,
  AvatarFallback,
  AvatarImage,
} from "@work-system/ui/components/ui/avatar";
import { Button } from "@work-system/ui/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { Kbd } from "@work-system/ui/components/ui/kbd";
import { Separator } from "@work-system/ui/components/ui/separator";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { createToastManager } from "@work-system/ui/components/ui/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { nameInitials } from "@work-system/ui/lib/initials";
import { cn } from "@work-system/ui/lib/utils";
import { UnreadBadge } from "@work-system/ui/patterns/unread/unread-badge";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  BellDotIcon,
  BellIcon,
  BellOffIcon,
  BotIcon,
  CheckCheckIcon,
  ChevronDownIcon,
  ChevronsUpDownIcon,
  DatabaseIcon,
  FolderClosedIcon,
  GalleryVerticalEndIcon,
  HistoryIcon,
  HouseIcon,
  InfoIcon,
  LayoutGridIcon,
  type LucideIcon,
  PanelLeftIcon,
  PanelTopIcon,
  PinIcon,
  PinOffIcon,
  SearchIcon,
  SendIcon,
  SettingsIcon,
  Trash2Icon,
} from "lucide-react";
import {
  type PointerEvent,
  type PointerEventHandler,
  type ReactElement,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  AppUpdateAnnouncement,
  AppUpdateButton,
  type AppUpdateReady,
} from "./app-update-button";
import { SHELL_SHORTCUTS } from "./shell-menus";

export type ShellAppId =
  | "home"
  | "dm"
  | "project-files"
  | "structured-data"
  | "agents"
  | "custom-apps";

export const SHELL_APPS: ReadonlyArray<{
  id: ShellAppId;
  label: string;
  icon: LucideIcon;
}> = [
  { id: "home", label: "Home", icon: HouseIcon },
  { id: "dm", label: "DM", icon: SendIcon },
  { id: "project-files", label: "Project Files", icon: FolderClosedIcon },
  { id: "structured-data", label: "Structured Data", icon: DatabaseIcon },
  { id: "agents", label: "AI Models & Agents", icon: BotIcon },
  { id: "custom-apps", label: "Custom Apps", icon: LayoutGridIcon },
];

/** The app id of the tab list button, shown when tabs are listed in the sidebar. */
export const TAB_LIST_APP_ID = "tabs";

const workspaceLetters = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
});

export type PinnedApp = {
  id: string;
  label: string;
  /** A 16px icon, usually a lucide icon. */
  icon: ReactNode;
};

export type ShellAccount = {
  name: string;
  /** Shown under the name in the portrait layout. */
  email?: string;
  avatarUrl?: string;
};

export type ShellWorkspace = {
  /** Identifies a registration even when two workspaces have the same name. */
  id?: string;
  name: string;
  avatarUrl?: string;
};

/** Unread marks on an App List button (05 UR-06). */
export type ShellAppUnread = {
  /** Unread notifications, not counting quiet ones. Shown as a small emphasized Badge. */
  count?: number;
  /** Unread items without notifications, such as unread channels. A dot when `count` is 0. */
  unread?: boolean;
};

/** landscape: the app list is a column beside the menu. portrait: the app list sits above the menu. */
export type SidebarLayout = "landscape" | "portrait";

/** Menu header buttons that can be shown as Coming soon (02 S-03). */
export type SidebarHeaderButton = "notifications" | "search";

/**
 * Wraps a shell button, for example with a DropdownMenuTrigger whose render is the button.
 * The button keeps its look, label, and unread marks.
 */
export type SidebarButtonSlot = (button: ReactElement) => ReactNode;

export type SidebarProps = {
  customAppsLabel?: string;
  layout?: SidebarLayout;
  /** Hide the detail menu. Narrow windows keep only the App Menu. */
  collapsed?: boolean;
  /** Keep the landscape app rail visible while collapsed. */
  railOnly?: boolean;
  /** A ShellAppId, the id of a pinned app, or TAB_LIST_APP_ID. */
  selectedAppId: string;
  /** Previewing another menu leaves the current app selected. */
  previewAppId?: string;
  onLeavePreview?: () => void;
  pinnedApps: PinnedApp[];
  /** The complete order of pinned app IDs after a drop (07 PE-06). The caller saves it. */
  onReorderPinnedApps?: (ids: string[]) => void;
  /** Apps without screens yet: disabled with the Tooltip Coming soon (02 S-03). */
  disabledAppIds?: readonly string[];
  /** Menu header buttons without screens yet: disabled with the Tooltip Coming soon (02 S-03). */
  disabledHeaderButtons?: readonly SidebarHeaderButton[];
  /** Adds the tab list button for the setting that lists tabs in the sidebar. */
  showTabListButton?: boolean;
  onSwitchToHorizontalTabs?: () => void;
  /** R-07: supply only a ready browser build or a downloaded and verified desktop release. */
  appUpdate?: AppUpdateReady;
  account: ShellAccount;
  workspace: ShellWorkspace;
  /**
   * The notifications button shows bell-dot while there are unread notifications
   * and bell otherwise (05 UR-06). Defaults to true, as in the Figma reference frames.
   */
  notificationsUnread?: boolean;
  /**
   * The notification list replaces the menu (05 NT-12): the notifications button is Active and
   * its right-click menu reads Hide notifications. Pass NotificationsMenu as children meanwhile.
   */
  notificationsOpen?: boolean;
  /** Another registered workspace has unread notifications: a dot on the workspace button (02 A-13). */
  otherWorkspacesUnread?: boolean;
  /** Unread marks of the Home and DM buttons, by app id. */
  appUnread?: Partial<Record<ShellAppId, ShellAppUnread>>;
  /** Focused frame has a back entry. The Back button is disabled otherwise (02 S-22). Defaults to true. */
  canGoBack?: boolean;
  /** Focused frame has a forward entry. The Forward button is disabled otherwise (02 S-22). Defaults to true. */
  canGoForward?: boolean;
  /** Wraps the Back button, for the menu of back entries on right-click or long press (02 S-22). */
  renderBackButton?: SidebarButtonSlot;
  /** Wraps the Forward button, for the menu of forward entries. */
  renderForwardButton?: SidebarButtonSlot;
  /** Wraps the History button, for the HistoryPopover (02 S-23). */
  renderHistoryButton?: SidebarButtonSlot;
  /** Dropdown content anchored to the workspace button, such as WorkspaceMenuContent. */
  workspaceMenu?: ReactNode;
  /** Dropdown content anchored to the account button. Use AccountMenuContent with side="top" in portrait. */
  accountMenu?: ReactNode;
  /**
   * Wraps the workspace switch button, for the workspace menu. Right-click calls
   * onOpenWorkspaceMenu, so control the menu's open state to open it on right-click too.
   */
  renderWorkspaceTrigger?: SidebarButtonSlot;
  /**
   * Wraps the account button (the Avatar, or the account row in portrait), for the account
   * menu. Right-click calls onOpenAccountMenu, as with the workspace button.
   */
  renderAccountTrigger?: SidebarButtonSlot;
  /** Menu of the selected app, such as HomeMenu or VerticalTabList. */
  children?: ReactNode;
  onSelectApp?: (appId: string) => void;
  /** Supply on both the collapsed rail and its preview to replace app tooltips. */
  onPreviewApp?: (
    appId: string,
    event: PointerEvent<HTMLButtonElement>,
  ) => void;
  onOpenAccountMenu?: () => void;
  onOpenWorkspaceMenu?: () => void;
  /**
   * Click of the notifications button and Show notifications or Hide notifications in its
   * right-click menu. It turns the notification list on or off (05 NT-12, NT-20).
   */
  onOpenNotifications?: () => void;
  /** Mark all as read in the notifications button's right-click menu (05 NT-20). */
  onMarkAllNotificationsAsRead?: () => void;
  markingAllNotificationsAsRead?: boolean;
  /** Notification settings in the notifications button's right-click menu (05 NT-20). */
  onOpenNotificationSettings?: () => void;
  onOpenSearch?: () => void;
  onToggleSidebar?: () => void;
  onDismissOverlay?: () => void;
  preview?: boolean;
  onTogglePointerEnter?: PointerEventHandler<HTMLButtonElement>;
  onTogglePointerLeave?: PointerEventHandler<HTMLButtonElement>;
  onGoBack?: () => void;
  onGoForward?: () => void;
  /** Click, and Show history in the History button's right-click menu. */
  onOpenHistory?: () => void;
  /** Clear history in the History button's right-click menu. */
  onClearHistory?: () => void;
  /** Unpin from app list in a pinned app's right-click menu. */
  onUnpinApp?: (appId: string) => void;
  /** Plugin details in a pinned app's right-click menu (07 PE-06). */
  onShowPluginDetails?: (appId: string) => void;
};

export function Sidebar({
  layout = "landscape",
  collapsed = false,
  railOnly = false,
  customAppsLabel,
  selectedAppId,
  previewAppId,
  onLeavePreview,
  pinnedApps,
  onReorderPinnedApps,
  disabledAppIds = [],
  disabledHeaderButtons = [],
  showTabListButton = false,
  onSwitchToHorizontalTabs,
  appUpdate,
  account,
  workspace,
  notificationsUnread = true,
  notificationsOpen = false,
  otherWorkspacesUnread = false,
  appUnread,
  canGoBack = true,
  canGoForward = true,
  renderBackButton = keepButton,
  renderForwardButton = keepButton,
  renderHistoryButton = keepButton,
  renderWorkspaceTrigger,
  renderAccountTrigger,
  workspaceMenu,
  accountMenu,
  children,
  onSelectApp,
  onPreviewApp,
  onOpenAccountMenu,
  onOpenWorkspaceMenu,
  onOpenNotifications,
  onMarkAllNotificationsAsRead,
  markingAllNotificationsAsRead,
  onOpenNotificationSettings,
  onOpenSearch,
  onToggleSidebar,
  onDismissOverlay,
  preview,
  onTogglePointerEnter,
  onTogglePointerLeave,
  onGoBack,
  onGoForward,
  onOpenHistory,
  onClearHistory,
  onUnpinApp,
  onShowPluginDetails,
}: SidebarProps) {
  const [updateToasts] = useState(() => createToastManager());
  const compact = collapsed && !railOnly;
  const railPreview = preview && layout === "landscape" && !!onPreviewApp;
  const sidebarRef = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const sidebar = sidebarRef.current;
    if (!railPreview || !sidebar || !onLeavePreview) return;
    const doc = sidebar.ownerDocument;
    const leave = () => {
      // Base UI mounts menu popups and their backdrops in a portal. Escape
      // restores focus to the trigger before the next pointer movement.
      if (!sidebar.querySelector("[data-popup-open][data-pressed]"))
        onLeavePreview();
    };
    const move = (event: globalThis.PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Element &&
        sidebar.contains(target) &&
        target.closest('[data-slot="service-menu"], [data-sidebar-toggle]')
      )
        return;
      leave();
    };
    doc.addEventListener("pointermove", move, true);
    doc.documentElement.addEventListener("pointerleave", leave);
    return () => {
      doc.removeEventListener("pointermove", move, true);
      doc.documentElement.removeEventListener("pointerleave", leave);
    };
  }, [railPreview, onLeavePreview]);

  function appButtonProps(appId: string) {
    const selected = appId === selectedAppId;
    return {
      appId,
      layout,
      selected,
      expanded:
        onPreviewApp &&
        !collapsed &&
        !notificationsOpen &&
        appId === (previewAppId ?? selectedAppId),
      onPreviewApp,
      onSelect: () => onSelectApp?.(appId),
    };
  }

  const updateButton = appUpdate && (
    <AppUpdateButton
      update={appUpdate}
      side={layout === "landscape" ? "right" : "top"}
      onOpen={() => updateToasts.close()}
    />
  );
  const appButtons = SHELL_APPS.map((app, index) => {
    // ⌃1 to ⌃6 choose the default apps in order (02 S-81).
    const appShortcut = `⌃${index + 1}`;
    const label =
      app.id === "custom-apps" && customAppsLabel ? customAppsLabel : app.label;
    return (
      <AppButton
        key={app.id}
        {...appButtonProps(app.id)}
        label={label}
        shortcut={appShortcut}
        disabled={disabledAppIds.includes(app.id)}
        unread={appUnread?.[app.id]}
        menu={
          <ContextMenuItem
            disabled={disabledAppIds.includes(app.id)}
            onClick={() => onSelectApp?.(app.id)}
          >
            <app.icon aria-hidden />
            Open {label}
            <ContextMenuShortcut>{appShortcut}</ContextMenuShortcut>
          </ContextMenuItem>
        }
      >
        <app.icon />
      </AppButton>
    );
  });
  const pinnedAppList = (
    <PinnedAppList
      apps={pinnedApps}
      layout={layout}
      onReorder={onReorderPinnedApps}
    >
      {(app) => (
        <AppButton
          {...appButtonProps(app.id)}
          label={app.label}
          disabled={disabledAppIds.includes(app.id)}
          menu={
            <>
              <ContextMenuItem
                disabled={disabledAppIds.includes(app.id)}
                onClick={() => onSelectApp?.(app.id)}
              >
                <ArrowUpRightIcon aria-hidden />
                Open
              </ContextMenuItem>
              <ContextMenuItem onClick={() => onUnpinApp?.(app.id)}>
                <PinOffIcon aria-hidden />
                Unpin from app list
              </ContextMenuItem>
              <ContextMenuItem onClick={() => onShowPluginDetails?.(app.id)}>
                <InfoIcon aria-hidden />
                Plugin details
              </ContextMenuItem>
            </>
          }
        >
          {app.icon}
        </AppButton>
      )}
    </PinnedAppList>
  );
  const tabListSelected = selectedAppId === TAB_LIST_APP_ID;
  const selectTabList = () => onSelectApp?.(TAB_LIST_APP_ID);
  const tabListMenu = (
    <>
      <ContextMenuItem onClick={selectTabList}>
        <GalleryVerticalEndIcon aria-hidden />
        Open Tabs
        <ContextMenuShortcut>
          {SHELL_SHORTCUTS.verticalTabs}
        </ContextMenuShortcut>
      </ContextMenuItem>
      {onSwitchToHorizontalTabs && (
        <ContextMenuItem onClick={onSwitchToHorizontalTabs}>
          <PanelTopIcon aria-hidden />
          Switch to horizontal tabs
        </ContextMenuItem>
      )}
    </>
  );
  const toggleLabel = collapsed
    ? "Expand sidebar"
    : preview
      ? "Keep sidebar open"
      : "Collapse sidebar";
  const shortcuts = {
    toggleSidebar: SHELL_SHORTCUTS.toggleSidebar,
    back: SHELL_SHORTCUTS.back,
    forward: SHELL_SHORTCUTS.forward,
    history: SHELL_SHORTCUTS.history,
    notifications: SHELL_SHORTCUTS.notifications,
    search: SHELL_SHORTCUTS.search,
  };

  const appMenu = (
    <div
      data-slot="app-menu"
      data-tauri-drag-region="deep"
      className={cn(
        "flex h-11 w-full shrink-0 items-center overflow-hidden px-2",
        (railOnly || railPreview) && "pointer-events-auto",
      )}
    >
      <AppUpdateAnnouncement
        update={appUpdate}
        visible={!compact}
        toastManager={updateToasts}
      />
      {/* The desktop app draws the native macOS window controls here. */}
      <div data-slot="window-controls" className="h-3.5 w-17 shrink-0" />
      <div className="flex h-full min-w-0 flex-1 items-center overflow-hidden px-2">
        <ButtonMenu
          menu={
            <ContextMenuItem onClick={onToggleSidebar}>
              {preview ? (
                <PinIcon aria-hidden />
              ) : (
                <PanelLeftIcon aria-hidden />
              )}
              {toggleLabel}
              <ContextMenuShortcut>
                {shortcuts.toggleSidebar}
              </ContextMenuShortcut>
            </ContextMenuItem>
          }
        >
          <ShellTooltip
            label={toggleLabel}
            shortcut={shortcuts.toggleSidebar}
            side="bottom"
          >
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground aria-expanded:not-hover:bg-transparent aria-expanded:not-hover:text-muted-foreground"
              aria-label={toggleLabel}
              data-sidebar-toggle=""
              aria-expanded={!collapsed}
              onClick={onToggleSidebar}
              onKeyDownCapture={(event) => {
                // The focused toggle's tooltip consumes Escape in WebKit.
                if (
                  onDismissOverlay &&
                  event.key === "Escape" &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault();
                  onDismissOverlay();
                }
              }}
              onPointerEnter={onTogglePointerEnter}
              onPointerLeave={onTogglePointerLeave}
            >
              <PanelLeftIcon />
            </Button>
          </ShellTooltip>
        </ButtonMenu>
      </div>
      <div className="flex h-full shrink-0 items-center gap-2 overflow-hidden px-2">
        <Tooltip>
          {renderBackButton(
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground"
                  aria-label="Back"
                  disabled={!canGoBack}
                  onClick={onGoBack}
                />
              }
            >
              <ArrowLeftIcon />
            </TooltipTrigger>,
          )}
          <TooltipContent side="bottom">
            Back
            <Kbd>{shortcuts.back}</Kbd>
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          {renderForwardButton(
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground"
                  aria-label="Forward"
                  disabled={!canGoForward}
                  onClick={onGoForward}
                />
              }
            >
              <ArrowRightIcon />
            </TooltipTrigger>,
          )}
          <TooltipContent side="bottom">
            Forward
            <Kbd>{shortcuts.forward}</Kbd>
          </TooltipContent>
        </Tooltip>
        <ButtonMenu
          menu={
            <>
              <ContextMenuItem onClick={onOpenHistory}>
                <HistoryIcon aria-hidden />
                Show history
                <ContextMenuShortcut>{shortcuts.history}</ContextMenuShortcut>
              </ContextMenuItem>
              <ContextMenuItem onClick={onClearHistory}>
                <Trash2Icon aria-hidden />
                Clear history
              </ContextMenuItem>
            </>
          }
        >
          <Tooltip>
            {renderHistoryButton(
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="text-muted-foreground"
                    aria-label="History"
                    onClick={
                      renderHistoryButton === keepButton
                        ? onOpenHistory
                        : undefined
                    }
                  />
                }
              >
                <HistoryIcon />
              </TooltipTrigger>,
            )}
            <TooltipContent side="bottom">
              History
              <Kbd>{shortcuts.history}</Kbd>
            </TooltipContent>
          </Tooltip>
        </ButtonMenu>
      </div>
    </div>
  );

  if (compact) {
    return (
      <aside
        data-slot="sidebar"
        data-layout={layout}
        data-collapsed=""
        className="flex w-75 shrink-0 flex-col overflow-hidden"
      >
        {appMenu}
      </aside>
    );
  }

  const notificationsLabel = notificationsUnread
    ? "Notifications, unread"
    : "Notifications";
  const notificationsDisabled = disabledHeaderButtons.includes("notifications");
  const searchDisabled = disabledHeaderButtons.includes("search");

  const menuListArea = (
    // The transparent top border keeps the 1px offset of the Figma Menu List Area.
    <div
      data-slot="menu-list-area"
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col self-stretch overflow-hidden border-t border-transparent",
        railPreview && "rounded-lg bg-sidebar shadow-md ring-1 ring-border",
      )}
    >
      <div
        data-slot="menu-header"
        className="flex w-full shrink-0 items-center justify-between overflow-hidden px-1 py-2"
      >
        <SidebarMenuButton
          content={workspaceMenu}
          renderTrigger={renderWorkspaceTrigger}
          ownerId={workspace.id ?? workspace.name}
        >
          <Button
            variant="ghost"
            size="lg"
            className="min-w-0 shrink"
            aria-label={workspace.name}
            aria-description={
              otherWorkspacesUnread ? "Unread in another workspace" : undefined
            }
            onClick={onOpenWorkspaceMenu}
            onContextMenu={(event) => {
              event.preventDefault();
              onOpenWorkspaceMenu?.();
            }}
          >
            <Avatar size="xs" className="data-[size=xs]:size-4">
              {workspace.avatarUrl && (
                <AvatarImage src={workspace.avatarUrl} alt="" />
              )}
              <AvatarFallback
                aria-hidden="true"
                className="bg-muted-foreground text-background"
              >
                {workspaceLetters
                  .segment(workspace.name.trim())
                  .containing(0)
                  ?.segment.toUpperCase()}
              </AvatarFallback>
              {otherWorkspacesUnread && (
                <AvatarBadge
                  role="img"
                  aria-label="Unread in another workspace"
                  className="-right-0.5 -bottom-0.5 bg-muted-foreground ring-1 ring-sidebar"
                />
              )}
            </Avatar>
            <span className="min-w-0 truncate">{workspace.name}</span>
            <ChevronDownIcon />
          </Button>
        </SidebarMenuButton>
        <div className="flex shrink-0 items-start gap-1 overflow-hidden px-1">
          <ButtonMenu
            menu={
              <>
                <ContextMenuItem
                  disabled={notificationsDisabled}
                  onClick={onOpenNotifications}
                >
                  {/* The shortcut only turns the list on (05 NT-20), so it sits by Show. */}
                  {notificationsOpen ? (
                    <>
                      <BellOffIcon aria-hidden />
                      Hide notifications
                    </>
                  ) : (
                    <>
                      <BellIcon aria-hidden />
                      Show notifications
                      <ContextMenuShortcut>
                        {shortcuts.notifications}
                      </ContextMenuShortcut>
                    </>
                  )}
                </ContextMenuItem>
                {/* Items without a handler are left out, so none of them does nothing. */}
                {(onMarkAllNotificationsAsRead ||
                  onOpenNotificationSettings) && <ContextMenuSeparator />}
                {onMarkAllNotificationsAsRead && (
                  <ContextMenuItem
                    disabled={
                      notificationsDisabled || markingAllNotificationsAsRead
                    }
                    onClick={onMarkAllNotificationsAsRead}
                  >
                    {markingAllNotificationsAsRead ? (
                      <Spinner aria-hidden />
                    ) : (
                      <CheckCheckIcon aria-hidden />
                    )}
                    {markingAllNotificationsAsRead
                      ? "Marking all as read…"
                      : "Mark all as read"}
                    <ContextMenuShortcut>
                      {SHELL_SHORTCUTS.markAllAsRead}
                    </ContextMenuShortcut>
                  </ContextMenuItem>
                )}
                {onOpenNotificationSettings && (
                  <ContextMenuItem
                    disabled={notificationsDisabled}
                    onClick={onOpenNotificationSettings}
                  >
                    <SettingsIcon aria-hidden />
                    Notification settings
                  </ContextMenuItem>
                )}
              </>
            }
          >
            <ShellTooltip
              label={
                markingAllNotificationsAsRead
                  ? "Marking all as read…"
                  : "Notifications"
              }
              shortcut={shortcuts.notifications}
              side="bottom"
              disabled={notificationsDisabled}
            >
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground aria-pressed:bg-sidebar-accent aria-pressed:text-sidebar-accent-foreground"
                aria-label={notificationsLabel}
                aria-busy={markingAllNotificationsAsRead || undefined}
                aria-pressed={notificationsOpen}
                disabled={notificationsDisabled}
                onClick={onOpenNotifications}
              >
                {markingAllNotificationsAsRead ? (
                  <Spinner aria-hidden />
                ) : notificationsUnread ? (
                  <BellDotIcon />
                ) : (
                  <BellIcon />
                )}
              </Button>
            </ShellTooltip>
          </ButtonMenu>
          <ButtonMenu
            menu={
              <ContextMenuItem disabled={searchDisabled} onClick={onOpenSearch}>
                <SearchIcon aria-hidden />
                Open search
                <ContextMenuShortcut>{shortcuts.search}</ContextMenuShortcut>
              </ContextMenuItem>
            }
          >
            <ShellTooltip
              label="Search"
              shortcut={shortcuts.search}
              side="bottom"
              disabled={searchDisabled}
            >
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground"
                aria-label="Search"
                disabled={searchDisabled}
                onClick={onOpenSearch}
              >
                <SearchIcon />
              </Button>
            </ShellTooltip>
          </ButtonMenu>
        </div>
      </div>
      <div data-slot="menu-list" className="min-h-0 flex-1 overflow-y-auto">
        {children}
      </div>
    </div>
  );

  return (
    <aside
      ref={sidebarRef}
      data-slot="sidebar"
      data-layout={layout}
      data-collapsed={collapsed ? "" : undefined}
      data-rail-only={railOnly ? "" : undefined}
      className={cn(
        "flex h-full w-75 shrink-0 flex-col overflow-hidden",
        railOnly && "pointer-events-none",
        railPreview && "pointer-events-none overflow-visible",
      )}
    >
      {appMenu}
      {layout === "landscape" ? (
        <div
          data-slot="service-menu"
          className={cn(
            "flex min-h-0 flex-1",
            // Stretch by the rail's extra 4px gutter so the menu retains
            // the same inner width as the expanded sidebar.
            railPreview ? "pointer-events-auto -mr-1 mb-1" : "w-full",
          )}
        >
          <div
            data-slot="app-list-area"
            className={cn(
              "flex w-14 shrink-0 flex-col pb-1 pl-1",
              railPreview ? "-mb-1 min-h-0" : "h-full",
              (railOnly || railPreview) && "w-15 pr-1",
              railOnly && "pointer-events-auto",
            )}
          >
            <nav
              aria-label="Apps"
              data-slot="app-list"
              className="no-scrollbar flex min-h-0 flex-1 flex-col items-center gap-2 overflow-y-auto rounded-lg bg-sidebar pb-2 shadow-sm"
            >
              {/* Scroll the apps above the account, keeping room for unread badges and focus rings. */}
              <div className="no-scrollbar -mb-2 flex min-h-13 w-full flex-1 scroll-py-2 flex-col items-center gap-2 overflow-y-auto p-2">
                {showTabListButton && (
                  <>
                    <AppButton
                      {...appButtonProps(TAB_LIST_APP_ID)}
                      label="Tabs"
                      shortcut={SHELL_SHORTCUTS.verticalTabs}
                      menu={tabListMenu}
                    >
                      <GalleryVerticalEndIcon />
                    </AppButton>
                    <Separator />
                  </>
                )}
                <div className="flex shrink-0 flex-col gap-2">{appButtons}</div>
                {pinnedApps.length > 0 && <Separator />}
                {pinnedAppList}
              </div>
              {updateButton}
              <SidebarMenuButton
                content={accountMenu}
                renderTrigger={renderAccountTrigger}
              >
                <button
                  type="button"
                  aria-label={account.name}
                  className="shrink-0 rounded-full outline-hidden focus-visible:ring-3 focus-visible:ring-ring"
                  onClick={onOpenAccountMenu}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    onOpenAccountMenu?.();
                  }}
                >
                  <AccountAvatar account={account} />
                </button>
              </SidebarMenuButton>
            </nav>
          </div>
          {!railOnly && menuListArea}
        </div>
      ) : (
        <div
          data-slot="service-menu"
          className="flex min-h-0 w-full flex-1 flex-col"
        >
          <div
            data-slot="app-list-area"
            className="flex max-h-1/2 w-full shrink-0 flex-col px-1"
          >
            <nav
              aria-label="Apps"
              data-slot="app-list"
              className="flex min-h-0 w-full flex-col gap-2 overflow-hidden rounded-lg bg-sidebar p-2 shadow-sm"
            >
              <div className="grid shrink-0 grid-cols-6 gap-2 *:justify-self-center">
                {appButtons}
              </div>
              {pinnedApps.length > 0 && (
                <>
                  <Separator />
                  {pinnedAppList}
                </>
              )}
              {showTabListButton && (
                <ContextMenu>
                  <ContextMenuTrigger render={<span className="flex w-full" />}>
                    <ShellTooltip
                      label="Tabs"
                      shortcut={SHELL_SHORTCUTS.verticalTabs}
                      side="bottom"
                    >
                      <Button
                        variant="ghost"
                        size="lg"
                        data-app-id={TAB_LIST_APP_ID}
                        aria-current={tabListSelected ? "page" : undefined}
                        className="w-full aria-[current=page]:bg-border aria-[current=page]:bg-clip-border"
                        onClick={selectTabList}
                      >
                        <GalleryVerticalEndIcon />
                        Tabs
                      </Button>
                    </ShellTooltip>
                  </ContextMenuTrigger>
                  <ContextMenuContent>{tabListMenu}</ContextMenuContent>
                </ContextMenu>
              )}
            </nav>
          </div>
          {menuListArea}
          <div data-slot="account-area" className="w-full shrink-0 p-2">
            {updateButton && (
              <div className="mb-2 flex pl-1.5">{updateButton}</div>
            )}
            <SidebarMenuButton
              content={accountMenu}
              renderTrigger={renderAccountTrigger}
            >
              <button
                type="button"
                className="flex h-12 w-full items-center gap-2 rounded-md p-2 text-left text-sidebar-foreground outline-hidden hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring"
                onClick={onOpenAccountMenu}
                onContextMenu={(event) => {
                  event.preventDefault();
                  onOpenAccountMenu?.();
                }}
              >
                <AccountAvatar account={account} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm leading-tight font-medium">
                    {account.name}
                  </span>
                  {account.email && (
                    <span className="truncate text-xs">{account.email}</span>
                  )}
                </span>
                <ChevronsUpDownIcon className="size-4 shrink-0 text-foreground" />
              </button>
            </SidebarMenuButton>
          </div>
        </div>
      )}
    </aside>
  );
}

function keepButton(button: ReactElement) {
  return button;
}

/** The card scrolls its pinned rows while the default apps and account remain reachable. */
function PinnedAppList({
  apps,
  layout,
  onReorder,
  children,
}: {
  apps: readonly PinnedApp[];
  layout: SidebarLayout;
  onReorder?: SidebarProps["onReorderPinnedApps"];
  children: (app: PinnedApp) => ReactNode;
}) {
  const source = useRef<string | null>(null);

  function moveTo(targetId: string) {
    const draggedId = source.current;
    source.current = null;
    if (draggedId === null || draggedId === targetId || !onReorder) return;
    const ids = apps.map((app) => app.id);
    const from = ids.indexOf(draggedId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    ids.splice(from, 1);
    ids.splice(to, 0, draggedId);
    onReorder(ids);
  }

  if (!apps.length) return <div className="flex-1" />;
  return (
    <ul
      aria-label="Pinned apps"
      className={cn(
        "gap-2 overflow-y-auto",
        layout === "landscape"
          ? "flex min-h-9 flex-1 flex-col"
          : "grid min-h-0 grid-cols-6 *:justify-self-center",
      )}
    >
      {apps.map((app) => (
        <li
          key={app.id}
          className="flex shrink-0"
          draggable={Boolean(onReorder)}
          onDragStart={(event) => {
            if (!onReorder) return;
            source.current = app.id;
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData(
              "application/x-work-system-pinned-app",
              app.id,
            );
          }}
          onDragOver={(event) => {
            if (source.current === null) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
          }}
          onDrop={(event) => {
            if (source.current === null) return;
            event.preventDefault();
            moveTo(app.id);
          }}
          onDragEnd={() => {
            source.current = null;
          }}
        >
          {children(app)}
        </li>
      ))}
    </ul>
  );
}

/** A custom trigger owns its menu. Otherwise the Sidebar anchors the supplied content. */
function SidebarMenuButton({
  children,
  content,
  renderTrigger,
  ownerId,
}: {
  children: ReactElement;
  content?: ReactNode;
  renderTrigger?: SidebarButtonSlot;
  ownerId?: string;
}) {
  const [open, setOpen] = useState(false);
  const previousOwner = useRef(ownerId);
  useLayoutEffect(() => {
    if (previousOwner.current !== ownerId) {
      previousOwner.current = ownerId;
      setOpen(false);
    }
  }, [ownerId]);
  if (renderTrigger) return renderTrigger(children);
  if (!content) return children;
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        render={children}
        onContextMenu={(event) => {
          event.preventDefault();
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.shiftKey && event.key === "F10") {
            event.preventDefault();
            setOpen(true);
          }
        }}
      />
      {content}
    </DropdownMenu>
  );
}

/** The right-click menu of a shell button (02, shell menus). */
function ButtonMenu({
  menu,
  children,
}: {
  menu: ReactNode;
  children: ReactNode;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<span className="flex" />}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent>{menu}</ContextMenuContent>
    </ContextMenu>
  );
}

/**
 * Tooltip of a shell button, with its shortcut (02 S-82). A disabled button shows
 * Coming soon (02 S-03).
 */
function ShellTooltip({
  label,
  shortcut,
  side,
  disabled = false,
  suppress = false,
  children,
}: {
  label: string;
  shortcut?: string;
  side: "bottom" | "right";
  disabled?: boolean;
  suppress?: boolean;
  children: ReactElement;
}) {
  return (
    <Tooltip disabled={suppress}>
      {disabled ? (
        // A disabled button gets no pointer events, so the wrapper opens the Tooltip.
        <TooltipTrigger render={<span className="flex" />}>
          {children}
        </TooltipTrigger>
      ) : (
        <TooltipTrigger render={children} />
      )}
      {disabled ? (
        <TooltipContent side={side}>Coming soon</TooltipContent>
      ) : (
        <TooltipContent side={side}>
          {label}
          {shortcut && <Kbd>{shortcut}</Kbd>}
        </TooltipContent>
      )}
    </Tooltip>
  );
}

function AppButton({
  appId,
  label,
  shortcut,
  layout,
  selected,
  expanded,
  onPreviewApp,
  disabled = false,
  unread,
  onSelect,
  menu,
  children,
}: {
  appId: string;
  label: string;
  shortcut?: string;
  layout: SidebarLayout;
  selected: boolean;
  expanded?: boolean;
  onPreviewApp?: SidebarProps["onPreviewApp"];
  disabled?: boolean;
  unread?: ShellAppUnread;
  onSelect: () => void;
  /** Right-click menu items (02, shell menus). */
  menu: ReactNode;
  children: ReactNode;
}) {
  const count = unread?.count ?? 0;
  const showsDot = count === 0 && Boolean(unread?.unread);
  let accessibleLabel = label;
  if (count > 0) {
    accessibleLabel = `${label}, ${count} unread`;
  } else if (showsDot) {
    accessibleLabel = `${label}, unread`;
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={<span data-slot="app-button" className="relative flex" />}
      >
        <ShellTooltip
          label={label}
          shortcut={shortcut}
          side={layout === "landscape" ? "right" : "bottom"}
          disabled={disabled}
          suppress={Boolean(onPreviewApp)}
        >
          <Button
            variant="ghost"
            size="icon-lg"
            data-app-id={appId}
            aria-label={accessibleLabel}
            aria-current={selected ? "page" : undefined}
            aria-expanded={disabled ? undefined : expanded}
            disabled={disabled}
            className="aria-[current=page]:bg-border aria-[current=page]:bg-clip-border"
            onPointerEnter={
              !disabled && onPreviewApp
                ? (event) => onPreviewApp(appId, event)
                : undefined
            }
            onClick={onSelect}
          >
            {children}
          </Button>
        </ShellTooltip>
        {count > 0 && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -end-1.5 -top-1.5 flex rounded-full ring-2 ring-sidebar"
          >
            <UnreadBadge
              count={count}
              emphasized
              className="h-3.5 min-w-3.5 px-1 py-0 leading-none"
            />
          </span>
        )}
        {showsDot && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute end-0.5 -top-0.5 size-2.5 rounded-full bg-muted-foreground ring-2 ring-sidebar"
          />
        )}
      </ContextMenuTrigger>
      <ContextMenuContent>{menu}</ContextMenuContent>
    </ContextMenu>
  );
}

function AccountAvatar({ account }: { account: ShellAccount }) {
  return (
    <Avatar>
      {account.avatarUrl && <AvatarImage src={account.avatarUrl} alt="" />}
      <AvatarFallback>{nameInitials(account.name)}</AvatarFallback>
    </Avatar>
  );
}
