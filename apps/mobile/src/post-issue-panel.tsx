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
  CircleAlertIcon,
  CircleDashedIcon,
  ClockIcon,
  ExternalLinkIcon,
  FileDiffIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  ListTodoIcon,
  LoaderCircleIcon,
  LockIcon,
  type LucideIcon,
  TriangleAlertIcon,
  UserRoundIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { type CommandOutput, type Thread, unavailable } from "./api";
import { statusIcons, statusNames } from "./composer-issue";
import type { summaryRows } from "./post-data-read";
import { PullSummary } from "./post-data-summary";
import { openIssueEditor } from "./post-issue-entry";
import {
  currentDiscussion,
  type Discussion,
  issueAccess,
  issueDue,
  publicDiscussions,
  threadDiscussion,
} from "./post-issue-links";
import {
  type PullStatus,
  pullHeading,
  pullStatus,
  showConflictLine,
} from "./post-pull-status";
import { useOpenLink } from "./reader-navigation";
import { Avatar, Problem } from "./ui";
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

export type ThreadPull = {
  threadId: string;
  pull?: Discussion;
  version?: number;
  fileState?: Parameters<typeof summaryRows>[1];
  problem?: { error: Error; retry: () => void };
};

export function useThreadPull(
  post: Thread,
  projectId: string | null | undefined,
  standalone: boolean,
): ThreadPull | undefined {
  const enabled = post.type === "pr" && !post.isPrivate && !post.deletedAt;
  const links = useLinks(
    enabled ? (post.parentThreadId ?? "") : "",
    projectId ?? "",
    enabled && !!post.parentThreadId && !!projectId,
  );
  const file = useRead(
    pullCommands.get,
    { pullId: enabled && !standalone ? post.id : "" },
    enabled && !standalone,
  );
  const { data, error, refetch } = file;
  return useMemo(() => {
    if (!enabled) return;
    const threadId = post.id;
    const link = links.find((item) => item.threadId === threadId);
    if (standalone) {
      const pull = link?.file ? undefined : link;
      return { threadId, pull, version: pull?.dataVersion ?? 0 };
    }
    if (error && (!data || unavailable(error))) {
      return {
        threadId,
        problem: { error, retry: () => void refetch({ cancelRefetch: false }) },
      };
    }
    if (!data) return { threadId, pull: link };
    if (
      data.threadId !== threadId ||
      data.issueId !== post.parentThreadId ||
      data.projectId !== projectId
    )
      return { threadId };
    const pull = link && threadDiscussion(link, data);
    const fileState =
      pull?.state === "data-not-applied" && data.state !== "merged"
        ? "files_merged"
        : (pull?.file?.state ?? data.state);
    const version = pull?.dataVersion ?? data.dataVersion;
    return {
      threadId,
      pull,
      fileState,
      version: version || (fileState === "files_merged" ? 0 : undefined),
    };
  }, [
    enabled,
    post.id,
    post.parentThreadId,
    projectId,
    standalone,
    links,
    data,
    error,
    refetch,
  ]);
}

function PullLines({
  pull,
  rows,
}: {
  pull: Discussion;
  rows?: ReturnType<typeof summaryRows>;
}) {
  const { state, filesMerged } = pullStatus(pull.state, rows, pull.file?.state);
  const failure = rows?.failures
    ? `Couldn't apply data to ${rows.failures}\u00a0${rows.failures === 1 ? "database" : "databases"}`
    : "Couldn't apply data";
  const special: Partial<Record<PullStatus, [LucideIcon, string]>> = {
    merged: [GitMergeIcon, "Merged"],
    draft: [GitPullRequestDraftIcon, "Draft"],
    closed: [GitPullRequestClosedIcon, "Closed"],
    "changes-requested": [XIcon, "Changes requested"],
    "data-conflicts": [TriangleAlertIcon, "Conflicts with original data"],
    merging: [LoaderCircleIcon, "Merging"],
    applying: [LoaderCircleIcon, "Applying data changes"],
    failed: [CircleAlertIcon, failure],
    "partial-failure": [CircleAlertIcon, failure],
    partial: [
      CircleDashedIcon,
      filesMerged ? "Data partly applied" : "Partly applied",
    ],
    approval: [ClockIcon, "Data needs approval"],
    approved: [CircleDashedIcon, "Data approved, not applied"],
    "data-not-applied": [CircleDashedIcon, "Data not applied"],
  };
  const [Icon, label] = special[state] ?? [GitPullRequestIcon, pull.label];
  return (
    <div className="m-pr-lines" role="status" aria-atomic="true">
      {filesMerged && (
        <div className="m-pr-state" data-state="files-merged">
          <GitMergeIcon size={16} aria-hidden />
          <span>Merged on GitHub</span>
        </div>
      )}
      <div className="m-pr-state" data-state={state}>
        <Icon
          size={16}
          aria-hidden
          className={Icon === LoaderCircleIcon ? "spin" : undefined}
        />
        <span>{label}</span>
      </div>
      {showConflictLine(state, rows) && (
        <div className="m-pr-state" data-state="data-conflicts">
          <TriangleAlertIcon size={16} aria-hidden />
          <span>Conflicts with original data</span>
        </div>
      )}
    </div>
  );
}

export function PullDiscussion({
  post,
  children,
  summary,
}: {
  post: Thread;
  children: ReactNode;
  summary?: ThreadPull;
}) {
  const open = useOpenLink();
  const { api } = useApp();
  if (post.deletedAt) return null;
  if (post.isPrivate)
    return (
      <>
        {children}
        <small className="m-flag">
          <GitPullRequestIcon aria-hidden size={16} />
          Private pull request
        </small>
      </>
    );
  const read = summary?.threadId === post.id ? summary : undefined;
  const pull = read?.pull;
  const url = pull?.mixed ? pull.filesUrl : undefined;
  const { title, promote } = pullHeading(
    post.body,
    pull?.file?.title,
    api.origin,
  );
  function content(rows?: ReturnType<typeof summaryRows>) {
    return (
      <>
        {title && <h2 className="m-pr-title">{title}</h2>}
        {promote && (
          // biome-ignore lint/a11y/useSemanticElements: The existing Markdown post contains block elements that cannot be nested in an h2.
          <div className="m-pr-title" role="heading" aria-level={2}>
            {children}
          </div>
        )}
        {pull ? (
          <PullLines pull={pull} rows={rows} />
        ) : (
          <small className="m-flag">
            <GitPullRequestIcon size={14} aria-hidden /> Pull request
          </small>
        )}
        {!promote && children}
        {url && (
          <button
            type="button"
            className="m-pr-files"
            onClick={() => open(url)}
          >
            <FileDiffIcon size={20} aria-hidden />
            <span>View file changes on GitHub</span>
            <ExternalLinkIcon size={16} aria-hidden />
          </button>
        )}
        {read?.problem && <Problem {...read.problem} />}
      </>
    );
  }
  return (
    <PullSummary
      key={post.id}
      threadId={post.id}
      version={read?.version}
      fileState={read?.fileState}
    >
      {content}
    </PullSummary>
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
