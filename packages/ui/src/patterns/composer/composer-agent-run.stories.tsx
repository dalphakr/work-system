import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@work-system/ui/components/ui/collapsible";
import {
  commandRequest,
  fileChangeRequest,
  longWorkLogItems,
  runningItems,
} from "@work-system/ui/patterns/agent/agent.fixtures";
import { ApprovalCard } from "@work-system/ui/patterns/agent/approval-card";
import { WorkLog } from "@work-system/ui/patterns/agent/work-log";
import { DrawerTab, FloatingTabDialog } from "@work-system/ui/shell/tab-frame";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { useEffect, useRef, useState } from "react";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { Composer, type ComposerProps, type ComposerSize } from "./composer";
import type {
  ComposerAgentRun,
  ComposerPendingRequest,
} from "./composer-agent-run";
import { currentIssue, replyPlaceholder } from "./story-data";

const meta = {
  title: "Patterns/Composer/Agent run",
  component: Composer,
  parameters: { layout: "fullscreen" },
  args: {
    placeholder: replyPlaceholder,
    state: "focus",
    contextBar: { context: "thread", currentIssue },
    isPrivate: true,
    privateDisabled: true,
    sendDisabled: true,
  },
} satisfies Meta<typeof Composer>;

export default meta;
type Story = StoryObj<typeof meta>;

const frames: readonly { size: ComposerSize; width: number }[] = [
  { size: "standard", width: 1424 },
  { size: "compact", width: 710 },
  { size: "floating", width: 480 },
];

const file: ComposerPendingRequest = {
  requestId: "file-approval",
  kind: "approval",
  inView: false,
};
const command: ComposerPendingRequest = {
  requestId: "command-approval",
  kind: "approval",
  inView: false,
};
const question: ComposerPendingRequest = {
  requestId: "dashboard-question",
  kind: "question",
  inView: false,
};
const working: ComposerAgentRun = {
  state: "running",
  activity: "Checking the dashboard layout",
};

function RunExample({ agentRun, ...args }: ComposerProps) {
  const [stopped, setStopped] = useState(false);
  return (
    <Composer
      {...args}
      agentRun={
        !stopped && agentRun
          ? {
              ...agentRun,
              onStop: agentRun.deviceName ? undefined : () => setStopped(true),
            }
          : undefined
      }
    />
  );
}

export const Working: Story = {
  args: { agentRun: working },
  render: (args) => <RunExample {...args} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // The Agent reply shows the run. An empty composer offers Stop in place of Send (P-177).
    await expect(canvas.queryByText(/Working/)).toBeNull();
    await expect(canvas.getByRole("button", { name: "Stop" })).toBeEnabled();
    await expect(canvas.queryByRole("button", { name: "Send" })).toBeNull();
  },
};

/** Viewed from another device, the run can't be stopped here, so Send stays. */
export const InactiveDevice: Story = {
  args: { agentRun: { state: "running", deviceName: "Mac mini" } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByRole("button", { name: "Stop" })).toBeNull();
    await expect(canvas.getByRole("button", { name: "Send" })).toBeDisabled();
  },
};

export const WaitingForAnswer: Story = {
  args: {
    agentRun: {
      state: "waiting_input",
      requests: { pending: [question], onReveal: () => {} },
    },
  },
  render: (args) => <RunExample {...args} />,
};

/** An empty, unfocused split reply with the pending question visible in the thread (04 5-2). */
export const VisibleQuestion: Story = {
  args: {
    size: "compact",
    state: "default",
    agentRun: {
      state: "waiting_input",
      requests: {
        pending: [{ ...question, inView: true }],
        onReveal: () => {},
      },
    },
  },
  render: (args) => <RunExample {...args} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // Waiting for an answer still counts as running, so Stop takes Send's place.
    await expect(canvas.getByRole("button", { name: "Stop" })).toBeEnabled();
    await expect(
      canvas.queryByRole("checkbox", { name: "Send to channel" }),
    ).toBeNull();
    await expect(
      canvas.queryByRole("button", { name: /View request/ }),
    ).toBeNull();
  },
};

export const MultipleRequests: Story = {
  args: {
    agentRun: {
      state: "waiting_approval",
      requests: { pending: [command, question, file], onReveal: () => {} },
    },
  },
  render: (args) => (
    <div className="flex flex-col items-start gap-6 overflow-auto bg-sidebar p-4">
      {frames.map(({ size, width }) => (
        <div key={size} data-frame={size} style={{ width }}>
          <RunExample {...args} size={size} />
        </div>
      ))}
    </div>
  ),
};

