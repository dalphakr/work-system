import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  CopyIcon,
  LinkIcon,
  SignalHighIcon,
  SignalLowIcon,
  SignalMediumIcon,
  TrashIcon,
} from "lucide-react";
import { Button } from "./button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "./dropdown-menu";

const meta = {
  title: "Components/Dropdown Menu",
  component: DropdownMenu,
  parameters: { layout: "padded" },
} satisfies Meta<typeof DropdownMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Priority: Story = {
  render: () => (
    <DropdownMenu defaultOpen>
      <DropdownMenuTrigger render={<Button variant="ghost" />}>
        <SignalHighIcon data-icon="inline-start" />
        High
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-50">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Priority</DropdownMenuLabel>
          <DropdownMenuItem>
            <SignalHighIcon />
            High
          </DropdownMenuItem>
          <DropdownMenuItem>
            <SignalMediumIcon />
            Medium
          </DropdownMenuItem>
          <DropdownMenuItem>
            <SignalLowIcon />
            Low
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem>
          <LinkIcon />
          Copy link
          <DropdownMenuShortcut>⌘L</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem>
          <CopyIcon />
          Copy ID
        </DropdownMenuItem>
        <DropdownMenuCheckboxItem checked>Private</DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive">
          <TrashIcon />
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ),
};
