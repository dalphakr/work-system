import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@work-system/ui/components/ui/tabs";
import { Composer } from "@work-system/ui/patterns/composer/composer";
import { ImageFileView } from "@work-system/ui/patterns/files/file-views";
import { AgentReply } from "@work-system/ui/patterns/thread/agent-reply";
import { RootPost } from "@work-system/ui/patterns/thread/root-post";
import { jinsu } from "@work-system/ui/patterns/thread/thread.fixtures";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import { threadContextBar } from "@work-system/ui/screens/thread/reference-window.fixtures";
import { ThreadScreen } from "@work-system/ui/screens/thread/thread-screen";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { type ReactNode, useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";
import type { AgentTodoStep } from "./extended-work";
import { PlanRequestCard, type PlanRequestDecision } from "./plan-request";
import type { RequestMetadata } from "./request-frame";
import {
  WorkLog,
  type WorkLogImageItem,
  type WorkLogWebSearchItem,
} from "./work-log";

const meta = { title: "Patterns/Agent/Extended work" } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const screenshot = new URL(
  "../../../../../apps/web/browser/screenshots/landscape-split.png",
  import.meta.url,
).href;
const imageName = "landscape-split.png";
const imageAlt =
  "The general channel beside its open account invitation thread in Work System.";
const capture: WorkLogImageItem = {
  id: "layout-capture",
  type: "image",
  kind: "view",
  src: screenshot,
  name: imageName,
  alt: imageAlt,
};
const truncatedPageUrl = "https://www.w3.org/TR/mediaqueries-";
const truncatedSourceUrl = "https://www.w3.org";
const search: WorkLogWebSearchItem = {
  id: "layout-search",
  type: "web-search",
  query: "mobile dashboard reflow",
  openedPages: [
    {
      title: "Understanding Reflow",
      url: "https://www.w3.org/WAI/WCAG22/Understanding/reflow.html",
    },
    {
      title: "Layout notes on the execution device",
      url: "file:///docs/layout-notes.md",
    },
    {
      title: "Media Queries Level 5",
      url: truncatedPageUrl,
      urlTruncated: true,
    },
  ],
  sources: [
    {
      title: "CSS Grid Layout",
      url: "https://www.w3.org/TR/css-grid-2/",
      urlTruncated: false,
    },
    { url: truncatedSourceUrl, urlTruncated: true },
  ],
};
const tasks: readonly AgentTodoStep[] = [
  {
    id: "inspect",
    step: "Review the existing dashboard layout",
    status: "completed",
  },
  {
    id: "columns",
    step: "Stack the dashboard columns on mobile",
    status: "in-progress",
  },
  { id: "verify", step: "Verify the narrow layout", status: "pending" },
];

function RunThread({
  size,
  prompt,
  replies,
  children,
  controls,
}: {
  size: ThreadSize;
  prompt: string;
  replies: number;
  children: ReactNode;
  controls?: ReactNode;
}) {
  return (
    <div className="flex h-dvh min-w-0 flex-col bg-background">
      <ThreadScreen
        className="flex-1"
        header={
          <TabHeader
            layout={size === "floating" ? "drawer" : "wide"}
            path={["Project A", "# general"]}
            current={{ label: "Thread" }}
          />
        }
        rootPost={
          <RootPost
            size={size}
            author={jinsu}
            timestamp="10:40 AM"
            withAgent
            status="private"
            sectionCounts={{ replies, shares: 0, issues: 0, files: 0 }}
          >
            <p>{prompt}</p>
          </RootPost>
        }
        composer={
          <Composer
            size={size}
            contextBar={threadContextBar}
            placeholder="Reply..."
            isPrivate
            privateDisabled
          />
        }
      >
        {children}
      </ThreadScreen>
      {controls && <div className="shrink-0 border-t p-2">{controls}</div>}
    </div>
  );
}

const planPrompt = "Plan the mobile dashboard redesign for PRA-001.";

function PlanReviewExample({ size = "standard" }: { size?: ThreadSize }) {
  const [history, setHistory] = useState<PlanRequestDecision[]>([]);
  const started = history.at(-1)?.action === "start";
  const revisions = started ? history : [...history, undefined];

  function respond(decision: PlanRequestDecision) {
    setHistory((previous) =>
      previous.at(-1)?.action === "start" ||
      previous.length + 1 !== decision.version
        ? previous
        : [...previous, decision],
    );
  }

  return (
    <RunThread
      size={size}
      prompt={planPrompt}
      replies={revisions.length + Number(started)}
    >
      {revisions.map((decision, index) => {
        const version = index + 1;
        const review = (
          <PlanRequestCard
            id={`dashboard-plan-${version}`}
            version={version}
            isLatest={version === revisions.length}
            source="Codex"
            status={decision ? "answered" : "pending"}
            respondedAt={decision && "10:42 AM"}
            record={
              decision && (
                <div className="text-sm">
                  <p className="font-medium">
                    {decision.action === "start"
                      ? "Started implementation"
                      : "Continued planning"}
                  </p>
                  {decision.action === "continue" && (
                    <p className="whitespace-pre-wrap wrap-anywhere">
                      {decision.feedback}
                    </p>
                  )}
                </div>
              )
            }
            onDecide={respond}
          >
            <h3>Redesign the client dashboard for mobile</h3>
            <p>
              Update the dashboard for <strong>PRA-001</strong>.
            </p>
            <ol>
              <li>
                Review the layout in <code>src/dashboard</code>.
              </li>
              <li>
                Stack the columns and verify that each action stays visible.
              </li>
              {history
                .slice(0, index)
                .map(
                  (prior) =>
                    prior.action === "continue" && (
                      <li key={prior.version}>{prior.feedback}</li>
                    ),
                )}
            </ol>
          </PlanRequestCard>
        );
        return (
          <AgentReply
            key={version}
            runId={`planning-turn-${version}`}
            size={size}
            status="completed"
            duration="1m 44s"
            items={[search]}
            planReview={review}
          />
        );
      })}
      {started && (
        <AgentReply
          runId="implementation-turn"
          size={size}
          status="running"
          duration="3s"
          tasks={tasks}
          items={[
            {
              id: "inspect-dashboard",
              type: "command",
              command: "git diff --stat",
            },
          ]}
        />
      )}
    </RunThread>
  );
}

export const ReviewPlan: Story = {
  parameters: { layout: "fullscreen" },
  globals: { viewport: { value: "wide" } },
  render: () => <PlanReviewExample />,
};

export const ReviseAndStart: Story = {
  ...ReviewPlan,
  globals: { viewport: { value: "narrow" } },
  render: () => <PlanReviewExample size="floating" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const original = within(
      canvas.getByRole("region", { name: /Review plan.*Version 1/ }),
    );
    const feedback = original.getByRole("textbox", {
      name: "What should change?",
    });
    const send = original.getByRole("button", { name: "Continue planning" });
    await userEvent.type(feedback, "   ");
    await expect(send).toBeDisabled();
    await userEvent.type(feedback, "Check keyboard navigation.");
    await userEvent.click(send);
    await userEvent.click(
      original.getByText("Answered", { selector: "summary" }),
    );
    await expect(
      original.getByText("Check keyboard navigation."),
    ).toBeVisible();
    await expect(
      original.queryByRole("button", { name: "Start implementation" }),
    ).toBeNull();
    const revised = within(
      canvas.getByRole("region", { name: /Review plan.*Version 2/ }),
    );
    const start = revised.getByRole("button", { name: "Start implementation" });
    start.focus();
    await userEvent.keyboard("{Enter}");
    await expect(revised.queryByRole("textbox")).toBeNull();
    await expect(
      canvas.getByRole("region", { name: "To-do list" }),
    ).toBeVisible();
    await userEvent.click(
      revised.getByText("Answered", { selector: "summary" }),
    );
    await expect(revised.getByText("Started implementation")).toBeVisible();
  },
};

