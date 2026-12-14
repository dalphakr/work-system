import type { Meta, StoryObj } from "@storybook/react-vite";
import { ChannelContextSection } from "@work-system/ui/patterns/agent/channel-context-section";
import * as React from "react";
import {
  type BrowseChannelGroup,
  BrowseChannelsDialog,
} from "./browse-channels-dialog";
import {
  ChannelDetailsDialog,
  type ChannelDetailsDialogProps,
} from "./channel-details-dialog";
import {
  type ChannelFolders,
  CreateChannelDialog,
  type CreateChannelDialogProps,
} from "./create-channel-dialog";
import {
  type ChannelAgent,
  type ChannelMember,
  MembersDialog,
} from "./members-dialog";

// Channel Dialogs of 01 화면: Create a channel, Browse channels, Members, Channel details.

const meta = {
  title: "Screens/Channel/Dialogs",
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div className="h-screen bg-sidebar">
        <Story />
      </div>
    ),
  ],
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const locations = [
  { id: "workspace", label: "Workspace" },
  { id: "project-a", label: "Project A" },
  { id: "project-b", label: "Project B" },
];

const projectAFolders: ChannelFolders = {
  status: "ready",
  items: [
    { path: "/", hasChannels: true },
    { path: "apps", hasChannels: true },
    { path: "apps/web", hasChannels: false },
    { path: "docs", hasChannels: true },
    { path: "docs/api", hasChannels: false },
  ],
};

function CreateChannelStory(
  props: Partial<CreateChannelDialogProps> & { defaultName?: string },
) {
  const { defaultName = "", ...rest } = props;
  const [locationId, setLocationId] = React.useState(
    rest.locationId ?? "workspace",
  );
  const [folder, setFolder] = React.useState(rest.folder ?? "/");
  const [name, setName] = React.useState(defaultName);
  const [description, setDescription] = React.useState("");
  return (
    <CreateChannelDialog
      open
      locations={locations}
      locationId={locationId}
      onLocationChange={setLocationId}
      folders={locationId === "workspace" ? undefined : projectAFolders}
      folder={folder}
      onFolderChange={setFolder}
      name={name}
      onNameChange={setName}
      description={description}
      onDescriptionChange={setDescription}
      {...rest}
    />
  );
}

/** Opened from the Workspace label. `Create channel` stays off until the name has text. */
export const CreateChannelInWorkspace: Story = {
  render: () => <CreateChannelStory />,
};

/** Opened from the folder label of a project. The folder has no channel yet (01 C-21). */
export const CreateChannelInFolder: Story = {
  render: () => (
    <CreateChannelStory
      locationId="project-a"
      folder="docs/api"
      defaultName="api"
    />
  ),
};

export const CreateChannelFoldersLoading: Story = {
  render: () => (
    <CreateChannelStory
      locationId="project-a"
      folders={{ status: "loading" }}
      defaultName="api"
    />
  ),
};

/** The folders didn't load, so the path is typed. */
export const CreateChannelFoldersFailed: Story = {
  render: () => (
    <CreateChannelStory
      locationId="project-a"
      folders={{ status: "error" }}
      folder="docs/api"
      defaultName="api"
    />
  ),
};

/** The server answered `name_taken` (01 C-05). */
export const CreateChannelNameTaken: Story = {
  render: () => (
    <CreateChannelStory locationId="project-a" defaultName="논의" nameTaken />
  ),
};

export const CreateChannelCreating: Story = {
  render: () => (
    <CreateChannelStory
      locationId="project-a"
      folder="docs"
      defaultName="번역"
      creating
    />
  ),
};

/** Any other failure shows the reason from the server or the network. */
export const CreateChannelFailed: Story = {
  render: () => (
    <CreateChannelStory
      locationId="project-a"
      defaultName="논의"
      error="Can't reach the server."
    />
  ),
};

const browseGroups: BrowseChannelGroup[] = [
  {
    label: "Workspace",
    channels: [
      {
        id: "all-hands",
        name: "전체 공지",
        description: "Announcements for everyone in TeamName",
        memberCount: 36,
        membership: "joined",
      },
      {
        id: "general",
        name: "general",
        memberCount: 34,
        membership: "can-join",
      },
    ],
  },
  {
    label: "Project A",
    channels: [
      {
        id: "project-a-discussion",
        name: "논의",
        memberCount: 12,
        membership: "joined",
      },
      {
        id: "project-a-notice",
        name: "공지",
        description: "Release notes and schedules",
        memberCount: 12,
        membership: "joined",
      },
      {
        id: "project-a-docs",
        name: "문서",
        folder: "docs",
        description: "Writing and reviewing the product docs",
        memberCount: 5,
        membership: "can-join",
      },
      {
        id: "project-a-web",
        name: "web",
        folder: "apps/web",
        memberCount: 4,
        membership: "can-join",
      },
    ],
  },
  {
    label: "Project C",
    channels: [
      {
        id: "project-c-general",
        name: "general",
        description: "A public project you haven't joined",
        memberCount: 8,
        membership: "join-project",
      },
    ],
  },
];

