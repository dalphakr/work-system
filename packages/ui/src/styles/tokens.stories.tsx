import type { Meta, StoryObj } from "@storybook/react-vite";

const meta = {
  title: "Foundations/Tokens",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const colorTokens = [
  "background",
  "foreground",
  "card",
  "card-foreground",
  "popover",
  "popover-foreground",
  "primary",
  "primary-foreground",
  "secondary",
  "secondary-foreground",
  "muted",
  "muted-foreground",
  "accent",
  "accent-foreground",
  "destructive",
  "destructive-surface",
  "success",
  "success-foreground",
  "success-surface",
  "border",
  "input",
  "input-surface",
  "ring",
  "ring-destructive",
  "ring-success",
  "overlay",
  "sidebar",
  "sidebar-foreground",
  "sidebar-primary",
  "sidebar-primary-foreground",
  "sidebar-accent",
  "sidebar-accent-foreground",
  "sidebar-border",
  "sidebar-ring",
];

const badgeColors = [
  "orange",
  "amber",
  "green",
  "teal",
  "blue",
  "indigo",
  "purple",
  "pink",
];

function Swatch({ name }: { name: string }) {
  return (
    <div className="flex items-center gap-2">
      <div
        className="size-8 shrink-0 rounded-md border"
        style={{ background: `var(--color-${name})` }}
      />
      <span className="font-mono text-paragraph-mini">{name}</span>
    </div>
  );
}

export const Colors: Story = {
  render: () => (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-4 gap-3">
        {colorTokens.map((name) => (
          <Swatch key={name} name={name} />
        ))}
      </div>
      <div className="grid grid-cols-4 gap-3">
        {badgeColors.flatMap((color) => [
          <Swatch key={color} name={`badge-${color}`} />,
          <Swatch
            key={`${color}-foreground`}
            name={`badge-${color}-foreground`}
          />,
        ])}
      </div>
    </div>
  ),
};

const textStyles = [
  { name: "heading 1", className: "text-heading-1 font-medium" },
  { name: "heading 2", className: "text-heading-2 font-medium" },
  { name: "heading 3", className: "text-heading-3 font-medium" },
  { name: "heading 4", className: "text-heading-4 font-medium" },
  { name: "heading 5", className: "text-heading-5 font-medium" },
  { name: "paragraph large/normal", className: "text-paragraph-large" },
  { name: "paragraph/bold", className: "text-paragraph font-semibold" },
  { name: "paragraph/normal", className: "text-paragraph" },
  {
    name: "paragraph small/medium",
    className: "text-paragraph-small font-medium",
  },
  { name: "paragraph small/normal", className: "text-paragraph-small" },
  {
    name: "paragraph mini/bold",
    className: "text-paragraph-mini font-semibold",
  },
  {
    name: "paragraph mini/medium",
    className: "text-paragraph-mini font-medium",
  },
  { name: "paragraph mini/normal", className: "text-paragraph-mini" },
  { name: "caption", className: "text-caption" },
  {
    name: "monospace small/normal",
    className: "font-mono text-paragraph-small",
  },
];

export const Typography: Story = {
  render: () => (
    <div className="flex flex-col gap-4">
      {textStyles.map((style) => (
        <div key={style.name} className="flex items-baseline gap-6">
          <span className="w-48 shrink-0 font-mono text-paragraph-mini text-muted-foreground">
            {style.name}
          </span>
          <span className={style.className}>
            Redesign the client dashboard 모바일 대시보드
          </span>
        </div>
      ))}
    </div>
  ),
};

const spacing = [
  { name: "3xs", value: "0.5" },
  { name: "2xs", value: "1" },
  { name: "out-of-scale/1,5", value: "1.5" },
  { name: "xs", value: "2" },
  { name: "out-of-scale/2,5", value: "2.5" },
  { name: "sm", value: "3" },
  { name: "md", value: "4" },
  { name: "lg", value: "5" },
  { name: "xl", value: "6" },
  { name: "2xl", value: "8" },
  { name: "3xl", value: "10" },
  { name: "4xl", value: "12" },
  { name: "5xl", value: "16" },
];

export const Spacing: Story = {
  render: () => (
    <div className="flex flex-col gap-2">
      {spacing.map((step) => (
        <div key={step.name} className="flex items-center gap-4">
          <span className="w-40 font-mono text-paragraph-mini text-muted-foreground">
            {step.name} = {step.value}
          </span>
          <div
            className="h-4 bg-primary"
            style={{ width: `calc(var(--spacing) * ${step.value})` }}
          />
        </div>
      ))}
    </div>
  ),
};

export const RadiusAndShadow: Story = {
  render: () => (
    <div className="flex flex-wrap gap-6">
      {["rounded-md", "rounded-lg", "rounded-xl", "rounded-full"].map(
        (radius) => (
          <div key={radius} className="flex flex-col items-center gap-2">
            <div className={`size-16 border bg-muted ${radius}`} />
            <span className="font-mono text-paragraph-mini">{radius}</span>
          </div>
        ),
      )}
      {["shadow-xs", "shadow-sm", "shadow-md", "shadow-lg"].map((shadow) => (
        <div key={shadow} className="flex flex-col items-center gap-2">
          <div className={`size-16 rounded-lg bg-background ${shadow}`} />
          <span className="font-mono text-paragraph-mini">{shadow}</span>
        </div>
      ))}
    </div>
  ),
};
