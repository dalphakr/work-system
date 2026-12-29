import { Activity, Bot, Folder, LockKeyhole } from "lucide-react";
import type { Feature } from "../../feature";
import { isIPad } from "../../ipad/platform.ts";
import { repositoryScreen } from "../../ipad/repository/index.tsx";
import { AgentActivity } from "./agent-activity";
import {
  AgentSettings,
  AgentSidebar,
  AgentThread,
  CachedThread,
} from "./agent-screens";
import { FileComments } from "./file-comments";
import { FilesScreen, FilesSidebar } from "./files";

export const feature: Feature = {
  id: "local",
  screens: [
    ...(isIPad() ? [repositoryScreen] : []),
    {
      kind: "local-agent-cached",
      title: "Private thread",
      icon: LockKeyhole,
      component: CachedThread,
    },
    {
      kind: "project-files",
      title: "Project files",
      icon: Folder,
      component: FilesScreen,
    },
    { kind: "agents", title: "Agents", icon: Bot, component: AgentSettings },
    {
      kind: "agent-activity",
      title: "Activity",
      icon: Activity,
      component: AgentActivity,
    },
    { kind: "file", title: "File", icon: Folder, component: FilesScreen },
    { kind: "fileComments", title: "Comments", component: FileComments },
    {
      kind: "local-agent-thread",
      title: "Private thread",
      icon: LockKeyhole,
      localAgentTabAuthor: true,
      component: AgentThread,
    },
  ],
  sidebar: [
    {
      id: "project-folders",
      app: "files",
      title: "Projects",
      ownHeading: true,
      component: FilesSidebar,
    },
    {
      id: "private-agents",
      app: "agents",
      title: "Agents",
      ownHeading: true,
      component: AgentSidebar,
    },
  ],
};
