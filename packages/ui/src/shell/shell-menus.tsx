import {
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  ArrowLeftRightIcon,
  CopyIcon,
  GalleryVerticalEndIcon,
  LinkIcon,
  ListXIcon,
  PanelRightCloseIcon,
  PlusIcon,
  RotateCwIcon,
  Undo2Icon,
  UnlinkIcon,
  XIcon,
} from "lucide-react";
import { OpenPlacementMenu, placementMenuActions } from "./open-placement-menu";

/** Shortcuts of the shell actions (02 S-81), in macOS order of modifiers. */
export const SHELL_SHORTCUTS = {
  newTab: "⌘T",
  reopenClosedTab: "⇧⌘T",
  verticalTabs: "⌃T",
  toggleSidebar: "⌘\\",
  back: "⌘[",
  forward: "⌘]",
  history: "⌘Y",
  search: "⌘K",
  notifications: "⇧⌘I",
  markAllAsRead: "⇧Esc",
  closeFrame: "⌘W",
  copyLink: "⇧⌘C",
  reload: "⌘R",
  moveToFloatingTab: "⇧⌘J",
  closeDrawer: "Esc",
  minimizeFloatingTab: "Esc",
} as const satisfies Record<string, string>;

export type ShellShortcut = keyof typeof SHELL_SHORTCUTS;

type MenuItemsProps<Action extends string> = {
  onAction?: (action: Action) => void;
};

function Shortcut({ name }: { name: ShellShortcut }) {
  return <ContextMenuShortcut>{SHELL_SHORTCUTS[name]}</ContextMenuShortcut>;
}

export type MainTabMenuAction =
  | "reload"
  | "duplicate"
  | "copy-link"
  | "move-to-floating-tab"
  | "separate-tabs"
  | "swap-sides"
  | "close"
  | "close-other-tabs"
  | "close-tabs-to-the-right";

export type MainTabMenuItemsProps = MenuItemsProps<MainTabMenuAction> & {
  /** Separate tabs and Swap sides only show on a split tab. */
  split?: boolean;
  /** Actions visible in the menu but unavailable for this tab. */
  disabledActions?: readonly MainTabMenuAction[];
};

/** Right-click menu of a frame of a main tab: in the tab list, or on its tab header (02, shell menus). */
export function MainTabMenuItems({
  split = false,
  disabledActions = [],
  onAction,
}: MainTabMenuItemsProps) {
  function itemProps(action: MainTabMenuAction) {
    return {
      disabled: disabledActions.includes(action),
      onClick: () => onAction?.(action),
    };
  }

  return (
    <>
      <ContextMenuItem {...itemProps("reload")}>
        <RotateCwIcon aria-hidden />
        Reload
        <Shortcut name="reload" />
      </ContextMenuItem>
      <ContextMenuItem {...itemProps("duplicate")}>
        <CopyIcon aria-hidden />
        Duplicate
      </ContextMenuItem>
      <ContextMenuItem {...itemProps("copy-link")}>
        <LinkIcon aria-hidden />
        Copy link
        <Shortcut name="copyLink" />
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem {...itemProps("move-to-floating-tab")}>
        Move to floating tab
        <Shortcut name="moveToFloatingTab" />
      </ContextMenuItem>
      {split && (
        <>
          <ContextMenuItem {...itemProps("separate-tabs")}>
            <UnlinkIcon aria-hidden />
            Separate tabs
          </ContextMenuItem>
          <ContextMenuItem {...itemProps("swap-sides")}>
            <ArrowLeftRightIcon aria-hidden />
            Swap sides
          </ContextMenuItem>
        </>
      )}
      <ContextMenuSeparator />
      <ContextMenuItem {...itemProps("close")}>
        <XIcon aria-hidden />
        Close
        <Shortcut name="closeFrame" />
      </ContextMenuItem>
      <ContextMenuItem {...itemProps("close-other-tabs")}>
        <ListXIcon aria-hidden />
        Close other tabs
      </ContextMenuItem>
      <ContextMenuItem {...itemProps("close-tabs-to-the-right")}>
        <PanelRightCloseIcon aria-hidden />
        Close tabs to the right
      </ContextMenuItem>
    </>
  );
}

const overlayPlacements = ["split", "new-tab"] as const;

export type FloatingTabMenuAction =
  | "open-in-split-view"
  | "open-in-new-tab"
  | "reload"
  | "copy-link"
  | "close"
  | "close-other-floating-tabs";

