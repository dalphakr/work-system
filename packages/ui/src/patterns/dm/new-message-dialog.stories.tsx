import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, within } from "storybook/test";

import {
  annaJamesDm,
  designSyncDm,
  longNamePeople,
  newMessagePeople,
} from "./dm.fixtures";
import {
  NewMessageDialog,
  type NewMessageDialogProps,
} from "./new-message-dialog";

// The New message Dialog (05 New message Dialog). The stories keep the picked
// people and the search text, so the keys and buttons work.

const meta = {
  title: "Patterns/DM/New message dialog",
  component: NewMessageDialog,
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div className="h-screen w-screen bg-background">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof NewMessageDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

function StatefulDialog(props: NewMessageDialogProps) {
  const [selectedIds, setSelectedIds] = useState(props.selectedIds);
  const [query, setQuery] = useState(props.query ?? "");
  const [name, setName] = useState(props.name ?? "");
  return (
    <NewMessageDialog
      {...props}
      selectedIds={selectedIds}
      onSelectedIdsChange={setSelectedIds}
      query={query}
      onQueryChange={setQuery}
      name={name}
      onNameChange={setName}
    />
  );
}

const ready = { state: "ready", people: newMessagePeople } as const;

/** Nobody picked yet: Start conversation is disabled. */
export const Default: Story = {
  args: { open: true, people: ready, selectedIds: [] },
  render: (args) => <StatefulDialog {...args} />,
};

/** Two people picked: starts a group DM, and the optional name shows (05 DM-04, DM-15). */
export const Picked: Story = {
  args: { open: true, people: ready, selectedIds: ["anna", "james"] },
  render: (args) => <StatefulDialog {...args} />,
};

/** A name typed for the new group DM. */
export const Named: Story = {
  args: {
    open: true,
    people: ready,
    selectedIds: ["anna", "james"],
    name: "Launch",
  },
  render: (args) => <StatefulDialog {...args} />,
};

/**
 * Group DMs with exactly these participants already exist. Opening one doesn't
 * create a new one, and `Start conversation` still does (P-136).
 */
export const ExistingConversations: Story = {
  args: {
    open: true,
    people: ready,
    selectedIds: ["anna", "james"],
    existingConversations: [
      {
        ...annaJamesDm,
        participantNames: "Anna Kim, James Park, Workspace Owner",
        timestamp: "5m",
      },
      {
        ...designSyncDm,
        participantNames: "Anna Kim, James Park, Workspace Owner",
      },
    ],
  },
  render: (args) => <StatefulDialog {...args} />,
};

/**
 * An existing conversation is opening. Its row shows a Spinner, and every
 * other way to start waits so only one request runs.
 */
export const CheckingExisting: Story = {
  args: {
    ...ExistingConversations.args,
    existingConversations: [],
    existingPending: true,
  },
  render: (args) => <StatefulDialog {...args} />,
};

export const ExistingCheckError: Story = {
  args: {
    ...ExistingConversations.args,
    existingConversations: [],
    retryExisting: fn(),
  },
  render: (args) => <StatefulDialog {...args} />,
};

export const OpeningExisting: Story = {
  args: {
    ...ExistingConversations.args,
    starting: true,
    openingExistingId: designSyncDm.id,
  },
  render: (args) => <StatefulDialog {...args} />,
  play: async ({ canvasElement }) => {
    const dialog = within(canvasElement.ownerDocument.body).getByRole("dialog");
    for (const name of [annaJamesDm.name, designSyncDm.name]) {
      await expect(
        within(dialog).getByRole("button", { name: new RegExp(name) }),
      ).toBeDisabled();
    }
    await expect(
      within(dialog).getByRole("button", { name: "Start conversation" }),
    ).toBeDisabled();
  },
};

/** dm.createGroup is running from Start conversation. The existing conversations wait. */
export const Starting: Story = {
  args: { ...ExistingConversations.args, starting: true },
  render: (args) => <StatefulDialog {...args} />,
  play: async ({ canvasElement }) => {
    const dialog = within(canvasElement.ownerDocument.body).getByRole("dialog");
    await expect(
      within(dialog).getByRole("button", { name: annaJamesDm.name }),
    ).toBeDisabled();
    await expect(
      within(dialog).getByRole("button", { name: /Start conversation/ }),
    ).toBeDisabled();
  },
};

export const Searching: Story = {
  args: { open: true, people: ready, selectedIds: ["anna"], query: "em" },
  render: (args) => <StatefulDialog {...args} />,
};

export const NoPeopleFound: Story = {
  args: { open: true, people: ready, selectedIds: [], query: "zoe" },
  render: (args) => <StatefulDialog {...args} />,
};

/** A long name and email in the field and the list. Both cut with an ellipsis. */
export const LongNamesAndEmails: Story = {
  args: {
    open: true,
    people: {
      state: "ready",
      people: [...longNamePeople, ...newMessagePeople],
    },
    selectedIds: ["bartholomew"],
  },
  render: (args) => <StatefulDialog {...args} />,
};

/** Ten people picked. There is no limit (05 DM-04, P-127). */
export const ManyPeople: Story = {
  args: {
    open: true,
    people: ready,
    selectedIds: newMessagePeople.map((person) => person.id),
  },
  render: (args) => <StatefulDialog {...args} />,
};

/** The workspace has no other active members. */
export const NoOtherMembers: Story = {
  args: {
    open: true,
    people: { state: "ready", people: [] },
    selectedIds: [],
  },
  render: (args) => <StatefulDialog {...args} />,
};

export const Loading: Story = {
  args: { open: true, people: { state: "loading" }, selectedIds: [] },
  render: (args) => <StatefulDialog {...args} />,
};

export const LoadError: Story = {
  args: { open: true, people: { state: "error" }, selectedIds: [] },
  render: (args) => <StatefulDialog {...args} />,
};

/** dm.open or dm.createGroup failed. The Dialog stays open. */
export const StartFailed: Story = {
  args: {
    open: true,
    people: ready,
    selectedIds: ["anna"],
    startFailed: true,
  },
  render: (args) => <StatefulDialog {...args} />,
};
