import {
  FileDiff,
  FolderGit2,
  GitMerge,
  GitPullRequest,
  ListTodo,
  Settings,
} from "lucide-react";
import type { Feature } from "../../feature";
import { ProjectChangeDiff } from "./change-diff";
import { FileCompareScreen } from "./file-compare";
import { GitHubSettings } from "./github";
import { withGitHubConnection } from "./github-gate";
import { HomeProjects } from "./home-projects";
import { IssueDetail } from "./issue-detail";
import { Issues } from "./issues";
import { NewProject } from "./new-project";
import { Browse, ProjectDetail, ProjectsSidebar } from "./projects";
import { PullConflicts } from "./pull-conflicts";
import { PullDetail, Reviews } from "./reviews";
export const feature = {
  id: "projects",
  homeProjects: HomeProjects,
  screens: [
    {
      kind: "project-change-diff",
      title: "Local changes",
      icon: FileDiff,
      component: ProjectChangeDiff,
    },
    {
      kind: "fileCompare",
      title: "Compare",
      icon: FileDiff,
      component: FileCompareScreen,
    },
    {
      kind: "github-workspace",
      title: "Workspace GitHub settings",
      component: GitHubSettings,
    },
    {
      kind: "projects",
      title: "Browse projects",
      icon: FolderGit2,
      component: withGitHubConnection(Browse),
    },
    {
      kind: "project",
      title: "Project settings",
      icon: Settings,
      component: withGitHubConnection(ProjectDetail),
    },
    {
      kind: "project-create",
      title: "New project",
      icon: FolderGit2,
      component: withGitHubConnection(NewProject),
    },
    {
      kind: "my-issues",
      title: "My issues",
      icon: ListTodo,
      component: withGitHubConnection(Issues),
    },
    {
      kind: "project-issues",
      title: "Issues",
      icon: ListTodo,
      component: withGitHubConnection(Issues),
    },
    {
      kind: "issue",
      title: "Issue",
      icon: ListTodo,
      component: withGitHubConnection(IssueDetail),
    },
    {
      kind: "pull-request",
      title: "Pull request",
      icon: GitPullRequest,
      component: withGitHubConnection(PullDetail),
    },
    {
      kind: "pull-conflicts",
      title: "Resolve conflicts",
      icon: GitMerge,
      component: withGitHubConnection(PullConflicts),
    },
    {
      kind: "reviews",
      title: "Reviews",
      icon: GitPullRequest,
      component: Reviews,
    },
    { kind: "github", title: "GitHub", component: GitHubSettings },
  ],
  sidebar: [
    {
      id: "projects",
      app: "home",
      title: "Projects",
      component: ProjectsSidebar,
    },
  ],
} satisfies Feature;
