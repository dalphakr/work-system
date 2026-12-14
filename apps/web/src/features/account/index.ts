import { Box, UserRound, Users } from "lucide-react";
import type { Feature } from "../../feature";
import { AccountGate } from "./gate";
import { MembersScreen } from "./members";

import { ModelsScreen } from "./models";
import { ProfileScreen } from "./profile";

export { DesktopAddWorkspace } from "./add-workspace";
export { AccountInviteDialog } from "./invitations";
export { AccountSettingsSection, isAccountSection } from "./settings-sections";
export { AccountGate, MembersScreen, ModelsScreen, ProfileScreen };
export const feature = {
  id: "account",
  authScreen: AccountGate,
  screens: [
    {
      kind: "profile",
      title: "Account settings",
      icon: UserRound,
      component: ProfileScreen,
    },
    {
      kind: "workspace-models",
      title: "Models",
      icon: Box,
      component: ModelsScreen,
    },
    {
      kind: "members",
      title: "Members",
      icon: Users,
      component: MembersScreen,
    },
  ],
  sidebar: [],
  accountMenu: [
    { id: "profile", title: "Account settings", location: { kind: "profile" } },
  ],
  workspaceMenu: [
    { id: "members", title: "Members", location: { kind: "members" } },
    {
      id: "invite-people",
      title: "Invite people",
      location: { kind: "members", id: "invite", title: "Members" },
      roles: ["owner", "admin"],
    },
  ],
} satisfies Feature;
