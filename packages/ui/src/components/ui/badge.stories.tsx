import type { Meta, StoryObj } from "@storybook/react-vite";
import { CalendarIcon, CheckIcon, XIcon } from "lucide-react";
import { Badge, type BadgeProps } from "./badge";

const meta = {
  title: "Components/Badge",
  component: Badge,
  args: { children: "Label" },
} satisfies Meta<typeof Badge>;

export default meta;
type Story = StoryObj<typeof meta>;

const variants: NonNullable<BadgeProps["variant"]>[] = [
  "default",
  "secondary",
  "outline",
  "ghost",
  "destructive",
  "orange",
  "amber",
  "green",
  "teal",
  "blue",
  "indigo",
  "purple",
  "pink",
];

export const Default: Story = {};

export const Variants: Story = {
  render: () => (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {variants.map((variant) => (
          <Badge key={variant} variant={variant}>
            {variant}
          </Badge>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        {variants.map((variant) => (
          <Badge key={variant} variant={variant}>
            <CheckIcon />
            {variant}
          </Badge>
        ))}
      </div>
    </div>
  ),
};

export const Usage: Story = {
  render: () => (
    <div className="flex flex-wrap gap-2">
      <Badge variant="green">
        <CheckIcon />
        Approved
      </Badge>
      <Badge variant="destructive">
        <XIcon />
        Changes requested
      </Badge>
      <Badge variant="amber">
        <CalendarIcon />
        Nov 20
      </Badge>
      <Badge variant="amber">Outdated</Badge>
      <Badge variant="secondary">
        <CalendarIcon />
        Nov 27
      </Badge>
    </div>
  ),
};
