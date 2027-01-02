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
  mina,
} from "./members.fixtures";
import {
  type MemberStatusFilter,
  type MembersContent,
  MembersScreen,
  type MembersScreenProps,
  type MembersSection,
  MembersTabHeader,
} from "./members-screen";
import {
  type OwnedProject,
  type OwnershipPlan,
  ProjectOwnersDialog,
} from "./project-owners-dialog";

const meta = {
  title: "Screens/Members",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => {};
const ready = {
  state: "ready",
  members: exampleMembers,
  invitations: exampleInvitations,
} satisfies MembersContent;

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
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("tab", { name: /Members\s*4/ }),
    ).toBeVisible();
    await expect(
      canvas.getByRole("tab", { name: /Deactivated\s*2/ }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(
      canvas.getAllByRole("button", { name: /^Reactivate / }),
    ).toHaveLength(2);
    await expect(
      canvas.getByRole("button", { name: /^Reassign projects for / }),
    ).toHaveAccessibleName("Reassign projects for Chris Park");
  },
};
export const Reactivating: Story = {
  render: () =>
    inWindow(
      <Members
        initialStatus="deactivated"
        memberProgress={(id) => (id === chris.id ? "Reactivating…" : undefined)}
      />,
    ),
};
export const DeactivatedAsMember: Story = {
  render: () => inWindow(<Members viewer={anna} initialStatus="deactivated" />),
};
export const NoDeactivatedMembers: Story = {
  render: () =>
    inWindow(
      <Members
        initialStatus="deactivated"
        content={{ ...ready, members: [jinsu] }}
      />,
    ),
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
const narrowHeader = (
  <TabHeader
    layout="narrow"
    path={[]}
    current={{ label: "Members", icon: <UsersRoundIcon /> }}
  />
);

/** The Members tab as a floating tab, at the width of 480. */
export const Narrow: Story = {
  globals: { viewport: { value: "narrow", isRotated: false } },
  render: () => <Members size="floating" header={narrowHeader} />,
};
export const NarrowInvitations: Story = {
  globals: { viewport: { value: "narrow", isRotated: false } },
  render: () => (
    <Members
      size="floating"
      initialSection="invitations"
      header={narrowHeader}
    />
  ),
};

export const NarrowDeactivated: Story = {
  globals: Narrow.globals,
  render: () => (
    <Members
      size="floating"
      header={narrowHeader}
      initialStatus="deactivated"
      content={{
        ...ready,
        members: [
          ...exampleMembers,
          {
            ...chris,
            id: "alex",
            name: "Alexandria Catherine Montgomery-Fitzgerald",
            email:
              "alexandria.montgomery-fitzgerald@customer-success.example.com",
          },
        ],
      }}
    />
  ),
  play: async ({ canvasElement }) => {
    const rows = canvasElement.querySelectorAll(
      '[data-slot="members-screen"] li',
    );
    await expect(rows).toHaveLength(3);
    for (const row of rows) {
      const badge = row.querySelector(
        '[data-slot="item-title"] [data-slot="badge"]',
      );
      await expect(badge).toHaveTextContent("Member");
      await expect(badge).toBeVisible();
      await expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
      for (const action of row.querySelectorAll<HTMLButtonElement>(
        '[data-slot="item-actions"] button',
      )) {
        const rect = action.getBoundingClientRect();
        await expect(Math.min(rect.width, rect.height)).toBeGreaterThanOrEqual(
          28,
        );
      }
    }
  },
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
    ),
};
export const DeactivatedMemberMenuAsAdmin: Story = {
  render: () => memberMenu(james, chris),
  play: ({ canvasElement }) =>
    expectMemberMenu(canvasElement, "Create password reset link"),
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

const website: OwnedProject = {
  id: "web",
  name: "Website",
  identifier: "WEB",
  candidates: [anna, james, jinsu],
};
const campaigns: OwnedProject = {
  id: "mkt",
  name: "Campaigns",
  identifier: "MKT",
  candidates: [james],
};
const assignments: OwnershipPlan = {
  state: "ready",
  projects: [website, campaigns],
};

function ownership(plan: OwnershipPlan, member = mina) {
  return (
    <ProjectOwnersDialog
      member={member}
      plan={plan}
      pending={false}
      onConfirm={noop}
      onRefresh={noop}
      onClose={noop}
    />
  );
}

export const DeactivateProjectOwner: Story = {
  render: () => ownership(assignments),
};
export const ReassignProjects: Story = {
  render: () => ownership(assignments, chris),
};
export const NoProjectsToReassign: Story = {
  render: () => ownership({ state: "ready", projects: [] }, chris),
};
export const CheckingOwnership: Story = {
  render: () => ownership({ state: "loading" }),
};
export const OwnershipLoadFailed: Story = {
  render: () =>
    ownership({
      state: "error",
      message: "Couldn’t load projects.",
      retry: "Try again",
    }),
};
export const OwnershipDenied: Story = {
  render: () =>
    ownership({
      state: "error",
      message:
        "A workspace manager with access to all affected projects must do this.",
    }),
};
export const NoEligibleMembers: Story = {
  render: () =>
    ownership({
      state: "ready",
      projects: [website, { ...campaigns, candidates: [] }],
    }),
};
export const ManyProjects: Story = {
  globals: Narrow.globals,
  render: () =>
    ownership({
      state: "ready",
      projects: [
        {
          ...website,
          name: "International partnerships and customer onboarding for the spring release",
          identifier: "INTL",
          candidates: [
            {
              id: "alex",
              name: "Alexandria Catherine Montgomery-Fitzgerald",
              email:
                "alexandria.montgomery-fitzgerald@customer-success.example.com",
            },
            jinsu,
          ],
        },
        { ...campaigns, candidates: [] },
        ...Array.from({ length: 16 }, (_, i) => ({
          ...website,
          id: `ws${i}`,
          identifier: `WS${i + 1}`,
          name: `Customer support ${i + 1}`,
        })),
      ],
    }),
};

export const ConfirmAssignments: Story = {
  play: async ({ mount, canvasElement, userEvent }) => {
    const onConfirm = fn();
    await mount(
      <ProjectOwnersDialog
        member={mina}
        plan={assignments}
        pending={false}
        onConfirm={onConfirm}
        onRefresh={noop}
        onClose={noop}
      />,
    );
    const page = within(canvasElement.ownerDocument.body);
    const submit = await page.findByRole("button", {
      name: "Reassign and deactivate",
    });
    await expect(submit).toBeDisabled();
    await userEvent.click(
      page.getByRole("button", { name: /^New owner for Website/ }),
    );
    await userEvent.type(await page.findByRole("combobox"), "anna@");
    await userEvent.click(
      await page.findByRole("option", { name: /anna@example.com/ }),
    );
    await expect(submit).toBeDisabled();
    await userEvent.click(
      page.getByRole("button", { name: /^New owner for Campaigns/ }),
    );
    await userEvent.click(
      await page.findByRole("option", { name: /james@example.com/ }),
    );
    await userEvent.click(submit);
    await expect(onConfirm).toHaveBeenCalledWith([
      { projectId: website.id, memberId: anna.id },
      { projectId: campaigns.id, memberId: james.id },
    ]);
  },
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
