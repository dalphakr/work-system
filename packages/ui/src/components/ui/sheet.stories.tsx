import type { Meta, StoryObj } from "@storybook/react-vite";
import { EllipsisIcon } from "lucide-react";
import { Button } from "./button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "./sheet";

const meta = {
  title: "Components/Sheet",
  component: Sheet,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof Sheet>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Right: Story = {
  render: () => (
    <Sheet defaultOpen>
      <SheetContent
        action={
          <Button variant="ghost" size="icon-sm" aria-label="More">
            <EllipsisIcon />
          </Button>
        }
      >
        <SheetHeader>
          <SheetTitle>PRA-001</SheetTitle>
          <SheetDescription>
            Redesign the client dashboard for mobile
          </SheetDescription>
        </SheetHeader>
        <SheetFooter>
          <Button variant="outline">Close</Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  ),
};
