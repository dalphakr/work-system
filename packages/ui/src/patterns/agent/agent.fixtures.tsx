// Example values from the vault's docs/디자인/예시 데이터.md for the Agent run stories.

import type { ApprovalRequest } from "./approval-card";
import type { WorkLogItem } from "./work-log";

export const contextItem: WorkLogItem = {
  id: "context",
  type: "context",
  characters: 48210,
  channelContextUpdatedAt: "Nov 19, 4:00 AM",
  eventCount: 12,
  postIds: ["T-0412", "T-0415", "T-0420"],
  omitted: ["38 older events"],
  text: [
    "# Location",
    "Workspace: TeamName",
    "Project: Project A (PRA)",
    "Channel: # 잡담",
    "Current issue: PRA-001 Redesign the client dashboard for mobile",
    "",
    "# Channel context",
    "The team is redesigning the client dashboard for mobile (T-0412).",
  ].join("\n"),
};

export const reasoningItem: WorkLogItem = {
  id: "reasoning",
  type: "reasoning",
  summary:
    "The README has no install section yet, so I'll add one after the overview. I'll check the package manager and Node version first so the commands match the repository.",
};

export const commandItem: WorkLogItem = {
  id: "command",
  type: "command",
  command: "pnpm --version",
  exitCode: 0,
  duration: "1s",
  output: "9.15.0",
};

export const failedCommandItem: WorkLogItem = {
  id: "failed-command",
  type: "command",
  command: "pnpm --filter @work-system/web test",
  exitCode: 1,
  duration: "14s",
  output: [
    " RUN  v3.2.4 apps/web",
    "",
    " ✓ src/thread/thread-list.test.tsx (6 tests) 412ms",
    " ✗ src/dashboard/mobile-layout.test.tsx (3 tests | 1 failed) 388ms",
    "   → expected 'grid' to be 'flex'",
    "",
    " Test Files  1 failed | 1 passed (2)",
    "      Tests  1 failed | 8 passed (9)",
  ].join("\n"),
};

export const fileChangeItem: WorkLogItem = {
  id: "file-change",
  type: "file-change",
  duration: "3s",
  files: [
    { path: "README.md", additions: 12, deletions: 2 },
    { path: "docs/setup.md", additions: 80, deletions: 88 },
  ],
};

export const toolCallItem: WorkLogItem = {
  id: "tool-call",
  type: "tool-call",
  tool: "thread_list_in_channel",
  target: "# 잡담",
  arguments: "channel # 잡담, limit 3",
  result: "Succeeded",
  duration: "1s",
};

export const failedToolCallItem: WorkLogItem = {
  id: "failed-tool-call",
  type: "tool-call",
  tool: "thread_get",
  target: "T-0431",
  arguments: "thread T-0431",
  result: "not_found",
  failed: true,
};

export const approvalItem: WorkLogItem = {
  id: "approval",
  type: "approval",
  decision: "denied",
  summary: "Run touch ~/test.txt",
  request: "touch ~/test.txt",
};

export const noticeItem: WorkLogItem = {
  id: "notice",
  type: "notice",
  message: "Started a new session from the thread.",
};

/** One item of each kind, in the order a run produces them. */
export const workLogItems: ReadonlyArray<WorkLogItem> = [
  noticeItem,
  contextItem,
  reasoningItem,
  commandItem,
  failedToolCallItem,
  toolCallItem,
  fileChangeItem,
  failedCommandItem,
  approvalItem,
];

/** A run still in progress: the last command and tool call have no result yet. */
export const runningItems: ReadonlyArray<WorkLogItem> = [
  contextItem,
  reasoningItem,
  commandItem,
  {
    id: "running-tool-call",
    type: "tool-call",
    tool: "issue_get",
    target: "PRA-001",
  },
  {
    id: "running-command",
    type: "command",
    command: "pnpm --filter @work-system/web build",
  },
];

const searchedPaths = [
  "apps/web/src/dashboard",
  "apps/web/src/navigation",
  "packages/ui/src/patterns",
  "docs",
  "apps/web/src/analytics",
];

/** 25 items, past the 20 that the log shows unfolded. */
export const longWorkLogItems: ReadonlyArray<WorkLogItem> = [
  contextItem,
  ...Array.from(
    { length: 24 },
    (_, index): WorkLogItem => ({
      id: `search-${index}`,
      type: "command",
      command: `rg --files ${searchedPaths[index % searchedPaths.length]}`,
      exitCode: 0,
      duration: `${(index % 3) + 1}s`,
    }),
  ),
];

export const commandRequest: ApprovalRequest = {
  type: "command",
  command: "touch ~/test.txt",
  workingDirectory: "~/Projects/project-a",
  reason:
    "You asked for test.txt in your home folder, which is outside the workspace.",
};

export const fileChangeRequest: ApprovalRequest = {
  type: "file-change",
  files: [
    { path: "~/.config/project-a/settings.json", additions: 4, deletions: 1 },
  ],
};

export const publicChangeRequest: ApprovalRequest = {
  type: "public-change",
  title: "Create issue on this thread?",
  changes: [
    { property: "Issue", to: "PRA-011" },
    {
      property: "Title",
      to: "Add an install section to the README",
    },
    { property: "Priority", to: "Medium" },
    { property: "Status", to: "To-do" },
    { property: "Due date", to: "Nov 21" },
  ],
};

export const issueStatusChangeRequest: ApprovalRequest = {
  type: "public-change",
  title: "Update PRA-001?",
  group: "Issues and pull requests",
  changes: [
    { property: "Status", from: "In progress", to: "Need review" },
    { property: "Due date", from: "Nov 27", to: "Nov 28" },
  ],
};

/** A public reply in the `Posts` group (04 completion 42). */
export const workSystemReplyRequest: ApprovalRequest = {
  type: "public-change",
  title: "Post a reply in #잡담?",
  group: "Posts",
  content:
    "Conclusion: keep the install section in the README and link the setup guide from it.",
  affected: ["Everyone in #잡담"],
};

/** The second call of a two-step action carries the Agent's reason (04 rule 9-15). */
export const twoStepArchiveRequest: ApprovalRequest = {
  type: "public-change",
  title: "Archive #공지?",
  group: "Channels and conversations",
  changes: [{ property: "Channel", from: "Active", to: "Archived" }],
  affected: ["12 members of #공지"],
  reason:
    "You asked me to archive #공지 now that announcements go to #전체 공지.",
};

/** A Claude Code built-in tool that is neither a command nor a plugin tool. */
export const claudeToolRequest: ApprovalRequest = {
  type: "tool",
  harness: "Claude Code",
  tool: "Read",
  input: JSON.stringify(
    { file_path: "/Projects/project-a/.claude/skills/review/SKILL.md" },
    null,
    2,
  ),
};

export const answer = (
  <>
    <p>I added an install section to the README after the overview.</p>
    <p>
      It lists the Node and pnpm versions the repository uses and the commands
      to install and start the web app.
    </p>
  </>
);
