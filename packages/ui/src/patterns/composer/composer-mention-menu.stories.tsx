import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  anna,
  james,
  jinsu,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import { useState } from "react";
import { expect, within } from "storybook/test";

import { Composer, type ComposerSize } from "./composer";
import {
  type ComposerMentionAgent,
  ComposerMentionMenu,
  type ComposerMentionMenuProps,
  type ComposerMentionPerson,
  type ComposerMentionTeam,
  composerMentionAgentId,
} from "./composer-mention-menu";

// The mention list over the caret (01 I-08). DMs and the self chat list the
// teams too, and a line under Teams tells who gets notified (05 DM-11, P-217).

const people: ComposerMentionPerson[] = [
  { id: "anna", ...anna, email: "anna@example.com" },
  { id: "james", ...james, email: "james@example.com" },
  { id: "jinsu", ...jinsu, email: "jinsu@example.com" },
];

const teams: ComposerMentionTeam[] = [
  { organization: "teamname", slug: "design", name: "Design" },
  { organization: "teamname", slug: "frontend", name: "Frontend" },
];

const meta = {
  title: "Patterns/Composer/Mention menu",
  component: ComposerMentionMenu,
  parameters: { layout: "fullscreen" },
  args: {
    id: "mention-menu",
    people,
    teams,
    activeId: "anna",
  },
} satisfies Meta<typeof ComposerMentionMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

const placeholders = {
  channel: "Message Project A > # 논의",
  dm: "Message Anna, James",
  self: "Jot something down",
};

const sizes: { size: ComposerSize; className: string }[] = [
  { size: "standard", className: "w-356" },
  // token-check-ignore-next-line: split tab width 710 from the shell layout.
  { size: "compact", className: "w-[710px]" },
  { size: "floating", className: "w-120" },
];

/** The menu in the editor's caret popup, over a composer whose text ends with `@`. */
function OverComposer({
  size,
  className,
  ...props
}: ComposerMentionMenuProps & { size: ComposerSize; className: string }) {
  const [activeId, setActiveId] = useState(props.activeId);
  const place = props.place ?? "channel";
  return (
    <div className={`flex flex-col gap-1 ${className}`}>
      <div className="ml-4 w-fit max-w-full rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-border">
        <ComposerMentionMenu
          {...props}
          id={`${props.id}-${size}`}
          activeId={activeId}
          onActiveChange={setActiveId}
        />
      </div>
      <Composer
        size={size}
        state="focus"
        placeholder={placeholders[place]}
        inputText="Can you take a look, @"
        contextBar={{ context: "channel", issueDisabled: place !== "channel" }}
        showSendToChannel={false}
      />
    </div>
  );
}

function AtThreeWidths(args: ComposerMentionMenuProps) {
  return (
    <div className="flex flex-col gap-10 bg-background p-6">
      {sizes.map(({ size, className }) => (
        <OverComposer key={size} {...args} size={size} className={className} />
      ))}
    </div>
  );
}

/** A channel: team members who can see the channel get notified, so there is no line. */
export const Channel: Story = {
  render: (args) => <AtThreeWidths {...args} />,
  play: async ({ canvasElement }) => {
    const menu = within(canvasElement).getAllByRole("listbox")[0];
    if (!menu) throw new Error("Missing the mention menu");
    await expect(
      within(menu).getByRole("option", { name: /@teamname\/design/ }),
    ).not.toHaveAccessibleDescription();
  },
};

/**
 * A group DM lists only its participants, then the teams. Only team members in
 * the DM get notified, which the line under Teams says (05 DM-11, NT-18).
 */
export const DirectMessage: Story = {
  args: { people: people.slice(0, 2), place: "dm" },
  render: (args) => <AtThreeWidths {...args} />,
  play: async ({ canvasElement }) => {
    const menu = within(canvasElement).getAllByRole("listbox")[0];
    if (!menu) throw new Error("Missing the mention menu");
    await expect(
      within(menu).getByRole("option", { name: /@teamname\/design/ }),
    ).toHaveAccessibleDescription(
      "Only team members in this conversation get notified.",
    );
  },
};

/** The self chat: only you can see it, so a team mention notifies nobody (05 NT-18). */
export const SelfChat: Story = {
  args: { people: people.slice(2), activeId: "jinsu", place: "self" },
  render: (args) => <AtThreeWidths {...args} />,
  play: async ({ canvasElement }) => {
    const menu = within(canvasElement).getAllByRole("listbox")[0];
    if (!menu) throw new Error("Missing the mention menu");
    await expect(
      within(menu).getByRole("option", { name: /@teamname\/frontend/ }),
    ).toHaveAccessibleDescription("No one gets notified here.");
  },
};

