import type { Meta, StoryObj } from "@storybook/react-vite";
import { fireEvent, within } from "storybook/test";

import {
  type ChannelNotificationLevel,
  NotificationLevelButton,
} from "./notification-level";

// The notification level menu of a channel (05 알림 수준 메뉴, NS-01).

const meta = {
  title: "Patterns/Notifications/Level menu",
  component: NotificationLevelButton,
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <div className="flex h-80 w-120 justify-end">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof NotificationLevelButton>;

export default meta;
type Story = StoryObj<typeof meta>;

function openMenu(level: ChannelNotificationLevel): Story {
  return {
    args: { level },
    play: async ({ canvasElement }) => {
      const button = await within(canvasElement).findByRole("button");
      fireEvent.click(button);
    },
  };
}

/** Mentions is the default (05 NS-01). The button shows bell. */
export const Mentions = openMenu("mentions");

/** All threads: bell-ring, as in the channel reference screen. */
export const AllThreads = openMenu("all-threads");

export const Mute = openMenu("mute");

/** The viewer hasn't joined the channel. */
export const NotJoined: Story = {
  args: { level: "mentions", disabled: true },
  play: async ({ canvasElement }) => {
    const trigger = canvasElement.querySelector("[data-slot=tooltip-trigger]");
    if (trigger) {
      fireEvent.pointerEnter(trigger);
      fireEvent.mouseEnter(trigger);
      fireEvent.focus(trigger);
    }
  },
};