const inactiveDecision = fn<(decision: PlanRequestDecision) => void>();

function InactivePlansExample() {
  const states: readonly (RequestMetadata & {
    id: string;
    isLatest?: boolean;
  })[] = [
    { id: "superseded", isLatest: false },
    { id: "canceled", status: "canceled" },
    { id: "other-device", status: "other-device", deviceName: "Mac mini" },
    { id: "sending", sending: true },
    {
      id: "unconfirmed",
      sendError: "Checking the request on the execution device.",
    },
  ];
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {states.map((state) => (
        <PlanRequestCard
          key={state.id}
          {...state}
          version={1}
          source="Codex"
          onDecide={inactiveDecision}
        >
          <p>Stack the dashboard columns on mobile.</p>
        </PlanRequestCard>
      ))}
    </div>
  );
}

export const InactivePlans: Story = {
  render: () => <InactivePlansExample />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText("Request expired")).toBeVisible();
    await expect(canvas.getByText("Request canceled")).toBeVisible();
    await expect(canvas.getByText("Respond on Mac mini.")).toBeVisible();
    await expect(canvas.getByText("Sending…")).toBeVisible();
    await expect(
      canvas.getByText("Couldn't send your response."),
    ).toBeVisible();
    for (const button of canvasElement.querySelectorAll("button")) {
      await expect(button).toBeDisabled();
    }
    await expect(inactiveDecision).not.toHaveBeenCalled();
  },
};

