import { CustomAppsMenu } from "@work-system/ui/patterns/plugin/custom-apps-menu";
import {
  crmPlugin,
  customAppsActions,
  customAppsPlugins,
} from "@work-system/ui/patterns/plugin/plugin.fixtures";
import { PluginIcon } from "@work-system/ui/patterns/plugin/plugin-icon";
import { PluginSidebarMenu } from "@work-system/ui/patterns/plugin/plugin-sidebar-menu";
import { PluginTabHeader } from "@work-system/ui/patterns/plugin/plugin-tab-header";
import type { PluginIdentity } from "@work-system/ui/patterns/plugin/plugin-types";
import { AppShell } from "@work-system/ui/shell/app-shell";
import { type PinnedApp, Sidebar } from "@work-system/ui/shell/sidebar";
import {
  account,
  channelTab,
  exampleFloatingTabs,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import { TabFrame } from "@work-system/ui/shell/tab-frame";
import { KanbanIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { PluginScreen } from "./plugin-screen";

export const pinnedStoryApps = customAppsPlugins
  .filter((plugin) => plugin.pinned)
  .map((plugin) => ({
    id: plugin.name,
    label: plugin.displayName,
    icon: plugin.icon,
  }));

export const crmTab: ShellTab = {
  id: "plugin-crm",
  title: crmPlugin.displayName,
  icon: <PluginIcon icon={crmPlugin.icon} />,
};

export function useStoryAppPins(initialApps: PinnedApp[] = pinnedStoryApps) {
  const [apps, setApps] = useState(initialApps);
  function unpin(id: string) {
    setApps((current) => current.filter((app) => app.id !== id));
  }
  function setPinned(plugin: PluginIdentity, pinned: boolean) {
    if (!pinned) return unpin(plugin.name);
    setApps((current) =>
      current.some((app) => app.id === plugin.name)
        ? current
        : [
            ...current,
            { id: plugin.name, label: plugin.displayName, icon: plugin.icon },
          ],
    );
  }
  return { apps, setPinned, unpin };
}

/** The Home and Pipeline examples share the pinned CRM tab and app list. */
export function PinnedCrmWindow({
  activePath,
  children,
}: {
  activePath: string;
  children: ReactNode;
}) {
  const { apps, setPinned, unpin } = useStoryAppPins();
  const pinned = apps.some((app) => app.id === crmPlugin.name);
  return (
    <AppShell
      sidebar={
        <Sidebar
          selectedAppId={pinned ? crmPlugin.name : "custom-apps"}
          pinnedApps={apps}
          onUnpinApp={unpin}
          account={account}
          workspace={workspace}
        >
          {pinned ? (
            <PluginSidebarMenu
              entries={[
                { title: "Pipeline", icon: <KanbanIcon />, path: "/pipeline" },
              ]}
              activePath={activePath}
            />
          ) : (
            <CustomAppsMenu
              {...customAppsActions}
              state="ready"
              client="desktop"
              activePluginName={crmPlugin.name}
              plugins={customAppsPlugins.map((plugin) => ({
                ...plugin,
                pinned: apps.some((app) => app.id === plugin.name),
              }))}
              onPinnedChange={(name, next) => {
                const plugin = customAppsPlugins.find(
                  (app) => app.name === name,
                );
                if (plugin) setPinned(plugin, next);
              }}
            />
          )}
        </Sidebar>
      }
      tabs={[channelTab, crmTab]}
      activeTabId={crmTab.id}
      floatingTabs={exampleFloatingTabs}
    >
      <TabFrame>
        <PluginScreen
          plugin={crmPlugin}
          header={
            <PluginTabHeader
              layout="wide"
              plugin={crmPlugin}
              pinned={pinned}
              onPinnedChange={(next) => setPinned(crmPlugin, next)}
            />
          }
          content={{ state: "ready" }}
        >
          {children}
        </PluginScreen>
      </TabFrame>
    </AppShell>
  );
}
