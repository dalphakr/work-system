import type { Meta, StoryObj } from "@storybook/react-vite";
import { ChevronDownIcon, EllipsisVerticalIcon, PlusIcon } from "lucide-react";
import { Button, type ButtonProps } from "./button";
import { Spinner } from "./spinner";

const meta = {
  title: "Components/Button",
  component: Button,
  args: { children: "Label" },
} satisfies Meta<typeof Button>;

export default meta;
type Story = StoryObj<typeof meta>;

const variants: NonNullable<ButtonProps["variant"]>[] = [
  "default",
  "secondary",
  "outline",
  "ghost",
  "destructive",
  "success",
  "ghost-destructive",
  "ghost-success",
  "link",
];
const sizes: NonNullable<ButtonProps["size"]>[] = ["lg", "default", "sm", "xs"];
const iconSizes: NonNullable<ButtonProps["size"]>[] = [
  "icon-lg",
  "icon",
  "icon-sm",
  "icon-xs",
];

export const Default: Story = {};

export const VariantsAndSizes: Story = {
  render: () => (
    <div className="flex flex-col gap-3">
      {variants.map((variant) => (
        <div key={variant} className="flex items-center gap-2">
          <span className="w-36 font-mono text-xs text-muted-foreground">
            {variant}
          </span>
          {sizes.map((size) => (
            <Button key={size} variant={variant} size={size}>
              Label
            </Button>
          ))}
          {iconSizes.map((size) => (
            <Button key={size} variant={variant} size={size} aria-label="More">
              <EllipsisVerticalIcon />
            </Button>
          ))}
        </div>
      ))}
    </div>
  ),
};

export const States: Story = {
  render: () => (
    <div className="flex flex-col gap-3">
      {variants.map((variant) => (
        <div key={variant} className="flex items-center gap-2">
          <span className="w-36 font-mono text-xs text-muted-foreground">
            {variant}
          </span>
          <Button variant={variant}>Default</Button>
          <Button variant={variant} disabled>
            Disabled
          </Button>
          <Button variant={variant} aria-invalid>
            Invalid
          </Button>
          <Button variant={variant} disabled>
            <Spinner data-icon="inline-start" />
            Loading
          </Button>
        </div>
      ))}
    </div>
  ),
};

export const WithIcons: Story = {
  render: () => (
    <div className="flex items-center gap-2">
      <Button variant="outline">
        <PlusIcon data-icon="inline-start" />
        New issue
      </Button>
      <Button variant="ghost">
        PRA-001
        <ChevronDownIcon data-icon="inline-end" />
      </Button>
      <Button variant="success">Merge</Button>
    </div>
  ),
};
