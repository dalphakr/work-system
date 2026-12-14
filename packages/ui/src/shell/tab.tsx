import { Button } from "@work-system/ui/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import { Kbd } from "@work-system/ui/components/ui/kbd";
import { Separator } from "@work-system/ui/components/ui/separator";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import { PlusIcon, XIcon } from "lucide-react";
import {
  type ComponentProps,
  Fragment,
  type ReactElement,
  type ReactNode,
} from "react";
import { SHELL_SHORTCUTS } from "./shell-menus";

/** Horizontal: top tab list. Vertical: tab list in the sidebar. Floating: bottom tab list. */
export type TabType = "horizontal" | "vertical" | "floating";

export type TabState = "default" | "active";

export type TabPane = {
  title: string;
  /** A 16px icon: a lucide icon, or a small avatar for a thread. */
  icon: ReactNode;
  /**
   * A preview tab, which the next sidebar menu click reuses (P-038). Its title is italic.
   * Double-clicking the tab or writing in it keeps it open.
   */
  preview?: boolean;
  /** Unsaved edits in this pane (07 CF-12). A dot precedes its title until saved. */
  unsaved?: boolean;
  /**
   * The pane's frame isn't visible and has unread items (05 UR-06). A dot takes the
   * close button's place until the pointer is over the tab.
   */
  unread?: boolean;
};

/** Which pane of a split tab an event belongs to. Unsplit tabs only use "first". */
export type TabPanePosition = "first" | "second";

export type TabProps = TabPane & {
  type: TabType;
  state: TabState;
  /** The right pane of a split tab. Floating tabs are never split. */
  split?: TabPane;
  /**
   * The pane of a split tab that the Tab Area shows as selected. The other pane's title is
   * muted, as in the app's tab list.
   */
  selectedPane?: TabPanePosition;
  onSelect?: (pane: TabPanePosition) => void;
  onClose?: (pane: TabPanePosition) => void;
  /** Double-click on a preview pane. The tab manager keeps it open. */
  onKeep?: (pane: TabPanePosition) => void;
  /** Right-click menu items of a pane, such as MainTabMenuItems or FloatingTabMenuItems. */
  menu?: (pane: TabPanePosition) => ReactNode;
};

export function Tab({
  type,
  state,
  title,
  icon,
  preview,
  unsaved,
  unread,
  split,
  selectedPane = "first",
  onSelect,
  onClose,
  onKeep,
  menu,
}: TabProps) {
  const splitPane = type === "floating" ? undefined : split;
  return (
    <div
      data-slot="tab"
      data-type={type}
      data-state={state}
      className={cn(
        "group/tab relative flex items-center",
        type === "vertical" && "w-full",
        // Both panes of a split tab get the same width (12/3 feedback); long titles truncate.
        type === "horizontal" && splitPane && "w-96 max-w-full",
      )}
    >
      <TabSegment
        type={type}
        state={state}
        position={splitPane ? "first" : "single"}
        muted={!!splitPane && selectedPane !== "first"}
        pane={{ title, icon, preview, unsaved, unread }}
        onSelect={() => onSelect?.("first")}
        onClose={() => onClose?.("first")}
        onKeep={() => onKeep?.("first")}
        menu={menu?.("first")}
      />
      {splitPane && (
        <TabSegment
          type={type}
          state={state}
          position="second"
          muted={selectedPane !== "second"}
          pane={splitPane}
          onSelect={() => onSelect?.("second")}
          onClose={() => onClose?.("second")}
          onKeep={() => onKeep?.("second")}
          menu={menu?.("second")}
        />
      )}
      {state === "default" && type !== "vertical" && (
        <Separator
          orientation="vertical"
          className={cn(
            "absolute top-1/2 right-0 -translate-y-1/2",
            type === "floating" ? "h-5" : "h-6",
          )}
        />
      )}
    </div>
  );
}

