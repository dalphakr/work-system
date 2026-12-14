import { Popover } from "@base-ui/react/popover";
import {
  type EmojiGroup,
  type EmojiOption,
  EmojiPickerContent,
} from "@work-system/ui/patterns/thread/emoji-picker";
import { type Gemoji, gemoji } from "gemoji";
import { type MouseEvent, useState } from "react";

const recentStorageKey = "work-system.recent-emojis";
const recentLimit = 8;
// Shown until the viewer has used eight emojis on this device.
const starterEmojis = ["👍", "❤️", "🎉", "👀", "👏", "✅", "🙏", "🚀"];

function option(item: Gemoji): EmojiOption {
  return {
    emoji: item.emoji,
    description: item.description,
    keywords: [...item.names, ...item.tags],
  };
}

const groups: EmojiGroup[] = [
  ...new Set(gemoji.map((item) => item.category)),
].map((category) => ({
  label: category,
  emojis: gemoji.filter((item) => item.category === category).map(option),
}));
const options = new Map(
  groups.flatMap((group) => group.emojis).map((item) => [item.emoji, item]),
);

let pressedButton: Element | null = null;

/**
 * Remembers the button a click landed on so the picker it opens can sit next
 * to it. Thread rows record clicks here before their action handlers run.
 */
export function rememberPressedButton(event: MouseEvent) {
  pressedButton =
    event.target instanceof Element ? event.target.closest("button") : null;
}

/** The button the last thread click landed on, while it's still on screen. */
export function takePressedButton() {
  const button = pressedButton;
  pressedButton = null;
  return button?.isConnected ? button : null;
}

/** Emojis this device used most recently, filled up with common ones (01 화면). */
export function recentEmojis() {
  let stored: unknown = [];
  try {
    stored = JSON.parse(localStorage.getItem(recentStorageKey) ?? "[]");
  } catch {
    stored = [];
  }
  const used = Array.isArray(stored)
    ? stored.filter((value): value is string => typeof value === "string")
    : [];
  return [...new Set([...used, ...starterEmojis])].slice(0, recentLimit);
}

function rememberEmoji(emoji: string) {
  const used = [emoji, ...recentEmojis().filter((value) => value !== emoji)];
  try {
    localStorage.setItem(recentStorageKey, JSON.stringify(used));
  } catch {
    // A full or blocked storage only loses the recent row.
  }
}

/**
 * The emoji picker of 01 T-30: a search Input over an emoji grid whose top row
 * holds the eight most recently used emojis. Choosing an emoji the viewer
 * already left removes it.
 */
export function EmojiPicker(p: {
  anchor: Element | null;
  pressed: ReadonlySet<string>;
  busy: boolean;
  error?: string;
  onPick: (emoji: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [recent] = useState(() =>
    recentEmojis().map(
      (emoji) => options.get(emoji) ?? { emoji, description: emoji },
    ),
  );
  const pick = (emoji: string) => {
    if (p.busy) return;
    rememberEmoji(emoji);
    p.onPick(emoji);
  };
  return (
    <Popover.Root
      open
      onOpenChange={(open) => {
        if (!open) p.onClose();
      }}
    >
      <Popover.Portal>
        <Popover.Positioner
          anchor={p.anchor}
          side="bottom"
          align="start"
          sideOffset={4}
          collisionAvoidance={{ side: "flip", align: "shift" }}
          positionMethod="fixed"
          className="z-50"
        >
          <Popover.Popup
            aria-label="Add reaction"
            className="w-72 rounded-lg bg-popover p-2 text-sm text-popover-foreground shadow-md ring-1 ring-border outline-hidden"
          >
            <EmojiPickerContent
              groups={groups}
              recent={recent}
              selected={[...p.pressed]}
              query={query}
              onQueryChange={setQuery}
              onSelect={pick}
              busy={p.busy}
              error={p.error}
            />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
