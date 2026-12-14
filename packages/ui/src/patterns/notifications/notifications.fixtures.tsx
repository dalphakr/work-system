// Example notifications for the Notifications stories, from the vault's docs/디자인/예시 데이터.md.
// The example today is November 19.
import {
  formatExactDateTime,
  shortRelativeTime,
} from "@work-system/ui/lib/date-time";
import { IssueItem } from "@work-system/ui/patterns/issue/issue-item";
import type { NotificationItem } from "@work-system/ui/patterns/notifications/notification-item";
import {
  anna,
  issuePra001,
  james,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import type { ThreadPerson } from "@work-system/ui/patterns/thread/thread-parts";

const mina: ThreadPerson = { name: "Mina" };
const codex: ThreadPerson = { name: "Codex", isAgent: true };

const today = new Date(2026, 10, 19, 12);

function eventTime(day: number, hour = 12, minute = 0) {
  const createdAt = new Date(2026, 10, day, hour, minute);
  return {
    timestamp: shortRelativeTime(createdAt, today),
    timestampTitle: formatExactDateTime(createdAt),
  };
}

export const unreadNotifications: NotificationItem[] = [
  {
    id: "mention-anna",
    actor: anna,
    event: { type: "mention", location: "Project A > # 논의" },
    ...eventTime(19, 11, 50),
    excerpt: (
      <p>
        @Jinsu Choi can you check the summary cards on mobile before Friday? The
        client wants them stacked on small screens, and the chart legend should
        move under the chart so it doesn't wrap into two columns.
      </p>
    ),
  },
  {
    id: "dm-anna",
    actor: anna,
    event: { type: "dm" },
    ...eventTime(19, 11),
    excerpt: (
      <p>
        I pushed the first pass to PRA-001. The cards wrap at 710 and stack at
        480.
      </p>
    ),
  },
  {
    id: "review-james",
    actor: james,
    event: { type: "review_requested" },
    ...eventTime(19, 10),
    excerpt: <p>Add retries and typed errors to outbound payment calls</p>,
  },
  {
    id: "agent-codex-question",
    actor: codex,
    event: { type: "agent_run", state: "waiting_input" },
    ...eventTime(19, 10),
    threadFirstLine:
      "Client requested dashboard redesign with focus on mobile responsiveness.",
    excerpt: <p>Which package manager should the guide use?</p>,
  },
  {
    id: "agent-codex",
    actor: codex,
    event: { type: "agent_run", state: "waiting_approval" },
    ...eventTime(19, 9),
    issue: issuePra001,
    excerpt: <p>Run pnpm test in apps/web to check the dashboard layout.</p>,
  },
];

export const readNotifications: NotificationItem[] = [
  {
    id: "merged-mina",
    actor: mina,
    event: { type: "pr_activity", activity: "merged" },
    ...eventTime(18),
    read: true,
    excerpt: (
      <p>Introduces a shared ExternalLink component for outbound links</p>
    ),
  },
  {
    id: "status-james",
    actor: james,
    event: {
      type: "issue_status_changed",
      issueId: "PRA-001",
      status: "In progress",
    },
    ...eventTime(18),
    read: true,
    attachment: <IssueItem issue={issuePra001} />,
    issue: issuePra001,
  },
  {
    id: "reaction-anna",
    actor: anna,
    event: { type: "reaction", emoji: "👍", others: 2 },
    ...eventTime(17),
    read: true,
    excerpt: <p>Weekly update draft: the dashboard redesign is in review.</p>,
  },
  {
    id: "share-james",
    actor: james,
    event: { type: "share", location: "Anna, James" },
    ...eventTime(17),
    read: true,
    excerpt: (
      <p>
        Client requested dashboard redesign with focus on mobile responsiveness.
      </p>
    ),
  },
  {
    id: "follow-mina",
    actor: mina,
    withAgent: true,
    event: { type: "thread_activity" },
    ...eventTime(16),
    read: true,
    excerpt: <p>The retry budget is now three attempts with jitter.</p>,
  },
  {
    id: "channel-james",
    actor: james,
    event: { type: "channel_thread", location: "Project A > # 공지" },
    ...eventTime(15),
    read: true,
    excerpt: <p>Release notes for the November build are up.</p>,
  },
];

export const allNotifications = [...unreadNotifications, ...readNotifications];

/** James mentioned the GitHub team `@teamname/design`, which Jinsu belongs to (05 NT-18). */
export const teamMentionNotification: NotificationItem = {
  id: "team-mention-james",
  actor: james,
  event: {
    type: "mention",
    location: "Project A > # 논의",
    team: { organization: "teamname", slug: "design" },
  },
  ...eventTime(19, 11, 55),
  excerpt: (
    <p>
      @teamname/design the new empty states are ready for review in the Figma
      file. Please leave comments by Thursday.
    </p>
  ),
};
