import type { Meta, StoryObj } from "@storybook/react-vite";
import { AlertDialog } from "@work-system/ui/components/ui/alert-dialog";
import {
  ArchiveProjectDialogContent,
  ChangeVisibilityDialogContent,
  DeleteProjectDialogContent,
  LeaveProjectDialogContent,
  RemoveMemberDialogContent,
} from "@work-system/ui/patterns/project/project-alert-dialogs";
import { useState } from "react";
import {
  accessError,
  linkedFolder,
  longMemberDetails,
  projectA,
  projectAMembers,
  projectARemainingAccess,
  SettingsFloatingWindow,
  SettingsTabHeader,
  SettingsWindow,
  unlinkedMember,
} from "./project-settings.fixtures";
import {
  type ProjectLocalFolder,
  type ProjectSettingsContent,
  type ProjectSettingsMember,
  type ProjectSettingsProject,
  ProjectSettingsScreen,
  type ProjectSettingsScreenProps,
  type RepositoryAccess,
} from "./project-settings-screen";

const meta = {
  title: "Screens/Project settings",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/** Project settings of Project A with the name Input wired to state. */
function Settings(props: Partial<ProjectSettingsScreenProps>) {
  const [nameDraft, setNameDraft] = useState(projectA.name);
  return (
    <ProjectSettingsScreen
      header={<SettingsTabHeader />}
      workspaceName="TeamName"
      nameDraft={nameDraft}
      onNameDraftChange={setNameDraft}
      onAcceptInvitation={() => {}}
      content={ready({})}
      {...props}
    />
  );
}

function ready(
  project: Partial<ProjectSettingsProject>,
  localFolder: ProjectLocalFolder = linkedFolder,
  viewerAccess: RepositoryAccess = "granted",
): Extract<ProjectSettingsContent, { state: "ready" }> {
  const settings = { ...projectA, ...project };
  return {
    state: "ready",
    project: settings,
    members: projectAMembers
      .filter((member) => !member.isViewer || settings.role !== null)
      .map((member) => {
        if (member.isViewer && settings.role)
          return { ...member, role: settings.role, access: viewerAccess };
        if (member.id === "anna" && settings.role !== "owner")
          return { ...member, role: "owner" };
        return member;
      }),
    localFolder,
    remainingAccess: projectARemainingAccess,
  };
}

function memberExample(
  changes: Record<string, Partial<ProjectSettingsMember>>,
  role: ProjectSettingsProject["role"] = "owner",
  extra: ProjectSettingsMember[] = [],
) {
  const content = ready({ role });
  return {
    ...content,
    members: [
      ...content.members.map((member) => ({
        ...member,
        ...changes[member.id],
      })),
      ...extra,
    ],
  };
}

/** The owner sees every control. Mina's invitation waits and granting James access failed. */
export const Owner: Story = {
  render: () => (
    <SettingsWindow>
      <Settings />
    </SettingsWindow>
  ),
};

export const MemberAccessRetrying: Story = {
  render: () => (
    <SettingsWindow>
      <Settings content={memberExample({ james: { retryingAccess: true } })} />
    </SettingsWindow>
  ),
};

export const MemberAccessError: Story = {
  render: () => (
    <SettingsWindow>
      <Settings content={memberExample({ james: { accessError } })} />
    </SettingsWindow>
  ),
};

export const LongMemberNames: Story = {
  render: () => (
    <SettingsWindow>
      <Settings content={memberExample(longMemberDetails)} />
    </SettingsWindow>
  ),
};

/** An admin can remove members but cannot change roles. */
export const Admin: Story = {
  render: () => (
    <SettingsWindow>
      <Settings content={memberExample({}, "admin", [unlinkedMember])} />
    </SettingsWindow>
  ),
};

/** A member reads General and Members and can leave. */
export const Member: Story = {
  render: () => (
    <SettingsWindow>
      <Settings
        content={memberExample(
          { jinsu: { access: "pending" }, mina: { access: "granted" } },
          "member",
        )}
      />
    </SettingsWindow>
  ),
};

export const MemberAccessFailed: Story = {
  render: () => (
    <SettingsWindow>
      <Settings
        content={memberExample(
          { jinsu: { access: "failed" }, james: { access: "granted" } },
          "member",
        )}
      />
    </SettingsWindow>
  ),
};

/** The member can accept their own invitation from their read-only settings. */
export const MemberInvitationPending: Story = {
  render: () => {
    const content = ready(
      { role: "member", visibility: "private" },
      { state: "runtime-disconnected" },
      "pending",
    );
    return (
      <SettingsWindow>
        <Settings
          content={{
            ...content,
            members: content.members.filter(
              (member) => member.role === "owner" || member.isViewer,
            ),
          }}
        />
      </SettingsWindow>
    );
  },
};

export const RemainingOrganizationAccess: Story = {
  render: () => {
    const content = ready({ visibility: "private" });
    return (
      <SettingsWindow>
        <Settings
          content={{
            ...content,
            members: content.members.filter(
              (member) => member.role === "owner",
            ),
            remainingAccess: projectARemainingAccess.filter(
              (member) => member.access === "organization",
            ),
          }}
        />
      </SettingsWindow>
    );
  },
};

/** Someone who hasn't joined the public project. */
export const NotJoined: Story = {
  render: () => (
    <SettingsWindow>
      <Settings content={ready({ role: null })} />
    </SettingsWindow>
  ),
};

export const Archived: Story = {
  render: () => (
    <SettingsWindow>
      <Settings content={ready({ archived: true })} />
    </SettingsWindow>
  ),
};

/** The GitHub App can't reach the repository any more (GH-09). */
export const RepositoryNotAccessible: Story = {
  render: () => (
    <SettingsWindow>
      <Settings content={ready({ repositoryAccessible: false })} />
    </SettingsWindow>
  ),
};

export const RepositoryTemporarilyUnavailable: Story = {
  render: () => (
    <SettingsWindow>
      <Settings
        content={{
          ...ready({ repositoryAccessible: null }),
          repositoryError: { retrying: false, onRetry: () => {} },
        }}
      />
    </SettingsWindow>
  ),
};

export const FolderNotLinked: Story = {
  render: () => (
    <SettingsWindow>
      <Settings content={ready({}, { state: "unlinked" })} />
    </SettingsWindow>
  ),
};

export const FolderNotFound: Story = {
  render: () => (
    <SettingsWindow>
      <Settings
        content={ready({}, { state: "not-found", path: "~/Code/project-a" })}
      />
    </SettingsWindow>
  ),
};

export const RuntimeDisconnected: Story = {
  render: () => (
    <SettingsWindow>
      <Settings content={ready({}, { state: "runtime-disconnected" })} />
    </SettingsWindow>
  ),
};

export const Loading: Story = {
  render: () => (
    <SettingsWindow>
      <Settings content={{ state: "loading" }} />
    </SettingsWindow>
  ),
};

export const LoadFailed: Story = {
  render: () => (
    <SettingsWindow>
      <Settings content={{ state: "error" }} />
    </SettingsWindow>
  ),
};

export const NoAccess: Story = {
  render: () => (
    <SettingsWindow>
      <Settings content={{ state: "no-access" }} />
    </SettingsWindow>
  ),
};

/** Project settings in a 480-wide floating tab. */
export const FloatingTab: Story = {
  render: () => (
    <SettingsFloatingWindow>
      <Settings
        layout="narrow"
        header={null}
        content={memberExample(
          {
            james: {
              person: { name: "Alexandria Catherine Montgomery-Fitzgerald" },
              githubLogin: "alexandria-montgomery-fitzgerald-work",
              accessError,
            },
          },
          "owner",
          [unlinkedMember],
        )}
      />
    </SettingsFloatingWindow>
  ),
};

export const MakePrivate: Story = {
  render: () => (
    <SettingsWindow>
      <Settings />
      <AlertDialog open>
        <ChangeVisibilityDialogContent
          projectName="Project A"
          visibility="private"
          workspaceName="TeamName"
          membersLosingAccess={7}
        />
      </AlertDialog>
    </SettingsWindow>
  ),
};

export const MakePublic: Story = {
  render: () => (
    <SettingsWindow>
      <Settings content={ready({ visibility: "private" })} />
      <AlertDialog open>
        <ChangeVisibilityDialogContent
          projectName="Project A"
          visibility="public"
          workspaceName="TeamName"
          membersLosingAccess={0}
        />
      </AlertDialog>
    </SettingsWindow>
  ),
};

export const RemoveMember: Story = {
  render: () => (
    <SettingsWindow>
      <Settings content={ready({ visibility: "private" })} />
      <AlertDialog open>
        <RemoveMemberDialogContent
          memberName="James"
          projectName="Project A"
          visibility="private"
        />
      </AlertDialog>
    </SettingsWindow>
  ),
};

export const Archive: Story = {
  render: () => (
    <SettingsWindow>
      <Settings />
      <AlertDialog open>
        <ArchiveProjectDialogContent projectName="Project A" />
      </AlertDialog>
    </SettingsWindow>
  ),
};

/** A member leaving a private project confirms first, since coming back takes an invitation. */
export const LeavePrivateProject: Story = {
  render: () => (
    <SettingsWindow>
      <Settings content={ready({ role: "member", visibility: "private" })} />
      <AlertDialog open>
        <LeaveProjectDialogContent projectName="Project A" />
      </AlertDialog>
    </SettingsWindow>
  ),
};

/** Delete project stays disabled until the name matches. */
export const Delete: Story = {
  render: function Render() {
    const [confirmName, setConfirmName] = useState("Project");
    return (
      <SettingsWindow>
        <Settings content={ready({ archived: true })} />
        <AlertDialog open>
          <DeleteProjectDialogContent
            projectName="Project A"
            confirmName={confirmName}
            onConfirmNameChange={setConfirmName}
          />
        </AlertDialog>
      </SettingsWindow>
    );
  },
};
