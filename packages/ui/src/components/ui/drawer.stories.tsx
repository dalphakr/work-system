import type { Meta, StoryObj } from "@storybook/react-vite";
import { EllipsisIcon } from "lucide-react";
import { Button } from "./button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "./drawer";

const meta = {
  title: "Components/Drawer",
  component: Drawer,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof Drawer>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Right: Story = {
  render: () => (
    <Drawer defaultOpen swipeDirection="right">
      <DrawerContent
        action={
          <Button variant="ghost" size="icon-sm" aria-label="More">
            <EllipsisIcon />
          </Button>
        }
      >
        <DrawerHeader>
          <DrawerTitle>PRB-010</DrawerTitle>
          <DrawerDescription>
            Migrate notification settings to the new schema
          </DrawerDescription>
        </DrawerHeader>
        <DrawerFooter>
          <Button variant="outline">Close</Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  ),
};
