import {
  anna,
  james,
  jinsu,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import {
  ReferenceWindow,
  TabHeaderStandIn,
} from "@work-system/ui/screens/thread/reference-window.fixtures";
import { channelTab } from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import { FloatingTabDialog, TabFrame } from "@work-system/ui/shell/tab-frame";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { SettingsIcon } from "lucide-react";
import type { ReactNode } from "react";
import type {
  ProjectLocalFolder,
  ProjectRemainingAccess,
  ProjectSettingsMember,
  ProjectSettingsProject,
} from "./project-settings-screen";

export const projectSettingsTab: ShellTab = {
  id: "project-a-settings",
  title: "Project A settings",
  icon: <SettingsIcon />,
};

export const projectA: ProjectSettingsProject = {
  name: "Project A",
  identifier: "PRA",
  repository: "teamname/project-a",
  visibility: "public",
  archived: false,
  role: "owner",
  repositoryAccessible: true,
};

/** Jinsu Choi owns Project A. Mina's invitation waits and granting James access failed (PJ-20). */
export const projectAMembers: ProjectSettingsMember[] = [
  {
    id: "jinsu",
    person: { name: jinsu.name },
    githubLogin: "jinsu-choi",
    role: "owner",
    access: "granted",
    isViewer: true,
  },
  {
    id: "anna",
    person: { name: anna.name },
    githubLogin: "anna",
    role: "admin",
    access: "granted",
  },
  {
    id: "james",
    person: { name: james.name },
    githubLogin: "james",
    role: "member",
    access: "failed",
  },
  {
    id: "mina",
    person: { name: "Mina" },
    githubLogin: "mina",
    role: "member",
    access: "pending",
  },
];

export const unlinkedMember: ProjectSettingsMember = {
  id: "daniel",
  person: { name: "Daniel Kim" },
  githubLogin: null,
  role: "member",
  access: "unlinked",
};

export const accessError = "Couldn't reach GitHub. Try again in a few minutes.";

export const longMemberDetails: Record<
  string,
  Partial<ProjectSettingsMember>
> = {
  james: {
    person: {
      name: "Alexandria Catherine Montgomery-Fitzgerald of the Platform Reliability Guild",
    },
    githubLogin:
      "alexandria-catherine-montgomery-fitzgerald-platform-reliability-guild-work",
    accessError:
      "GitHub returned 422 for PUT /repos/teamname/project-a/collaborators/alexandria-catherine-montgomery-fitzgerald-platform-reliability-guild-work. The repository reached its pending invitation limit.",
  },
  mina: {
    person: { name: "Wilhelmina Bartholomew-Kensington" },
    githubLogin: "wilhelmina-bartholomew-kensington-contractor-account-2026",
    role: "admin",
  },
};

/** People who left Project A but still reach teamname/project-a (PJ-10 2). */
export const projectARemainingAccess: ProjectRemainingAccess[] = [
  { id: "yuna", person: { name: "Yuna" }, access: "organization" },
  { id: "leo", person: { name: "Leo" }, access: "read" },
];

export const linkedFolder: ProjectLocalFolder = {
  state: "linked",
  path: "~/Developer/project-a",
  branch: "pra-001-redesign-the-client-dashboard-for-mobile",
};

/** Project settings in the main tab, next to the channel tab. */
export function SettingsWindow({ children }: { children: ReactNode }) {
  return (
    <ReferenceWindow
      tabs={[channelTab, projectSettingsTab]}
      activeTabId={projectSettingsTab.id}
    >
      <TabFrame>{children}</TabFrame>
    </ReferenceWindow>
  );
}

export function SettingsTabHeader() {
  return (
    <TabHeader
      layout="wide"
      path={["Project A"]}
      current={{ label: "Settings", icon: <SettingsIcon /> }}
    />
  );
}

/** Project settings in a floating tab over the channel. */
export function SettingsFloatingWindow({ children }: { children: ReactNode }) {
  return (
    <ReferenceWindow
      floatingTabs={[projectSettingsTab]}
      floating={
        <FloatingTabDialog
          title={projectSettingsTab.title}
          header={
            <TabHeader
              layout="narrow"
              path={["Project A"]}
              current={{ label: "Settings", icon: <SettingsIcon /> }}
            />
          }
        >
          {children}
        </FloatingTabDialog>
      }
    >
      <TabFrame>
        <TabHeaderStandIn kind="channel" />
      </TabFrame>
    </ReferenceWindow>
  );
}
