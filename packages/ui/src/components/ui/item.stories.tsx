import type { Meta, StoryObj } from "@storybook/react-vite";
import { EllipsisVerticalIcon, FileDiffIcon, ListTodoIcon } from "lucide-react";
import { Badge } from "./badge";
import { Button } from "./button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  type ItemProps,
  ItemSeparator,
  ItemTitle,
} from "./item";

const meta = {
  title: "Components/Item",
  component: Item,
} satisfies Meta<typeof Item>;

export default meta;
type Story = StoryObj<typeof meta>;

const sizes: NonNullable<ItemProps["size"]>[] = ["default", "sm", "xs"];
const variants: NonNullable<ItemProps["variant"]>[] = [
  "default",
  "outline",
  "muted",
];

function IssueItem(props: Pick<ItemProps, "size" | "variant" | "layout">) {
  return (
    <Item {...props}>
      <ItemMedia variant="icon">
        <ListTodoIcon />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>Redesign the client dashboard for mobile</ItemTitle>
        <ItemDescription>PRA-001 · In progress</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Badge variant="secondary">Nov 27</Badge>
        <Button variant="ghost" size="icon-sm" aria-label="More">
          <EllipsisVerticalIcon />
        </Button>
      </ItemActions>
    </Item>
  );
}

export const VariantsAndSizes: Story = {
  render: () => (
    <div className="flex w-[600px] flex-col gap-4">
      {variants.map((variant) =>
        sizes.map((size) => (
          <IssueItem key={`${variant}-${size}`} variant={variant} size={size} />
        )),
      )}
    </div>
  ),
};

export const HorizontalLayout: Story = {
  render: () => (
    <div className="flex w-[600px] flex-col gap-4">
      {sizes.map((size) => (
        <IssueItem
          key={size}
          variant="outline"
          size={size}
          layout="horizontal"
        />
      ))}
      <Item variant="outline" layout="horizontal">
        <ItemMedia variant="icon">
          <FileDiffIcon />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>schema.ts</ItemTitle>
          <ItemDescription>
            packages/db/src/schema/notifications/settings/migrations/2026-11-19-move-to-new-schema.ts
          </ItemDescription>
        </ItemContent>
      </Item>
    </div>
  ),
};

export const Group: Story = {
  render: () => (
    <ItemGroup className="w-[600px]">
      <IssueItem />
      <ItemSeparator />
      <Item>
        <ItemMedia variant="icon">
          <ListTodoIcon />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>
            Add retries and typed errors to outbound payment calls
          </ItemTitle>
          <ItemDescription>PRA-002 · Need review</ItemDescription>
        </ItemContent>
        <ItemActions>
          <Badge variant="amber">Nov 20</Badge>
        </ItemActions>
      </Item>
    </ItemGroup>
  ),
};
