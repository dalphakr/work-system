import type { Meta, StoryObj } from "@storybook/react-vite";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  ChannelHeaderActions,
  threadTab,
} from "@work-system/ui/shell/stories/fixtures";
import {
  DrawerTab,
  FloatingTabDialog,
  TabFrame,
} from "@work-system/ui/shell/tab-frame";
import {
  TabHeader,
  type TabHeaderLayout,
} from "@work-system/ui/shell/tab-header";
import {
  EllipsisVerticalIcon,
  FileTextIcon,
  HandshakeIcon,
  HashIcon,
  MessageCircleIcon,
} from "lucide-react";
import { expect, fn, within } from "storybook/test";

const meta = {
  title: "Shell/TabHeader",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const channel = { label: "잡담", icon: <HashIcon /> };

/** Channel header in a main tab, 1424 wide (node 122:2149). */
export const WideChannel: Story = {
  render: () => (
    <div className="h-40 w-356 bg-sidebar">
      <TabFrame>
        <TabHeader
          layout="wide"
          path={["Project A"]}
          current={channel}
          actions={<ChannelHeaderActions />}
        />
      </TabFrame>
    </div>
  ),
};

/** Thread detail header in a split tab, 710 wide (node 180:6336). Thread details only have the more button. */
export const WideThreadDetail: Story = {
  render: () => (
    <div className="h-40 w-177.5 bg-sidebar">
      <TabFrame>
        <TabHeader
          layout="wide"
          path={["Project A"]}
          current={channel}
          actions={
            <Button variant="ghost" size="icon-lg" aria-label="More">
              <EllipsisVerticalIcon />
            </Button>
          }
        />
      </TabFrame>
    </div>
  ),
};

/** Narrow header inside a floating tab, 480 wide (node 131:4366). */
export const Narrow: Story = {
  render: () => (
    <div className="w-120 bg-popover">
      <TabHeader layout="narrow" path={["Project A"]} current={channel} />
    </div>
  ),
};

/** Drawer tab header, 480 wide (node 131:4414). */
export const Drawer: Story = {
  render: () => (
    <div className="w-120 bg-popover">
      <TabHeader layout="drawer" path={["Project A"]} current={channel} />
    </div>
  ),
};

function PluginHeader({
  layout,
  onOpenPath,
}: {
  layout: TabHeaderLayout;
  onOpenPath: (label: string) => void;
}) {
  const parent = layout === "wide" ? "Custom Apps" : threadTab.title;
  const header = (
    <TabHeader
      layout={layout}
      path={[{ label: parent, onSelect: () => onOpenPath(parent) }]}
      current={{ label: "CRM", icon: <HandshakeIcon /> }}
      badges={<Badge variant="secondary">Dev</Badge>}
      actions={
        <Button variant="ghost" size="icon-lg" aria-label="More">
          <EllipsisVerticalIcon />
        </Button>
      }
    />
  );
  if (layout === "narrow") {
    return <FloatingTabDialog title="CRM" header={header} />;
  }
  if (layout === "drawer") {
    return (
      <div className="relative h-40 w-120">
        <DrawerTab title="CRM" header={header} />
      </div>
    );
  }
  return (
    <div className="h-40 w-356 bg-sidebar">
      <TabFrame>{header}</TabFrame>
    </div>
  );
}

type PluginStory = StoryObj<typeof PluginHeader>;

export const DevPlugin: PluginStory = {
  args: { layout: "wide", onOpenPath: fn() },
  render: PluginHeader,
  play: async ({ canvas, args, userEvent }) => {
    const badge = canvas.getByText("Dev");
    await expect(badge).toBeVisible();
    if (args.layout === "wide") {
      await userEvent.click(
        canvas.getByRole("button", { name: "Custom Apps" }),
      );
      await expect(args.onOpenPath).toHaveBeenCalledWith("Custom Apps");
      return;
    }
    const expand = canvas.getByRole("button", {
      name: "Open in split view",
    });
    await expect(badge.getBoundingClientRect().right).toBeLessThanOrEqual(
      expand.getBoundingClientRect().left,
    );
    const parent = canvas.getByRole("button", { name: threadTab.title });
    canvas.getByRole("button", { name: "CRM" }).focus();
    await userEvent.tab({ shift: true });
    await expect(parent).toHaveFocus();
    await userEvent.keyboard(args.layout === "narrow" ? "{Enter}" : " ");
    await expect(args.onOpenPath).toHaveBeenCalledWith(threadTab.title);
  },
};

export const FloatingDevPlugin: PluginStory = {
  ...DevPlugin,
  args: { layout: "narrow", onOpenPath: fn() },
};

export const DrawerDevPlugin: PluginStory = {
  ...DevPlugin,
  args: { layout: "drawer", onOpenPath: fn() },
};

/** Project and folder actions in a split file tab, with the file link in its comments Drawer. */
export const FilePaths: StoryObj<{ onOpenPath: (path: string) => void }> = {
  args: { onOpenPath: fn() },
  render: ({ onOpenPath }) => (
    <div className="flex flex-col items-start gap-4">
      <div className="h-40 w-177.5 bg-sidebar">
        <TabFrame>
          <TabHeader
            layout="wide"
            path={[
              { label: "Project A", onSelect: () => onOpenPath("") },
              { label: "docs", onSelect: () => onOpenPath("docs") },
            ]}
            current={{ label: "spec.md", icon: <FileTextIcon /> }}
            badges={<Badge variant="amber">Modified</Badge>}
          />
        </TabFrame>
      </div>
      <div className="relative h-40 w-120">
        <DrawerTab
          title="File comments"
          header={
            <TabHeader
              layout="drawer"
              path={[
                "Project A",
                {
                  label: "spec.md",
                  onSelect: () => onOpenPath("docs/spec.md"),
                },
              ]}
              current={{ label: "Comments", icon: <MessageCircleIcon /> }}
            />
          }
        />
      </div>
    </div>
  ),
  play: async ({ canvas, args, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "docs" }));
    await expect(args.onOpenPath).toHaveBeenCalledWith("docs");
    const drawer = within(
      canvas.getByRole("dialog", { name: "File comments" }),
    );
    await expect(
      drawer.getByRole("button", { name: "Project A" }),
    ).toBeDisabled();
    await userEvent.click(drawer.getByRole("button", { name: "spec.md" }));
    await expect(args.onOpenPath).toHaveBeenCalledWith("docs/spec.md");
  },
};
