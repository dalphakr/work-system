import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "@work-system/ui/components/ui/button";
import { AgentReply } from "@work-system/ui/patterns/thread/agent-reply";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import { useState } from "react";
import { expect, fn } from "storybook/test";
import {
  answer,
  longWorkLogItems,
  runningItems,
  workLogItems,
} from "./agent.fixtures";
import { ApprovalCard } from "./approval-card";
import { RequestFrame } from "./request-frame";
import {
  type AgentQuestionAnswers,
  QuestionRequestCard,
} from "./request-questions";
import {
  WorkLog,
  type WorkLogCommandItem,
  type WorkLogItem,
  type WorkLogReasoningItem,
} from "./work-log";

const expandedItems = workLogItems.map((item) => ({
  ...item,
  defaultOpen: true,
}));

const meta = {
  title: "Patterns/Agent/Work Log",
  component: WorkLog,
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      // token-check-ignore-next-line: split tab width 710.
      <div className="w-[710px] max-w-full bg-background">
        <Story />
      </div>
    ),
  ],
  args: { items: workLogItems },
  render: (args) => (
    <AgentReply
      size="compact"
      status="completed"
      duration="1m 44s"
      defaultOpen
      workLog={<WorkLog {...args} />}
    >
      {answer}
    </AgentReply>
  ),
} satisfies Meta<typeof WorkLog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The status line folds the log until it is clicked (v0.1 04, rule 3-5). */
export const Collapsed: Story = {
  render: (args) => (
    <AgentReply
      size="compact"
      status="completed"
      duration="1m 44s"
      workLog={<WorkLog {...args} />}
    >
      {answer}
    </AgentReply>
  ),
};

/** One item of each kind: notice, context, reasoning, command, tool call, file change, approval. */
export const Expanded: Story = {};

/** Every item's detail opened. */
export const ItemDetails: Story = { args: { items: expandedItems } };

/** New items join the end while the Agent works. A command or tool call without a result shows a spinner. */
export const Running: Story = {
  args: { items: runningItems },
  render: (args) => (
    <AgentReply
      size="compact"
      status="running"
      duration="12s"
      items={args.items}
      onStop={() => {}}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    const status = canvas.getByRole("button", { name: "Working for 12s" });
    const tool = canvas.getByRole("button", { name: /issue_get/ });
    const command = canvas.getByRole("button", { name: /pnpm --filter/ });
    await expect(status).toHaveAttribute("aria-expanded", "true");
    await expect(tool).toHaveAttribute("aria-expanded", "false");
    await expect(command).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(tool);
    await userEvent.click(status);
    await expect(status).toHaveTextContent(
      "pnpm --filter @work-system/web build",
    );
    await userEvent.click(status);
    await expect(tool).toHaveAttribute("aria-expanded", "true");
    await expect(status).not.toHaveTextContent("pnpm --filter");
  },
};

/** More than 20 items: the first and last ten, with the rest behind `Show 5 more`. */
export const LongLog: Story = { args: { items: longWorkLogItems } };

/** The server couldn't be reached, so the device built the Context itself and the item says `Offline` (04 13-5). */
export const OfflineContext: Story = {
  args: {
    items: workLogItems.map((item) =>
      item.type === "context" ? { ...item, offline: true } : item,
    ),
  },
  play: async ({ canvasElement }) => {
    const context = canvasElement.querySelector(
      '[data-slot="trace-line"][data-type="context"]',
    );
    await expect(context).toHaveTextContent("48,210 charactersOffline");
  },
};

const widths: ReadonlyArray<{ width: number; size: ThreadSize }> = [
  { width: 1424, size: "standard" },
  { width: 710, size: "compact" },
  { width: 480, size: "floating" },
];

/** The opened log in a main tab (1424), a split tab (710), and a floating tab (480). */
export const Widths: Story = {
  args: { items: expandedItems },
  decorators: [(Story) => <Story />],
  render: (args) => (
    <div className="flex flex-col gap-4 bg-muted p-4">
      {widths.map(({ width, size }) => (
        <div key={width} className="bg-background" style={{ width }}>
          <AgentReply
            size={size}
            status="completed"
            duration="1m 44s"
            defaultOpen
            workLog={<WorkLog {...args} />}
          >
            {answer}
          </AgentReply>
        </div>
      ))}
    </div>
  ),
};

export const WaitingForActivity: Story = {
  args: { items: [] },
  render: (args) => (
    <AgentReply
      status="running"
      size="compact"
      duration="0s"
      workLog={<WorkLog {...args} />}
    />
  ),
};