function BrowseStory(
  props: Partial<React.ComponentProps<typeof BrowseChannelsDialog>>,
) {
  const [query, setQuery] = React.useState(props.query ?? "");
  const [showArchived, setShowArchived] = React.useState(
    props.showArchived ?? false,
  );
  return (
    <BrowseChannelsDialog
      open
      status="ready"
      groups={browseGroups}
      {...props}
      query={query}
      onQueryChange={setQuery}
      showArchived={showArchived}
      onShowArchivedChange={setShowArchived}
    />
  );
}

/** Channels the viewer can read, grouped by Workspace and project (01 C-12). */
export const BrowseChannels: Story = {
  render: () => <BrowseStory />,
};

export const BrowseChannelsNoResults: Story = {
  render: () => <BrowseStory query="design" groups={[]} />,
};

export const BrowseChannelsLoading: Story = {
  render: () => <BrowseStory status="loading" groups={[]} />,
};

export const BrowseChannelsFailed: Story = {
  render: () => <BrowseStory status="error" groups={[]} />,
};

/** Join failed; the reason shows under the list and the rows stay. */
export const BrowseChannelsJoinFailed: Story = {
  render: () => <BrowseStory joinError="Can't reach the server." />,
};

/** With Archived on, archived channels show too (01 C-10). */
export const BrowseChannelsArchived: Story = {
  render: () => (
    <BrowseStory
      showArchived
      groups={[
        ...browseGroups.slice(0, 2),
        {
          label: "Project B",
          channels: [
            {
              id: "project-b-launch",
              name: "launch",
              description: "Launch checklist for the notification settings",
              memberCount: 6,
              membership: "joined",
              archived: true,
            },
          ],
        },
      ]}
    />
  ),
};

const people: ChannelMember[] = [
  { id: "jinsu", name: "Jinsu Choi", email: "jinsu@teamname.com" },
  { id: "anna", name: "Anna", email: "anna@teamname.com" },
  { id: "james", name: "James", email: "james@teamname.com" },
];

const candidates: ChannelMember[] = [
  { id: "mina", name: "Mina", email: "mina@teamname.com" },
];

const channelAgents: ChannelAgent[] = [
  { id: "dot", alias: "Dot", service: "ChatGPT Dot", status: "connected" },
  {
    id: "release-dot",
    alias: "Customer feedback summarizer for PRA",
    service: "ChatGPT Dot",
    status: "pending",
  },
];

function MembersStory({
  defaultQuery = "",
  agents,
}: {
  defaultQuery?: string;
  agents?: ChannelAgent[];
}) {
  const [query, setQuery] = React.useState(defaultQuery);
  const matched = people.filter((person) =>
    person.name.toLowerCase().includes(query.toLowerCase()),
  );
  const matchedAgents = agents?.filter((agent) =>
    agent.alias.toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <MembersDialog
      open
      memberCount={people.length}
      members={matched}
      agents={matchedAgents}
      query={query}
      onQueryChange={setQuery}
      candidates={candidates}
    />
  );
}

/** Members of # 잡담. `Add people` lists who can view the channel and hasn't joined (01 C-08). */
export const Members: Story = {
  render: () => <MembersStory />,
};

export const MembersNoMatch: Story = {
  render: () => <MembersStory defaultQuery="Kim" />,
};

/** Cloud agents that can be mentioned here are listed under the members and aren't counted (P-249). */
export const MembersWithAgents: Story = {
  render: () => <MembersStory agents={channelAgents} />,
};

/** The search matches only agents. */
export const MembersAgentsOnlyMatch: Story = {
  render: () => <MembersStory agents={channelAgents} defaultQuery="dot" />,
};

const contextSummary = (
  <>
    <p>The team is redesigning the client dashboard for mobile.</p>
    <ul>
      <li>New analytics widgets for daily and weekly metrics</li>
      <li>Dark mode ships after the navigation menu</li>
    </ul>
  </>
);

const detailsBase: Omit<ChannelDetailsDialogProps, "open"> = {
  name: "문서",
  description: "Writing and reviewing the product docs",
  folder: "docs",
  isMain: true,
  createdBy: "Jinsu Choi",
  createdAt: "November 19, 2026",
  parentChannels: ["# general"],
  subChannels: ["# api"],
  context: (
    <ChannelContextSection
      summary={contextSummary}
      updatedAt="2 hours ago"
      eventCount={4}
      onEdit={() => {}}
      onRefresh={() => {}}
    />
  ),
  onLeave: () => {},
};

/** A participant's view: the details, the Context, and Leave channel. */
export const ChannelDetails: Story = {
  render: () => <ChannelDetailsDialog open {...detailsBase} />,
};

/** A channel manager edits the name and description in place, with every action (01 C-09). */
export const ChannelDetailsManager: Story = {
  render: () => (
    <ChannelDetailsDialog
      open
      {...detailsBase}
      edit={{
        name: "문서",
        description: "Writing and reviewing the product docs",
      }}
      onMoveToFolder={() => {}}
      onSetAsMain={() => {}}
      onArchive={() => {}}
    />
  ),
};

/** The folder isn't in the default branch anymore (01 C-27). */
export const ChannelDetailsFolderMissing: Story = {
  render: () => (
    <ChannelDetailsDialog
      open
      {...detailsBase}
      folder="docs/legacy"
      isMain={false}
      folderMissingFrom="main"
      parentChannels={["# 문서", "# general"]}
      subChannels={[]}
    />
  ),
};
