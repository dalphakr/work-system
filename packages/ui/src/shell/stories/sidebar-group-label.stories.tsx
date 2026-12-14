import type { Meta, StoryObj } from "@storybook/react-vite";
import { Badge } from "@work-system/ui/components/ui/badge";
import { DropdownMenuItem } from "@work-system/ui/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { ReviewOffBadge } from "@work-system/ui/patterns/structured-data/structured-data-parts";
import {
  SidebarGroupLabel,
  SidebarItems,
  SidebarMenuItem,
} from "@work-system/ui/shell/sidebar-menu";
import { CircleAlertIcon, HashIcon, LayersIcon, LockIcon } from "lucide-react";
import { useState } from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";

const meta = {
  title: "Shell/Sidebar Group Label",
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

type GroupExampleProps = {
  initiallyCollapsed?: boolean;
  onSelect?: (name: string) => void;
  onKeep?: (name: string) => void;
  onCollapsedChange?: (collapsed: boolean) => void;
  onCreateChannel?: () => void;
};

type Story = StoryObj<GroupExampleProps>;

function DatabaseGroup({
  initiallyCollapsed = false,
  onSelect,
  onKeep,
}: GroupExampleProps) {
  const [collapsed, setCollapsed] = useState(initiallyCollapsed);
  const [selected, setSelected] = useState("Workspace");
  function nameProps(name: string) {
    return {
      active: selected === name,
      onSelect: () => {
        setSelected(name);
        onSelect?.(name);
      },
      onKeep: () => onKeep?.(name),
    };
  }
  return (
    <>
      <SidebarGroupLabel
        type="badge"
        label="Workspace"
        afterLabel={<ReviewOffBadge />}
        collapsed={collapsed}
        onCollapsedChange={setCollapsed}
        {...nameProps("Workspace")}
      />
      {!collapsed && (
        <SidebarGroupLabel
          type="base"
          label="work_system"
          icon={<LayersIcon />}
          afterLabel={
            <LockIcon role="img" className="size-3 text-muted-foreground">
              <title>Read only</title>
            </LockIcon>
          }
          {...nameProps("work_system")}
        />
      )}
    </>
  );
}

export const DatabaseAndSchema: Story = {
  args: { onSelect: fn(), onKeep: fn() },
  render: (args) => <DatabaseGroup {...args} />,
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const schema = canvas.getByRole("button", { name: "work_system" });
    await expect(schema).toHaveAccessibleDescription("Read only");
    await userEvent.dblClick(schema);
    await expect(args.onSelect).toHaveBeenCalledTimes(1);
    await expect(args.onKeep).toHaveBeenCalledWith("work_system");
    await expect(schema).toHaveAttribute("aria-current", "page");
    await expect(
      canvas.getByRole("button", { name: "Workspace" }),
    ).not.toHaveAttribute("aria-current");
  },
};

export const Collapsed: Story = {
  render: () => <DatabaseGroup initiallyCollapsed />,
};

/** 08 DX-06 represents an unreachable database with an icon and Tooltip. */
export const DatabaseStatuses: Story = {
  render: () => (
    <>
      <SidebarGroupLabel
        type="badge"
        label="Warehouse"
        afterLabel={
          <>
            <LockIcon role="img" className="size-3 text-muted-foreground">
              <title>Private</title>
            </LockIcon>
            <Badge variant="secondary">Read only</Badge>
            <ReviewOffBadge />
          </>
        }
      />
      <SidebarGroupLabel
        type="badge"
        label="Analytics replica"
        afterLabel={
          <Tooltip>
            <TooltipTrigger
              render={
                <CircleAlertIcon
                  role="img"
                  aria-label="Unavailable"
                  className="size-3.5 text-badge-amber-foreground"
                />
              }
            />
            <TooltipContent>Can't reach Analytics replica</TooltipContent>
          </Tooltip>
        }
      />
    </>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const label = canvas.getByText("Warehouse");
    await expect(label.scrollWidth).toBe(label.clientWidth);
    await expect(canvas.getAllByText("Read only")).toHaveLength(1);
    await expect(
      canvas.getByRole("img", { name: "Unavailable" }),
    ).toBeVisible();
  },
};

function WorkspaceControls({
  onSelect,
  onKeep,
  onCreateChannel,
  onCollapsedChange,
}: GroupExampleProps) {
  const [collapsed, setCollapsed] = useState(false);
  return (
    <>
      <SidebarGroupLabel
        type="base"
        label="Workspace"
        onSelect={() => onSelect?.("Workspace")}
        onKeep={() => onKeep?.("Workspace")}
        menu={{
          label: "Add channel",
          items: (
            <DropdownMenuItem onClick={onCreateChannel}>
              Create channel
            </DropdownMenuItem>
          ),
        }}
        collapsed={collapsed}
        onCollapsedChange={(next) => {
          setCollapsed(next);
          onCollapsedChange?.(next);
        }}
      />
      {!collapsed && <SidebarMenuItem label="전체 공지" icon={<HashIcon />} />}
    </>
  );
}

/** Name, plus menu and disclosure are three independent Tab stops. */
export const IndependentControls: Story = {
  args: {
    onSelect: fn(),
    onKeep: fn(),
    onCreateChannel: fn(),
    onCollapsedChange: fn(),
  },
  render: (args) => <WorkspaceControls {...args} />,
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const body = within(canvasElement.ownerDocument.body);
    const name = canvas.getByRole("button", { name: "Workspace" });
    const menu = canvas.getByRole("button", { name: "Add channel" });
    const disclosure = canvas.getByRole("button", {
      name: "Collapse Workspace",
    });

    name.focus();
    await userEvent.keyboard("{Enter}");
    await expect(args.onSelect).toHaveBeenCalledWith("Workspace");
    await userEvent.tab();
    await expect(menu).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    const item = await body.findByRole("menuitem", { name: "Create channel" });
    await waitFor(() => expect(item).toHaveFocus());
    await userEvent.keyboard("{Enter}");
    await expect(args.onCreateChannel).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(menu).toHaveFocus());
    await expect(args.onCollapsedChange).not.toHaveBeenCalled();

    await userEvent.tab();
    await expect(disclosure).toHaveFocus();
    await userEvent.keyboard(" ");
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await expect(canvas.queryByText("전체 공지")).not.toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    await expect(canvas.getByText("전체 공지")).toBeVisible();
    await expect(args.onCollapsedChange).toHaveBeenCalledTimes(2);
    await expect(args.onSelect).toHaveBeenCalledTimes(1);
    await expect(args.onKeep).not.toHaveBeenCalled();
  },
};
