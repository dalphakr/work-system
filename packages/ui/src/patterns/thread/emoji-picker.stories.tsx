import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@work-system/ui/components/ui/popover";
import { SmilePlusIcon } from "lucide-react";
import * as React from "react";
import { expect, userEvent, within } from "storybook/test";
import {
  type EmojiGroup,
  type EmojiOption,
  EmojiPickerContent,
} from "./emoji-picker";

// A few gemoji categories. The app passes the full gemoji list and the viewer's recent emoji.
const groups: EmojiGroup[] = [
  {
    label: "Smileys & Emotion",
    emojis: [
      {
        emoji: "😀",
        description: "grinning face",
        keywords: ["smile", "happy"],
      },
      {
        emoji: "😃",
        description: "grinning face with big eyes",
        keywords: ["happy", "joy"],
      },
      {
        emoji: "😄",
        description: "grinning face with smiling eyes",
        keywords: ["happy", "joy"],
      },
      {
        emoji: "😁",
        description: "beaming face with smiling eyes",
        keywords: ["happy"],
      },
      {
        emoji: "😆",
        description: "grinning squinting face",
        keywords: ["laugh"],
      },
      {
        emoji: "😅",
        description: "grinning face with sweat",
        keywords: ["hot"],
      },
      {
        emoji: "🤣",
        description: "rolling on the floor laughing",
        keywords: ["lol"],
      },
      {
        emoji: "😂",
        description: "face with tears of joy",
        keywords: ["tears"],
      },
      { emoji: "🙂", description: "slightly smiling face" },
      { emoji: "😉", description: "winking face", keywords: ["flirt"] },
      {
        emoji: "😊",
        description: "smiling face with smiling eyes",
        keywords: ["proud"],
      },
      {
        emoji: "😍",
        description: "smiling face with heart-eyes",
        keywords: ["love"],
      },
      { emoji: "🤔", description: "thinking face", keywords: ["hmm"] },
      { emoji: "😐", description: "neutral face", keywords: ["meh"] },
      { emoji: "😴", description: "sleeping face", keywords: ["zzz"] },
      {
        emoji: "😮",
        description: "face with open mouth",
        keywords: ["surprise", "wow"],
      },
      { emoji: "😢", description: "crying face", keywords: ["sad"] },
      {
        emoji: "😭",
        description: "loudly crying face",
        keywords: ["sad", "cry"],
      },
      { emoji: "😡", description: "enraged face", keywords: ["angry"] },
      { emoji: "❤️", description: "red heart", keywords: ["love"] },
      { emoji: "🔥", description: "fire", keywords: ["burn", "lit"] },
      {
        emoji: "💯",
        description: "hundred points",
        keywords: ["score", "perfect"],
      },
    ],
  },
  {
    label: "People & Body",
    emojis: [
      { emoji: "👋", description: "waving hand", keywords: ["wave", "hello"] },
      { emoji: "👌", description: "OK hand" },
      { emoji: "✌️", description: "victory hand" },
      {
        emoji: "👍",
        description: "thumbs up",
        keywords: ["+1", "approve", "ok"],
      },
      {
        emoji: "👎",
        description: "thumbs down",
        keywords: ["-1", "disapprove"],
      },
      {
        emoji: "👏",
        description: "clapping hands",
        keywords: ["praise", "applause"],
      },
      { emoji: "🙌", description: "raising hands", keywords: ["hooray"] },
      {
        emoji: "🙏",
        description: "folded hands",
        keywords: ["please", "thanks"],
      },
      { emoji: "💪", description: "flexed biceps", keywords: ["strong"] },
      { emoji: "👀", description: "eyes", keywords: ["look", "see"] },
      { emoji: "🧠", description: "brain", keywords: ["smart"] },
      { emoji: "🤝", description: "handshake", keywords: ["deal"] },
    ],
  },
  {
    label: "Objects",
    emojis: [
      { emoji: "📌", description: "pushpin", keywords: ["location"] },
      { emoji: "📎", description: "paperclip" },
      { emoji: "📝", description: "memo", keywords: ["document", "note"] },
      { emoji: "📅", description: "calendar", keywords: ["date"] },
      { emoji: "🔒", description: "locked", keywords: ["security", "private"] },
      { emoji: "🔑", description: "key", keywords: ["lock", "password"] },
      { emoji: "💡", description: "light bulb", keywords: ["idea"] },
      { emoji: "🚀", description: "rocket", keywords: ["ship", "launch"] },
    ],
  },
  {
    label: "Symbols",
    emojis: [
      {
        emoji: "✅",
        description: "check mark button",
        keywords: ["done", "yes"],
      },
      { emoji: "❌", description: "cross mark", keywords: ["no"] },
      { emoji: "⚠️", description: "warning", keywords: ["caution"] },
      { emoji: "❓", description: "red question mark", keywords: ["confused"] },
      {
        emoji: "🎉",
        description: "party popper",
        keywords: ["celebrate", "tada"],
      },
      { emoji: "⭐", description: "star" },
    ],
  },
];

