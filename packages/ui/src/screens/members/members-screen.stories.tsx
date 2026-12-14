import type { Meta, StoryObj } from "@storybook/react-vite";
import { AlertDialog } from "@work-system/ui/components/ui/alert-dialog";
import { Avatar, AvatarFallback } from "@work-system/ui/components/ui/avatar";
import { Button } from "@work-system/ui/components/ui/button";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { Popover, PopoverTrigger } from "@work-system/ui/components/ui/popover";
import { formatExactDateTime } from "@work-system/ui/lib/date-time";
import { MemberDropdownMenuContent } from "@work-system/ui/patterns/member/member-menu";
import {
  memberPermissions,
  type WorkspaceMember,
} from "@work-system/ui/patterns/member/member-types";
import { ProfilePopoverContent } from "@work-system/ui/patterns/member/profile-popover";
import { TabFrame } from "@work-system/ui/shell/tab-frame";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { MoreHorizontalIcon, UsersRoundIcon } from "lucide-react";
import { useState } from "react";
import { expect, fn, within } from "storybook/test";
import {
  InviteDialogContent,
  type InviteDialogState,
  type InviteValues,
} from "./invite-dialog";
import {
  DeactivateMemberDialogContent,
  ResetLinkDialogContent,
  TransferOwnershipDialogContent,
} from "./member-dialogs";
import {
  anna,
  chris,
  exampleInvitations,
  exampleMembers,
  exampleNow,
  james,
  jinsu,
  MembersWindow,
} from "./members.fixtures";
import {
  type MemberStatusFilter,
  type MembersContent,
  MembersScreen,
  type MembersScreenProps,
  type MembersSection,
  MembersTabHeader,
} from "./members-screen";