function TabSegment({
  type,
  state,
  position,
  muted,
  pane,
  onSelect,
  onClose,
  onKeep,
  menu,
}: {
  type: TabType;
  state: TabState;
  position: "single" | "first" | "second";
  muted: boolean;
  pane: TabPane;
  onSelect: () => void;
  onClose: () => void;
  onKeep: () => void;
  menu?: ReactNode;
}) {
  const active = state === "active";
  const inSplit = position !== "single";
  const segment = (
    <div
      className={cn(
        "relative flex items-center gap-2 overflow-hidden rounded-lg border border-transparent px-2 has-focus-visible:ring-3 has-focus-visible:ring-ring",
        type === "floating" ? "h-7.5" : "h-8.5",
        type === "vertical" || inSplit ? "min-w-0 flex-1" : "shrink-0",
        muted && "text-muted-foreground",
        active && "border-border bg-background",
        active && position === "first" && "rounded-r-none border-r-0",
        active && position === "second" && "rounded-l-none border-l-0",
      )}
    >
      <button
        type="button"
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex min-w-0 items-center gap-2 text-xs outline-hidden after:absolute after:inset-0",
          (type === "vertical" || inSplit) && "flex-1",
        )}
        onClick={onSelect}
        onDoubleClick={pane.preview ? onKeep : undefined}
      >
        <span className="flex size-4 shrink-0 items-center justify-center [&_svg]:size-4">
          {pane.icon}
        </span>
        <span
          className={cn(
            "truncate",
            pane.preview && "italic",
            (type === "vertical" || inSplit) && "flex-1 text-left",
            type !== "vertical" && !inSplit && "max-w-42",
          )}
        >
          {pane.unsaved && (
            <span
              aria-hidden="true"
              data-slot="tab-unsaved"
              className="mr-1 inline-block size-1.5 rounded-full bg-muted-foreground align-middle"
            />
          )}
          {pane.title}
        </span>
        {pane.preview && <span className="sr-only">, Preview tab</span>}
        {pane.unsaved && <span className="sr-only">, unsaved changes</span>}
        {pane.unread && <span className="sr-only">, unread</span>}
      </button>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={`Close ${pane.title}`}
        className={cn(
          "group/close relative text-muted-foreground",
          inSplit &&
            !active &&
            !pane.unread &&
            "opacity-0 group-hover/tab:opacity-100 focus-visible:opacity-100",
        )}
        onClick={onClose}
      >
        {pane.unread ? (
          <>
            <span
              aria-hidden="true"
              className="size-2 rounded-full bg-muted-foreground group-hover/tab:hidden group-focus-visible/close:hidden"
            />
            <XIcon className="hidden group-hover/tab:block group-focus-visible/close:block" />
          </>
        ) : (
          <XIcon />
        )}
      </Button>
    </div>
  );
  if (!menu) {
    return segment;
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger render={segment} />
      <ContextMenuContent>{menu}</ContextMenuContent>
    </ContextMenu>
  );
}

/**
 * Where a dragged tab would land in a tab list (02 S-68): a 2px line before the tab at this
 * index, or after the last tab when it equals the number of tabs.
 */
function DropLine({ direction }: { direction: "horizontal" | "vertical" }) {
  return direction === "horizontal" ? (
    // The zero-width slot cancels the list gap with negative margins, so tabs don't move.
    <span
      aria-hidden="true"
      data-slot="tab-drop-line"
      className="relative -mx-1 h-6 w-0 shrink-0"
    >
      <span className="absolute inset-y-0 -left-px w-0.5 rounded-full bg-primary" />
    </span>
  ) : (
    <span
      aria-hidden="true"
      data-slot="tab-drop-line"
      className="relative h-0 w-full shrink-0"
    >
      <span className="absolute inset-x-2 -top-px h-0.5 rounded-full bg-primary" />
    </span>
  );
}

export type ShellTab = TabPane & {
  id: string;
  /** The right pane when the tab is split into two columns. */
  split?: TabPane;
  /** The selected pane of a split tab. Defaults to the first. */
  selectedPane?: TabPanePosition;
};

export type HorizontalTabListProps = {
  tabs: ShellTab[];
  activeTabId?: string;
  onSelectTab?: (tabId: string, pane: TabPanePosition) => void;
  onCloseTab?: (tabId: string, pane: TabPanePosition) => void;
  onKeepTab?: (tabId: string, pane: TabPanePosition) => void;
  onNewTab?: () => void;
  /** Right-click menu items of each pane, such as MainTabMenuItems. */
  tabMenu?: (tab: ShellTab, pane: TabPanePosition) => ReactNode;
  /** Right-click menu items of the new tab button and the empty part of the list (TabListMenuItems). */
  listMenu?: ReactNode;
  /** While a tab is dragged over the list: the index where it would be inserted (02 S-68). */
  dropIndex?: number;
};

export function HorizontalTabList({
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onKeepTab,
  onNewTab,
  tabMenu,
  listMenu,
  dropIndex,
}: HorizontalTabListProps) {
  const newTabArea = (
    <div className="flex h-full min-w-0 flex-1 items-center">
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="New tab"
              className="text-muted-foreground"
              onClick={onNewTab}
            />
          }
        >
          <PlusIcon />
        </TooltipTrigger>
        <TooltipContent side="bottom">
          New tab
          <Kbd>{SHELL_SHORTCUTS.newTab}</Kbd>
        </TooltipContent>
      </Tooltip>
    </div>
  );
  return (
    <div
      data-slot="horizontal-tab-list"
      className="flex h-11 w-full shrink-0 items-center overflow-hidden"
    >
      <div className="flex h-full min-w-0 flex-1 items-center gap-2">
        {tabs.map((tab, index) => (
          <Fragment key={tab.id}>
            {dropIndex === index && <DropLine direction="horizontal" />}
            <Tab
              type="horizontal"
              state={tab.id === activeTabId ? "active" : "default"}
              title={tab.title}
              icon={tab.icon}
              preview={tab.preview}
              unsaved={tab.unsaved}
              unread={tab.unread}
              split={tab.split}
              selectedPane={tab.selectedPane}
              onSelect={(pane) => onSelectTab?.(tab.id, pane)}
              onClose={(pane) => onCloseTab?.(tab.id, pane)}
              onKeep={(pane) => onKeepTab?.(tab.id, pane)}
              menu={tabMenu && ((pane) => tabMenu(tab, pane))}
            />
          </Fragment>
        ))}
        {dropIndex === tabs.length && <DropLine direction="horizontal" />}
        <MenuArea menu={listMenu}>{newTabArea}</MenuArea>
      </div>
    </div>
  );
}

