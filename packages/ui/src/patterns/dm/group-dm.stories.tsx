import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  anna,
  james,
  jinsu,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import { MembersDialog } from "@work-system/ui/screens/channel/members-dialog";
import { useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";

import { ConversationActivityRow } from "./conversation-activity-row";
import {
  addPeopleCandidates,
  annaJamesDm,
  designSyncDm,
  groupDmMembers,
  longNamePeople,
} from "./dm.fixtures";
import {
  AddPeopleDialog,
  type AddPeopleDialogProps,
  ConversationDetailsDialog,
  type ConversationDetailsDialogProps,
  LeaveConversationDialog,
} from "./group-dm-dialogs";

// Dialogs of a group DM (05 DM 화면, DM-15~DM-19). There is no Figma
// reference screen. They follow the Members and Channel details Dialogs of 01.

const meta = {
  title: "Patterns/DM/Group DM",
  component: AddPeopleDialog,
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div className="h-screen w-screen bg-background">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AddPeopleDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

const ready = { state: "ready", people: addPeopleCandidates } as const;

const addArgs = {
  open: true,
  conversationName: annaJamesDm.name,
  people: ready,
  selectedIds: [],
} satisfies AddPeopleDialogProps;

function StatefulAddPeople(props: AddPeopleDialogProps) {
  const [selectedIds, setSelectedIds] = useState(props.selectedIds);
  const [query, setQuery] = useState(props.query ?? "");
  return (
    <AddPeopleDialog
      {...props}
      selectedIds={selectedIds}
      onSelectedIdsChange={setSelectedIds}
      query={query}
      onQueryChange={setQuery}
    />
  );
}

/**
 * The Members Dialog of a group DM. Every participant sees `Add people`,
 * which opens the Add people Dialog (05 DM-16).
 */
export const Members: Story = {
  args: addArgs,
  render: () => (
    <MembersDialog
      open
      memberCount={groupDmMembers.length}
      members={groupDmMembers}
      query=""
      onAddPeople={() => {}}
    />
  ),
};

/**
 * Nobody is picked yet, so `Add` is disabled. The description tells you that
 * the people you add see the whole conversation (05 DM-16, P-216).
 */
export const AddPeople: Story = {
  args: { ...addArgs, onAdd: fn(), onHistoryChange: fn() },
  render: (args) => <StatefulAddPeople {...args} />,
  play: async ({ args, canvasElement }) => {
    const dialog = within(canvasElement.ownerDocument.body).getByRole("dialog");
    await expect(dialog).toHaveAccessibleDescription(
      "People you add can see the whole conversation history.",
    );
    await expect(within(dialog).queryByRole("radio")).toBeNull();
    const add = within(dialog).getByRole("button", { name: "Add" });
    await expect(add).toBeDisabled();
    await userEvent.click(within(dialog).getByRole("option", { name: /Mina/ }));
    await expect(add).toBeEnabled();
    await userEvent.click(add);
    await expect(args.onAdd).toHaveBeenCalledTimes(1);
    // The deprecated value still reaches callers that send share_history from it.
    await expect(args.onHistoryChange).toHaveBeenCalledWith(
      "conversation-so-far",
    );
  },
};

/** Two people picked: `Add` is enabled. */
export const AddPeopleChosen: Story = {
  args: { ...addArgs, selectedIds: ["mina", "olivia"] },
  render: (args) => <StatefulAddPeople {...args} />,
};

export const Adding: Story = {
  args: {
    ...addArgs,
    selectedIds: ["mina"],
    adding: true,
  },
  render: (args) => <StatefulAddPeople {...args} />,
};

/**
 * The server turned Mina away because she was deactivated meanwhile. She
 * stays picked, and `Add` waits until she is removed (01 참여자 Dialog).
 */
export const AddPeopleUnavailable: Story = {
  args: {
    ...addArgs,
    selectedIds: ["mina", "olivia"],
    unavailableIds: ["mina"],
  },
  render: (args) => <StatefulAddPeople {...args} />,
};

export const AddPeopleFailed: Story = {
  args: {
    ...addArgs,
    selectedIds: ["mina"],
    addFailed: true,
  },
  render: (args) => <StatefulAddPeople {...args} />,
};

/** The app passes the first sentence and the server's reason (P-257). */
export const AddPeopleFailedWithReason: Story = {
  args: {
    ...addArgs,
    selectedIds: ["mina"],
    addFailed: "Couldn't add people. Can't reach the server.",
  },
  render: (args) => <StatefulAddPeople {...args} />,
};

/** Every active member is already in the group DM. */
export const AddPeopleNobodyLeft: Story = {
  args: { ...addArgs, people: { state: "ready", people: [] } },
  render: (args) => <StatefulAddPeople {...args} />,
};

export const AddPeopleLoading: Story = {
  args: { ...addArgs, people: { state: "loading" } },
  render: (args) => <StatefulAddPeople {...args} />,
};

export const AddPeopleLoadError: Story = {
  args: { ...addArgs, people: { state: "error" } },
  render: (args) => <StatefulAddPeople {...args} />,
};

/** Ten people picked, two with long names. The field grows and the list keeps its height. */
export const AddPeopleMany: Story = {
  args: {
    ...addArgs,
    people: {
      state: "ready",
      people: [...longNamePeople, ...addPeopleCandidates],
    },
    selectedIds: [...longNamePeople, ...addPeopleCandidates].map(
      (person) => person.id,
    ),
  },
  render: (args) => <StatefulAddPeople {...args} />,
};

/** The search matches nobody. */
export const AddPeopleNoMatch: Story = {
  args: { ...addArgs, query: "zoe" },
  render: (args) => <StatefulAddPeople {...args} />,
};

const detailsArgs = {
  open: true,
  displayName: designSyncDm.name,
  name: "Design sync",
  participantNames: "Anna, James",
  description: "Weekly design review for the dashboard redesign.",
  createdBy: "Jinsu Choi",
  createdAt: "November 19, 2026",
} satisfies ConversationDetailsDialogProps;

function StatefulDetails(props: ConversationDetailsDialogProps) {
  const [name, setName] = useState(props.name);
  const [description, setDescription] = useState(props.description);
  return (
    <ConversationDetailsDialog
      {...props}
      name={name}
      onNameChange={setName}
      description={description}
      onDescriptionChange={setDescription}
    />
  );
}

/** Any participant edits the name and description (05 DM-15). */
export const ConversationDetails: Story = {
  args: addArgs,
  render: () => <StatefulDetails {...detailsArgs} />,
};

/** No name: the participants show as the placeholder and the title (DM-05). */
export const ConversationDetailsUnnamed: Story = {
  args: addArgs,
  render: () => (
    <StatefulDetails
      {...detailsArgs}
      displayName={annaJamesDm.name}
      name=""
      description=""
    />
  ),
};

export const ConversationDetailsSaving: Story = {
  args: addArgs,
  render: () => <StatefulDetails {...detailsArgs} saving />,
};

export const ConversationDetailsSaveFailed: Story = {
  args: addArgs,
  render: () => <StatefulDetails {...detailsArgs} saveFailed />,
};

/** Leave conversation asks first (05 그룹 DM에서 나가기). */
export const LeaveConversation: Story = {
  args: addArgs,
  render: () => <LeaveConversationDialog open />,
};

export const Leaving: Story = {
  args: addArgs,
  render: () => <LeaveConversationDialog open leaving />,
};

export const LeaveFailed: Story = {
  args: addArgs,
  render: () => <LeaveConversationDialog open leaveFailed />,
};

const activityWidths: { size: ThreadSize; className: string }[] = [
  { size: "standard", className: "w-356" },
  // token-check-ignore-next-line: split tab width 710 from the shell layout.
  { size: "compact", className: "w-[710px]" },
  { size: "floating", className: "w-120" },
];

/** The sentences of DM-19 at the three widths of a tab. */
export const ActivityRows: Story = {
  args: addArgs,
  render: () => (
    <div className="flex flex-col gap-6 p-6">
      {activityWidths.map(({ size, className }) => (
        <div key={size} className={`border ${className}`}>
          <ConversationActivityRow
            size={size}
            activity={{ type: "left", actor: james }}
            timestamp="3 days ago"
          />
          <ConversationActivityRow
            size={size}
            activity={{
              type: "added",
              actor: jinsu,
              added: [james],
            }}
            timestamp="3 days ago"
          />
          <ConversationActivityRow
            size={size}
            activity={{
              type: "added",
              actor: anna,
              added: [{ name: "Mina" }, { name: "Olivia" }],
            }}
            timestamp="3 days ago"
          />
        </div>
      ))}
    </div>
  ),
};
