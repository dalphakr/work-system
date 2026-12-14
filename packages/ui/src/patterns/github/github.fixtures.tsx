import { Dialog } from "@work-system/ui/components/ui/dialog";
import {
  anna,
  james,
  jinsu,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import type { ThreadPerson } from "@work-system/ui/patterns/thread/thread-parts";
import {
  SettingsDialogContent,
  type SettingsDialogContentProps,
} from "@work-system/ui/screens/settings/settings-dialog";
import type { GitHubAccount } from "./github-parts";
import type {
  GitHubInstallation,
  GitHubMemberConnections,
} from "./workspace-github-settings";

export const teamnameOrganization: GitHubAccount = { login: "teamname" };
export const jinsuGitHub: GitHubAccount = { login: "jinsu-choi" };

export const organizationInstallation: GitHubInstallation = {
  id: "installation-teamname",
  account: teamnameOrganization,
  repositories: "all",
};

export const personalInstallation: GitHubInstallation = {
  id: "installation-jinsu-choi",
  account: jinsuGitHub,
  repositories: 2,
};

const sora: ThreadPerson = { name: "Sora" };
const daniel: ThreadPerson = { name: "Daniel" };

/** Jinsu Choi, Anna, James, and Mina connected. Sora and Daniel haven't. */
export const memberConnections: GitHubMemberConnections = {
  connected: 4,
  total: 6,
  notConnected: [sora, daniel],
};

export const workspaceMembers = { jinsu, anna, james };

export function GitHubSettingsDialog(props: SettingsDialogContentProps) {
  return (
    <Dialog defaultOpen>
      <SettingsDialogContent {...props} />
    </Dialog>
  );
}
