import {
  type Issue,
  type issueCommands,
  projectCommands,
  pullCommands,
} from "@work-system/protocol/projects";
import {
  CalendarIcon,
  CalendarXIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  FileDiffIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  ListTodoIcon,
  LoaderCircleIcon,
  LockIcon,
  TriangleAlertIcon,
  UserRoundIcon,
} from "lucide-react";
import { type ReactNode, useMemo } from "react";
import type { CommandOutput, Thread } from "./api";
import { statusIcons, statusNames } from "./composer-issue";
import { openIssueEditor } from "./post-issue-entry";
import {
  currentDiscussion,
  type Discussion,
  issueAccess,
  issueDue,
  publicDiscussions,
} from "./post-issue-links";
import { useOpenLink } from "./reader-navigation";
import { Avatar } from "./ui";
import { useApp, usePeople, useRead } from "./workspace";
import "./post-issue-panel.css";

export type IssueDetail = CommandOutput<typeof issueCommands.get>;

export const priorityNames = {
  none: "No priority",
  high: "High",
  medium: "Medium",
  low: "Low",
};

// The four signals use the same centered paths as the Issue composer.
const signals = {
  none: ["M2 12h.01M7 12h.01M12 12h.01M17 12h.01M22 12h.01", ""],
  high: ["M2 20h.01", "M8.67 20v-5.33M15.33 20v-10.67M22 20V4"],
  medium: ["M5.33 17.33h.01", "M12 17.33v-5.33M18.67 17.33v-10.67"],
  low: ["M8.67 14.67h.01", "M15.33 14.67v-5.33"],
} as const;

export function PriorityMark({
  value,
  size = 16,
}: {
  value: Issue["priority"];
  size?: number;
}) {
  const [dots, bars] = signals[value];
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      strokeLinecap="round"
      stroke="currentColor"
      fill="none"
    >
      <path d={dots} strokeWidth={3} />
      {bars && <path d={bars} strokeWidth={2} />}
    </svg>
  );
}

function useLinks(issueId: string, projectId: string, enabled = true) {
  const query = useRead(
    pullCommands.list,
    { issueId, includeDataPull: true },
    enabled,
  );
  const links = enabled && query.isSuccess ? query.data : undefined;
  return useMemo(
    () => (links ? publicDiscussions(issueId, projectId, links) : []),
    [links, issueId, projectId],
  );
}

function StatusMark({
  issue,
  pull,
  size = 16,
}: {
  issue: Issue;
  pull?: Discussion;
  size?: number;
}) {
  const stage = pull?.state ?? issue.pullRequest;
  const Icon =
    issue.status === "in_progress" && stage === "draft"
      ? GitPullRequestDraftIcon
      : issue.status === "completed" && stage === "merged"
        ? GitMergeIcon
        : statusIcons[issue.status];
  const ready =
    issue.status === "need_review" &&
    !!stage &&
    !["draft", "closed", "merged"].includes(stage);
  return (
    <Icon
      aria-hidden
      size={size}
      className={ready ? "m-issue-ready" : undefined}
    />
  );
}

function PullMark({ pull, size = 16 }: { pull: Discussion; size?: number }) {
  const Icon =
    pull.state === "draft"
      ? GitPullRequestDraftIcon
      : pull.state === "merged"
        ? GitMergeIcon
        : pull.state === "closed"
          ? GitPullRequestClosedIcon
          : pull.state === "data-not-applied"
            ? TriangleAlertIcon
            : GitPullRequestIcon;
  return <Icon size={size} aria-hidden />;
}

function PullLabel({ pull }: { pull: Discussion }) {
  return (
    <>
      <PullMark pull={pull} />
      <span>
        <b>{pull.name}</b> · {pull.label}
      </span>
    </>
  );
}