const cwd = "~/Projects/project-a";
const exploration: readonly WorkLogCommandItem[] = [
  {
    id: "list",
    type: "command",
    action: "list",
    cwd,
    command: "ls docs",
    output: "dashboard-redesign.md\nsetup.md",
    duration: "1s",
    exitCode: 0,
  },
  {
    id: "search",
    type: "command",
    action: "search",
    cwd,
    command: "rg -n 'install|pnpm' README.md docs",
    output: "docs/setup.md:6:pnpm install",
    duration: "1s",
    exitCode: 0,
  },
  {
    id: "read",
    type: "command",
    action: "read",
    cwd,
    command: "cat docs/setup.md",
    output: "# Setup\n\nUse Node 22 or later.\n\npnpm install",
    duration: "1s",
    exitCode: 0,
  },
];
const firstMessage: WorkLogItem = {
  id: "initial-message",
  type: "message",
  content: (
    <p>
      I’ll check <code>docs/setup.md</code> before updating the README.
    </p>
  ),
};
const reasoning: WorkLogReasoningItem = {
  id: "summary",
  type: "reasoning",
  streaming: true,
  title: "Checking setup instructions",
  summary: "Checking the documented Node version.",
};
const readingComplete: readonly WorkLogItem[] = [
  firstMessage,
  { ...reasoning, streaming: false },
  ...exploration,
  {
    id: "second-message",
    type: "message",
    content: (
      <p>
        The setup guide uses <strong>Node 22</strong>. I’ll use the same
        requirement in the README.
      </p>
    ),
  },
];
const liveCommand: WorkLogCommandItem = {
  id: "docs-check",
  type: "command",
  cwd,
  command: "pnpm --filter @work-system/web check",
  output: "Checking documentation links…\n",
  status: "running",
};
const lastOutput = `${liveCommand.output}README.md → docs/setup.md\n1 link checked.\n`;
const completeRun: readonly WorkLogItem[] = [
  ...readingComplete,
  {
    ...liveCommand,
    status: "completed",
    output: lastOutput,
    exitCode: 0,
    duration: "2s",
  },
  {
    id: "edit-readme",
    type: "file-change",
    files: [
      {
        path: "README.md",
        additions: 3,
        deletions: 0,
        patch:
          "@@ -1 +1,4 @@\n # Project A\n+\n+## Install\n+Use Node 22 or later and run `pnpm install`.\n",
      },
    ],
  },
];
const snapshots: readonly (readonly WorkLogItem[])[] = [
  [firstMessage, { ...reasoning, summary: "Checking the documented" }],
  [
    firstMessage,
    {
      ...reasoning,
      details: <p>The guide lists the runtime and package manager together.</p>,
    },
  ],
  [...readingComplete, liveCommand],
  [...readingComplete, { ...liveCommand, output: lastOutput }],
  completeRun,
];

function StreamingRun() {
  const [step, setStep] = useState(0);
  const finished = step === snapshots.length - 1;
  return (
    <>
      <div className="flex justify-end p-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => setStep(finished ? 0 : step + 1)}
        >
          {finished ? "Replay" : "Next update"}
        </Button>
      </div>
      <AgentReply
        size="compact"
        status={finished ? "completed" : "running"}
        duration={finished ? "1m 44s" : `${step + 1}s`}
        items={snapshots[step]}
      >
        {finished && answer}
      </AgentReply>
    </>
  );
}

/** Advance the same harness IDs through two messages, a public summary, output deltas, and completion. */
export const LiveUpdates: Story = {
  render: () => <StreamingRun />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Next update" }));
    await expect(
      canvas.getByText(
        "The guide lists the runtime and package manager together.",
      ),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Next update" }));
    const command = canvas.getByRole("button", { name: /pnpm --filter/ });
    await expect(command).toHaveAttribute("aria-expanded", "false");
    await expect(canvas.getAllByText(liveCommand.command)).toHaveLength(1);
    await userEvent.click(command);
    const output = canvas.getByLabelText("Command output");
    await expect(output).toHaveTextContent("Checking documentation links…");
    await userEvent.click(canvas.getByRole("button", { name: "Next update" }));
    await expect(canvas.getByLabelText("Command output")).toBe(output);
    await expect(output).toHaveTextContent("1 link checked.");
    await userEvent.click(canvas.getByRole("button", { name: "Next update" }));
    await userEvent.click(canvas.getByRole("button", { name: /Worked for/ }));
    await expect(command).toHaveAttribute("aria-expanded", "true");
    await expect(canvas.getByLabelText("Command output")).toBe(output);
  },
};

