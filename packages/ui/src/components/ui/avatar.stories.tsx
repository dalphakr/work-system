import type { Meta, StoryObj } from "@storybook/react-vite";
import { GitPullRequestIcon, PlusIcon, UserRoundIcon } from "lucide-react";
import {
  Avatar,
  AvatarBadge,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  type AvatarSize,
} from "./avatar";

const meta = {
  title: "Components/Avatar",
  component: Avatar,
} satisfies Meta<typeof Avatar>;

export default meta;
type Story = StoryObj<typeof meta>;

const sizes: AvatarSize[] = ["xs", "sm", "default", "lg"];

export const SizesAndTypes: Story = {
  render: () => (
    <div className="flex flex-col gap-4">
      {sizes.map((size) => (
        <div key={size} className="flex items-center gap-4">
          <span className="w-16 font-mono text-xs text-muted-foreground">
            {size}
          </span>
          <Avatar size={size}>
            <AvatarFallback>JC</AvatarFallback>
          </Avatar>
          <Avatar size={size}>
            <AvatarFallback>
              <UserRoundIcon />
            </AvatarFallback>
          </Avatar>
          <Avatar size={size}>
            <AvatarFallback>AN</AvatarFallback>
            <AvatarBadge />
          </Avatar>
          <Avatar size={size}>
            <AvatarFallback>JA</AvatarFallback>
            <AvatarBadge>
              <GitPullRequestIcon />
            </AvatarBadge>
          </Avatar>
        </div>
      ))}
    </div>
  ),
};

export const Group: Story = {
  render: () => (
    <div className="flex flex-col gap-4">
      {sizes.map((size) => (
        <div key={size} className="flex items-center gap-6">
          <AvatarGroup>
            <Avatar size={size}>
              <AvatarFallback>JC</AvatarFallback>
            </Avatar>
            <Avatar size={size}>
              <AvatarFallback>AN</AvatarFallback>
            </Avatar>
            <Avatar size={size}>
              <AvatarFallback>JA</AvatarFallback>
            </Avatar>
            <AvatarGroupCount>+2</AvatarGroupCount>
          </AvatarGroup>
          <AvatarGroup>
            <Avatar size={size}>
              <AvatarFallback>JC</AvatarFallback>
            </Avatar>
            <Avatar size={size}>
              <AvatarFallback>AN</AvatarFallback>
            </Avatar>
            <AvatarGroupCount>
              <PlusIcon />
            </AvatarGroupCount>
          </AvatarGroup>
        </div>
      ))}
    </div>
  ),
};