export function PullDiscussion({
  post,
  projectId,
  children,
  summary,
}: {
  post: Thread;
  projectId?: string | null;
  children: ReactNode;
  summary?: ReactNode;
}) {
  const open = useOpenLink();
  const links = useLinks(
    post.parentThreadId ?? "",
    projectId ?? "",
    !!post.parentThreadId && !!projectId && !post.deletedAt && !post.isPrivate,
  );
  const pull = links.find((row) => row.threadId === post.id);
  const url = pull?.mixed ? pull.filesUrl : undefined;
  return (
    <>
      {pull ? (
        <div
          className="m-pr-state"
          data-unapplied={pull.state === "data-not-applied" || undefined}
        >
          <PullLabel pull={pull} />
        </div>
      ) : (
        <small className="m-flag">
          <GitPullRequestIcon size={14} aria-hidden /> Pull request
        </small>
      )}
      {children}
      {summary}
      {url && (
        <button type="button" className="m-pr-files" onClick={() => open(url)}>
          <FileDiffIcon size={20} aria-hidden />
          <span>View file changes on GitHub</span>
          <ExternalLinkIcon size={16} aria-hidden />
        </button>
      )}
    </>
  );
}

function DueBadge({ issue }: { issue: Issue }) {
  const due = issueDue(issue);
  if (!due) return null;
  const Icon = due.tone === "overdue" ? CalendarXIcon : CalendarIcon;
  return (
    <span
      className={`f-badge${due.tone === "overdue" ? " red" : due.tone === "soon" ? " amber" : ""}`}
    >
      <Icon size={12} aria-hidden />
      {due.label}
    </span>
  );
}

export function ThreadIssueRow({
  issue,
  open,
}: {
  issue: Issue;
  open: () => void;
}) {
  const people = usePeople();
  const owner =
    issue.assigneeId && people.isSuccess
      ? people.people.get(issue.assigneeId)
      : undefined;
  const links = useLinks(
    issue.threadId,
    issue.projectId,
    !issue.isPrivate && !!(issue.pullRequest || issue.hasStandaloneDataPull),
  );
  if (issue.isPrivate) return null;
  const pull = currentDiscussion(links);
  return (
    <button
      className="m-thread-issue"
      type="button"
      onClick={open}
      aria-label={[
        issue.identifier,
        issue.titlePending ? "Generating title…" : issue.title,
        statusNames[issue.status],
        priorityNames[issue.priority],
        owner?.name,
        pull?.name,
        issueDue(issue)?.spoken,
      ]
        .filter(Boolean)
        .join(", ")}
    >
      <StatusMark issue={issue} pull={pull} size={18} />
      <span>
        <span className="m-linked-title">
          <span className="m-issue-number">{issue.identifier}</span>
          <b>{issue.titlePending ? "Generating title…" : issue.title}</b>
        </span>
        <span className="m-linked-meta">
          <PriorityMark value={issue.priority} size={14} />
          {priorityNames[issue.priority]}
          {pull && (
            <>
              <span aria-hidden>·</span>
              <PullMark pull={pull} size={14} />
              {pull.number ? `#${pull.number}` : pull.name}
            </>
          )}
          <DueBadge issue={issue} />
        </span>
      </span>
      {owner && <Avatar name={owner.name} url={owner.avatar} size={24} />}
    </button>
  );
}

export function ParentIssue({
  issue,
  open,
}: {
  issue: Issue;
  open: () => void;
}) {
  const people = usePeople();
  const owner =
    issue.assigneeId && people.isSuccess
      ? people.people.get(issue.assigneeId)
      : undefined;
  const pull = currentDiscussion(useLinks(issue.threadId, issue.projectId));
  const title = issue.titlePending ? "Generating title…" : issue.title;
  return (
    <button
      type="button"
      className="m-post-issue m-parent-issue"
      onClick={open}
      aria-label={[
        "Open issue",
        issue.identifier,
        title,
        statusNames[issue.status],
        priorityNames[issue.priority],
        owner?.name,
        issueDue(issue)?.spoken,
      ]
        .filter(Boolean)
        .join(", ")}
    >
      <span className="m-issue-id">
        <PriorityMark value={issue.priority} />
        <StatusMark issue={issue} pull={pull} />
        <span className="m-issue-number">{issue.identifier}</span>
        {owner && <Avatar name={owner.name} url={owner.avatar} size={20} />}
        <DueBadge issue={issue} />
      </span>
      <strong className="m-ellipsis">{title}</strong>
    </button>
  );
}

