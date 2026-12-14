import type { Meta, StoryObj } from "@storybook/react-vite";
import { CopyIcon, LinkIcon, PencilIcon, TrashIcon } from "lucide-react";
import { fireEvent, within } from "storybook/test";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "./context-menu";

const meta = {
  title: "Components/Context Menu",
  component: ContextMenu,
  parameters: { layout: "padded" },
} satisfies Meta<typeof ContextMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Right-click the area to open the menu. */
export const Open: Story = {
  render: () => (
    <ContextMenu>
      <ContextMenuTrigger className="flex h-40 w-80 items-center justify-center rounded-lg border border-dashed border-border text-sm text-muted-foreground">
        Right click here
      </ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        <ContextMenuGroup>
          <ContextMenuLabel>spec.md</ContextMenuLabel>
          <ContextMenuItem>
            <PencilIcon />
            Rename
            <ContextMenuShortcut>F2</ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuItem>
            <LinkIcon />
            Copy link
          </ContextMenuItem>
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              <CopyIcon />
              Copy path
            </ContextMenuSubTrigger>
            <ContextMenuSubContent>
              <ContextMenuItem>Absolute path</ContextMenuItem>
              <ContextMenuItem>Relative path</ContextMenuItem>
            </ContextMenuSubContent>
          </ContextMenuSub>
        </ContextMenuGroup>
        <ContextMenuSeparator />
        <ContextMenuCheckboxItem checked>
          Show hidden files
        </ContextMenuCheckboxItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive">
          <TrashIcon />
          Delete
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  ),
  play: async ({ canvasElement }) => {
    const trigger = within(canvasElement).getByText("Right click here");
    const box = trigger.getBoundingClientRect();
    fireEvent.contextMenu(trigger, {
      clientX: box.left + 24,
      clientY: box.top + 24,
    });
    await within(canvasElement.ownerDocument.body).findByRole("menu");
  },
};
