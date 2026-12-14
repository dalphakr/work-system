// Example issues of My issues, from the vault's docs/디자인/예시 데이터.md and the
// My issues frames in Figma (233:460, 253:4462). Today is Nov 19 in the examples.
import type { IssueRowData } from "@work-system/ui/patterns/issue/issue-row";
import type { IssueMember } from "@work-system/ui/patterns/issue/issue-types";
import {
  anna,
  james,
  jinsu,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import type { IssuesGroupData } from "./issues-screen";

export const jinsuMember: IssueMember = { id: "member-jinsu", ...jinsu };
export const annaMember: IssueMember = { id: "member-anna", ...anna };
export const jamesMember: IssueMember = { id: "member-james", ...james };
export const projectMembers = [jinsuMember, annaMember, jamesMember];

export const pra002: IssueRowData = {
  id: "PRA-002",
  title: "Add retries and typed errors to outbound payment calls",
  status: "need-review",
  priority: "high",
  pullRequest: "open",
  reviewSummary: "ready-to-merge",
  due: { label: "Nov 20", state: "soon" },
  assignee: jinsuMember,
};

export const prb010: IssueRowData = {
  id: "PRB-010",
  title: "Migrate notification settings to the new schema",
  status: "need-review",
  priority: "medium",
  assignee: jinsuMember,
  pullRequest: "open",
  reviewSummary: "changes-requested",
  isCurrent: true,
  due: { label: "Nov 27", state: "upcoming" },
};

const prb014: IssueRowData = {
  id: "PRB-014",
  title: "Paginate the audit log API",
  status: "need-review",
  priority: "medium",
  assignee: jinsuMember,
  pullRequest: "open",
  due: { label: "Dec 2", state: "upcoming" },
};

/** Changed to Completed while GitHub merges its pull request. */
export const pra003Merging: IssueRowData = {
  id: "PRA-003",
  title: "Simplify the navigation menu",
  status: "need-review",
  priority: "low",
  assignee: jinsuMember,
  pullRequest: "open",
  pending: "merging",
};

export const pra003MergeFailed: IssueRowData = {
  ...pra003Merging,
  pending: "merge-failed",
};

const pra004: IssueRowData = {
  id: "PRA-004",
  title: "Add daily and weekly metrics widgets to analytics",
  status: "in-progress",
  priority: "medium",
  assignee: jinsuMember,
  due: { label: "Nov 18", state: "overdue" },
};

export const pra001: IssueRowData = {
  id: "PRA-001",
  title: "Redesign the client dashboard for mobile",
  status: "in-progress",
  priority: "high",
  assignee: jinsuMember,
  pullRequest: "draft",
  isCurrent: true,
  due: { label: "Nov 27", state: "upcoming" },
};

const prb012: IssueRowData = {
  id: "PRB-012",
  title:
    "Investigate why CSV export times out on workspaces with more than 50,000 rows and document the fix for the support team so they can answer related tickets without escalating",
  status: "in-progress",
  priority: "medium",
  assignee: jinsuMember,
};

const pra005: IssueRowData = {
  id: "PRA-005",
  title: "Support dark mode in the dashboard",
  status: "todo",
  priority: "medium",
  assignee: jinsuMember,
  due: { label: "Dec 11", state: "upcoming" },
};

const pra006: IssueRowData = {
  id: "PRA-006",
  title: "Draft the agenda for the follow-up meeting",
  status: "todo",
  priority: "low",
  assignee: jinsuMember,
  isPrivate: true,
};

const prb013: IssueRowData = {
  id: "PRB-013",
  title: "Remove unused feature flags",
  status: "todo",
  priority: "low",
  assignee: jinsuMember,
};

export function openGroups({ mergeFailed = false } = {}): IssuesGroupData[] {
  return [
    {
      status: "need-review",
      issues: [
        pra002,
        prb010,
        prb014,
        mergeFailed ? pra003MergeFailed : pra003Merging,
      ],
    },
    { status: "in-progress", issues: [pra004, pra001, prb012] },
    { status: "todo", issues: [pra005, pra006, prb013] },
  ];
}

/** Issues of Project A assigned to another member or to nobody, for the project's Issues. */
export const pra009: IssueRowData = {
  id: "PRA-009",
  title: "Add an export button to the analytics page",
  status: "in-progress",
  priority: "medium",
  assignee: annaMember,
};

export const pra010: IssueRowData = {
  id: "PRA-010",
  title: "Collect feedback on the new navigation",
  status: "backlog",
  priority: "none",
  assignee: null,
};

function completed(
  id: string,
  title: string,
  priority: IssueRowData["priority"],
  endedAt: string,
  merged = true,
): IssueRowData {
  return {
    id,
    title,
    status: "completed",
    priority,
    assignee: jinsuMember,
    pullRequest: merged ? "merged" : undefined,
    endedAt,
  };
}

function closed(
  id: string,
  title: string,
  priority: IssueRowData["priority"],
  endedAt: string,
): IssueRowData {
  return {
    id,
    title,
    status: "closed",
    priority,
    assignee: jinsuMember,
    endedAt,
  };
}

export const doneGroups: IssuesGroupData[] = [
  {
    status: "completed",
    issues: [
      completed(
        "PRB-011",
        "Fix duplicate notifications after reconnect",
        "high",
        "2 days ago",
      ),
      completed(
        "PRB-009",
        "Add a weekly digest for unresolved threads",
        "medium",
        "5 days ago",
      ),
      completed(
        "PRB-008",
        "Let admins export audit logs as CSV",
        "medium",
        "1 week ago",
      ),
      completed(
        "PRA-007",
        "Update the onboarding checklist copy",
        "low",
        "1 week ago",
        false,
      ),
      completed(
        "PRB-007",
        "Show delivery status on outgoing webhooks",
        "medium",
        "2 weeks ago",
      ),
      completed(
        "PRB-006",
        "Rate limit the public export endpoint",
        "high",
        "3 weeks ago",
      ),
      completed(
        "PRB-005",
        "Move email templates to the shared layout",
        "low",
        "1 month ago",
      ),
      completed(
        "PRB-003",
        "Add quiet hours to notification settings",
        "medium",
        "1 month ago",
      ),
      completed(
        "PRB-002",
        "Set up the staging environment",
        "high",
        "2 months ago",
        false,
      ),
    ],
  },
  {
    status: "closed",
    issues: [
      closed(
        "PRA-008",
        "Try a card layout for the analytics page",
        "low",
        "4 days ago",
      ),
      closed("PRB-004", "Support SMS notifications", "low", "3 weeks ago"),
      closed(
        "PRB-001",
        "Evaluate a third-party push provider",
        "medium",
        "2 months ago",
      ),
    ],
  },
];

export const issueCounts = { open: 10, done: 12 };

/** Issues of Project A, including the ones assigned to other members. */
export const projectAOpenGroups: IssuesGroupData[] = [
  { status: "need-review", issues: [pra002, pra003Merging] },
  { status: "in-progress", issues: [pra004, pra001, pra009] },
  { status: "todo", issues: [pra005, pra006] },
  { status: "backlog", issues: [pra010] },
];

export const projectADoneGroups: IssuesGroupData[] = doneGroups.map(
  (group) => ({
    status: group.status,
    issues: group.issues.filter((issue) => issue.id.startsWith("PRA-")),
  }),
);

export const projectAIssueCounts = { open: 8, done: 2 };
