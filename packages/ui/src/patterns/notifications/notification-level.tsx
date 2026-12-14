import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import {
  BellIcon,
  BellOffIcon,
  BellRingIcon,
  type LucideIcon,
} from "lucide-react";

/** A channel's notification level (05 NS-01). Mentions is the default. */
export type ChannelNotificationLevel = "all-threads" | "mentions" | "mute";

/**
 * Items of the notification level menu, in menu order (05 알림 수준 메뉴).
 * The channel's notification button shows the icon of the current level.
 */
export const channelNotificationLevels: ReadonlyArray<{
  value: ChannelNotificationLevel;
  label: string;
  /** The second line of the menu item. */
  description: string;
  icon: LucideIcon;
}> = [
  {
    value: "all-threads",
    label: "All threads",
    description: "New threads, mentions, and threads you follow",
    icon: BellRingIcon,
  },
  {
    value: "mentions",
    label: "Mentions",
    description: "Mentions and threads you follow",
    icon: BellIcon,
  },
  {
    value: "mute",
    label: "Mute",
    description: "Mentions only, without banners for other activity",
    icon: BellOffIcon,
  },
];

export interface NotificationLevelButtonProps {
  level: ChannelNotificationLevel;
  onLevelChange?: (level: ChannelNotificationLevel) => void;
  /** The viewer hasn't joined the channel. The button is disabled with a Tooltip. */
  disabled?: boolean;
}

/**
 * The notification button in a channel's Tab Header and its menu (05 알림 수준 메뉴).
 * If the change fails, put the previous level back and show the Sonner
 * `Couldn't update notifications`.
 */
export function NotificationLevelButton({
  level,
  onLevelChange,
  disabled = false,
}: NotificationLevelButtonProps) {
  const current =
    channelNotificationLevels.find((option) => option.value === level) ??
    channelNotificationLevels[1];
  const Icon = current?.icon ?? BellIcon;

  if (disabled) {
    return (
      <Tooltip>
        <TooltipTrigger render={<span className="flex" />}>
          <Button
            variant="ghost"
            size="icon-lg"
            disabled
            aria-label="Join this channel to get notifications"
          >
            <Icon />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Join this channel to get notifications</TooltipContent>
      </Tooltip>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-lg"
            aria-label={`Notifications: ${current?.label}`}
          />
        }
      >
        <Icon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80">
        <DropdownMenuRadioGroup
          value={level}
          onValueChange={(next) => {
            const option = channelNotificationLevels.find(
              (candidate) => candidate.value === next,
            );
            if (option) onLevelChange?.(option.value);
          }}
        >
          {channelNotificationLevels.map((option) => (
            <DropdownMenuRadioItem
              key={option.value}
              value={option.value}
              closeOnClick
              className="items-start"
            >
              <span className="flex min-w-0 flex-col">
                <span>{option.label}</span>
                <span className="text-xs text-muted-foreground">
                  {option.description}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
