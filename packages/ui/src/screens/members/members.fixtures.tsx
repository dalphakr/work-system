// Example members and invitations for the Members stories, and the window around the tab.
import type { WorkspaceMember } from "@work-system/ui/patterns/member/member-types";
import { AppShell } from "@work-system/ui/shell/app-shell";
import { HomeMenu } from "@work-system/ui/shell/home-menu";
import { Sidebar } from "@work-system/ui/shell/sidebar";
import {
  account,
  channelTab,
  exampleFloatingTabs,
  homeMenu,
  pinnedApps,
  StoryWindow,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import { UsersRoundIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { WorkspaceInvitation } from "./members-screen";

/** The example today of the design docs. */
export const exampleNow = new Date("2026-11-19T09:00:00+09:00");

function daysFromNow(days: number) {
  return new Date(exampleNow.getTime() + days * 86_400_000).toISOString();
}

export const jinsu: WorkspaceMember = {
  id: "jinsu",
  name: "Jinsu Choi",
  email: "jinsu@example.com",
  role: "owner",
  active: true,
};
export const anna: WorkspaceMember = {
  id: "anna",
  name: "Anna",
  email: "anna@example.com",
  role: "member",
  active: true,
};
export const james: WorkspaceMember = {
  id: "james",
  name: "James",
  email: "james@example.com",
  role: "admin",
  active: true,
};
export const mina: WorkspaceMember = {
  id: "mina",
  name: "Mina",
  email: "mina@example.com",
  role: "member",
  active: true,
};
export const chris: WorkspaceMember = {
  id: "chris",
  name: "Chris Park",
  email: "chris@example.com",
  role: "member",
  active: false,
  needsOwnerTransfer: true,
};

export const daniel: WorkspaceMember = {
  id: "daniel",
  name: "Daniel",
  email: "daniel@example.com",
  role: "member",
  active: false,
};

export const exampleMembers = [jinsu, anna, james, mina, chris, daniel];

export const exampleInvitations: WorkspaceInvitation[] = [
  {
    id: "invite-sam",
    email: "sam@example.com",
    role: "member",
    inviterName: "Jinsu Choi",
    status: "pending",
    expiresAt: daysFromNow(6),
  },
  {
    id: "invite-dana",
    email: "dana@example.com",
    role: "admin",
    inviterName: "Jinsu Choi",
    status: "pending",
    expiresAt: daysFromNow(1.5),
  },
  {
    id: "invite-anna",
    email: "anna@example.com",
    role: "member",
    inviterName: "Jinsu Choi",
    status: "accepted",
    expiresAt: daysFromNow(3),
  },
  {
    id: "invite-lee",
    email: "lee@example.com",
    role: "member",
    inviterName: "James",
    status: "revoked",
    expiresAt: daysFromNow(2),
  },
  {
    id: "invite-kim",
    email: "kim@example.com",
    role: "member",
    inviterName: "James",
    status: "expired",
    expiresAt: daysFromNow(-4),
  },
];

export const membersTab: ShellTab = {
  id: "members",
  title: "Members",
  icon: <UsersRoundIcon />,
};

/** The app window with the Members tab next to a channel tab. */
export function MembersWindow({ children }: { children: ReactNode }) {
  return (
    <StoryWindow>
      <AppShell
        sidebar={
          <Sidebar
            selectedAppId="home"
            pinnedApps={pinnedApps}
            account={account}
            workspace={workspace}
          >
            <HomeMenu {...homeMenu} />
          </Sidebar>
        }
        tabs={[channelTab, membersTab]}
        activeTabId={membersTab.id}
        floatingTabs={exampleFloatingTabs}
      >
        {children}
      </AppShell>
    </StoryWindow>
  );
}