/** Right-click menu of a floating tab: in the floating tab list, or on its Dialog header. */
export function FloatingTabMenuItems({
  onAction,
  disabledActions = [],
}: MenuItemsProps<FloatingTabMenuAction> & {
  disabledActions?: readonly FloatingTabMenuAction[];
}) {
  function itemProps(action: FloatingTabMenuAction) {
    return {
      disabled: disabledActions.includes(action),
      onClick: () => onAction?.(action),
    };
  }
  return (
    <>
      <OpenPlacementMenu
        placements={overlayPlacements}
        disabled={overlayPlacements.filter((place) =>
          disabledActions.includes(placementMenuActions[place]),
        )}
        onSelect={(place) => {
          if (place === "split" || place === "new-tab")
            onAction?.(placementMenuActions[place]);
        }}
      />
      <ContextMenuItem {...itemProps("reload")}>
        <RotateCwIcon aria-hidden />
        Reload
        <Shortcut name="reload" />
      </ContextMenuItem>
      <ContextMenuItem {...itemProps("copy-link")}>
        <LinkIcon aria-hidden />
        Copy link
        <Shortcut name="copyLink" />
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem {...itemProps("close")}>
        <XIcon aria-hidden />
        Close
        <Shortcut name="closeFrame" />
      </ContextMenuItem>
      <ContextMenuItem {...itemProps("close-other-floating-tabs")}>
        <ListXIcon aria-hidden />
        Close other floating tabs
      </ContextMenuItem>
    </>
  );
}

export type DrawerTabMenuAction =
  | "open-in-split-view"
  | "open-in-new-tab"
  | "move-to-floating-tab"
  | "copy-link"
  | "close";

/** Right-click menu of a Drawer tab header. */
export function DrawerTabMenuItems({
  onAction,
}: MenuItemsProps<DrawerTabMenuAction>) {
  return (
    <>
      <OpenPlacementMenu
        placements={overlayPlacements}
        onSelect={(place) => {
          if (place === "split" || place === "new-tab")
            onAction?.(placementMenuActions[place]);
        }}
      />
      <ContextMenuItem onClick={() => onAction?.("move-to-floating-tab")}>
        Move to floating tab
        <Shortcut name="moveToFloatingTab" />
      </ContextMenuItem>
      <ContextMenuItem onClick={() => onAction?.("copy-link")}>
        <LinkIcon aria-hidden />
        Copy link
        <Shortcut name="copyLink" />
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem onClick={() => onAction?.("close")}>
        <XIcon aria-hidden />
        Close
        <Shortcut name="closeDrawer" />
      </ContextMenuItem>
    </>
  );
}

export type TabListMenuAction = "new-tab" | "reopen-closed-tab";

export type TabListMenuItemsProps = MenuItemsProps<TabListMenuAction> & {
  tabList: "horizontal" | "vertical";
  onTabListChange?: (tabList: "horizontal" | "vertical") => void;
  /** No closed frame to reopen. */
  canReopen?: boolean;
};

/** Right-click menu of the empty part of a tab list and of the new tab button. */
export function TabListMenuItems({
  tabList,
  onTabListChange,
  canReopen = true,
  onAction,
}: TabListMenuItemsProps) {
  return (
    <>
      <ContextMenuItem onClick={() => onAction?.("new-tab")}>
        <PlusIcon aria-hidden />
        New tab
        <Shortcut name="newTab" />
      </ContextMenuItem>
      <ContextMenuItem
        disabled={!canReopen}
        onClick={() => onAction?.("reopen-closed-tab")}
      >
        <Undo2Icon aria-hidden />
        Reopen closed tab
        <Shortcut name="reopenClosedTab" />
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuSub>
        <ContextMenuSubTrigger>
          <GalleryVerticalEndIcon aria-hidden />
          Tab list
        </ContextMenuSubTrigger>
        <ContextMenuSubContent>
          <ContextMenuRadioGroup
            value={tabList}
            onValueChange={(value) =>
              onTabListChange?.(
                value === "vertical" ? "vertical" : "horizontal",
              )
            }
          >
            <ContextMenuRadioItem value="horizontal">
              Horizontal
            </ContextMenuRadioItem>
            <ContextMenuRadioItem value="vertical">
              Vertical
            </ContextMenuRadioItem>
          </ContextMenuRadioGroup>
        </ContextMenuSubContent>
      </ContextMenuSub>
    </>
  );
}