// The thread observes its own cards, including the collapsed work log.
function RequestThread({
  initiallyOpen = true,
  ...args
}: ComposerProps & { initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const scroller = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState([command, file]);
  const [visibleIds, setVisibleIds] = useState<readonly string[]>([]);
  const [stopped, setStopped] = useState(false);
  useEffect(() => {
    const root = scroller.current;
    if (!open || !root) return;
    const observer = new IntersectionObserver(
      (entries) => {
        setVisibleIds((previous) => {
          const next = new Set(previous);
          for (const entry of entries) {
            const id = entry.target.id;
            if (entry.isIntersecting) next.add(id);
            else next.delete(id);
          }
          return [...next];
        });
      },
      { root },
    );
    for (const el of root.querySelectorAll("[data-request-card]"))
      observer.observe(el);
    return () => observer.disconnect();
  }, [open]);
  function reveal(id: string) {
    setOpen(true);
    requestAnimationFrame(() => {
      const target = scroller.current?.querySelector<HTMLElement>(
        `#${CSS.escape(id)}`,
      );
      target?.scrollIntoView({ block: "center" });
      target?.focus({ preventScroll: true });
    });
  }
  return (
    <div className="flex h-150 w-full max-w-177.5 flex-col overflow-hidden rounded-lg border bg-background">
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto p-4">
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger render={<Button size="sm" variant="ghost" />}>
            Work log
          </CollapsibleTrigger>
          <CollapsibleContent keepMounted>
            <WorkLog items={longWorkLogItems} />
            {pending.map((item) => {
              const resolve = () =>
                setPending((items) =>
                  items.filter((i) => i.requestId !== item.requestId),
                );
              return (
                <section
                  key={item.requestId}
                  id={item.requestId}
                  aria-label={
                    item.requestId === command.requestId
                      ? "Command approval"
                      : "File approval"
                  }
                  data-request-card=""
                  tabIndex={-1}
                  className="my-2 rounded-lg focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <ApprovalCard
                    request={
                      item.requestId === command.requestId
                        ? commandRequest
                        : fileChangeRequest
                    }
                    onDeny={resolve}
                    onAllow={resolve}
                    onAlwaysAllow={resolve}
                  />
                </section>
              );
            })}
          </CollapsibleContent>
        </Collapsible>
      </div>
      <Composer
        {...args}
        size="compact"
        agentRun={
          stopped
            ? undefined
            : {
                state: pending.length ? "waiting_approval" : "running",
                onStop: () => {
                  setStopped(true);
                  setPending([]);
                },
                requests: {
                  pending: pending.map((item) => ({
                    ...item,
                    inView: open && visibleIds.includes(item.requestId),
                  })),
                  onReveal: reveal,
                },
              }
        }
      />
    </div>
  );
}

export const JumpToRequest: Story = {
  render: (args) => <RequestThread {...args} />,
};

export const CollapsedLog: Story = {
  render: (args) => <RequestThread {...args} initiallyOpen={false} />,
};

export const RequestInView: Story = {
  render: (args) => <RequestThread {...args} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      await canvas.findByRole("button", { name: /View (?:\d+ )?requests?/ }),
    );
    await waitFor(() =>
      expect(
        canvas.getByRole("region", { name: "Command approval" }),
      ).toHaveFocus(),
    );
    await waitFor(() =>
      expect(
        canvas.queryByRole("button", { name: /View (?:\d+ )?requests?/ }),
      ).toBeNull(),
    );
  },
};

function NarrowTab({
  args,
  drawer,
}: {
  args: ComposerProps;
  drawer?: boolean;
}) {
  const title = "Dashboard redesign";
  const content = {
    title,
    header: (
      <TabHeader
        layout={drawer ? "drawer" : "narrow"}
        path={["Project A"]}
        current={{ label: title }}
      />
    ),
    footer: <RunExample {...args} size="floating" agentRun={working} />,
    children: (
      <div className="min-h-0 overflow-y-auto p-4">
        <WorkLog items={runningItems} />
      </div>
    ),
  };
  return drawer ? (
    <div className="relative h-180 w-120">
      <DrawerTab {...content} />
    </div>
  ) : (
    <FloatingTabDialog {...content} />
  );
}
export const FloatingAndDrawer: Story = {
  render: (args) => (
    <div className="flex flex-wrap items-start gap-4 bg-sidebar py-4 sm:px-4">
      <NarrowTab args={args} />
      <NarrowTab args={args} drawer />
    </div>
  ),
};