const byEmoji = new Map(
  groups
    .flatMap((group) => group.emojis)
    .map((option) => [option.emoji, option]),
);
const recent: EmojiOption[] = [
  "👍",
  "✅",
  "🎉",
  "👀",
  "🔥",
  "🙏",
  "😂",
  "🚀",
  "💡",
].flatMap((emoji) => byEmoji.get(emoji) ?? []);

function Picker({
  initialQuery = "",
  selected,
  busy,
  error,
}: {
  initialQuery?: string;
  selected?: readonly string[];
  busy?: boolean;
  error?: string;
}) {
  const [query, setQuery] = React.useState(initialQuery);
  const [picked, setPicked] = React.useState<readonly string[]>(selected ?? []);
  return (
    <Popover open>
      <PopoverTrigger
        render={
          <Button variant="ghost" size="icon-sm" aria-label="Add reaction" />
        }
      >
        <SmilePlusIcon />
      </PopoverTrigger>
      <PopoverContent align="start">
        <EmojiPickerContent
          groups={groups}
          recent={recent}
          selected={picked}
          query={query}
          onQueryChange={setQuery}
          busy={busy}
          error={error}
          // Picking an emoji the viewer already left removes it (01 T-30).
          onSelect={(emoji) =>
            setPicked((current) =>
              current.includes(emoji)
                ? current.filter((item) => item !== emoji)
                : [...current, emoji],
            )
          }
        />
      </PopoverContent>
    </Popover>
  );
}

const meta = {
  title: "Patterns/Thread/Emoji Picker",
  component: EmojiPickerContent,
  parameters: { layout: "fullscreen" },
  args: {
    groups,
    recent,
    query: "",
    onQueryChange: () => {},
    onSelect: () => {},
  },
  decorators: [
    (Story) => (
      <div className="h-120 bg-background p-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof EmojiPickerContent>;

export default meta;
type Story = StoryObj<typeof meta>;

async function picker() {
  return within(document.body).findByRole("textbox", { name: "Search emoji" });
}

/** Opened from Add reaction: search, then the eight most recent emoji, then the gemoji categories (01 T-30). */
export const Default: Story = {
  render: () => <Picker />,
  play: async () => {
    await picker();
    const body = within(document.body);
    const recentSection = await body.findByRole("region", { name: "Recent" });
    await expect(within(recentSection).getAllByRole("button")).toHaveLength(8);
    await expect(
      body.getAllByRole("button", { name: "thumbs up" })[0],
    ).toBeVisible();
  },
};

/** Results match the description and the gemoji aliases and tags. Enter picks the first one. */
export const SearchResults: Story = {
  render: () => <Picker initialQuery="thumb" />,
  play: async () => {
    await picker();
    const body = within(document.body);
    const results = await body.findByRole("region", { name: "Search results" });
    await expect(within(results).getAllByRole("button")).toHaveLength(2);
  },
};

export const NoResults: Story = {
  render: () => <Picker initialQuery="zebra crossing" />,
  play: async () => {
    await picker();
    await expect(
      await within(document.body).findByText("No emoji found"),
    ).toBeVisible();
  },
};

/** Emoji the viewer already left show pressed. Picking one again removes the reaction (01 T-30). */
export const AlreadyReacted: Story = {
  render: () => <Picker selected={["👍", "🎉"]} />,
  play: async () => {
    await picker();
    const body = within(document.body);
    const recentSection = await body.findByRole("region", { name: "Recent" });
    const thumbs = within(recentSection).getByRole("button", {
      name: "thumbs up",
    });
    await expect(thumbs).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(thumbs);
    await expect(thumbs).toHaveAttribute("aria-pressed", "false");
  },
};

/** While a reaction is being saved, the emoji can't be picked. */
export const Saving: Story = {
  render: () => <Picker selected={["👍"]} busy />,
  play: async () => {
    await picker();
    const body = within(document.body);
    await expect(
      body.getAllByRole("button", { name: "thumbs up" })[0],
    ).toBeDisabled();
  },
};

/** The reaction failed: the reason shows under the grid (P-257). */
export const PickFailed: Story = {
  render: () => (
    <Picker error="Couldn't update the reaction. Can't reach the server." />
  ),
  play: async () => {
    await picker();
    await expect(
      await within(document.body).findByRole("alert"),
    ).toHaveTextContent("Couldn't update the reaction.");
  },
};

/** A floating tab 480 wide. The popover keeps its width and stays inside the tab. */
export const At480: Story = {
  decorators: [
    (Story) => (
      <div className="h-120 w-120 border-e bg-background">
        <Story />
      </div>
    ),
  ],
  render: () => <Picker />,
};
