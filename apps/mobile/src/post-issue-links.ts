import type {
  Issue,
  PullReplySummary,
  PullRequest,
  project,
} from "@work-system/protocol/projects";
import { pullRequestStateLabel } from "@work-system/ui/patterns/pr/pr-types";
import type { z } from "zod";

type Summary = Pick<
  PullReplySummary,
  | "threadId"
  | "issueId"
  | "state"
  | "baseBranch"
  | "isPrivate"
  | "dataVersion"
  | "headSha"
>;
type FilePull = Pick<
  PullRequest,
  "threadId" | "issueId" | "number" | "url" | "dataVersion" | "projectId"
> &
  Partial<Pick<PullRequest, "title" | "state" | "updatedAt">>;

export type Discussion = {
  threadId: string;
  name: string;
  state: Summary["state"];
  label: string;
  number?: number;
  filesUrl?: string;
  mixed: boolean;
  file?: FilePull;
  dataVersion?: number;
};

function githubPage(file: FilePull, mixed: boolean) {
  // Only open the linked PR page, never an unrelated URL from a workspace.
  try {
    const url = new URL(file.url);
    if (
      url.origin !== "https://github.com" ||
      url.username ||
      url.password ||
      !/^\/[^/]+\/[^/]+\/pull\/\d+\/?$/.test(url.pathname) ||
      url.pathname.split("/")[4] !== String(file.number)
    )
      return;
    return (
      url.origin + url.pathname.replace(/\/$/, "") + (mixed ? "/files" : "")
    );
  } catch {
    return;
  }
}

// The list can include the author's private draft and older, closed pulls.
// Only a public direct reply confirms a discussion. Data-only replies have
// no GitHub record. Match a mixed reply to its file record by thread ID.
export function publicDiscussions(
  issueId: string,
  projectId: string,
  links: { pulls: readonly FilePull[]; replySummaries?: readonly Summary[] },
) {
  const files = new Map(links.pulls.map((file) => [file.threadId, file]));
  const result: Discussion[] = [];
  for (const summary of links.replySummaries ?? []) {
    if (summary.isPrivate || summary.issueId !== issueId) continue;
    const file = files.get(summary.threadId);
    if (file && (file.issueId !== issueId || file.projectId !== projectId))
      continue;
    if (!file && summary.headSha !== null) continue;
    const mixed =
      !!file &&
      (file.state === "files_merged" ||
        (file.dataVersion ?? 0) > 0 ||
        (summary.dataVersion ?? 0) > 0);
    result.push({
      threadId: summary.threadId,
      name: file ? `Pull request #${file.number}` : "Pull request",
      file,
      dataVersion: summary.dataVersion,
      state: summary.state,
      label: pullRequestStateLabel(summary.state, summary.baseBranch),
      number: file?.number,
      filesUrl: file && githubPage(file, mixed),
      mixed,
    });
  }
  return result;
}

// The issue list establishes public visibility. A file read may finish on
// either side of a list update. Never combine different linked records.
export function threadDiscussion(
  link: Discussion,
  detail: FilePull & Pick<PullRequest, "updatedAt" | "title" | "state">,
) {
  const listed = link.file;
  if (
    !listed ||
    listed.threadId !== detail.threadId ||
    listed.projectId !== detail.projectId ||
    listed.issueId !== detail.issueId ||
    listed.number !== detail.number
  )
    return;
  const file =
    listed.updatedAt &&
    Date.parse(listed.updatedAt) > Date.parse(detail.updatedAt)
      ? listed
      : detail;
  const dataVersion = Math.max(link.dataVersion ?? 0, file.dataVersion ?? 0);
  const mixed = dataVersion > 0 || file.state === "files_merged";
  return {
    ...link,
    file,
    dataVersion,
    mixed,
    filesUrl: githubPage(file, mixed),
  };
}

export function currentDiscussion(rows: readonly Discussion[]) {
  if (rows.length === 1) return rows[0];
  const live = rows.filter((r) => r.state !== "merged" && r.state !== "closed");
  return live.length === 1 ? live[0] : undefined;
}

const dateFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
});

export function issueDue(
  issue: Pick<Issue, "dueDate" | "status">,
  now = new Date(),
) {
  if (!issue.dueDate) return;
  const day = new Date(`${issue.dueDate}T00:00:00`);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const soon = new Date(today);
  soon.setDate(soon.getDate() + 2);
  const open = issue.status !== "closed" && issue.status !== "completed";
  const tone =
    open && day < today ? "overdue" : open && day <= soon ? "soon" : undefined;
  const label = dateFormat.format(day);
  const prefix =
    tone === "overdue" ? "Overdue: " : tone === "soon" ? "Due soon: " : "Due ";
  return { label, tone, spoken: prefix + label };
}

// The server accepts status-only edits for project members on standalone
// data issues even if their repository invitation is still pending.
export function issueAccess(
  issue: Pick<Issue, "projectId" | "hasStandaloneDataPull" | "isPrivate"> & {
    canRemove?: boolean;
  },
  projects:
    | readonly Pick<
        z.output<typeof project>,
        "id" | "role" | "archived" | "access" | "name"
      >[]
    | undefined,
) {
  const current = projects?.find((row) => row.id === issue.projectId);
  const member = !issue.isPrivate && !!current?.role && !current.archived;
  const edit = member && current.access === "granted";
  return {
    edit,
    status: edit || (member && !!issue.hasStandaloneDataPull),
    remove: edit && issue.canRemove === true,
    nonMemberProject:
      !issue.isPrivate && current && !current.role ? current.name : undefined,
  };
}

/** A change in membership must never turn a combined update into a partial one. */
export function canSaveIssue(
  access: Pick<ReturnType<typeof issueAccess>, "edit" | "status">,
  patch: Partial<
    Pick<Issue, "title" | "status" | "assigneeId" | "priority" | "dueDate">
  > | null,
) {
  if (!patch) return false;
  const fields = ["title", "assigneeId", "priority", "dueDate"] as const;
  const otherFields = fields.some((field) => patch[field] !== undefined);
  if (otherFields && !access.edit) return false;
  if (patch.status !== undefined) return access.status;
  return otherFields;
}
