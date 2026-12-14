import type { Meta, StoryObj } from "@storybook/react-vite";
import { EllipsisIcon } from "lucide-react";
import { Button } from "./button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./dialog";

const meta = {
  title: "Components/Dialog",
  component: Dialog,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof Dialog>;

export default meta;
type Story = StoryObj<typeof meta>;

const actionButton = (
  <Button variant="ghost" size="icon-sm" aria-label="More">
    <EllipsisIcon />
  </Button>
);

export const HeaderBodyFooter: Story = {
  render: () => (
    <Dialog defaultOpen>
      <DialogContent action={actionButton}>
        <DialogHeader>
          <DialogTitle>Merge pull request</DialogTitle>
          <DialogDescription>
            PRA-002 will be closed when the pull request is merged into main.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <p>Add retries and typed errors to outbound payment calls</p>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline">Cancel</Button>
          <Button variant="success">Merge</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  ),
};

export const HeaderOnly: Story = {
  render: () => (
    <Dialog defaultOpen>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Merge pull request</DialogTitle>
          <DialogDescription>Conflicts with main</DialogDescription>
        </DialogHeader>
      </DialogContent>
    </Dialog>
  ),
};

export const BodyOnly: Story = {
  render: () => (
    <Dialog defaultOpen>
      <DialogContent showCloseButton={false}>
        <DialogBody>
          <p>
            The body has no top padding when the header is hidden, as in Figma.
          </p>
        </DialogBody>
      </DialogContent>
    </Dialog>
  ),
};

// Base-nova usage without DialogBody: the popup keeps its own padding and gap.
export const WithoutBody: Story = {
  render: () => (
    <Dialog defaultOpen>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Invite people</DialogTitle>
          <DialogDescription>
            Share this link with Anna. It expires in 7 days.
          </DialogDescription>
        </DialogHeader>
        <p>https://work-system.local/invite/2c9f</p>
        <DialogFooter>
          <Button variant="outline">Invite another</Button>
          <Button>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  ),
};