const meta = {
  title: "Screens/Members",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => {};
const ready: MembersContent = {
  state: "ready",
  members: exampleMembers,
  invitations: exampleInvitations,
};

function Members({
  initialSection = "members",
  initialSearch = "",
  initialStatus = "active",
  ...props
}: Partial<MembersScreenProps> & {
  initialSection?: MembersSection;
  initialSearch?: string;
  initialStatus?: MemberStatusFilter;
}) {
  const [section, setSection] = useState(initialSection);
  const [search, setSearch] = useState(initialSearch);
  const [status, setStatus] = useState(initialStatus);
  const viewer = props.viewer ?? jinsu;
  const onInvite = viewer.role === "member" ? undefined : noop;
  return (
    <MembersScreen
      header={<MembersTabHeader onInvite={onInvite} />}
      viewer={viewer}
      section={section}
      onSectionChange={setSection}
      search={search}
      onSearchChange={setSearch}
      status={status}
      onStatusChange={setStatus}
      content={ready}
      onInvite={onInvite}
      now={exampleNow}
      {...props}
    />
  );
}

function inWindow(screen: React.ReactNode) {
  return (
    <MembersWindow>
      <TabFrame>{screen}</TabFrame>
    </MembersWindow>
  );
}

/** The Owner's Members tab. */
export const OwnerMembers: Story = { render: () => inWindow(<Members />) };
/** A Member sees no Invitations section and no Invite people. */
export const MemberView: Story = {
  render: () => inWindow(<Members viewer={anna} />),
};
export const Invitations: Story = {
  render: () => inWindow(<Members initialSection="invitations" />),
};
export const InvitationExpiryTooltip: Story = {
  ...Invitations,
  play: async ({ canvasElement, userEvent }) => {
    const page = within(canvasElement.ownerDocument.body);
    const expiry = page.getByText("Expires in 6 days");
    page.getAllByRole("button", { name: "Copy link" })[0]?.focus();
    await userEvent.tab({ shift: true });
    await expect(expiry).toHaveFocus();
    const tooltip = await page.findByRole("tooltip");
    await expect(tooltip).toHaveTextContent(
      formatExactDateTime("2026-11-25T09:00:00+09:00"),
    );
  },
};
/** An Admin can copy and revoke only Member invites (A-35). */
export const InvitationsAsAdmin: Story = {
  render: () =>
    inWindow(<Members viewer={james} initialSection="invitations" />),
};
export const Deactivated: Story = {
  render: () => inWindow(<Members initialStatus="deactivated" />),
};
export const Loading: Story = {
  render: () => inWindow(<Members content={{ state: "loading" }} />),
};
export const LoadFailed: Story = {
  render: () =>
    inWindow(<Members content={{ state: "error", onRetry: noop }} />),
};
export const NoSearchResults: Story = {
  render: () => inWindow(<Members initialSearch="Taylor" />),
};
export const NoInvitations: Story = {
  render: () =>
    inWindow(
      <Members
        initialSection="invitations"
        content={{ state: "ready", members: exampleMembers, invitations: [] }}
      />,
    ),
};
/** The Members tab as a floating tab, at the width of 480. */
export const Narrow: Story = {
  globals: { viewport: { value: "narrow", isRotated: false } },
  render: () => (
    <Members
      size="floating"
      header={
        <TabHeader
          layout="narrow"
          path={[]}
          current={{ label: "Members", icon: <UsersRoundIcon /> }}
        />
      }
    />
  ),
};
export const NarrowInvitations: Story = {
  globals: { viewport: { value: "narrow", isRotated: false } },
  render: () => (
    <Members
      size="floating"
      initialSection="invitations"
      header={
        <TabHeader
          layout="narrow"
          path={[]}
          current={{ label: "Members", icon: <UsersRoundIcon /> }}
        />
      }
    />
  ),
};

function memberMenu(viewer: WorkspaceMember, member: WorkspaceMember) {
  return (
    <div className="flex h-screen items-start justify-center p-24">
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger
          render={
            <Button variant="ghost" size="icon-sm" aria-label="More actions" />
          }
        >
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
        <MemberDropdownMenuContent
          member={member}
          permissions={memberPermissions(viewer, member)}
        />
      </DropdownMenu>
    </div>
  );
}

async function expectMemberMenu(
  canvasElement: HTMLElement,
  ...actions: string[]
) {
  const menu = await within(canvasElement.ownerDocument.body).findByRole(
    "menu",
  );
  const items = within(menu).getAllByRole("menuitem");
  await expect(items.map((item) => item.textContent)).toEqual([
    "View profile",
    "Copy email",
    ...actions,
  ]);
}

/** The more button of Anna's row, as the Owner sees it. The right-click menu has the same items. */
export const MemberMenu: Story = {
  render: () => memberMenu(jinsu, anna),
  play: ({ canvasElement }) =>
    expectMemberMenu(
      canvasElement,
      "Message",
      "Change role",
      "Create password reset link",
      "Transfer ownership",
      "Deactivate",
    ),
};
export const DeactivatedMemberMenu: Story = {
  render: () => memberMenu(jinsu, chris),
  play: ({ canvasElement }) =>
    expectMemberMenu(
      canvasElement,
      "Change role",
      "Create password reset link",
      "Reactivate",
    ),
};
export const DeactivatedMemberMenuAsAdmin: Story = {
  render: () => memberMenu(james, chris),
  play: ({ canvasElement }) =>
    expectMemberMenu(canvasElement, "Create password reset link", "Reactivate"),
};
export const DeactivatedAdminMenuAsAdmin: Story = {
  render: () => memberMenu(james, { ...chris, role: "admin" }),
  play: ({ canvasElement }) => expectMemberMenu(canvasElement),
};

function ProfileStory({
  member,
  isSelf,
}: {
  member: typeof anna;
  isSelf?: boolean;
}) {
  return (
    <div className="flex h-screen items-start justify-center p-24">
      <Popover defaultOpen>
        <PopoverTrigger
          render={
            <Button variant="ghost" size="icon" aria-label={member.name} />
          }
        >
          <Avatar size="sm">
            <AvatarFallback>
              {member.name.slice(0, 2).toUpperCase()}
            </AvatarFallback>
          </Avatar>
        </PopoverTrigger>
        <ProfilePopoverContent member={member} isSelf={isSelf} />
      </Popover>
    </div>
  );
}

export const ProfilePopover: Story = {
  render: () => <ProfileStory member={james} />,
};
export const OwnProfilePopover: Story = {
  render: () => <ProfileStory member={jinsu} isSelf />,
};
export const DeactivatedProfilePopover: Story = {
  render: () => <ProfileStory member={chris} />,
};

const emptyInvite: InviteValues = { email: "", role: "member" };

function InviteStory({
  state,
  canInviteAdmin = true,
  onSubmit,
}: {
  state: InviteDialogState;
  canInviteAdmin?: boolean;
  onSubmit?: () => void;
}) {
  const [values, setValues] = useState(
    state.step === "form" ? state.values : emptyInvite,
  );
  return (
    <Dialog open>
      <InviteDialogContent
        state={state.step === "form" ? { ...state, values } : state}
        onValuesChange={setValues}
        onSubmit={onSubmit}
        canInviteAdmin={canInviteAdmin}
      />
    </Dialog>
  );
}

export const InvitePeople: Story = {
  render: () => <InviteStory state={{ step: "form", values: emptyInvite }} />,
};
export const InvitePeopleInvalidEmail: Story = {
  play: async ({ mount, canvasElement, userEvent }) => {
    const onSubmit = fn();
    await mount(
      <InviteStory
        state={{ step: "form", values: emptyInvite }}
        onSubmit={onSubmit}
      />,
    );
    const page = within(canvasElement.ownerDocument.body);
    const email = await page.findByRole("textbox", { name: "Email" });
    const message = "Enter a valid email address.";
    await userEvent.click(page.getByRole("button", { name: "Create invite" }));
    await expect(email).toHaveAccessibleDescription(message);
    await expect(email).toHaveFocus();
    await userEvent.type(email, "anna@");
    await expect(page.queryByRole("alert")).toBeNull();
    await userEvent.keyboard("{Enter}");
    await expect(email).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByRole("alert")).toHaveTextContent(message);
    await expect(onSubmit).not.toHaveBeenCalled();
  },
};
export const InvitePeopleCorrectedEmail: Story = {
  play: async ({ mount, canvasElement, userEvent }) => {
    const onSubmit = fn();
    await mount(
      <InviteStory
        state={{
          step: "form",
          values: { ...emptyInvite, email: "sam@example" },
        }}
        onSubmit={onSubmit}
      />,
    );
    const page = within(canvasElement.ownerDocument.body);
    const email = await page.findByRole("textbox", { name: "Email" });
    const create = page.getByRole("button", { name: "Create invite" });
    await userEvent.click(create);
    await expect(email).toHaveAccessibleDescription(
      "Enter a valid email address.",
    );
    await expect(onSubmit).not.toHaveBeenCalled();
    await userEvent.type(email, ".com");
    await expect(email).not.toHaveAttribute("aria-invalid");
    await expect(page.queryByRole("alert")).toBeNull();
    await userEvent.keyboard("{Enter}");
    await userEvent.click(create);
    await expect(onSubmit).toHaveBeenCalledTimes(1);
  },
};
/** An Admin invites Members only (A-30). */
export const InvitePeopleAsAdmin: Story = {
  render: () => (
    <InviteStory
      canInviteAdmin={false}
      state={{
        step: "form",
        values: { email: "sam@example.com", role: "member" },
      }}
    />
  ),
};
export const InvitePeopleCreating: Story = {
  render: () => (
    <InviteStory
      state={{
        step: "form",
        values: { email: "sam@example.com", role: "member" },
        pending: true,
      }}
    />
  ),
};
export const InvitePeopleAlreadyMember: Story = {
  render: () => (
    <InviteStory
      state={{
        step: "form",
        values: { email: "anna@example.com", role: "member" },
        error: "already_a_member",
      }}
    />
  ),
};
export const InvitePeopleDeactivated: Story = {
  render: () => (
    <InviteStory
      state={{
        step: "form",
        values: { email: "chris@example.com", role: "member" },
        error: "member_deactivated",
      }}
    />
  ),
};
const inviteLink = "https://work.example.com/invite/q8V3nK2xT7mL";
export const InviteSent: Story = {
  render: () => (
    <InviteStory
      state={{
        step: "created",
        email: "sam@example.com",
        link: inviteLink,
        emailStatus: "sent",
      }}
    />
  ),
};
export const InviteLinkOnly: Story = {
  render: () => (
    <InviteStory
      state={{
        step: "created",
        email: "sam@example.com",
        link: inviteLink,
        emailStatus: "disabled",
      }}
    />
  ),
};
export const InviteEmailFailed: Story = {
  render: () => (
    <InviteStory
      state={{
        step: "created",
        email: "sam@example.com",
        link: inviteLink,
        emailStatus: "failed",
      }}
    />
  ),
};

export const DeactivateMember: Story = {
  render: () => (
    <AlertDialog open>
      <DeactivateMemberDialogContent name="Anna" />
    </AlertDialog>
  ),
};
export const ResetLink: Story = {
  render: () => (
    <Dialog open>
      <ResetLinkDialogContent
        name="Anna"
        link="https://work.example.com/reset/Xp4c9Lm2Qe7R"
      />
    </Dialog>
  ),
};
export const ResetLinkCreating: Story = {
  render: () => (
    <Dialog open>
      <ResetLinkDialogContent name="Anna" />
    </Dialog>
  ),
};
export const TransferOwnership: Story = {
  render: function Render() {
    const [password, setPassword] = useState("");
    return (
      <Dialog open>
        <TransferOwnershipDialogContent
          name="James"
          password={password}
          onPasswordChange={setPassword}
        />
      </Dialog>
    );
  },
};
export const TransferOwnershipWrongPassword: Story = {
  render: () => (
    <Dialog open>
      <TransferOwnershipDialogContent
        name="James"
        password="wrong-horse"
        error="invalid_credentials"
      />
    </Dialog>
  ),
};
