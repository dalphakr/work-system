import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import { expect, fn, userEvent, within } from "storybook/test";
import {
  AgentActivityScreen,
  type AgentActivityScreenProps,
  type AgentRunRow,
} from "./agent-activity-screen";
import { AgentsAppTabHeader } from "./agents-app-menu";
import { AgentsAppWindow } from "./ai-models.fixtures";

// The Activity screen of the AI Models & Agents app (v0.1 04, 화면). There is no Figma
// reference screen.

const meta = {
  title: "Screens/AI Models & Agents/Activity",
  component: AgentActivityScreen,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof AgentActivityScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

const loading = {
  content: { state: "loading" },
} satisfies AgentActivityScreenProps;

const unfinished: ReadonlyArray<AgentRunRow> = [
  {
    id: "run-1",
    state: "waiting_approval",
    title: "Create test.txt in the home folder",
    location: "Project A > # 잡담",
    agentName: "Codex GPT-5.5",
    duration: "12s",
    pendingRequests: { approvals: 1, questions: 1 },
  },
  {
    id: "run-7",
    state: "waiting_input",
    title: "Simplify the navigation menu",
    location: "Project A > # 논의",
    agentName: "Codex Fast",
    duration: "48s",
    otherDeviceName: "MacBook Pro",
  },
  {
    id: "run-2",
    state: "running",
    title: "Add an install section to the README",
    location: "Project A > # 논의",
    agentName: "Codex GPT-5.5",
    duration: "1m 4s",
    pendingRequests: { approvals: 0, questions: 1 },
  },
  {
    id: "run-3",
    state: "queued",
    title: "Summarize the last three threads in this channel",
    location: "Project A > # 논의",
    agentName: "Codex Fast",
    duration: "0s",
  },
];

const recent: ReadonlyArray<AgentRunRow> = [
  {
    id: "run-4",
    state: "completed",
    title: "Redesign the client dashboard for mobile",
    location: "Project A > # 잡담",
    agentName: "Codex GPT-5.5",
    duration: "1m 44s",
  },
  {
    id: "run-5",
    state: "failed",
    title: "Review the payments retry PR",
    location: "Project A > PRA-002",
    agentName: "Codex GPT-5.5",
    duration: "5s",
  },
  {
    id: "run-6",
    state: "interrupted",
    title: "Draft the agenda for the follow-up meeting",
    location: "전체 공지",
    agentName: "Codex Fast",
    duration: "32s",
  },
];

function ActivityTab({
  size = "standard",
  ...props
}: AgentActivityScreenProps) {
  return (
    <AgentActivityScreen
      {...props}
      size={size}
      header={
        <AgentsAppTabHeader
          layout={size === "floating" ? "narrow" : "wide"}
          screen="activity"
        />
      }
    />
  );
}

/** Three distinct runs have pending requests. Only this device's unfinished rows have Stop. */
export const Activity: Story = {
  args: {
    content: { state: "ready", unfinished, recent },
    onOpenRun: fn(),
    onStop: fn(),
  },
  render: (args) => (
    <AgentsAppWindow screen="activity" waitingRunCount={3}>
      <ActivityTab {...args} />
    </AgentsAppWindow>
  ),
  play: async ({ canvas, canvasElement, args }) => {
    function row(state: AgentRunRow["state"]) {
      const element = canvasElement.querySelector<HTMLElement>(
        `[data-state="${state}"]`,
      );
      if (!element) throw new Error(`Missing ${state} run`);
      return within(element);
    }
    const approval = row("waiting_approval");
    await expect(approval.getByText("Needs approval")).toBeVisible();
    await expect(approval.getByText("Needs your answer")).toBeVisible();
    await expect(
      approval.getByText("Needs approval").querySelector("svg"),
    ).toBeNull();
    await expect(
      approval.getByText("Needs your answer").querySelector("svg"),
    ).not.toBeNull();
    const queued = row("queued");
    await expect(queued.getByText("Working")).toBeVisible();
    await expect(queued.getByText(/^Queued · /)).toBeVisible();
    const running = row("running");
    await expect(running.getByText("Working")).toBeVisible();
    await expect(running.getByText("Needs your answer")).toBeVisible();
    const otherDevice = row("waiting_input");
    await expect(otherDevice.getByText(/48s on MacBook Pro$/)).toBeVisible();
    await expect(otherDevice.getByText("Needs your answer")).toBeVisible();
    await expect(
      otherDevice.queryByRole("button", { name: /^Stop / }),
    ).toBeNull();
    await expect(
      canvas.getAllByRole("button", { name: /^Stop / }),
    ).toHaveLength(3);
    await userEvent.click(approval.getByRole("button", { name: /^Stop / }));
    await expect(args.onStop).toHaveBeenCalledWith("run-1");
    await expect(args.onOpenRun).not.toHaveBeenCalled();
    const open = otherDevice.getByRole("button", {
      name: "Simplify the navigation menu",
    });
    await userEvent.click(open);
    await expect(args.onOpenRun).toHaveBeenCalledWith("run-7");
    open.blur();
  },
};

export const NoRuns: Story = {
  args: { content: { state: "ready", unfinished: [], recent: [] } },
  render: (args) => (
    <AgentsAppWindow screen="activity" waitingRunCount={0}>
      <ActivityTab {...args} />
    </AgentsAppWindow>
  ),
};

export const Loading: Story = {
  args: loading,
  render: (args) => (
    <AgentsAppWindow screen="activity" waitingRunCount={0}>
      <ActivityTab {...args} />
    </AgentsAppWindow>
  ),
};

const retry = fn();
export const LoadError: Story = {
  args: { content: { state: "error", onRetry: retry } },
  render: (args) => (
    <AgentsAppWindow screen="activity" waitingRunCount={0}>
      <ActivityTab {...args} />
    </AgentsAppWindow>
  ),
  play: async ({ canvas }) => {
    const alert = within(canvas.getByRole("alert"));
    await expect(alert.getByText("Couldn't load agent runs.")).toBeVisible();
    const button = alert.getByRole("button", { name: "Try again" });
    await userEvent.click(button);
    await expect(retry).toHaveBeenCalled();
    button.blur();
  },
};

const widths: ReadonlyArray<{ width: number; size: ThreadSize }> = [
  { width: 1424, size: "standard" },
  { width: 710, size: "compact" },
  { width: 480, size: "floating" },
];

/** The screen in a main tab (1424), a split tab (710), and a floating tab (480). */
export const Widths: Story = {
  args: { content: { state: "ready", unfinished, recent } },
  render: (args) => (
    <div className="flex items-start gap-4 bg-muted p-4">
      {widths.map(({ width, size }) => (
        <div
          key={width}
          className="h-160 shrink-0 overflow-hidden bg-background"
          style={{ width }}
        >
          <ActivityTab {...args} size={size} />
        </div>
      ))}
    </div>
  ),
};

export const WaitingForTitles: Story = {
  ...Activity,
  args: {
    ...Activity.args,
    content: {
      state: "ready",
      recent: [],
      unfinished: ["Read the draft", "Summarize the draft"].map(
        (promptPreview, i) => ({
          id: `draft-${i}`,
          title: "",
          promptPreview,
          startedAt: i
            ? "2026-12-13T14:05:00+09:00"
            : "2026-12-13T14:03:00+09:00",
          agentName: "Work System",
          location: "# draft",
          state: "running",
          duration: "3s",
        }),
      ),
    },
  },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("button", { name: /^Stop Read the draft / }),
    ).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: /^Stop Summarize the draft / }),
    ).toBeVisible();
  },
};
