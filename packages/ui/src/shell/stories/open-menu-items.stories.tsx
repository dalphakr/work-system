import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  type OpenMenuFrame,
  OpenMenuItems,
} from "@work-system/ui/shell/open-menu-items";
import { EllipsisVerticalIcon } from "lucide-react";

const meta = {
  title: "Shell/Open Menu Items",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function MoreMenu({ frame }: { frame: OpenMenuFrame }) {
  return (
    <DropdownMenu defaultOpen modal={false}>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="icon-lg" aria-label="More" />}
      >
        <EllipsisVerticalIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <OpenMenuItems frame={frame} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** S-91 items in a main or floating tab, opened from a more button (S-93). */
export const InMainTab: Story = {
  render: () => <MoreMenu frame="main" />,
};

/** Inside a Drawer tab there is no Open in drawer. */
export const InDrawerTab: Story = {
  render: () => <MoreMenu frame="drawer" />,
};

/** Sidebar items are outside every tab, so there is no Open in drawer either. */
export const InSidebar: Story = {
  render: () => <MoreMenu frame="sidebar" />,
};
