import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  formatExactDateTime,
  relativeTime,
} from "@work-system/ui/lib/date-time";
import { AgentReply } from "@work-system/ui/patterns/thread/agent-reply";
import { ReplyList } from "@work-system/ui/patterns/thread/reply-list";
import { TabFrame } from "@work-system/ui/shell/tab-frame";
import { useState } from "react";
import { expect, fn, waitFor, within } from "storybook/test";
import type { AgentChangedFile } from "./agent-file-diff";
import {
  ApprovalCard,
  type ApprovalChoice,
  type ApprovalRecord,
} from "./approval-card";
import { McpRequestCard, QuestionRequestCard } from "./request-input";
import type { WorkLogItem } from "./work-log";

const meta = {
  title: "Patterns/Agent/Run records",
  parameters: { layout: "fullscreen" },
  globals: { viewport: { value: "narrow", isRotated: false } },
  decorators: [
    (Story) => (
      <aside
        aria-label="Thread pane"
        className="ml-auto flex min-h-screen w-120 flex-col"
      >
        <TabFrame>
          <ReplyList>
            <Story />
          </ReplyList>
        </TabFrame>
      </aside>
    ),
  ],
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const fixtureFile: AgentChangedFile = {
  path: "qa/fixture-note.md",
  kind: "modified",
  additions: 1,
  deletions: 1,
  patch: "@@ -1 +1 @@\n-before fixture\n+after fixture\n",
};
const onOpenFile = fn<(path: string) => void>();
const choices: ApprovalChoice[] = [
  { id: "accept", label: "Allow once", intent: "allow", oneTime: true },
  { id: "acceptForSession", label: "Allow for this session", intent: "allow" },
  { id: "decline", label: "Deny", intent: "deny" },
  { id: "cancel", label: "Cancel run", intent: "stop" },
];

const now = new Date("2026-11-28T02:42:16+09:00");
const approvalAt = "2026-11-28T02:38:16+09:00";
const questionAt = "2026-11-28T02:39:16+09:00";
const mcpAt = "2026-11-28T02:40:16+09:00";
const noticeAt = "2026-11-28T02:41:16+09:00";
function responseTime(at: string) {
  return {
    respondedAt: relativeTime(at, now),
    respondedAtTitle: formatExactDateTime(at),
  };
}

const commandRecord: WorkLogItem = {
  type: "request",
  id: "fixture-command",
  status: "answered",
  card: (
    <ApprovalCard
      id="fixture-command"
      request={{ type: "command", command: "printf fixture-output" }}
      status="answered"
      record={{ choiceId: "accept", label: "Allow once" }}
      {...responseTime(approvalAt)}
    />
  ),
};

function FileApprovalRun() {
  const [record, setRecord] = useState<ApprovalRecord>();
  const [stopped, setStopped] = useState(false);
  const status = record ? "answered" : stopped ? "expired" : "pending";
  return (
    <AgentReply
      size="compact"
      status={stopped ? "interrupted" : record ? "running" : "waiting_approval"}
      duration="18s"
      onOpenFile={onOpenFile}
      onStop={stopped ? undefined : () => setStopped(true)}
      items={[
        {
          type: "message",
          id: "message",
          content: <p>Checking the fixture marker.</p>,
        },
        {
          type: "reasoning",
          id: "reasoning",
          summary: "Compare the two fixture labels.",
        },
        {
          type: "command",
          id: "command",
          command: "printf fixture-output",
          output: "fixture-output",
          exitCode: 0,
        },
        commandRecord,
        { type: "file-change", id: "fixture-edit", files: [fixtureFile] },
        {
          type: "request",
          id: "fixture-approval",
          status,
          card: (
            <ApprovalCard
              id="fixture-approval"
              status={status}
              request={{
                type: "file-change",
                reason: "Review the one-line fixture patch",
                files: [fixtureFile],
              }}
              choices={choices}
              view="split"
              onOpenFile={onOpenFile}
              record={record}
              {...(record && responseTime(now.toISOString()))}
              onDecide={(decision) => {
                const choice = choices.find(
                  (option) => option.id === decision.choiceId,
                );
                if (!choice) return;
                setRecord({ ...decision, label: choice.label });
                if (choice.intent === "stop") setStopped(true);
              }}
            />
          ),
        },
      ]}
    />
  );
}

export const FileApprovalInRightPane: Story = {
  name: "File approval in a 480px right pane",
  render: () => <FileApprovalRun />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    onOpenFile.mockClear();
    await canvasElement.ownerDocument.fonts.ready;
    const pane = canvas.getByRole("complementary", { name: "Thread pane" });
    const request = within(canvas.getByRole("log")).getByRole("region", {
      name: "Allow file changes?",
    });
    const file = within(request).getByRole("region", {
      name: fixtureFile.path,
    });
    const row = within(file);
    const name = row.getByRole("button", { name: "fixture-note.md" });
    const folder = row.getByText("qa");
    const additions = row.getByText("+1");
    const deletions = row.getByText("-1");
    const toggle = row.getByRole("button", { name: /^(Collapse|Expand) / });
    const kind = within(request).getByText("Modified");

    await expect(pane.getBoundingClientRect().width).toBe(480);
    await expect(request.scrollWidth).toBeLessThanOrEqual(
      request.clientWidth + 1,
    );
    for (const label of [name, folder, additions, deletions, kind]) {
      await expect(label).toBeVisible();
      await expect(label.clientWidth).toBeGreaterThan(0);
      await expect(label.scrollWidth).toBeLessThanOrEqual(
        label.clientWidth + 1,
      );
    }
    await expect(name.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      folder.getBoundingClientRect().top + 1,
    );
    await expect(folder.getBoundingClientRect().right).toBeLessThanOrEqual(
      additions.getBoundingClientRect().left + 1,
    );
    await expect(kind.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      toggle.getBoundingClientRect().top + 1,
    );
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(toggle);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(onOpenFile).not.toHaveBeenCalled();
    await userEvent.click(toggle);
    await userEvent.click(name);
    await expect(onOpenFile).toHaveBeenCalledWith(fixtureFile.path);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await userEvent.unhover(name);
    await waitFor(
      async () => {
        const diff = file.querySelector("diffs-container")?.shadowRoot;
        for (const [type, text] of [
          ["change-deletion", "before fixture"],
          ["change-addition", "after fixture"],
        ] as const) {
          const line = diff?.querySelector(
            `[data-line][data-line-type="${type}"]`,
          );
          if (!line)
            throw new Error(`Waiting for ${type} in the rendered diff`);
          await expect(line).toHaveTextContent(text);
          const textRange = file.ownerDocument.createRange();
          textRange.selectNodeContents(line);
          const bounds = textRange.getBoundingClientRect();
          const fileBounds = file.getBoundingClientRect();
          await expect(bounds.width).toBeGreaterThan(0);
          await expect(bounds.height).toBeGreaterThan(0);
          await expect(bounds.left).toBeGreaterThanOrEqual(fileBounds.left);
          await expect(bounds.right).toBeLessThanOrEqual(fileBounds.right + 1);
          await expect(bounds.top).toBeGreaterThanOrEqual(
            folder.getBoundingClientRect().bottom,
          );
          await expect(bounds.bottom).toBeLessThanOrEqual(
            fileBounds.bottom + 1,
          );
        }
      },
      { timeout: 5_000 },
    );
  },
};