export const GroupedCommands: Story = {
  args: {
    items: [
      ...exploration,
      {
        id: "between",
        type: "message",
        content: <p>The install guide is present. I’ll check its examples.</p>,
      },
      {
        id: "list-examples",
        type: "command",
        action: "list",
        cwd,
        command: "ls docs/examples",
        output: "mobile.md",
        exitCode: 0,
      },
      {
        id: "read-example",
        type: "command",
        action: "read",
        cwd,
        command: "cat docs/examples/mobile.md",
        output: "# Mobile dashboard",
        exitCode: 0,
      },
    ],
  },
  play: async ({ canvas, userEvent }) => {
    const groups = canvas.getAllByRole("button", {
      name: /Explored the workspace/,
    });
    await expect(groups).toHaveLength(2);
    await userEvent.click(
      canvas.getByRole("button", { name: /Explored the workspace 3 commands/ }),
    );
    await userEvent.click(
      canvas.getByRole("button", { name: /cat docs\/setup.md/ }),
    );
    await expect(canvas.getByLabelText("Command output")).toHaveTextContent(
      "Use Node 22 or later.",
    );
    await expect(
      canvas.queryByRole("button", { name: /cat docs\/examples\/mobile.md/ }),
    ).toBeNull();
  },
};

const buildOutput = Array.from(
  { length: 216 },
  (_, i) => `Checking link ${i + 1} of 216`,
).join("\n");
export const LongOutput: Story = {
  args: {
    items: [
      {
        ...liveCommand,
        output: `${buildOutput}\n`,
        status: "completed",
        exitCode: 0,
        defaultOpen: true,
      },
    ],
  },
  play: async ({ canvas, userEvent }) => {
    const output = canvas.getByLabelText("Command output");
    await expect(output.textContent).toMatch(/^Checking link 17 of 216/);
    await userEvent.click(
      canvas.getByRole("button", { name: "Show full output" }),
    );
    await expect(output.textContent).toBe(`${buildOutput}\n`);
    await userEvent.keyboard("{Enter}");
    await expect(output.textContent).toMatch(/^Checking link 17 of 216/);
  },
};

export const RemoteTranscript: Story = {
  args: {
    items: [
      { id: "hidden", type: "reasoning", hidden: true, duration: "3s" },
      {
        ...liveCommand,
        status: "completed",
        exitCode: 0,
        output: buildOutput.split("\n").slice(-200).join("\n"),
        truncated: {
          originalLength: 216,
          omittedLength: 16,
          unit: "lines",
          device: "Mac mini",
        },
      },
    ],
  },
};

export const ToolCallsAndNotices: Story = {
  args: {
    items: [
      {
        id: "compaction",
        type: "notice",
        category: "compaction",
        message: "Channel context compacted.",
        time: "4:00 AM",
      },
      {
        id: "model",
        type: "notice",
        category: "model-switch",
        message: "Switched to the fallback model.",
        time: "4:00 AM",
      },
      {
        id: "thread-read",
        type: "tool-call",
        server: "work_system",
        tool: "thread_get",
        target: "T-0412",
        arguments: { thread: "T-0412" },
        progress: ["Found the thread.", "Reading its replies."],
        result: { replies: 3 },
        duration: "2s",
        defaultOpen: true,
      },
      {
        id: "warning",
        type: "notice",
        category: "warning",
        message: "The local index is out of date.",
        time: "4:01 AM",
      },
      {
        id: "retry",
        type: "notice",
        category: "retry",
        message: "Connection lost. Retrying in 2s.",
        time: "4:01 AM",
      },
      {
        id: "not-found",
        type: "tool-call",
        server: "work_system",
        tool: "issue_get",
        arguments: { issue: "PRA-001" },
        error: { code: "not_found" },
        duration: "1s",
        defaultOpen: true,
      },
      {
        id: "error",
        type: "notice",
        category: "error",
        message: "The connection closed after three attempts.",
        time: "4:02 AM",
      },
      {
        id: "extension",
        type: "unknown",
        name: "workspace/indexUpdated",
        raw: { revision: 2, updatedPaths: ["docs/setup.md"] },
        defaultOpen: true,
      },
    ],
  },
};

export const FileChangeDetails: Story = {
  args: {
    items: completeRun
      .filter((item) => item.type === "file-change")
      .map((item) => ({ ...item, defaultOpen: true })),
    onOpenFile: fn(),
  },
};

