import type { Meta, StoryObj } from "@storybook/react-vite";
import { FileDiffIcon, GitCommitHorizontalIcon, ListIcon } from "lucide-react";
import {
  Tabs,
  TabsCounter,
  TabsList,
  type TabsListProps,
  TabsTrigger,
} from "./tabs";

const meta = {
  title: "Components/Tabs",
  component: Tabs,
} satisfies Meta<typeof Tabs>;

export default meta;
type Story = StoryObj<typeof meta>;

const sizes: NonNullable<TabsListProps["size"]>[] = ["sm", "default", "lg"];
const variants: NonNullable<TabsListProps["variant"]>[] = ["default", "line"];

function PullRequestTabs({
  variant,
  size,
}: Pick<TabsListProps, "variant" | "size">) {
  return (
    <Tabs defaultValue="summary">
      <TabsList variant={variant} size={size}>
        <TabsTrigger value="summary">
          <ListIcon />
          Summary
        </TabsTrigger>
        <TabsTrigger value="commits">
          <GitCommitHorizontalIcon />
          Commits
          <TabsCounter>3</TabsCounter>
        </TabsTrigger>
        <TabsTrigger value="files">
          <FileDiffIcon />
          Files
          <TabsCounter>12</TabsCounter>
        </TabsTrigger>
        <TabsTrigger value="checks" disabled>
          Checks
        </TabsTrigger>
      </TabsList>
    </Tabs>
  );
}

export const VariantsAndSizes: Story = {
  render: () => (
    <div className="flex flex-col gap-6">
      {variants.map((variant) =>
        sizes.map((size) => (
          <div key={`${variant}-${size}`} className="flex items-center gap-4">
            <span className="w-28 font-mono text-xs text-muted-foreground">
              {variant} / {size}
            </span>
            <PullRequestTabs variant={variant} size={size} />
          </div>
        )),
      )}
    </div>
  ),
};

export const LabelOnly: Story = {
  render: () => (
    <Tabs defaultValue="open">
      <TabsList variant="line">
        <TabsTrigger value="open">Open</TabsTrigger>
        <TabsTrigger value="closed">Closed</TabsTrigger>
      </TabsList>
    </Tabs>
  ),
};
