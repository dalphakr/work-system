// Window and tab headers around My issues and a project's Issues for the stories,
// built from the shell components. Figma: My issues (233:460) and its states.
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { AppShell } from "@work-system/ui/shell/app-shell";
import {
  HomeMenu,
  type HomeMenuLocation,
} from "@work-system/ui/shell/home-menu";
import { Sidebar } from "@work-system/ui/shell/sidebar";
import {
  account,
  channelTab,
  exampleFloatingTabs,
  homeMenu,
  myIssuesTab,
  pinnedApps,
  StoryWindow,
  workspace,
} from "@work-system/ui/shell/stories/fixtures";
import type { ShellTab } from "@work-system/ui/shell/tab";
import { FloatingTabDialog } from "@work-system/ui/shell/tab-frame";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { EllipsisVerticalIcon, ListTodoIcon } from "lucide-react";
import type { ReactNode } from "react";
import { ProjectIssuesMenuContent } from "./project-issues-menu";

export const projectIssuesTab: ShellTab = {
  id: "project-a-issues",
  title: "Project A | Issues",
  icon: <ListTodoIcon />,
};

/** The app window with My issues or a project's Issues selected in the home menu. */
export function IssuesWindow({
  children,
  selected = { kind: "my-issues" },
  tabs = [channelTab, myIssuesTab],
  activeTabId = myIssuesTab.id,
}: {
  /** One TabFrame, or two for a split. */
  children: ReactNode;
  selected?: HomeMenuLocation;
  tabs?: ShellTab[];
  activeTabId?: string;
}) {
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
            <HomeMenu {...homeMenu} selected={selected} />
          </Sidebar>
        }
        tabs={tabs}
        activeTabId={activeTabId}
        floatingTabs={exampleFloatingTabs}
      >
        {children}
      </AppShell>
    </StoryWindow>
  );
}

export function MyIssuesTabHeader() {
  return (
    <TabHeader
      layout="wide"
      path={[]}
      current={{ label: "My issues", icon: <ListTodoIcon /> }}
    />
  );
}

export function ProjectIssuesTabHeader() {
  return (
    <TabHeader
      layout="wide"
      path={["Project A"]}
      current={{ label: "Issues", icon: <ListTodoIcon /> }}
      actions={
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button variant="ghost" size="icon-lg" aria-label="More" />}
          >
            <EllipsisVerticalIcon />
          </DropdownMenuTrigger>
          <ProjectIssuesMenuContent />
        </DropdownMenu>
      }
    />
  );
}

/** My issues opened as a floating tab. */
export function MyIssuesFloatingTab({ children }: { children: ReactNode }) {
  return (
    <FloatingTabDialog
      title={myIssuesTab.title}
      header={
        <TabHeader
          layout="narrow"
          path={[]}
          current={{ label: "My issues", icon: <ListTodoIcon /> }}
        />
      }
    >
      {children}
    </FloatingTabDialog>
  );
}
