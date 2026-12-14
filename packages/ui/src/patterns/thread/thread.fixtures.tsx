// Example data for the thread stories, from the vault's docs/디자인/예시 데이터.md
// and the reference screens in the Work-System Figma file.
import type { IssueSummary } from "@work-system/ui/patterns/issue/index";
import type { AgentStep } from "./agent-reply";
import type { ShareTargetGroup } from "./share-dialog";
import type { ThreadFile } from "./thread-file-list";
import type { ThreadPerson } from "./thread-parts";

// token-check-ignore-next-line: placeholder photo in the color of the Figma avatar image fill.
const placeholderPhoto = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'%3E%3Crect width='1' height='1' fill='%23737373'/%3E%3C/svg%3E`;

export const jinsu: ThreadPerson = {
  name: "Jinsu Choi",
  avatarSrc: placeholderPhoto,
};
export const anna: ThreadPerson = { name: "Anna", avatarSrc: placeholderPhoto };
export const james: ThreadPerson = {
  name: "James",
  avatarSrc: placeholderPhoto,
};
export const mina: ThreadPerson = { name: "Mina", avatarSrc: placeholderPhoto };
export const agent: ThreadPerson = { name: "Agent", isAgent: true };

export function DashboardBody() {
  return (
    <>
      <p>
        Client requested dashboard redesign with focus on mobile responsiveness.
      </p>
      <ol>
        <li>New analytics widgets for daily/weekly metrics</li>
        <li>Simplified navigation menu</li>
        <li>Dark mode support</li>
        <li>Timeline: 6 weeks</li>
        <li>Follow-up meeting scheduled for next Tuesday</li>
      </ol>
    </>
  );
}

// token-check-ignore-next-line: placeholder screenshot in the muted color of the Figma image fill.
const placeholderScreenshot = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='960' height='540' viewBox='0 0 960 540'%3E%3Crect width='960' height='540' fill='%23e5e5e5'/%3E%3C/svg%3E`;

/**
 * Every block a post shares with documents (11 마크다운 문법), as MarkdownView
 * renders them: heading, inline formats, lists, task list, toggle, quote,
 * table, code block, image, query block, and rule.
 */
export function DocumentBlocksBody() {
  return (
    <>
      <h2>Mobile dashboard plan</h2>
      <p>
        We agreed on <strong>three widgets</strong> for the first release, with{" "}
        <em>dark mode</em> right after. <mark>Due Nov 27</mark>. See{" "}
        <a href="https://example.com">the research notes</a> and{" "}
        <code>apps/web/src/dashboard</code>. <del>Tablet layout</del> moves to
        the next cycle.
      </p>
      <ul>
        <li>
          Daily and weekly metrics
          <ul>
            <li>Active users</li>
            <li>Revenue</li>
          </ul>
        </li>
        <li>Simplified navigation menu</li>
      </ul>
      <ol>
        <li>Ship the widgets</li>
        <li>Collect feedback</li>
        <li>Plan dark mode</li>
      </ol>
      <ul className="contains-task-list">
        <li className="task-list-item">
          <input type="checkbox" checked disabled /> Review the layout with Anna
        </li>
        <li className="task-list-item">
          <input type="checkbox" disabled /> Update the onboarding copy
        </li>
      </ul>
      <details open>
        <summary>Rollout checklist</summary>
        <ol>
          <li>Turn on the feature flag for Project A</li>
          <li>Watch the error rate for a day</li>
        </ol>
      </details>
      <blockquote>
        <p>Keep the first screen under one second on mobile.</p>
      </blockquote>
      <table>
        <thead>
          <tr>
            <th>Widget</th>
            <th>Owner</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Daily metrics</td>
            <td>Jinsu Choi</td>
            <td>In progress</td>
          </tr>
          <tr>
            <td>Weekly metrics</td>
            <td>Anna</td>
            <td>To-do</td>
          </tr>
        </tbody>
      </table>
      <pre>
        <code>{`export function DailyMetrics() {
  return <MetricCard period="day" />;
}`}</code>
      </pre>
      <img src={placeholderScreenshot} alt="Dashboard on a phone" />
      <pre>
        <code>{`query
path:docs tag:#dashboard`}</code>
      </pre>
      <hr />
      <p>Next review on Tuesday.</p>
    </>
  );
}

export function AgentAnswerBody() {
  return (
    <>
      <p>
        I replaced the tabs in all 7 example screens (Macbook Pro 16 1 and 3–8)
        with <code>Tab</code> component instances, so they're now built the same
        way as the layout frames. No hand-built tab frames are left in those
        screens. I checked each screen with a screenshot, and the tab bars and
        floating tabs look the same as before.
      </p>
      <p>I matched what you'd already done in the layout frames:</p>
      <ul>
        <li>
          <strong>Variant:</strong> tabs in the top tab list became{" "}
          <code>Type=Horizontal</code>, and tabs in the Floating Tab List became{" "}
          <code>Type=Floating</code>. Tabs with a white background became{" "}
          <code>State=Active</code>, and the rest became <code>Default</code>.
        </li>
        <li>
          <strong>Content:</strong> each tab keeps its original title and icon,
          including the hash and list-todo icons and the profile images. The
          git-pull-request icon also keeps its own color.
        </li>
        <li>
          <strong>Width:</strong> tabs that were fixed at 240px with truncated
          titles stay 240px, so long titles still end in an ellipsis.
        </li>
        <li>
          <strong>Separators:</strong> when the tab right before the{" "}
          <code>+</code> button is Default, I removed the standalone Separator
          there. The Default variant already has one built in, and the layout
          frames handle it the same way.
        </li>
      </ul>
    </>
  );
}

