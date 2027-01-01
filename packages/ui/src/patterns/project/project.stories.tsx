import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  createToastManager,
  Toaster,
} from "@work-system/ui/components/ui/toast";
import { GitPullRequestDraftIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { expect, userEvent, within } from "storybook/test";
import { AddMembersDialog } from "./add-members-dialog";
import {
  branchSwitchedToast,
  branchSwitchFailedToast,
} from "./branch-switch-notices";
import {
  type BrowseProject,
  BrowseProjectsDialog,
  type BrowseProjectsDialogProps,
  type BrowseProjectsSection,
  projectJoinWarning,
} from "./browse-projects-dialog";
import { CurrentIssueMenuContent } from "./current-issue-menu";
import {
  LinkLocalFolderDialog,
  type LinkLocalFolderDialogProps,
  type LinkLocalFolderMethod,
} from "./link-local-folder-dialog";
import { suggestRepositoryName } from "./new-project-defaults";
import {
  NewProjectDialog,
  type NewProjectDialogProps,
  type NewProjectValues,
} from "./new-project-dialog";
import {
  activeProjects,
  addMemberOptions,
  archivedProjects,
  creatorId,
  existingRepositoryValues,
  localChanges,
  manyLocalChanges,
  memberOptions,
  newRepositoryValues,
  owners,
  pra001Branch,
  repositories,
  workspaceName,
} from "./project.fixtures";
import {
  SwitchBranchDialog,
  type SwitchBranchDialogProps,
  type SwitchChangesChoice,
} from "./switch-branch-dialog";

const meta = {
  title: "Patterns/Project",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/** Clicks the field with this label so its Combobox list opens. */
async function openCombobox(canvasElement: HTMLElement, label: string) {
  const body = within(canvasElement.ownerDocument.body);
  await userEvent.click(await body.findByLabelText(label));
}

/** Stand in for projects.identifier in the offline preview. */
function previewIdentifier(name: string, repository: string) {
  if (!name.trim()) return "";
  const words =
    name.match(/[A-Za-z]+/g) ?? repository.match(/[A-Za-z]+/g) ?? [];
  const first = words[0] ?? "Project";
  const prefix =
    words.length > 1
      ? first.slice(0, 2) + words.at(-1)?.charAt(0)
      : first.slice(0, 3);
  return prefix.toUpperCase().padEnd(2, "X");
}

/** New project with the values wired to state. */
function NewProject({
  initialValues = {},
  ...props
}: Partial<NewProjectDialogProps> & {
  initialValues?: Partial<NewProjectValues>;
}) {
  const [edits, setEdits] = useState(initialValues);
  const source = edits.source ?? "existing";
  const repository = source === "existing" ? (edits.repository ?? null) : null;
  const name = edits.name ?? repository?.split("/")[1]?.slice(0, 50) ?? "";
  const slug = suggestRepositoryName(name);
  const values: NewProjectValues = {
    source,
    repository,
    owner: edits.owner ?? (props.owners ?? owners)[0]?.login ?? null,
    name,
    repositoryName: edits.repositoryName ?? slug,
    identifier:
      edits.identifier ??
      previewIdentifier(
        name,
        source === "new"
          ? edits.repositoryName || slug
          : (repository?.split("/")[1] ?? slug),
      ),
    visibility: edits.visibility ?? (source === "new" ? "public" : "private"),
    memberIds: edits.memberIds ?? [creatorId],
  };
  return (
    <NewProjectDialog
      open
      github="ready"
      canManageWorkspace
      workspaceName={workspaceName}
      values={values}
      onValuesChange={(changes) =>
        setEdits((previous) => ({ ...previous, ...changes }))
      }
      repositories={repositories}
      owners={owners}
      memberOptions={memberOptions}
      creatorId={creatorId}
      onConfigureRepositories={() => undefined}
      {...props}
    />
  );
}

export const NewProjectDefault: Story = {
  render: () => <NewProject />,
};

/** Existing repository with the PJ-04 defaults filled in. */
export const NewProjectExistingRepository: Story = {
  render: () => <NewProject initialValues={existingRepositoryValues} />,
};

/** Repositories already connected to a project are disabled. */
export const NewProjectRepositoryList: Story = {
  render: () => <NewProject />,
  play: ({ canvasElement }) => openCombobox(canvasElement, "Repository"),
};

export const NewProjectRepositoriesLoading: Story = {
  render: () => <NewProject repositories={null} />,
};

export const NewProjectNoRepositories: Story = {
  render: () => <NewProject repositories={[]} />,
  play: ({ canvasElement }) => openCombobox(canvasElement, "Repository"),
};

export const NewProjectNewRepository: Story = {
  render: () => <NewProject initialValues={newRepositoryValues} />,
};

export const NewProjectNameFirst: Story = {
  render: () => <NewProject initialValues={{ source: "new" }} />,
};

export const NewProjectEditedRepositoryName: Story = {
  render: () => (
    <NewProject
      initialValues={{
        source: "new",
        name: "Mobile App v2",
        repositoryName: "mobile",
      }}
    />
  ),
};

export const NewProjectClearedRepositoryName: Story = {
  render: () => (
    <NewProject
      initialValues={{ ...newRepositoryValues, repositoryName: "" }}
    />
  ),
};

export const NewProjectLongValues: Story = {
  render: () => (
    <NewProject
      owners={[{ login: "international-customer-success" }, ...owners]}
      initialValues={{
        source: "new",
        name: "International Customer Success Operations Platform",
        memberIds: memberOptions.map((member) => member.id),
      }}
    />
  ),
};

export const NewProjectInvalidRepository: Story = {
  render: () => (
    <NewProject
      initialValues={{ ...newRepositoryValues, repositoryName: "Mobile/site" }}
      errors={{ repositoryName: "invalid" }}
    />
  ),
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await expect(await body.findByLabelText("Repository name")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await expect(
      body.getByRole("button", { name: "Create project" }),
    ).toBeDisabled();
  },
};

export const NewProjectExistingOnly: Story = {
  render: () => <NewProject owners={[]} />,
};

export const NewProjectMembers: Story = {
  render: () => (
    <NewProject
      initialValues={{
        ...newRepositoryValues,
        memberIds: [creatorId, "anna", "james"],
      }}
    />
  ),
  play: ({ canvasElement }) => openCombobox(canvasElement, "Members"),
};

export const NewProjectFieldErrors: Story = {
  render: () => (
    <NewProject
      initialValues={{
        repository: "teamname/website",
        name: "Website",
        identifier: "PRA",
      }}
      errors={{ repositoryConnected: true, identifier: "taken" }}
    />
  ),
};

export const NewProjectInvalidIdentifier: Story = {
  render: () => (
    <NewProject
      initialValues={{ ...existingRepositoryValues, identifier: "1DS" }}
      errors={{ identifier: "invalid" }}
    />
  ),
};

export const NewProjectCreating: Story = {
  render: () => <NewProject initialValues={newRepositoryValues} creating />,
};

/** The repository was created, but creating the default channel failed. The values stay. */
export const NewProjectFailed: Story = {
  render: () => (
    <NewProject
      initialValues={newRepositoryValues}
      failure={{
        step: "create-channel",
        reason:
          "A channel named general already exists in the top-level folder.",
      }}
    />
  ),
};

export const NewProjectNoAppAdmin: Story = {
  render: () => <NewProject github="no-app" />,
};

export const NewProjectNoAppMember: Story = {
  render: () => <NewProject github="no-app" canManageWorkspace={false} />,
};

export const NewProjectGitHubNotConnected: Story = {
  render: () => <NewProject github="not-connected" />,
};

/** While the GitHub status is read the body waits. Only Cancel shows. */
export const NewProjectGitHubLoading: Story = {
  render: () => <NewProject github="loading" />,
};

/** Link local folder with the method wired to state. */
function LinkFolder({
  initialMethod = "clone",
  ...props
}: Partial<LinkLocalFolderDialogProps> & {
  initialMethod?: LinkLocalFolderMethod;
}) {
  const [method, setMethod] = useState(initialMethod);
  return (
    <LinkLocalFolderDialog
      open
      projectName="Project A"
      repository="teamname/project-a"
      method={method}
      onMethodChange={setMethod}
      {...props}
    />
  );
}

export const LinkLocalFolder: Story = {
  render: () => <LinkFolder />,
};

export const LinkLocalFolderCloneLocation: Story = {
  render: () => <LinkFolder clonePath="~/Developer/project-a" />,
};

export const LinkLocalFolderCloning: Story = {
  render: () => (
    <LinkFolder clonePath="~/Developer/project-a" cloneProgress={42} />
  ),
};

export const LinkLocalFolderExistingFolder: Story = {
  render: () => (
    <LinkFolder initialMethod="existing" existingPath="~/Code/project-a" />
  ),
};

export const LinkLocalFolderNotAClone: Story = {
  render: () => (
    <LinkFolder
      initialMethod="existing"
      existingPath="~/Code/website"
      error={{ kind: "not-a-clone" }}
    />
  ),
};

export const LinkLocalFolderExists: Story = {
  render: () => (
    <LinkFolder
      clonePath="~/Developer/project-a"
      error={{ kind: "folder-exists" }}
    />
  ),
};

export const LinkLocalFolderGitError: Story = {
  render: () => (
    <LinkFolder
      clonePath="~/Developer/project-a"
      error={{
        kind: "git",
        message:
          "fatal: unable to access 'https://github.com/teamname/project-a.git/': Could not resolve host: github.com",
      }}
    />
  ),
};

/** The linked folder was moved, so the Dialog asks to link it again (LF-06). */
export const LinkLocalFolderNotFound: Story = {
  render: () => (
    <LinkFolder
      initialMethod="existing"
      error={{ kind: "folder-not-found", path: "~/Code/project-a" }}
    />
  ),
};

// Right after Create project, the same Dialog follows on the creator's screen
// (LF-09, P-254). A new repository has no clone yet, so Clone repository is
// chosen first. An existing repository starts on Choose existing folder.

export const LinkLocalFolderAfterCreate: Story = {
  render: () => <LinkFolder afterCreate />,
};

export const LinkLocalFolderAfterCreateCloneLocation: Story = {
  render: () => <LinkFolder afterCreate clonePath="~/Developer/project-a" />,
};

export const LinkLocalFolderAfterCreateExistingRepository: Story = {
  render: () => (
    <LinkFolder
      afterCreate
      initialMethod="existing"
      existingPath="~/Code/project-a"
    />
  ),
};

/** While cloning, `Skip for now` turns into `Cancel`, which stops the clone. */
export const LinkLocalFolderAfterCreateCloning: Story = {
  render: () => (
    <LinkFolder
      afterCreate
      clonePath="~/Developer/project-a"
      cloneProgress={42}
    />
  ),
};

export const LinkLocalFolderAfterCreateFolderExists: Story = {
  render: () => <LinkFolder afterCreate error={{ kind: "folder-exists" }} />,
};

export const LinkLocalFolderAfterCreateGitError: Story = {
  render: () => (
    <LinkFolder
      afterCreate
      error={{
        kind: "git",
        message:
          "Cloning into '/private/var/folders/_p/ym8qfqwd7cg3pcq9jlcnmtxc0000gn/T/link-after-create-01K3xo/project-a'... fatal: unable to access 'https://github.com/teamname/project-a.git/': Could not resolve host: github.com",
      }}
    />
  ),
  play: async ({ canvasElement }) => {
    const dialog = within(canvasElement.ownerDocument.body);
    await expect(
      await dialog.findByText("Couldn't clone teamname/project-a."),
    ).toBeInTheDocument();
  },
};

/** The chosen folder is a clone of another repository (LF-03). */
export const LinkLocalFolderAfterCreateOtherRepository: Story = {
  render: () => (
    <LinkFolder
      afterCreate
      initialMethod="existing"
      error={{ kind: "not-a-clone" }}
    />
  ),
};

export const LinkLocalFolderAfterCreateLongNames: Story = {
  render: () => (
    <LinkFolder
      afterCreate
      projectName="Customer Onboarding Analytics and Reporting Platform Migration"
      repository="teamname-engineering/customer-onboarding-analytics-reporting-platform"
      clonePath="~/Developer/clients/teamname-engineering/2026/customer-onboarding-analytics-reporting-platform"
    />
  ),
};

/** After linking, the Dialog closes and a toast names the folder. */
function LinkedNotice() {
  const [toasts] = useState(() => createToastManager());
  // The Toaster only shows toasts added after it subscribes.
  useEffect(() => {
    toasts.add({
      title: "Linked Project A to a local folder",
      description: "~/Developer/project-a",
    });
  }, [toasts]);
  return (
    <div className="h-screen bg-background">
      <Toaster toastManager={toasts} timeout={0} />
    </div>
  );
}

export const LinkLocalFolderAfterCreateLinked: Story = {
  render: () => <LinkedNotice />,
};

/** Switch with the choice wired to state. */
function Switch({
  initialChoice = "bring",
  ...props
}: Partial<SwitchBranchDialogProps> & {
  initialChoice?: SwitchChangesChoice;
}) {
  const [choice, setChoice] = useState(initialChoice);
  return (
    <SwitchBranchDialog
      open
      target="PRA-001"
      targetBranch={pra001Branch}
      leavingBranch="main"
      changedFiles={localChanges}
      choice={choice}
      onChoiceChange={setChoice}
      {...props}
    />
  );
}

/** Setting PRA-001 as the current issue with changes on main. Bring is the default. */
export const SwitchToIssue: Story = {
  render: () => <Switch />,
};

/** Clearing the current issue with changes on its branch. Leave is the default. */
export const SwitchToDefaultBranch: Story = {
  render: () => (
    <Switch
      initialChoice="leave"
      target="main"
      targetBranch="main"
      leavingBranch={pra001Branch}
      changedFiles={manyLocalChanges}
    />
  ),
};

export const Switching: Story = {
  render: () => <Switch switching />,
};

export const SwitchConflict: Story = {
  render: () => (
    <Switch
      conflict
      leavingBranch="experiment"
      changedFiles={localChanges.slice(0, 1)}
    />
  ),
};

export const SwitchWithOneChangedFile: Story = {
  render: () => <Switch changedFiles={localChanges.slice(0, 1)} />,
};

const checkoutRefused =
  "error: Your local changes to the following files would be overwritten by checkout:\n\tsrc/dashboard/mobile-layout.tsx\n\tsrc/dashboard/charts/revenue-by-region-and-quarter.tsx\nPlease commit your changes or stash them before you switch branches.\nAborting";

/** Switch from the Dialog failed: the first sentence and Git's text stay in the Dialog (LF-07, P-280). */
export const SwitchFailed: Story = {
  render: () => <Switch failure={checkoutRefused} />,
};

/** Shows the toast a switch adds. The Toaster only shows toasts added after it subscribes. */
function SwitchNotice({
  notice,
}: {
  notice: Parameters<ReturnType<typeof createToastManager>["add"]>[0];
}) {
  const [toasts] = useState(() => createToastManager());
  useEffect(() => {
    toasts.add(notice);
  }, [toasts, notice]);
  return (
    <div className="h-screen bg-background">
      <Toaster toastManager={toasts} timeout={0} />
    </div>
  );
}

/** Set as current issue worked (BR-04 8). */
export const SwitchedNotice: Story = {
  render: () => (
    <SwitchNotice
      notice={branchSwitchedToast({ target: "PRA-001", branch: pra001Branch })}
    />
  ),
};

/** Switched, but the branch and origin diverged and the saved changes couldn't come back (BR-04 6, BR-07). */
export const SwitchedWithProblems: Story = {
  render: () => (
    <SwitchNotice
      notice={branchSwitchedToast({
        target: "PRA-001",
        branch: pra001Branch,
        diverged: true,
        restoreFailed: true,
      })}
    />
  ),
};

/** Set as current issue from the issue header or a menu failed (LF-07, P-280). */
export const SwitchFailedNotice: Story = {
  render: () => (
    <SwitchNotice
      notice={branchSwitchFailedToast({
        target: "PRA-001",
        message: checkoutRefused,
      })}
    />
  ),
};

/** Clearing the current issue failed because fetch couldn't reach GitHub. */
export const ClearFailedNotice: Story = {
  render: () => (
    <SwitchNotice
      notice={branchSwitchFailedToast({
        target: "main",
        message:
          "fatal: unable to access 'https://github.com/teamname/project-a.git/': Could not resolve host: github.com",
      })}
    />
  ),
};

/** The current issue button of the composer with its menu open, inside an issue thread. */
export const CurrentIssueMenu: Story = {
  render: () => (
    <div className="flex justify-end p-24">
      <DropdownMenu open>
        <DropdownMenuTrigger render={<Button variant="ghost" />}>
          <GitPullRequestDraftIcon data-icon="inline-start" />
          PRA-001
        </DropdownMenuTrigger>
        <CurrentIssueMenuContent
          threadIssueId="PRA-002"
          currentIssueId="PRA-001"
        />
      </DropdownMenu>
    </div>
  ),
};

export const CurrentIssueMenuNoCurrentIssue: Story = {
  render: () => (
    <div className="flex justify-end p-24">
      <DropdownMenu open>
        <DropdownMenuTrigger render={<Button variant="ghost" />}>
          No current issue
        </DropdownMenuTrigger>
        <CurrentIssueMenuContent threadIssueId="PRA-002" />
      </DropdownMenu>
    </div>
  ),
};

/** Browse projects with the section and search wired to state. */
function Browse({
  initialSection = "active",
  initialQuery = "",
  directory,
  ...props
}: Partial<BrowseProjectsDialogProps> & {
  directory?: BrowseProject;
  initialSection?: BrowseProjectsSection;
  initialQuery?: string;
}) {
  const [section, setSection] = useState(initialSection);
  const [query, setQuery] = useState(initialQuery);
  const projects = directory
    ? (section === "active"
        ? [...activeProjects, directory]
        : ownerArchive
      ).toSorted((a, b) => a.name.localeCompare(b.name, "en"))
    : section === "active"
      ? activeProjects
      : archivedProjects;
  const search = query.trim().toLowerCase();
  return (
    <BrowseProjectsDialog
      open
      status="ready"
      section={section}
      onSectionChange={setSection}
      query={query}
      onQueryChange={setQuery}
      projects={projects.filter(({ name, identifier, repository }) =>
        [name, identifier, repository].some((field) =>
          field.toLowerCase().includes(search),
        ),
      )}
      {...props}
    />
  );
}

/** Joined projects, and public ones to join. The lock marks a private project. */
export const BrowseProjects: Story = {
  render: () => <Browse />,
};

const budget: BrowseProject = {
  id: "budget",
  name: "Launch budget",
  identifier: "BUD",
  repository: "teamname/launch-budget",
  memberCount: 7,
  visibility: "private",
  role: null,
};

const ownerArchive: BrowseProject[] = [
  ...archivedProjects,
  {
    ...budget,
    id: "research",
    name: "Customer interviews",
    repository: "teamname/customer-interviews",
    identifier: "INT",
    memberCount: 8,
  },
  {
    ...budget,
    id: "release",
    name: "Release notes",
    repository: "teamname/release-notes",
    identifier: "REL",
    memberCount: 3,
    visibility: "public",
  },
];

export const OwnerDirectory: Story = {
  render: () => <Browse directory={budget} />,
};

export const OwnerDirectoryWriteRequired: Story = {
  render: function Render() {
    const [warnings] = useState(() => createToastManager());
    const warn = () =>
      warnings.add(
        projectJoinWarning("You need write access to the GitHub repository."),
      );
    return (
      <Toaster toastManager={warnings}>
        <Browse directory={budget} onJoin={warn} />
      </Toaster>
    );
  },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(
      await body.findByRole("button", { name: "Join Launch budget" }),
    );
    await expect(
      await body.findByText("Couldn't join this project."),
    ).toBeVisible();
  },
};

export const OwnerDirectoryJoining: Story = {
  render: () => (
    <Browse
      directory={{
        ...budget,
        identifier: "BUDGET2027",
        memberCount: 1298,
        name: "Launch budget for international partner events and customer workshops",
        repository:
          "teamname/launch-budget-for-international-partner-events-and-customer-workshops",
      }}
      isJoining={(id) => id === budget.id}
    />
  ),
};

export const OwnerDirectoryArchived: Story = {
  render: () => <Browse directory={budget} initialSection="archived" />,
};

export const BrowseJoinedByRepository: Story = {
  render: () => <Browse initialQuery="teamname/project-b" />,
};

/** Unarchive for admins and the owner, Delete project in the owner's more menu. */
export const BrowseProjectsArchived: Story = {
  render: () => <Browse initialSection="archived" />,
};

export const BrowseProjectsNoMatch: Story = {
  render: () => <Browse initialQuery="billing" />,
};

export const BrowseProjectsNoProjects: Story = {
  render: () => <Browse projects={[]} />,
};

export const BrowseProjectsNoArchived: Story = {
  render: () => <Browse initialSection="archived" projects={[]} />,
};

export const BrowseProjectsLoading: Story = {
  render: () => <Browse status="loading" />,
};

export const BrowseProjectsLoadFailed: Story = {
  render: () => <Browse status="error" />,
};

export const AddMembersSelected: Story = {
  render: function Render() {
    const [value, setValue] = useState(["yuna"]);
    return (
      <AddMembersDialog
        open
        projectName="Project A"
        options={addMemberOptions}
        value={value}
        onValueChange={setValue}
      />
    );
  },
};

/** Members without GitHub can't be picked. */
export const AddMembers: Story = {
  ...AddMembersSelected,
  play: ({ canvasElement }) => openCombobox(canvasElement, "Members"),
};
