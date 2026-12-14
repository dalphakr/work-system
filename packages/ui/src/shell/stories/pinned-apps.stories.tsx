import type { Meta, StoryObj } from "@storybook/react-vite";
import { cn } from "@work-system/ui/lib/utils";
import { customAppsPlugins } from "@work-system/ui/patterns/plugin/plugin.fixtures";
import { PluginIcon } from "@work-system/ui/patterns/plugin/plugin-icon";
import { PluginSidebarMenu } from "@work-system/ui/patterns/plugin/plugin-sidebar-menu";
import { HomeMenu } from "@work-system/ui/shell/home-menu";
import {
  type PinnedApp,
  Sidebar,
  type SidebarLayout,
} from "@work-system/ui/shell/sidebar";
import { useState } from "react";
import { account, homeMenu, workspace } from "./fixtures";

const meta = {
  title: "Shell/Pinned Apps",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

// Use the installation identities from the plugin stories. All seven are enabled here.
const apps: PinnedApp[] = customAppsPlugins.map((plugin) => ({
  id: plugin.name,
  label: plugin.displayName,
  icon: <PluginIcon icon={plugin.icon} />,
}));
const byId = new Map(apps.map((app) => [app.id, app]));

function PinnedSidebar({
  layout = "landscape",
  empty = false,
  overflow = false,
}: {
  layout?: SidebarLayout;
  empty?: boolean;
  overflow?: boolean;
}) {
  const [ids, setIds] = useState(empty ? [] : apps.map((app) => app.id));
  const [selected, setSelected] = useState("home");
  const pinnedApps = ids.flatMap((id) => {
    const app = byId.get(id);
    return app ? [app] : [];
  });
  return (
    <div
      className={cn(
        "h-screen w-75 bg-sidebar",
        overflow && (layout === "portrait" ? "h-80" : "h-112"),
      )}
    >
      <Sidebar
        layout={layout}
        pinnedApps={pinnedApps}
        onReorderPinnedApps={setIds}
        selectedAppId={selected}
        onSelectApp={setSelected}
        workspace={workspace}
        account={account}
      >
        {selected === "home" && <HomeMenu {...homeMenu} />}
        {byId.has(selected) && <PluginSidebarMenu entries={[]} />}
      </Sidebar>
    </div>
  );
}

export const Empty: Story = { render: () => <PinnedSidebar empty /> };
export const PortraitEmpty: Story = {
  render: () => <PinnedSidebar layout="portrait" empty />,
};
export const Reorder: Story = { render: () => <PinnedSidebar /> };
export const Overflow: Story = { render: () => <PinnedSidebar overflow /> };
export const PortraitOverflow: Story = {
  render: () => <PinnedSidebar layout="portrait" overflow />,
};