export const agentSteps: AgentStep[] = [
  {
    type: "command",
    title: "Ran pnpm --version",
    output: "$ pnpm --version\n12.23.0",
  },
  {
    type: "command",
    title: "Ran node --version",
    output: "$ node --version\nv24.18.0",
    defaultOpen: true,
  },
  {
    type: "source",
    title: "Read the installation guide",
    description: "1 source",
  },
];

export const issuePra001: IssueSummary = {
  id: "PRA-001",
  title: "Redesign the client dashboard for mobile",
  status: "in-progress",
  priority: "high",
  pullRequest: "draft",
  due: { label: "Nov 27", state: "upcoming" },
};

export const issuePra002: IssueSummary = {
  id: "PRA-002",
  title: "Add retries and typed errors to outbound payment calls",
  status: "need-review",
  priority: "high",
  pullRequest: "open",
  due: { label: "Nov 20", state: "soon" },
};

export const issuePra006: IssueSummary = {
  id: "PRA-006",
  title: "Draft the agenda for the follow-up meeting",
  status: "todo",
  priority: "low",
};

// Share to of a public thread in Project A > # 논의 (01 T-40, 공유 Dialog, 05 DM-12).
// Names follow the location wording of 05.
// Files opened recently on this device, newest first (01 D-42, 06 FN-01).
export const recentFileShareTargets: ShareTargetGroup = {
  label: "Files",
  targets: [
    {
      id: "file-guide",
      kind: "file",
      name: "Project A > docs/안내.md",
      file: { project: "Project A", path: "docs/안내.md" },
    },
    {
      id: "file-format",
      kind: "file",
      name: "Project A > docs/형식.md",
      file: { project: "Project A", path: "docs/형식.md" },
    },
    {
      id: "file-readme",
      kind: "file",
      name: "Project A > README.md",
      file: { project: "Project A", path: "README.md" },
    },
  ],
};

// The RDBs the viewer belongs to (01 D-42).
export const databaseShareTargets: ShareTargetGroup = {
  label: "Data",
  targets: [
    { id: "rdb-workspace", kind: "rdb", name: "Workspace" },
    { id: "rdb-warehouse", kind: "rdb", name: "warehouse" },
  ],
};

export const shareTargetGroups: ShareTargetGroup[] = [
  {
    label: "Channels",
    targets: [
      { id: "all-hands", kind: "channel", name: "# 전체 공지" },
      {
        id: "project-a-discussion",
        kind: "channel",
        name: "Project A > # 논의",
      },
      { id: "project-a-notice", kind: "channel", name: "Project A > # 공지" },
      { id: "project-a-chat", kind: "channel", name: "Project A > # 잡담" },
    ],
  },
  {
    label: "Direct messages",
    targets: [
      { id: "self", kind: "self", name: "Jinsu Choi (you)", person: jinsu },
      { id: "dm-anna", kind: "dm", name: "Anna", person: anna },
      { id: "dm-anna-james", kind: "group-dm", name: "Anna, James" },
    ],
  },
  {
    label: "People",
    targets: [
      { id: "person-james", kind: "person", name: "James", person: james },
      { id: "person-mina", kind: "person", name: "Mina", person: mina },
    ],
  },
  recentFileShareTargets,
  databaseShareTargets,
];

// Files of the viewer's projects whose path has `dashboard`. Name matches
// come before folder matches (06 FN-01, FN-04).
export const dashboardFileShareTargets: ShareTargetGroup = {
  label: "Files",
  targets: [
    {
      id: "file-dashboard-redesign",
      kind: "file",
      name: "Project A > docs/dashboard-redesign.md",
      file: { project: "Project A", path: "docs/dashboard-redesign.md" },
    },
    {
      id: "file-dashboard-mobile",
      kind: "file",
      name: "Project A > assets/dashboard-mobile.png",
      file: { project: "Project A", path: "assets/dashboard-mobile.png" },
    },
    {
      id: "file-daily-metrics-widget",
      kind: "file",
      name: "Project A > apps/web/src/dashboard/analytics/daily-metrics-widget.tsx",
      file: {
        project: "Project A",
        path: "apps/web/src/dashboard/analytics/daily-metrics-widget.tsx",
      },
    },
  ],
};

// Schemas, tables, and Metric Views named like `customer` in the viewer's RDBs (01 D-42).
export const customerDataShareTargets: ShareTargetGroup = {
  label: "Data",
  targets: [
    {
      id: "schema-customer-events",
      kind: "schema",
      name: "warehouse > customer_events",
    },
    {
      id: "table-customers",
      kind: "table",
      name: "Workspace > public > customers",
    },
    {
      id: "table-warehouse-customers",
      kind: "table",
      name: "warehouse > sales > customers",
    },
    {
      id: "metric-new-customers",
      kind: "metric-view",
      name: "Workspace > Metrics > New customers",
    },
  ],
};

// Files mentioned in the dashboard thread and its replies (06 FN-09). The
// folders follow the Project A tree of 06: assets, docs, apps, README.md.
export const dashboardFiles: ThreadFile[] = [
  { project: "Project A", path: "docs/dashboard-redesign.md", mentionCount: 3 },
  {
    project: "Project A",
    path: "apps/web/src/dashboard/analytics/daily-metrics-widget.tsx",
    mentionCount: 2,
  },
  {
    project: "Project A",
    path: "assets/dashboard-mobile.png",
    mentionCount: 1,
  },
  { project: "Project A", path: "README.md", mentionCount: 1 },
  {
    project: "Project B",
    path: "docs/notification-settings.md",
    mentionCount: 1,
  },
];