function TaskProgressExample({
  initiallyComplete = false,
}: {
  initiallyComplete?: boolean;
}) {
  const [done, setDone] = useState(initiallyComplete ? tasks.length : 1);
  const finished = done === tasks.length;
  const snapshot = tasks.map(
    (task, index): AgentTodoStep => ({
      ...task,
      status:
        index < done ? "completed" : index === done ? "in-progress" : "pending",
    }),
  );
  return (
    <RunThread
      size="compact"
      replies={1}
      prompt="Implement the mobile dashboard layout for PRA-001."
      controls={
        !finished && (
          <Button size="xs" variant="outline" onClick={() => setDone(done + 1)}>
            Simulate next task update
          </Button>
        )
      }
    >
      <AgentReply
        runId="dashboard-layout"
        size="compact"
        status={finished ? "completed" : "running"}
        duration={finished ? "1m 44s" : "42s"}
        tasks={snapshot}
        activity={snapshot[done]?.step}
        items={[search]}
      >
        {finished && <p>The dashboard fits the narrow layout.</p>}
      </AgentReply>
    </RunThread>
  );
}

export const TasksDuringRun: Story = {
  parameters: { layout: "fullscreen" },
  globals: { viewport: { value: "medium" } },
  render: () => <TaskProgressExample />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const list = within(canvas.getByRole("region", { name: "To-do list" }));
    const log = canvas.getByRole("button", { name: /Working for 42s/ });
    await userEvent.click(log);
    await expect(log).toHaveAttribute("aria-expanded", "false");
    await expect(
      list.getByText("Stack the dashboard columns on mobile"),
    ).toBeVisible();
    await userEvent.click(
      canvas.getByRole("button", { name: "Simulate next task update" }),
    );
    await expect(list.getByText("2 of 3 completed")).toBeVisible();
    await expect(
      list.getByRole("listitem", { current: "step" }),
    ).toHaveTextContent("Verify the narrow layout");
    await expect(list.getAllByRole("listitem")).toHaveLength(3);
  },
};

export const ArchivedTasks: Story = {
  ...TasksDuringRun,
  render: () => <TaskProgressExample initiallyComplete />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const log = canvas.getByRole("button", { name: "Worked for 1m 44s" });
    await expect(log).toHaveAttribute("aria-expanded", "false");
    await expect(
      canvas.queryByRole("region", { name: "To-do list" }),
    ).toBeNull();
    await userEvent.click(log);
    await expect(canvas.getByText("3 of 3 completed")).toBeVisible();
  },
};

export const DraftingPlan: Story = {
  parameters: { layout: "fullscreen" },
  globals: { viewport: { value: "medium" } },
  render: () => (
    <RunThread size="compact" prompt={planPrompt} replies={1}>
      <AgentReply
        runId="plan-draft"
        status="running"
        size="compact"
        duration="12s"
        items={[
          {
            id: "dashboard-plan",
            type: "plan",
            streaming: true,
            content: (
              <>
                <h3>Redesign the client dashboard for mobile</h3>
                <ol>
                  <li>
                    Review the layout in <code>src/dashboard</code>.
                  </li>
                </ol>
              </>
            ),
          },
        ]}
      />
    </RunThread>
  ),
};

