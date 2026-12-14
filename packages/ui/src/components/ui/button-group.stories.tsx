import type { Meta, StoryObj } from "@storybook/react-vite";
import { ChevronDownIcon } from "lucide-react";
import { Button, type ButtonProps } from "./button";
import { ButtonGroup } from "./button-group";

const meta = {
  title: "Components/Button Group",
  component: ButtonGroup,
} satisfies Meta<typeof ButtonGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

const variants: NonNullable<ButtonProps["variant"]>[] = [
  "default",
  "secondary",
  "outline",
  "ghost",
  "destructive",
  "success",
];

export const Variants: Story = {
  render: () => (
    <div className="flex flex-col gap-3">
      {variants.map((variant) => (
        <div key={variant} className="flex items-center gap-4">
          <span className="w-28 font-mono text-xs text-muted-foreground">
            {variant}
          </span>
          <ButtonGroup>
            <Button variant={variant}>Left</Button>
            <Button variant={variant}>Middle</Button>
            <Button variant={variant}>Right</Button>
          </ButtonGroup>
          <ButtonGroup orientation="vertical">
            <Button variant={variant}>Top</Button>
            <Button variant={variant}>Bottom</Button>
          </ButtonGroup>
        </div>
      ))}
    </div>
  ),
};

export const Sizes: Story = {
  render: () => (
    <div className="flex flex-col items-start gap-3">
      {(["lg", "default", "sm", "xs"] as const).map((size) => (
        <ButtonGroup key={size}>
          <Button variant="outline" size={size}>
            Merge
          </Button>
          <Button
            variant="outline"
            size={size === "default" ? "icon" : `icon-${size}`}
            aria-label="Merge options"
          >
            <ChevronDownIcon />
          </Button>
        </ButtonGroup>
      ))}
    </div>
  ),
};

export const MergeButton: Story = {
  render: () => (
    <ButtonGroup>
      <Button variant="success">Merge pull request</Button>
      <Button variant="success" size="icon" aria-label="Merge options">
        <ChevronDownIcon />
      </Button>
    </ButtonGroup>
  ),
};
