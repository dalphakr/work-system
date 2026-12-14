import {
  jinsuGitHub,
  teamnameOrganization,
} from "@work-system/ui/patterns/github/github.fixtures";
import type { ChangedFile } from "@work-system/ui/patterns/pr/pr-types";
import {
  anna,
  james,
  jinsu,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import type { BrowseProject } from "./browse-projects-dialog";
import type { ProjectMemberOption } from "./members-combobox";
import type {
  NewProjectRepository,
  NewProjectValues,
} from "./new-project-dialog";

export const workspaceName = "TeamName";

export const repositories: NewProjectRepository[] = [
  { fullName: "teamname/design" },
  { fullName: "teamname/mobile-app" },
  { fullName: "teamname/project-a", connected: true },
  { fullName: "teamname/project-b", connected: true },
  { fullName: "teamname/website" },
  { fullName: "jinsu-choi/dotfiles" },
];

export const owners = [teamnameOrganization, jinsuGitHub];

export const memberOptions: ProjectMemberOption[] = [
  { id: "jinsu", person: jinsu },
  { id: "anna", person: anna },
  { id: "james", person: james },
  { id: "mina", person: { name: "Mina" } },
];

export const creatorId = "jinsu";

/** Existing repository with PJ-04 defaults: name from the repository, Private, only the creator. */
export const existingRepositoryValues: NewProjectValues = {
  source: "existing",
  repository: "teamname/design",
  owner: null,
  repositoryName: "",
  name: "Design",
  identifier: "DES",
  visibility: "private",
  memberIds: ["jinsu"],
};

/** New repository with PJ-04 defaults: Public, repository name left to the default. */
export const newRepositoryValues: NewProjectValues = {
  source: "new",
  repository: null,
  owner: "teamname",
  repositoryName: "",
  name: "Design",
  identifier: "DES",
  visibility: "public",
  memberIds: [creatorId],
};

/** Local changes on main before PRA-001 becomes the current issue. */
export const localChanges: ChangedFile[] = [
  {
    path: "apps/web/src/dashboard/mobile-layout.tsx",
    additions: 48,
    deletions: 12,
  },
  {
    path: "apps/web/src/dashboard/summary-card.tsx",
    additions: 9,
    deletions: 4,
  },
  { path: "docs/dashboard.md", additions: 6, deletions: 0 },
];

/** Local changes on the PRA-001 branch, more than the five rows the Dialog lists. */
export const manyLocalChanges: ChangedFile[] = [
  ...localChanges,
  {
    path: "apps/web/src/dashboard/chart-legend.tsx",
    additions: 22,
    deletions: 3,
  },
  { path: "apps/web/src/dashboard/filters.tsx", additions: 15, deletions: 8 },
  { path: "apps/web/src/dashboard/header.tsx", additions: 4, deletions: 4 },
  { path: "apps/web/src/styles/dashboard.css", additions: 31, deletions: 0 },
  { path: "apps/web/src/dashboard/index.ts", additions: 2, deletions: 1 },
];

export const pra001Branch = "pra-001-redesign-the-client-dashboard-for-mobile";

export const activeProjects: BrowseProject[] = [
  {
    id: "project-a",
    name: "Project A",
    identifier: "PRA",
    repository: "teamname/project-a",
    memberCount: 5,
    visibility: "public",
    role: "owner",
  },
  {
    id: "project-b",
    name: "Project B",
    identifier: "PRB",
    repository: "teamname/project-b",
    memberCount: 3,
    visibility: "private",
    role: "member",
  },
  {
    id: "design",
    name: "Design",
    identifier: "DES",
    repository: "teamname/design",
    memberCount: 4,
    visibility: "public",
    role: null,
  },
  {
    id: "website",
    name: "Marketing site with the pricing calculator and the customer stories",
    identifier: "WEB",
    repository: "teamname/website",
    memberCount: 12,
    visibility: "public",
    role: null,
  },
];

export const archivedProjects: BrowseProject[] = [
  {
    id: "mobile-app",
    name: "Mobile app",
    identifier: "MOB",
    repository: "teamname/mobile-app",
    memberCount: 3,
    visibility: "private",
    role: "owner",
  },
  {
    id: "onboarding",
    name: "Onboarding",
    identifier: "ONB",
    repository: "teamname/onboarding",
    memberCount: 6,
    visibility: "public",
    role: "admin",
  },
  {
    id: "docs",
    name: "Docs",
    identifier: "DOC",
    repository: "teamname/docs",
    memberCount: 2,
    visibility: "public",
    role: "member",
  },
];

/** Workspace members outside Project A. Daniel hasn't connected GitHub (PJ-08). */
export const addMemberOptions: ProjectMemberOption[] = [
  { id: "yuna", person: { name: "Yuna" } },
  {
    id: "daniel",
    person: { name: "Daniel" },
    unavailable: "GitHub not connected",
  },
  { id: "leo", person: { name: "Leo" } },
];
