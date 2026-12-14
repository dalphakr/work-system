import type { Meta, StoryObj } from "@storybook/react-vite";
import { AlertDialog } from "@work-system/ui/components/ui/alert-dialog";
import { Button } from "@work-system/ui/components/ui/button";
import {
  ContextMenu,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { Popover, PopoverTrigger } from "@work-system/ui/components/ui/popover";
import { AssigneePopoverContent } from "@work-system/ui/patterns/issue/issue-assignee";
import {
  IssuePriorityMenuContent,
  IssueStatusMenuContent,
  MergeFailureMenuContent,
} from "@work-system/ui/patterns/issue/issue-menus";
import { IssueRow } from "@work-system/ui/patterns/issue/issue-row";
import { channelThreads } from "@work-system/ui/screens/channel/channel.fixtures";
import { ChannelScreen } from "@work-system/ui/screens/channel/channel-screen";
import {
  IssueThreadTab,
  issueThreadTab,
} from "@work-system/ui/screens/issue/issue-thread.fixtures";
import {
  ComposerStandIn,
  ReferenceWindow,
  TabFrame,
  TabHeaderStandIn,
} from "@work-system/ui/screens/thread/reference-window.fixtures";
import {
  channelTab,
  myIssuesTab,
  pullRequestTab,
} from "@work-system/ui/shell/stories/fixtures";
import { useState } from "react";
import { expect, fn, waitFor, within } from "storybook/test";
import { CompleteIssueDialogContent } from "./complete-issue-dialog";
import {
  IssueContextMenuContent,
  RemoveIssueDialogContent,
} from "./issue-context-menu";
import {
  doneGroups,
  issueCounts,
  openGroups,
  pra001,
  pra002,
  pra003MergeFailed,
  prb010,
  projectADoneGroups,
  projectAIssueCounts,
  projectAOpenGroups,
  projectMembers,
} from "./issues.fixtures";
import {
  IssuesScreen,
  type IssuesScreenProps,
  type IssuesSection,
} from "./issues-screen";
import {
  IssuesWindow,
  MyIssuesFloatingTab,
  MyIssuesTabHeader,
  ProjectIssuesTabHeader,
  projectIssuesTab,
} from "./my-issues.fixtures";

const meta = {
  title: "Screens/My issues",
  component: IssuesScreen,
  parameters: { layout: "fullscreen" },
  args: { section: "open", content: { state: "loading" } },
} satisfies Meta<typeof IssuesScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

/** My issues with the Open and Done tabs wired to example data. */
function MyIssues(
  props: Partial<IssuesScreenProps> & { initialSection?: IssuesSection },
) {
  const { initialSection = "open", ...rest } = props;
  const [section, setSection] = useState<IssuesSection>(initialSection);
  return (
    <IssuesScreen
      header={<MyIssuesTabHeader />}
      section={section}
      onSectionChange={setSection}
      content={{
        state: "ready",
        counts: issueCounts,
        groups: section === "open" ? openGroups() : doneGroups,
      }}
      {...rest}
    />
  );
}

function window(screen: React.ReactNode) {
  return (
    <IssuesWindow>
      <TabFrame>{screen}</TabFrame>
    </IssuesWindow>
  );
}

/** Figma: My issues / 기본 (233:460). */
export const Reference: Story = { render: () => window(<MyIssues />) };

export const Reference480: Story = {
  render: () => window(<MyIssues />),
  globals: { viewport: { value: "narrow", isRotated: false } },
};

/** Issues of Project A. Same screen as My issues, with the assignee in each row. */
export const ProjectIssues: Story = {
  render: function Render() {
    const [section, setSection] = useState<IssuesSection>("open");
    return (
      <IssuesWindow
        selected={{ kind: "project-issues", projectId: "project-a" }}
        tabs={[channelTab, projectIssuesTab]}
        activeTabId={projectIssuesTab.id}
      >
        <TabFrame>
          <IssuesScreen
            scope="project"
            header={<ProjectIssuesTabHeader />}
            section={section}
            onSectionChange={setSection}
            content={{
              state: "ready",
              counts: projectAIssueCounts,
              groups:
                section === "open" ? projectAOpenGroups : projectADoneGroups,
            }}
            renderContextMenu={(issue) => (
              <IssueContextMenuContent
                statusMenu={{
                  status: issue.status,
                  pullRequest: issue.pullRequest,
                }}
                priorityMenu={{ priority: issue.priority }}
                assigneeMenu={{
                  members: projectMembers,
                  assigneeId: issue.assignee?.id ?? null,
                  onClearAssignee: () => undefined,
                }}
                hasBranch={issue.pullRequest !== undefined}
                canRemove={issue.pullRequest === undefined}
              />
            )}
            renderAssigneePicker={(issue) => (
              <AssigneePopoverContent
                members={projectMembers}
                assigneeId={issue.assignee?.id ?? null}
                onClearAssignee={() => undefined}
              />
            )}
          />
        </TabFrame>
      </IssuesWindow>
    );
  },
};

/** Figma: My issues / Done (253:4462). */
export const Done: Story = {
  render: () => window(<MyIssues initialSection="done" />),
};

/** Figma: My issues / 비어 있음 (253:7369), with the description of decision P-022. */
export const Empty: Story = {
  render: () =>
    window(
      <MyIssues
        content={{ state: "ready", counts: { open: 0, done: 0 }, groups: [] }}
      />,
    ),
};

/** Figma: My issues / 열린 Issue 없음 (253:7891). */
export const NoOpenIssues: Story = {
  render: () =>
    window(
      <MyIssues
        content={{ state: "ready", counts: { open: 0, done: 12 }, groups: [] }}
      />,
    ),
};

/** Figma: My issues / 닫힌 Issue 없음 (253:8376). */
export const NoDoneIssues: Story = {
  render: () =>
    window(
      <MyIssues
        initialSection="done"
        content={{ state: "ready", counts: { open: 10, done: 0 }, groups: [] }}
      />,
    ),
};

/** Figma: My issues / 불러오는 중 (253:9360). */
export const Loading: Story = {
  render: () => window(<MyIssues content={{ state: "loading" }} />),
};

/** Figma: My issues / 오류 (253:8861). */
export const LoadError: Story = {
  render: () => window(<MyIssues content={{ state: "error" }} />),
};

/** Figma: My issues / merge 실패 (253:6139). The Merge failed badge opens the menu. */
export const MergeFailed: Story = {
  args: {
    renderMergeFailureMenu: () => (
      <MergeFailureMenuContent reason="Conflicts with main" />
    ),
  },
  render: ({ renderMergeFailureMenu }) =>
    window(
      <MyIssues
        content={{
          state: "ready",
          counts: issueCounts,
          groups: openGroups({ mergeFailed: true }),
        }}
        renderMergeFailureMenu={renderMergeFailureMenu}
      />,
    ),
};

const githubMergeFailure = {
  reason: "Couldn't reach GitHub",
  onRetry: fn(),
  onOpenPullRequest: fn(),
};

export const MergeFailedActions: Story = {
  ...MergeFailed,
  args: {
    renderMergeFailureMenu: () => (
      <MergeFailureMenuContent {...githubMergeFailure} />
    ),
  },
  play: async ({ canvas, canvasElement, userEvent }) => {
    const { reason, onRetry, onOpenPullRequest } = githubMergeFailure;
    onRetry.mockClear();
    onOpenPullRequest.mockClear();

    const review = within(canvas.getByRole("region", { name: "Need review" }));
    const list = within(review.getByRole("list"));
    const page = within(canvasElement.ownerDocument.body);
    const selectAction = async (name: string) => {
      await userEvent.click(list.getByRole("button", { name: "Merge failed" }));
      const group = await page.findByRole("group", { name: reason });
      const menu = within(group);
      await waitFor(() => expect(menu.getByText(reason)).toBeVisible());
      await expect(menu.getAllByRole("menuitem")).toHaveLength(2);
      await expect(list.getByText(pra002.title)).toBeVisible();
      await userEvent.click(menu.getByRole("menuitem", { name }));
      await waitFor(() =>
        expect(page.queryByRole("group", { name: reason })).toBeNull(),
      );
      await expect(list.getByText(pra002.title)).toBeVisible();
    };

    await selectAction("Try again");
    await expect(onRetry).toHaveBeenCalledTimes(1);
    await expect(onOpenPullRequest).not.toHaveBeenCalled();

    await selectAction("Open pull request");
    await expect(onRetry).toHaveBeenCalledTimes(1);
    await expect(onOpenPullRequest).toHaveBeenCalledTimes(1);
  },
};

/** Figma: My issues / 분할 (253:10155). PRA-002 is open in the right tab. */
export const Split: Story = {
  render: () => (
    <IssuesWindow
      tabs={[
        channelTab,
        {
          ...myIssuesTab,
          split: { title: issueThreadTab.title, icon: issueThreadTab.icon },
        },
      ]}
    >
      <TabFrame>
        <MyIssues size="compact" selectedIssueId="PRA-002" />
      </TabFrame>
      <IssueThreadTab size="compact" />
    </IssuesWindow>
  ),
};

/** Figma: My issues / 플로팅 (253:10670). My issues floats over the channel. */
export const Floating: Story = {
  render: () => (
    <ReferenceWindow
      floatingTabs={[myIssuesTab, pullRequestTab]}
      floating={
        <MyIssuesFloatingTab>
          <MyIssues header={null} size="floating" />
        </MyIssuesFloatingTab>
      }
    >
      <TabFrame>
        <ChannelScreen
          header={<TabHeaderStandIn kind="channel" />}
          composer={
            <ComposerStandIn
              size="standard"
              placeholder="Message Project A > # 잡담"
              context="channel"
            />
          }
        >
          {channelThreads("standard")}
        </ChannelScreen>
      </TabFrame>
    </ReferenceWindow>
  ),
};

/** Status, priority, assignee, and merge failure menus, opened from a row. */
export const RowMenus: Story = {
  render: () => (
    <ul className="flex w-180 flex-col rounded-lg border">
      <IssueRow
        issue={pra002}
        showAssignee
        priorityMenu={<IssuePriorityMenuContent priority="high" />}
        statusMenu={
          <IssueStatusMenuContent status="need-review" pullRequest="open" />
        }
        assigneePicker={
          <AssigneePopoverContent
            members={projectMembers}
            assigneeId={pra002.assignee?.id ?? null}
            onClearAssignee={() => undefined}
          />
        }
      />
      <IssueRow
        issue={prb010}
        statusMenu={
          <IssueStatusMenuContent
            status="need-review"
            pullRequest="open"
            completeBlockedReason="Changes requested in review"
          />
        }
      />
      <IssueRow
        issue={pra003MergeFailed}
        mergeFailureMenu={
          <MergeFailureMenuContent reason="Conflicts with main" />
        }
      />
    </ul>
  ),
};

/** Figma: My issues / 상태 메뉴 (253:11627). Completed merges the open pull request. */
export const StatusMenu: Story = {
  render: () => (
    <div className="p-4">
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger>Status</DropdownMenuTrigger>
        <IssueStatusMenuContent status="need-review" pullRequest="open" />
      </DropdownMenu>
    </div>
  ),
};

/** Figma: My issues / 상태 메뉴 (완료 불가) (268:6756). The pull request cannot be merged. */
export const StatusMenuCompleteBlocked: Story = {
  render: () => (
    <div className="p-4">
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger>Status</DropdownMenuTrigger>
        <IssueStatusMenuContent
          status="need-review"
          pullRequest="open"
          completeBlockedReason="Changes requested in review"
        />
      </DropdownMenu>
    </div>
  ),
};

/**
 * The pull request merged its files but its data isn't applied yet (03 MG-09), so
 * Completed stays off with the ST-08 reason.
 */
export const StatusMenuDataNotApplied: Story = {
  render: () => (
    <div className="p-4">
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger>Status</DropdownMenuTrigger>
        <IssueStatusMenuContent
          status="need-review"
          completeBlockedReason="Data changes are not applied yet"
        />
      </DropdownMenu>
    </div>
  ),
};

/**
 * PRA-001 has a draft pull request: Need review marks it ready for review and
 * Completed is disabled because a draft cannot be merged.
 */
export const StatusMenuWithDraft: Story = {
  render: () => (
    <div className="p-4">
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger>Status</DropdownMenuTrigger>
        <IssueStatusMenuContent
          status={pra001.status}
          pullRequest={pra001.pullRequest}
        />
      </DropdownMenu>
    </div>
  ),
};

/** Figma: My issues / 우선순위 메뉴 (281:7339), with No priority from the spec. */
export const PriorityMenu: Story = {
  render: () => (
    <div className="p-4">
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger>Priority</DropdownMenuTrigger>
        <IssuePriorityMenuContent priority="high" />
      </DropdownMenu>
    </div>
  ),
};

/** The assignee popover. Same pattern as the reviewer popover. */
export const AssigneePicker: Story = {
  render: () => (
    <div className="p-4">
      <Popover defaultOpen>
        <PopoverTrigger>Assignee</PopoverTrigger>
        <AssigneePopoverContent
          members={projectMembers}
          assigneeId={pra002.assignee?.id ?? null}
          onClearAssignee={() => undefined}
        />
      </Popover>
    </div>
  ),
};

/**
 * Figma: My issues / 우클릭 메뉴 (253:11200), reordered by the spec: the S-91
 * opening items, then the Issue items. Right-click the row.
 */
export const ContextMenuOnRow: Story = {
  render: () => (
    <ul className="m-4 w-180 rounded-lg border">
      <ContextMenu>
        <ContextMenuTrigger render={<IssueRow issue={pra002} />} />
        <IssueContextMenuContent
          statusMenu={{ status: "need-review", pullRequest: "open" }}
          priorityMenu={{ priority: "high" }}
          assigneeMenu={{
            members: projectMembers,
            assigneeId: pra002.assignee?.id ?? null,
            onClearAssignee: () => undefined,
          }}
          branchToSwitch="pra-002-add-retries-and-typed-errors-to-outbound"
          hasBranch
        />
      </ContextMenu>
    </ul>
  ),
};

/**
 * In a project the viewer hasn't joined, or an archived one, the right-click menu
 * keeps only the opening and copy items. Right-click the row.
 */
export const ContextMenuReadOnly: Story = {
  render: () => (
    <ul className="m-4 w-180 rounded-lg border">
      <ContextMenu>
        <ContextMenuTrigger render={<IssueRow issue={pra002} />} />
        <IssueContextMenuContent
          priorityMenu={{ priority: "high" }}
          hasBranch
          canEdit={false}
        />
      </ContextMenu>
    </ul>
  ),
};

/**
 * A project member without GitHub write access, on an issue whose pull request
 * changes only data: Change status stays, the other edits don't (03 ST-02, ST-08).
 * Right-click the row.
 */
export const ContextMenuStatusOnly: Story = {
  render: () => (
    <ul className="m-4 w-180 rounded-lg border">
      <ContextMenu>
        <ContextMenuTrigger render={<IssueRow issue={pra002} />} />
        <IssueContextMenuContent
          statusMenu={{ status: "need-review", pullRequest: "open" }}
          priorityMenu={{ priority: "high" }}
          hasBranch
          canEdit={false}
          canChangeStatus
        />
      </ContextMenu>
    </ul>
  ),
};

/** Remove issue (IS-17) for an issue without pull requests. */
export const RemoveIssueConfirmation: Story = {
  render: () => (
    <AlertDialog defaultOpen>
      <RemoveIssueDialogContent issueId="PRA-005" />
    </AlertDialog>
  ),
};

/**
 * A public project the viewer hasn't joined: the list shows, the row buttons
 * don't respond, and Join project sits at the right of the section tabs.
 */
export const ProjectIssuesNotJoined: Story = {
  render: () => (
    <IssuesWindow
      selected={{ kind: "project-issues", projectId: "project-a" }}
      tabs={[channelTab, projectIssuesTab]}
      activeTabId={projectIssuesTab.id}
    >
      <TabFrame>
        <IssuesScreen
          scope="project"
          header={<ProjectIssuesTabHeader />}
          sectionAction={<Button size="sm">Join project</Button>}
          section="open"
          content={{
            state: "ready",
            counts: projectAIssueCounts,
            groups: projectAOpenGroups,
          }}
        />
      </TabFrame>
    </IssuesWindow>
  ),
};

/** Figma: My issues / 완료 확인 (253:12054), with the pull request that will be merged. */
export const CompleteConfirmation: Story = {
  render: () => (
    <AlertDialog defaultOpen>
      <CompleteIssueDialogContent
        issueId="PRA-002"
        pullRequest={{
          title:
            "PRA-002 Add retries and typed errors to outbound payment calls",
          branch: "pra-002-add-retries-and-typed-errors-to-outbound",
          baseBranch: "main",
        }}
        mergeLabel="Squash and merge"
        mergeDescription="This squashes and merges the linked pull request into main"
      />
    </AlertDialog>
  ),
};

/** ST-07: the Dialog opened again because the pull request changed after the first confirmation. */
export const CompleteConfirmationAfterChange: Story = {
  render: () => (
    <AlertDialog defaultOpen>
      <CompleteIssueDialogContent
        issueId="PRA-002"
        pullRequest={{
          title:
            "PRA-002 Add retries and typed errors to outbound payment calls",
          branch: "pra-002-add-retries-and-typed-errors-to-outbound",
          baseBranch: "main",
        }}
        mergeLabel="Squash and merge"
        mergeDescription="This squashes and merges the linked pull request into main"
        changed
      />
    </AlertDialog>
  ),
};

/** ST-07.3: a pull request with file and data changes also applies the data. */
export const CompleteIssueMixedPullRequest: Story = {
  render: () => (
    <AlertDialog defaultOpen>
      <CompleteIssueDialogContent
        issueId="PRA-002"
        pullRequest={{
          title:
            "PRA-002 Add retries and typed errors to outbound payment calls",
          branch: "pra-002-add-retries-and-typed-errors-to-outbound",
          baseBranch: "main",
        }}
        mergeLabel="Squash and merge"
        mergeDescription="This squashes and merges the linked pull request into main, applies its data changes to Sales, Warehouse"
      />
    </AlertDialog>
  ),
};

/** ST-07.3: a data pull request applies its data changes and its button is Merge. */
export const CompleteIssueDataPullRequest: Story = {
  render: () => (
    <AlertDialog defaultOpen>
      <CompleteIssueDialogContent
        issueId="PRA-006"
        pullRequest={{
          title: "PRA-006 Backfill customer segments",
          branch: "pra-006-backfill-customer-segments",
          baseBranch: "Original",
        }}
        mergeLabel="Merge"
        mergeDescription="This applies the data changes of the linked pull request to Sales"
        dataOnly
      />
    </AlertDialog>
  ),
};
