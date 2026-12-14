import type { Meta, StoryObj } from "@storybook/react-vite";
import { Badge } from "@work-system/ui/components/ui/badge";
import {
  SidebarGroupLabel,
  SidebarItems,
  SidebarItemsSkeleton,
  SidebarMenuItem,
} from "@work-system/ui/shell/sidebar-menu";
import { HandshakeIcon, HashIcon, TimerIcon } from "lucide-react";
import { expect, fn, userEvent, within } from "storybook/test";

const meta = {
  title: "Shell/Sidebar Menu Item States",
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div className="w-61 bg-sidebar py-2">
        <SidebarItems>
          <Story />
        </SidebarItems>
      </div>
    ),
  ],
} satisfies Meta;

export default meta;
type Story = StoryObj<{ canManage?: boolean; onSelect?: () => void }>;

/** Disabled plugins still open their details. Only managers see the status Badge. */
export const DisabledPlugin: Story = {
  args: { canManage: false, onSelect: fn() },
  render: ({ canManage, onSelect }) => (
    <>
      <SidebarGroupLabel type="base" label="Apps" />
      <SidebarMenuItem icon={<HandshakeIcon />} label="CRM" />
      <SidebarMenuItem
        icon={<TimerIcon />}
        label="Timesheet"
        dimmed
        badge={
          canManage ? <Badge variant="secondary">Disabled</Badge> : undefined
        }
        onSelect={onSelect}
      />
    </>
  ),
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const plugin = canvas.getByRole("button", { name: /Timesheet/ });
    await expect(within(plugin).queryAllByText("Disabled")).toHaveLength(
      args.canManage ? 1 : 0,
    );
    await expect(canvas.getByText("Timesheet")).toHaveClass(
      "text-muted-foreground",
    );
    await expect(
      within(plugin).queryByLabelText("Muted"),
    ).not.toBeInTheDocument();
    plugin.focus();
    await userEvent.keyboard("{Enter}");
    await expect(args.onSelect).toHaveBeenCalledTimes(1);
  },
};

export const DisabledPluginAsManager: Story = {
  ...DisabledPlugin,
  args: { canManage: true, onSelect: fn() },
};

export const MutedChannel: Story = {
  render: () => <SidebarMenuItem icon={<HashIcon />} label="잡담" muted />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("잡담")).toHaveClass("text-muted-foreground");
    await expect(canvas.getByLabelText("Muted")).toBeVisible();
  },
};

export const ChannelsLoading: Story = {
  render: () => (
    <>
      <SidebarGroupLabel type="base" label="Workspace" />
      <SidebarItemsSkeleton />
    </>
  ),
  play: async ({ canvasElement }) => {
    await expect(
      canvasElement.querySelectorAll('[data-slot="sidebar-items-skeleton"]'),
    ).toHaveLength(3);
  },
};

export const PluginsLoading: Story = {
  render: () => (
    <>
      <SidebarGroupLabel type="base" label="Apps" />
      <SidebarItemsSkeleton count={4} />
    </>
  ),
  play: async ({ canvasElement }) => {
    await expect(
      canvasElement.querySelectorAll('[data-slot="sidebar-items-skeleton"]'),
    ).toHaveLength(4);
  },
};