/** Puts a right-click menu on an element when menu items are given. */
function MenuArea({
  menu,
  children,
}: {
  menu?: ReactNode;
  children: ReactElement;
}) {
  if (!menu) {
    return children;
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger render={children} />
      <ContextMenuContent>{menu}</ContextMenuContent>
    </ContextMenu>
  );
}

export function VerticalNewTabButton({
  className,
  ...button
}: ComponentProps<"button">) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            {...button}
            type="button"
            className={cn(
              "flex h-8.5 w-full shrink-0 items-center gap-2 rounded-lg border border-transparent px-2 text-left text-xs text-secondary-foreground outline-hidden focus-visible:ring-3 focus-visible:ring-ring [&_svg]:size-4",
              className,
            )}
          />
        }
      >
        <PlusIcon />
        New tab
      </TooltipTrigger>
      <TooltipContent side="right">
        New tab <Kbd>{SHELL_SHORTCUTS.newTab}</Kbd>
      </TooltipContent>
    </Tooltip>
  );
}

export type VerticalTabListProps = HorizontalTabListProps;

/** The tab list in the sidebar, for the setting that lists tabs vertically. */
export function VerticalTabList({
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onKeepTab,
  onNewTab,
  tabMenu,
  listMenu,
  dropIndex,
}: VerticalTabListProps) {
  return (
    <div data-slot="vertical-tab-list" className="flex w-full flex-col p-2">
      <MenuArea menu={listMenu}>
        <VerticalNewTabButton onClick={onNewTab} />
      </MenuArea>
      {tabs.map((tab, index) => (
        <Fragment key={tab.id}>
          {dropIndex === index && <DropLine direction="vertical" />}
          <Tab
            type="vertical"
            state={tab.id === activeTabId ? "active" : "default"}
            title={tab.title}
            icon={tab.icon}
            preview={tab.preview}
            unsaved={tab.unsaved}
            unread={tab.unread}
            split={tab.split}
            selectedPane={tab.selectedPane}
            onSelect={(pane) => onSelectTab?.(tab.id, pane)}
            onClose={(pane) => onCloseTab?.(tab.id, pane)}
            onKeep={(pane) => onKeepTab?.(tab.id, pane)}
            menu={tabMenu && ((pane) => tabMenu(tab, pane))}
          />
        </Fragment>
      ))}
      {dropIndex === tabs.length && <DropLine direction="vertical" />}
    </div>
  );
}

export type FloatingTabListProps = {
  tabs: ShellTab[];
  openTabId?: string;
  onSelectTab?: (tabId: string) => void;
  onCloseTab?: (tabId: string) => void;
  /** The New floating tab button at the end of the list, which is always shown (12/3 feedback). */
  onNewTab?: () => void;
  /** Right-click menu items of each floating tab (FloatingTabMenuItems). */
  tabMenu?: (tab: ShellTab) => ReactNode;
  /**
   * While a frame is dragged over the floating tab list: the index where it would be placed
   * (02 S-68). The list shows the accent surface and a line at that place.
   */
  dropIndex?: number;
};

export function FloatingTabList({
  tabs,
  openTabId,
  onSelectTab,
  onCloseTab,
  onNewTab,
  tabMenu,
  dropIndex,
}: FloatingTabListProps) {
  const dropping = dropIndex !== undefined;
  return (
    <div
      data-slot="floating-tab-list"
      data-drop-target={dropping || undefined}
      className="flex w-full shrink-0 items-center justify-end gap-2 overflow-hidden rounded-lg py-1 data-drop-target:bg-accent data-drop-target:inset-ring data-drop-target:inset-ring-border"
    >
      {tabs.map((tab, index) => (
        <Fragment key={tab.id}>
          {dropIndex === index && <DropLine direction="horizontal" />}
          <Tab
            type="floating"
            state={tab.id === openTabId ? "active" : "default"}
            title={tab.title}
            icon={tab.icon}
            unsaved={tab.unsaved}
            unread={tab.unread}
            onSelect={() => onSelectTab?.(tab.id)}
            onClose={() => onCloseTab?.(tab.id)}
            menu={tabMenu && (() => tabMenu(tab))}
          />
        </Fragment>
      ))}
      {dropIndex === tabs.length && <DropLine direction="horizontal" />}
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="New floating tab"
              className="text-muted-foreground"
              onClick={onNewTab}
            />
          }
        >
          <PlusIcon />
        </TooltipTrigger>
        <TooltipContent side="top">New floating tab</TooltipContent>
      </Tooltip>
    </div>
  );
}