/** The text after `@` matches only a team. */
export const OnlyTeams: Story = {
  args: {
    people: [],
    teams: teams.slice(0, 1),
    activeId: "team:teamname/design",
    place: "dm",
  },
  render: (args) => <AtThreeWidths {...args} />,
};

/** Long names, emails, and team names cut with an ellipsis. */
export const LongNames: Story = {
  args: {
    people: [
      {
        id: "alexandra",
        name: "Alexandra Kowalczyk-Montgomery",
        email: "alexandra.kowalczyk-montgomery@example.com",
      },
      ...people.slice(0, 1),
    ],
    teams: [
      {
        organization: "work-system-enterprise",
        slug: "design-systems-and-accessibility",
        name: "Design Systems and Accessibility",
      },
    ],
    activeId: "alexandra",
    place: "dm",
  },
  render: (args) => <AtThreeWidths {...args} />,
};

export const NoPeopleFound: Story = {
  args: { people: [], teams: [], activeId: null, place: "dm" },
  render: (args) => <AtThreeWidths {...args} />,
};

export const Loading: Story = {
  args: { people: [], teams: [], activeId: null, loading: true },
  render: (args) => <AtThreeWidths {...args} />,
};

const agents: ComposerMentionAgent[] = [
  { id: "dot", alias: "Dot", service: "ChatGPT Dot", status: "connected" },
  {
    id: "release-dot",
    alias: "Customer feedback summarizer for PRA",
    service: "ChatGPT Dot",
    status: "pending",
  },
];

/**
 * Cloud agents come between the members and the teams (P-249). An agent that isn't
 * connected yet stays faded with the reason, and the editor skips it.
 * Disconnected agents aren't listed.
 */
export const CloudAgents: Story = {
  args: {
    agents,
    activeId: composerMentionAgentId({
      id: "dot",
      alias: "Dot",
      service: "ChatGPT Dot",
      status: "connected",
    }),
  },
  render: (args) => <AtThreeWidths {...args} />,
  play: async ({ canvasElement }) => {
    const menu = within(canvasElement).getAllByRole("listbox")[0];
    if (!menu) throw new Error("Missing the mention menu");
    await expect(
      within(menu).getByRole("option", {
        name: /Customer feedback summarizer/,
      }),
    ).toHaveAttribute("aria-disabled", "true");
  },
};

/** The self chat can call cloud agents. They read only the thread that mentions them. */
export const CloudAgentsInSelfChat: Story = {
  args: {
    people: people.slice(2),
    agents: agents.slice(0, 1),
    activeId: "jinsu",
    place: "self",
  },
  render: (args) => <AtThreeWidths {...args} />,
};

/** In the self chat only the viewer's own agents can be called. Other members' agents stay faded with the reason. */
export const CloudAgentsInSelfChatOthersOnly: Story = {
  args: {
    people: people.slice(2),
    agents: [
      {
        id: "anna-dot",
        alias: "Anna's Dot",
        service: "ChatGPT Dot",
        status: "connected",
      },
    ],
    agentsBlockedBy: "self-others",
    activeId: "jinsu",
    place: "self",
  },
  render: (args) => <AtThreeWidths {...args} />,
};

/** A disabled agent explains its availability on hover. */
export const CloudAgentsInDirectMessage: Story = {
  args: {
    people: people.slice(0, 2),
    agents: agents.slice(0, 1),
    agentsBlockedBy: "dm",
    place: "dm",
  },
  render: (args) => <AtThreeWidths {...args} />,
  play: async ({ canvasElement }) => {
    const menu = within(canvasElement).getAllByRole("listbox")[0];
    if (!menu) throw new Error("Missing the mention menu");
    await expect(
      within(menu).getByRole("option", { name: /Dot/ }),
    ).toHaveAccessibleDescription(
      "Cloud agents can't be called in direct messages.",
    );
  },
};

export const ProjectAgents: Story = {
  args: {
    people: people.slice(0, 1),
    agents: [
      {
        id: "dispatch",
        alias: "Dispatch",
        service: "ChatGPT Dot",
        status: "connected",
        blocked: "private-project",
      },
      { id: "dot", alias: "Dot", service: "ChatGPT Dot", status: "connected" },
    ],
    activeId: "agent:dot",
  },
  render: (args) => <AtThreeWidths {...args} />,
};

/** A private post still cannot call a project member. */
export const CloudAgentsInPrivatePost: Story = {
  args: { agents: agents.slice(0, 1), agentsBlockedBy: "private-post" },
  render: (args) => <AtThreeWidths {...args} />,
};