/** Two-step tool calls add `Effect`, `Reason` and `Approval` under the input (04 rule 9-15). */
export const TwoStepActions: Story = {
  args: {
    items: [
      {
        id: "archive",
        type: "tool-call",
        server: "work_system",
        tool: "channel_archive",
        target: "#공지",
        arguments: { channel_id: "C-0102" },
        confirmation: {
          effect: {
            channel: "#공지",
            status: { from: "Active", to: "Archived" },
            members: 12,
          },
          reason:
            "You asked me to archive #공지 now that announcements go to #전체 공지.",
          approval: "allowed-for-run",
        },
        result: { archived: true },
        duration: "1s",
        defaultOpen: true,
      },
      {
        id: "delete",
        type: "tool-call",
        server: "work_system",
        tool: "thread_delete",
        target: "T-0412",
        arguments: { thread_id: "T-0412" },
        confirmation: {
          effect: { thread: "T-0412", visibility: "Private", replies: 2 },
          reason: "You asked me to remove the draft I wrote earlier.",
          approval: "not-needed",
        },
        result: { deleted: true },
        duration: "1s",
        defaultOpen: true,
      },
    ],
  },
};

function RequestTimeline() {
  const [allowed, setAllowed] = useState(false);
  const [answers, setAnswers] = useState<AgentQuestionAnswers>();
  const [updates, setUpdates] = useState(0);
  const approvalStatus = allowed ? "answered" : "pending";
  const questionStatus = answers ? "answered" : "pending";
  const approval: WorkLogItem = {
    id: "allow-check",
    type: "request",
    status: approvalStatus,
    card: (
      <ApprovalCard
        id="allow-check"
        status={approvalStatus}
        request={{
          type: "command",
          command: "pnpm --version",
          workingDirectory: cwd,
        }}
        choices={[
          { id: "accept", label: "Allow once", intent: "allow", oneTime: true },
        ]}
        onDecide={() => setAllowed(true)}
        record={
          allowed ? { choiceId: "accept", label: "Allow once" } : undefined
        }
      />
    ),
  };
  const question: WorkLogItem = {
    id: "project-name",
    type: "request",
    status: questionStatus,
    card: (
      <QuestionRequestCard
        id="project-name"
        status={questionStatus}
        questions={[
          {
            id: "workspace",
            header: "Workspace",
            question: "Which workspace should the guide use?",
          },
        ]}
        answers={answers}
        onSubmit={(_, journal) => setAnswers(journal)}
      />
    ),
  };
  const items: WorkLogItem[] = [
    ...longWorkLogItems.slice(0, 2),
    approval,
    ...longWorkLogItems.slice(2, 12),
    { ...liveCommand, output: "Checking documentation links…" },
    question,
    {
      id: "remote",
      type: "request",
      status: "other-device",
      card: (
        <RequestFrame
          id="remote"
          title="Allow network access?"
          status="other-device"
          deviceName="Mac mini"
        />
      ),
    },
    ...longWorkLogItems.slice(12),
    ...Array.from(
      { length: updates },
      (_, index): WorkLogItem => ({
        id: `progress-${index}`,
        type: "notice",
        message: `Checked example ${index + 1}.`,
      }),
    ),
  ];
  return (
    <>
      <div className="flex justify-end p-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => setUpdates(updates + 1)}
        >
          Append activity
        </Button>
      </div>
      <AgentReply
        size="compact"
        status="running"
        duration="12s"
        items={items}
      />
    </>
  );
}

/** Pending cards follow all activity. Resolving another request or revealing the middle preserves the question draft. */
export const RequestsInLongLog: Story = {
  render: () => <RequestTimeline />,
  play: async ({ canvas, userEvent }) => {
    const draft = canvas.getByRole("textbox");
    await userEvent.type(draft, "Project A");
    await userEvent.click(
      canvas.getByRole("button", { name: "Append activity" }),
    );
    await userEvent.click(canvas.getByRole("button", { name: /Allow once/ }));
    await userEvent.click(
      canvas.getByRole("button", { name: /Show \d+ more/ }),
    );
    await expect(canvas.getByRole("textbox")).toBe(draft);
    await expect(draft).toHaveValue("Project A");
    await userEvent.click(
      canvas.getByRole("button", { name: /pnpm --filter/ }),
    );
    await expect(canvas.getByLabelText("Command output")).toHaveTextContent(
      "Checking documentation links…",
    );
    await expect(canvas.getByText("Respond on Mac mini.")).toBeVisible();
  },
};
