import { cn } from "@work-system/ui/lib/utils";
import {
  FloatingTabList,
  HorizontalTabList,
  type ShellTab,
  type TabPanePosition,
} from "@work-system/ui/shell/tab";
import { TabFrame } from "@work-system/ui/shell/tab-frame";
import {
  WorkspaceUpdateScreen,
  type WorkspaceUpdateScreenProps,
} from "@work-system/ui/shell/workspace-update-screen";
import type { ReactNode } from "react";

export type AppShellProps = {
  /** landscape splits the Tab Area into columns, portrait into rows. Use the same layout for the Sidebar. */
  layout?: "landscape" | "portrait";
  /**
   * horizontal: the tab list above the Tab Area.
   * vertical: no tab list above. Put a VerticalTabList in the Sidebar and turn on its tab list button.
   */
  tabList?: "horizontal" | "vertical";
  /**
   * Keep the tab area beside the rail (or at the window edge in compact mode).
   * Leave this on while the Sidebar previews an app over the tab area.
   */
  sidebarCollapsed?: boolean;
  /** A Sidebar with the menu of the selected app. */
  sidebar: ReactNode;
  /** R-06: replaces this workspace's tabs and overlays while keeping the sidebar switcher reachable. */
  workspaceUpdate?: WorkspaceUpdateScreenProps;
  tabs: ShellTab[];
  activeTabId?: string;
  onSelectTab?: (tabId: string, pane: TabPanePosition) => void;
  onCloseTab?: (tabId: string, pane: TabPanePosition) => void;
  /** Double-click on a preview tab (P-038). */
  onKeepTab?: (tabId: string, pane: TabPanePosition) => void;
  onNewTab?: () => void;
  /** Right-click menu items of each main tab pane (MainTabMenuItems). */
  tabMenu?: (tab: ShellTab, pane: TabPanePosition) => ReactNode;
  /** Right-click menu items of the new tab button and the empty tab list (TabListMenuItems). */
  tabListMenu?: ReactNode;
  floatingTabs: ShellTab[];
  /** The floating tab whose Dialog is open. */
  openFloatingTabId?: string;
  onSelectFloatingTab?: (tabId: string) => void;
  onCloseFloatingTab?: (tabId: string) => void;
  /** The New floating tab button at the end of the floating tab list. */
  onNewFloatingTab?: () => void;
  /** Right-click menu items of each floating tab (FloatingTabMenuItems). */
  floatingTabMenu?: (tab: ShellTab) => ReactNode;
  /**
   * Where a dragged tab or frame would land (02 S-66, S-68). The Drawer place is shown by
   * TabFrame's drawerDrop.
   * - tabList: before the tab at this index in the main tab list.
   * - area: the left or right half of the Tab Area (top or bottom in portrait).
   * - floatingTabList: before the floating tab at this index.
   */
  drop?:
    | { target: "tabList"; index: number }
    | { target: "area"; side: TabPanePosition }
    | { target: "floatingTabList"; index: number };
  /** The FloatingTabDialog of the open floating tab. */
  floatingTab?: ReactNode;
  /** The Tab Area: one TabFrame, or two TabFrames when the active tab is split. */
  children: ReactNode;
};

export function AppShell({
  layout = "landscape",
  tabList = "horizontal",
  sidebarCollapsed = false,
  sidebar,
  workspaceUpdate,
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onKeepTab,
  onNewTab,
  tabMenu,
  tabListMenu,
  floatingTabs,
  openFloatingTabId,
  onSelectFloatingTab,
  onCloseFloatingTab,
  onNewFloatingTab,
  floatingTabMenu,
  drop,
  floatingTab,
  children,
}: AppShellProps) {
  return (
    <div
      data-slot="app-shell"
      data-layout={layout}
      className={cn(
        "relative flex size-full overflow-hidden bg-sidebar text-foreground",
        sidebarCollapsed && "group/collapsed",
      )}
    >
      <div
        data-slot="sidebar-area"
        className={cn(
          "flex h-full shrink-0",
          // Only the rail reserves space. The App Menu and the preview extend over the main area.
          sidebarCollapsed &&
            "relative z-10 w-1 items-start has-data-[slot=app-list-area]:w-15 has-data-[slot=menu-list-area]:z-40",
        )}
      >
        {sidebar}
      </div>
      <main
        data-slot="main-area"
        className={cn(
          "flex h-full min-w-0 flex-1 flex-col overflow-hidden pr-1",
          (workspaceUpdate || tabList === "vertical") &&
            !sidebarCollapsed &&
            "pt-1",
          workspaceUpdate && "pb-1",
        )}
      >
        {sidebarCollapsed && (workspaceUpdate || tabList === "vertical") && (
          // Leave the App Menu reachable when no horizontal tab list reserves its height.
          <div className="h-11 shrink-0" />
        )}
        {workspaceUpdate ? (
          <TabFrame>
            <WorkspaceUpdateScreen {...workspaceUpdate} />
          </TabFrame>
        ) : (
          <>
            {tabList === "horizontal" && (
              <div data-slot="tab-list-row" className="flex w-full shrink-0">
                {/* First tab at 308px with the rail (60 + 248), 300px in compact mode (4 + 296). */}
                {sidebarCollapsed && (
                  <div className="w-74 shrink-0 group-has-data-[slot=app-list-area]/collapsed:w-62" />
                )}
                <div className="min-w-0 flex-1">
                  <HorizontalTabList
                    tabs={tabs}
                    activeTabId={activeTabId}
                    onSelectTab={onSelectTab}
                    onCloseTab={onCloseTab}
                    onKeepTab={onKeepTab}
                    onNewTab={onNewTab}
                    tabMenu={tabMenu}
                    listMenu={tabListMenu}
                    dropIndex={
                      drop?.target === "tabList" ? drop.index : undefined
                    }
                  />
                </div>
              </div>
            )}
            <div
              data-slot="tab-area"
              className={cn(
                "relative flex min-h-0 w-full flex-1 gap-1 overflow-hidden",
                layout === "portrait" && "flex-col",
              )}
            >
              {children}
              {drop?.target === "area" && (
                // Two halves split like the frames; the half under the pointer shows the drop surface.
                <div
                  aria-hidden="true"
                  data-slot="tab-area-drop"
                  className={cn(
                    "pointer-events-none absolute inset-0 z-20 flex gap-1",
                    layout === "portrait" && "flex-col",
                  )}
                >
                  {(["first", "second"] as const).map((side) => (
                    <div
                      key={side}
                      className={cn(
                        "min-h-0 min-w-0 flex-1 rounded-lg",
                        side === drop.side &&
                          "border border-border bg-accent/70",
                      )}
                    />
                  ))}
                </div>
              )}
            </div>
            <FloatingTabList
              tabs={floatingTabs}
              openTabId={openFloatingTabId}
              onSelectTab={onSelectFloatingTab}
              onCloseTab={onCloseFloatingTab}
              onNewTab={onNewFloatingTab}
              tabMenu={floatingTabMenu}
              dropIndex={
                drop?.target === "floatingTabList" ? drop.index : undefined
              }
            />
          </>
        )}
      </main>
      {!workspaceUpdate && floatingTab && (
        <div
          data-slot="floating-tab"
          className="absolute right-1 bottom-8.25 z-20"
        >
          {floatingTab}
        </div>
      )}
    </div>
  );
}
