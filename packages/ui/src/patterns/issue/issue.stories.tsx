import type { Meta, StoryObj } from "@storybook/react-vite";
import { Calendar } from "@work-system/ui/components/ui/calendar";
import { Input } from "@work-system/ui/components/ui/input";
import { PopoverContent } from "@work-system/ui/components/ui/popover";
import {
  DashboardBody,
  jinsu,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import {
  pra001,
  pra002,
  pra003MergeFailed,
  pra003Merging,
  pra009,
  pra010,
  prb010,
  projectMembers,
} from "@work-system/ui/screens/my-issues/issues.fixtures";
import { expect } from "storybook/test";
import { AssigneePopoverContent } from "./issue-assignee";
import { IssueGroup } from "./issue-group";
import { IssueItem } from "./issue-item";
import {
  IssuePriorityMenuContent,
  IssueStatusMenuContent,
  MergeFailureMenuContent,
} from "./issue-menus";
import { IssueRow } from "./issue-row";

const meta = {
  title: "Patterns/Issue",
  component: IssueItem,
  args: { issue: pra001 },
} satisfies Meta<typeof IssueItem>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The channel attachment and project list row receive the same issue (IS-05, IS-06). */
export const TitlePending: Story = {
  args: {
    issue: {
      id: pra001.id,
      title: pra001.title,
      status: "todo",
      priority: "high",
      assignee: pra001.assignee,
      due: { label: "Nov 21", state: "soon" },
    },
    titlePending: true,
  },
  argTypes: { titlePending: { control: "boolean" } },
  render: ({ issue, titlePending }) => {
    const actions = {
      href: `#${issue.id}`,
      priorityMenu: <IssuePriorityMenuContent priority={issue.priority} />,
      statusMenu: <IssueStatusMenuContent status={issue.status} />,
      assigneePicker: (
        <AssigneePopoverContent
          members={projectMembers}
          assigneeId={issue.assignee?.id}
        />
      ),
    };
    return (
      <div className="flex w-full max-w-310.5 flex-col gap-4">
        <ThreadRow
          author={jinsu}
          timestamp="November 19, 2026"
          attachments={
            <IssueItem {...actions} issue={issue} titlePending={titlePending} />
          }
        >
          <DashboardBody />
        </ThreadRow>
        <IssueGroup status={issue.status} count={1}>
          <IssueRow
            {...actions}
            issue={{ ...issue, titlePending }}
            showAssignee
            duePicker={
              <PopoverContent className="w-auto p-0">
                <Calendar
                  mode="single"
                  selected={new Date(2026, 10, 21)}
                  defaultMonth={new Date(2026, 10, 21)}
                />
              </PopoverContent>
            }
          />
        </IssueGroup>
      </div>
    );
  },
  play: async ({ canvas, canvasElement, args: { issue, titlePending } }) => {
    await expect(canvas.getAllByText(issue.id, { exact: true })).toHaveLength(
      2,
    );
    const name = titlePending
      ? `Generating title for ${issue.id}`
      : issue.title;
    await expect(canvas.getAllByRole("link", { name })).toHaveLength(2);
    await expect(
      canvasElement.querySelectorAll(
        '[data-slot="item-title"][aria-busy="true"] [data-slot="skeleton"]',
      ),
    ).toHaveLength(titlePending ? 2 : 0);
  },
};

export const TitleGenerated: Story = {
  ...TitlePending,
  args: { ...TitlePending.args, titlePending: false },
};

/** Issue at the draft pull request stage. Figma: Issue Item (178:2665). */
export const DraftPullRequest: Story = {
  render: () => (
    <div className="w-300">
      <IssueItem issue={pra001} />
    </div>
  ),
};

/** Issue with an open pull request and a due date that is soon. Figma: Issue Item (180:6383). */
export const OpenPullRequest: Story = {
  render: () => (
    <div className="w-300">
      <IssueItem issue={pra002} />
    </div>
  ),
};

/**
 * Priority, status, and the assignee open their menus, and the title opens the
 * Issue thread. The assignee's avatar is the decision P-022 and not in Figma yet.
 */
export const Interactive: Story = {
  args: { issue: pra002, href: "#PRA-002" },
  render: ({ issue, href, titleEditor }) => (
    <div className="w-full max-w-300">
      <IssueItem
        issue={issue}
        href={href}
        titleEditor={titleEditor}
        priorityMenu={<IssuePriorityMenuContent priority={issue.priority} />}
        statusMenu={
          <IssueStatusMenuContent
            status={issue.status}
            pullRequest={issue.pullRequest}
          />
        }
        assigneePicker={
          <AssigneePopoverContent
            members={projectMembers}
            assigneeId={issue.assignee?.id}
            onClearAssignee={() => undefined}
          />
        }
      />
    </div>
  ),
};

export const EditingTitle: Story = {
  ...Interactive,
  args: {
    ...Interactive.args,
    titleEditor: <Input aria-label="Issue title" defaultValue={pra002.title} />,
  },
  play: async ({ canvas, canvasElement }) => {
    const editor = canvas.getByRole("textbox", { name: "Issue title" });
    await expect(editor).toHaveValue(pra002.title);
    await expect(
      canvasElement.querySelector('[data-slot="item-content"]'),
    ).toContainElement(editor);
    await expect(canvas.queryByRole("link")).not.toBeInTheDocument();
    await expect(canvas.getByText(pra002.id)).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "Status: Need review" }),
    ).toBeEnabled();
    await expect(
      canvas.getByRole("button", { name: "Priority: High" }),
    ).toBeEnabled();
    await expect(
      canvas.getByRole("button", { name: /^Assignee:/ }),
    ).toBeEnabled();
    await expect(canvas.getByText("Nov 20")).toBeVisible();
  },
};

