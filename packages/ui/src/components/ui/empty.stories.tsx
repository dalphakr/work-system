import type { Meta, StoryObj } from "@storybook/react-vite";
import { MessageSquareIcon, PlusIcon } from "lucide-react";
import { Button } from "./button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "./empty";

const meta = {
  title: "Components/Empty",
  component: Empty,
} satisfies Meta<typeof Empty>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A title alone is muted. A title with a description keeps the foreground color. */
export const Structures: Story = {
  render: () => (
    <div className="grid h-96 grid-cols-2 divide-x border">
      <div className="flex min-h-0 flex-col">
        <Empty>
          <EmptyHeader>
            <EmptyTitle>No replies yet</EmptyTitle>
          </EmptyHeader>
        </Empty>
      </div>
      <div className="flex min-h-0 flex-col">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <MessageSquareIcon />
            </EmptyMedia>
            <EmptyTitle>No threads yet</EmptyTitle>
            <EmptyDescription>
              Start the first thread in # general.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" size="sm">
              <PlusIcon data-icon="inline-start" />
              New thread
            </Button>
          </EmptyContent>
        </Empty>
      </div>
    </div>
  ),
};