function Property({
  label,
  icon,
  text,
  tone,
  edit,
  locked,
}: {
  label: string;
  icon: ReactNode;
  text: string;
  tone?: string;
  edit?: () => void;
  locked?: boolean;
}) {
  const content = (
    <>
      {icon}
      <span>{text}</span>
    </>
  );
  return edit ? (
    <button
      type="button"
      className="m-issue-prop"
      data-tone={tone}
      aria-label={label}
      aria-haspopup="dialog"
      disabled={locked}
      onClick={edit}
    >
      {content}
    </button>
  ) : (
    <span className="m-issue-prop" data-tone={tone}>
      <span className="m-issue-spoken">{label}</span>
      <span aria-hidden="true" className="m-issue-value">
        {content}
      </span>
    </span>
  );
}

export function IssuePanel({ issue }: { issue: IssueDetail }) {
  const ui = useApp();
  const projects = useRead(projectCommands.list, {}, true, "files");
  const access = issueAccess(
    issue,
    projects.isSuccess ? projects.data.projects : undefined,
  );
  const editable = access.edit;
  const people = usePeople();
  const owner =
    issue.assigneeId && people.isSuccess
      ? people.people.get(issue.assigneeId)
      : undefined;
  const pull = currentDiscussion(useLinks(issue.threadId, issue.projectId));
  const priority = priorityNames[issue.priority];
  const status = statusNames[issue.status];
  const assignee =
    owner?.name ?? (issue.assigneeId ? "Current assignee" : "No assignee");
  const due = issueDue(issue);
  const Calendar = due?.tone === "overdue" ? CalendarXIcon : CalendarIcon;
  const edit = (field: Parameters<typeof openIssueEditor>[2]) =>
    (field === "Status" ? access.status : editable)
      ? () => openIssueEditor(ui, issue.threadId, field)
      : undefined;
  const pending = issue.titlePending === true;
  const heading = (
    <>
      <span className="m-issue-id">
        <ListTodoIcon size={16} aria-hidden />
        <span className="m-issue-number">{issue.identifier}</span>
      </span>
      <span className="m-issue-title" aria-busy={pending || undefined}>
        {pending ? (
          <>
            <LoaderCircleIcon className="spin" size={16} aria-hidden />
            Generating title…
          </>
        ) : (
          issue.title
        )}
      </span>
    </>
  );
  return (
    <section className="m-issue-panel" aria-label={`Issue ${issue.identifier}`}>
      {editable && !pending ? (
        <button
          type="button"
          className="m-issue-heading"
          aria-haspopup="dialog"
          aria-label={`Edit issue, ${issue.identifier}, ${issue.title}`}
          onClick={() => openIssueEditor(ui, issue.threadId)}
        >
          {heading}
        </button>
      ) : (
        <div className="m-issue-heading">{heading}</div>
      )}
      <div className="m-issue-properties">
        <Property
          label={`Priority: ${priority}`}
          text={priority}
          icon={<PriorityMark value={issue.priority} />}
          tone={issue.priority === "none" ? "unset" : undefined}
          edit={edit("Priority")}
          locked={pending}
        />
        <Property
          label={`Status: ${status}`}
          text={status}
          icon={<StatusMark issue={issue} pull={pull} />}
          edit={edit("Status")}
          locked={pending}
        />
        <Property
          label={issue.assigneeId ? `Assignee: ${assignee}` : assignee}
          text={assignee}
          icon={
            owner ? (
              <Avatar size={20} name={owner.name} url={owner.avatar} />
            ) : (
              <UserRoundIcon size={16} aria-hidden />
            )
          }
          tone={!issue.assigneeId ? "unset" : undefined}
          edit={edit("Assignee")}
          locked={pending}
        />
        {(editable || due) && (
          <Property
            label={due?.spoken ?? "Set due date"}
            text={due?.label ?? "Due date"}
            icon={<Calendar size={16} aria-hidden />}
            tone={due ? due.tone : "unset"}
            edit={edit("Due date")}
            locked={pending}
          />
        )}
      </div>
      {access.nonMemberProject && (
        <p className="m-issue-note">
          <LockIcon size={14} aria-hidden />
          Only {access.nonMemberProject} members can change this issue.
        </p>
      )}
      {pull && (
        <button
          type="button"
          className="m-issue-pull"
          data-unapplied={pull.state === "data-not-applied" || undefined}
          aria-label={`${pull.name}, ${pull.label}`}
          onClick={() => ui.go({ kind: "thread", id: pull.threadId })}
        >
          <PullLabel pull={pull} />
          <ChevronRightIcon size={16} aria-hidden />
        </button>
      )}
    </section>
  );
}