/** Rows of every badge combination. */
export const Rows: Story = {
  render: () => (
    <div className="flex w-310.5 flex-col gap-4">
      <IssueGroup status="need-review" count={4}>
        <IssueRow issue={pra002} href="#PRA-002" />
        <IssueRow issue={prb010} href="#PRB-010" selected />
        <IssueRow issue={pra003Merging} />
        <IssueRow
          issue={pra003MergeFailed}
          mergeFailureMenu={
            <MergeFailureMenuContent reason="Conflicts with main" />
          }
        />
      </IssueGroup>
    </div>
  ),
};

/** ST-07: the issue item while Completed merges its pull request, on the current issue. */
export const MergingPullRequest: Story = {
  render: () => (
    <div className="w-300">
      <IssueItem
        issue={{ ...pra002, pending: "merging", isCurrent: true }}
        href="#PRA-002"
      />
    </div>
  ),
};

/** Without an assignee the item shows the user-round button (IS-19). */
export const NoAssignee: Story = {
  render: () => (
    <div className="w-300">
      <IssueItem
        issue={pra010}
        href="#PRA-010"
        assigneePicker={
          <AssigneePopoverContent
            members={projectMembers}
            assigneeId={null}
            onClearAssignee={() => undefined}
          />
        }
      />
    </div>
  ),
};

/** Rows of a project's Issues show the assignee button before the due date. */
export const RowsWithAssignee: Story = {
  render: () => (
    <div className="flex w-310.5 flex-col gap-4">
      <IssueGroup status="in-progress" count={2}>
        <IssueRow issue={pra001} showAssignee />
        <IssueRow issue={pra009} showAssignee />
      </IssueGroup>
      <IssueGroup status="backlog" count={1}>
        <IssueRow issue={pra010} showAssignee />
      </IssueGroup>
    </div>
  ),
};

/** In the floating size the badges move under the title. */
export const FloatingRows: Story = {
  render: () => (
    <div className="w-112">
      <IssueGroup status="need-review" count={3}>
        <IssueRow issue={pra002} size="floating" />
        <IssueRow issue={prb010} size="floating" />
        <IssueRow issue={pra003Merging} size="floating" />
      </IssueGroup>
    </div>
  ),
};