const records: WorkLogItem[] = [
  commandRecord,
  {
    type: "request",
    id: "fixture-question",
    status: "answered",
    card: (
      <QuestionRequestCard
        id="fixture-question"
        status="answered"
        questions={[
          {
            id: "marker",
            header: "Fixture marker",
            question: "Which marker should I keep?",
          },
        ]}
        answers={{ marker: { answers: ["Keep the new marker."] } }}
        {...responseTime(questionAt)}
      />
    ),
  },
  {
    type: "request",
    id: "fixture-input",
    status: "answered",
    card: (
      <McpRequestCard
        mode="form"
        id="fixture-input"
        serverName="Project Files"
        message="Confirm the marker revision"
        fields={[{ key: "revision", label: "Revision", kind: "number" }]}
        status="answered"
        answeredAction="accept"
        {...responseTime(mcpAt)}
      />
    ),
  },
  {
    type: "notice",
    id: "fixture-notice",
    message: "Fixture review completed.",
    time: relativeTime(noticeAt, now),
    timeTitle: formatExactDateTime(noticeAt),
  },
];

export const RequestAndNoticeTimes: Story = {
  render: () => (
    <AgentReply
      size="compact"
      status="completed"
      duration="1m 44s"
      items={records}
      defaultOpen
    />
  ),
  play: async ({ canvas, canvasElement, userEvent, step }) => {
    const page = within(canvasElement.ownerDocument.body);
    canvas.getByRole("button", { name: "Worked for 1m 44s" }).focus();
    for (const [label, at] of [
      ["command approval", approvalAt],
      ["question", questionAt],
      ["MCP input", mcpAt],
      ["notice", noticeAt],
    ] as const) {
      await step(`Focus the ${label} time`, async () => {
        const time = canvas.getByText(relativeTime(at, now), { exact: false });
        const trigger = time.closest<HTMLElement>("[aria-describedby]");
        if (!trigger) throw new Error(`Missing exact time on the ${label}`);
        if (at === approvalAt) await userEvent.tab();
        else trigger.focus();
        await expect(trigger).toHaveFocus();
        const exact = formatExactDateTime(at);
        const tip = await page.findByRole("tooltip", { name: exact });
        await expect(
          trigger.getAttribute("aria-describedby")?.split(/\s+/),
        ).toContain(tip.id);
        await expect(trigger).toHaveAccessibleDescription(
          expect.stringContaining(exact),
        );
        await userEvent.keyboard("{Escape}");
        await waitFor(() => expect(page.queryByRole("tooltip")).toBeNull());
      });
    }
    const summary = canvas.getByText("Allowed", { exact: true });
    await userEvent.click(summary);
    await waitFor(() => expect(canvas.getByText("Allow once")).toBeVisible());
  },
};