export const WebSearch: Story = {
  render: () => <WorkLog items={[search]} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      canvas.getByRole("button", {
        name: "Web search for mobile dashboard reflow",
      }),
    );
    const pages = within(canvas.getByRole("list", { name: "Opened pages" }));
    await expect(
      pages.getByRole("link", { name: /Understanding Reflow/ }),
    ).toHaveAttribute(
      "href",
      "https://www.w3.org/WAI/WCAG22/Understanding/reflow.html",
    );
    await expect(
      pages.getByText("Layout notes on the execution device"),
    ).toBeVisible();
    await expect(
      pages.queryByRole("link", { name: /Layout notes/ }),
    ).toBeNull();
    await expect(pages.getByText("Media Queries Level 5")).toBeVisible();
    await expect(pages.getByText(truncatedPageUrl)).toBeVisible();
    await expect(pages.getAllByRole("link")).toHaveLength(1);
    const sources = within(canvas.getByRole("list", { name: "Sources" }));
    await expect(
      sources.getByRole("link", { name: /CSS Grid Layout/ }),
    ).toHaveAttribute("href", "https://www.w3.org/TR/css-grid-2/");
    await expect(sources.getByText(truncatedSourceUrl)).toBeVisible();
    await expect(sources.getAllByRole("link")).toHaveLength(1);
  },
};

export const Subagents: Story = {
  render: () => (
    <WorkLog
      items={[
        {
          id: "layout-reviewer",
          type: "subagent",
          name: "Layout reviewer",
          status: "Running",
          items: [
            {
              id: "review-layout",
              type: "command",
              command: "git diff --stat",
              exitCode: 0,
              output: "1 file changed, 12 insertions(+)",
            },
          ],
        },
        {
          id: "accessibility-reviewer",
          type: "subagent",
          name: "Accessibility reviewer",
          status: "Completed",
          result: "The dashboard actions retain their reading order.",
        },
      ]}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByText("The dashboard actions retain their reading order."),
    ).toBeVisible();
    const reviewer = canvas.getByRole("button", {
      name: /Layout reviewer Running/,
    });
    await userEvent.click(reviewer);
    await expect(
      canvas.getByRole("button", { name: /git diff --stat/ }),
    ).toBeVisible();
    await userEvent.click(reviewer);
    await expect(reviewer).toHaveAttribute("aria-expanded", "false");
  },
};

function ImageTabsExample({ kind }: Pick<WorkLogImageItem, "kind">) {
  const [fileOpen, setFileOpen] = useState(false);
  const [tab, setTab] = useState("log");
  return (
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList aria-label="Open tabs">
        <TabsTrigger value="log">Work log</TabsTrigger>
        {fileOpen && <TabsTrigger value="file">{imageName}</TabsTrigger>}
      </TabsList>
      <TabsContent value="log">
        <WorkLog
          items={[
            {
              ...capture,
              kind,
              onOpen: () => {
                setFileOpen(true);
                setTab("file");
              },
            },
          ]}
        />
      </TabsContent>
      {fileOpen && (
        <TabsContent value="file">
          <ImageFileView
            src={screenshot}
            name={imageName}
            width={1728}
            height={1084}
            size={72547}
          />
        </TabsContent>
      )}
    </Tabs>
  );
}

export const GeneratedImage: Story = {
  render: () => <ImageTabsExample kind="generation" />,
};

export const ViewedImage: Story = {
  render: () => <ImageTabsExample kind="view" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("img", { name: imageAlt })).toBeVisible();
    const open = canvas.getByRole("button", {
      name: `Open ${imageName} in file tab`,
    });
    open.focus();
    await userEvent.keyboard("{Enter}");
    await expect(canvas.getByRole("tab", { name: imageName })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(canvas.getByRole("img", { name: imageName })).toBeVisible();
    await userEvent.click(canvas.getByRole("tab", { name: "Work log" }));
    await expect(canvas.getByRole("img", { name: imageAlt })).toBeVisible();
  },
};

export const ImagesOnAnotherDevice: Story = {
  globals: { viewport: { value: "narrow" } },
  render: () => (
    <WorkLog
      items={[
        { ...capture, kind: "generation", deviceName: "Mac mini" },
        {
          id: "local-mobile-capture",
          type: "image",
          kind: "view",
          name: "dashboard-mobile.png",
          alt: "Mobile dashboard",
          deviceName: "Mac mini",
        },
      ]}
    />
  ),
};
