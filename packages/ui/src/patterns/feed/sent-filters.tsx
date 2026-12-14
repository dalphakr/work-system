import { Button } from "@work-system/ui/components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@work-system/ui/components/ui/native-select";
import { Toggle } from "@work-system/ui/components/ui/toggle";
import type { ReactNode } from "react";

export function SentFilters({
  channels,
  channelId,
  privateOnly,
  onChannelChange,
  onPrivateOnlyChange,
  error,
}: {
  channels: readonly { id: string; name: string }[];
  channelId: string;
  privateOnly: boolean;
  onChannelChange: (channelId: string) => void;
  onPrivateOnlyChange: (privateOnly: boolean) => void;
  error?: ReactNode;
}) {
  const unavailableChannel =
    !!channelId && !channels.some((channel) => channel.id === channelId);
  return (
    <fieldset
      aria-label="Sent filters"
      className="flex flex-wrap items-center gap-2 px-4 py-2"
    >
      <Toggle
        size="sm"
        variant="outline"
        pressed={privateOnly}
        onPressedChange={onPrivateOnlyChange}
      >
        Private
      </Toggle>
      <NativeSelect
        aria-label="Channel"
        className={
          unavailableChannel
            ? "min-w-0 max-w-full text-muted-foreground"
            : "min-w-0 max-w-full"
        }
        size="sm"
        value={channelId}
        onChange={(event) => onChannelChange(event.target.value)}
      >
        <NativeSelectOption value="">All channels</NativeSelectOption>
        {unavailableChannel && (
          <NativeSelectOption value={channelId}>
            Unavailable channel
          </NativeSelectOption>
        )}
        {channels.map((channel) => (
          <NativeSelectOption key={channel.id} value={channel.id}>
            {channel.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {(privateOnly || channelId) && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            onPrivateOnlyChange(false);
            onChannelChange("");
          }}
        >
          Clear filters
        </Button>
      )}
      {error}
    </fieldset>
  );
}
