import type { Meta, StoryObj } from "@storybook/react-vite";
import { AgentReply } from "@work-system/ui/patterns/thread/agent-reply";
import type { ThreadSize } from "@work-system/ui/patterns/thread/thread-parts";
import { expect, fn } from "storybook/test";
import {
  claudeToolRequest,
  commandRequest,
  fileChangeRequest,
  issueStatusChangeRequest,
  publicChangeRequest,
  runningItems,
  twoStepArchiveRequest,
  workSystemReplyRequest,
} from "./agent.fixtures";
import { ApprovalCard } from "./approval-card";
import { WorkLog } from "./work-log";

const meta = {
  title: "Patterns/Agent/Approval Card",
  component: ApprovalCard,
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      // token-check-ignore-next-line: split tab width 710.
      <div className="w-[710px] max-w-full bg-background">
        <Story />
      </div>
    ),
  ],
  args: { request: commandRequest, onDecide: fn() },
  render: (args) => (
    <AgentReply
      size="compact"
      status="waiting_approval"
      duration="12s"
      workLog={<WorkLog items={runningItems.slice(0, 3)} />}
      approval={<ApprovalCard {...args} />}
      onStop={() => {}}
    />
  ),
} satisfies Meta<typeof ApprovalCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** `Run command?` with the command, the folder it runs in, and the Agent's reason. */
export const Command: Story = {};

/** `Edit files outside the workspace?` with the changed file rows. */
export const FileChange: Story = {
  args: { request: fileChangeRequest },
  play: async ({ canvas }) => {
    const name = canvas.getByText("settings.json").getBoundingClientRect();
    const folder = canvas
      .getByText("~/.config/project-a")
      .getBoundingClientRect();
    await expect(folder.top >= name.bottom || folder.left > name.right).toBe(
      true,
    );
    await expect(
      canvas.getByLabelText("What should the agent do instead?"),
    ).toBeVisible();
    const allow = canvas.getByRole("button", { name: "Allow" });
    await expect(allow).toBeEnabled();
    await expect(allow).toHaveAttribute("data-variant", "default");
    const deny = canvas.getByRole("button", { name: "Deny" });
    await expect(deny).toHaveAttribute("data-variant", "outline");
    const label = canvas.getByText("What should the agent do instead?");
    await expect(label.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      deny.getBoundingClientRect().bottom,
    );
    for (const button of [allow, deny]) {
      await expect(button.offsetHeight).toBe(32);
      await expect(button.offsetWidth).toBe(
        button.closest("fieldset")?.clientWidth,
      );
    }
  },
};

/** A change other members will see, such as making a public thread an Issue (v0.1 04, rule 9-5). */
export const PublicChange: Story = { args: { request: publicChangeRequest } };

/** Changing properties of a public Issue shows each old and new value. */
export const IssueUpdate: Story = {
  args: { request: issueStatusChangeRequest },
};

/** A public reply: the action group, what members will read, and the four answers `Allow`, `Allow for this run`, `Always allow`, `Deny` (04 rule 9-5). */
export const WorkSystemReply: Story = {
  args: { request: workSystemReplyRequest, onDecide: fn() },
};

/** The second call of a two-step action shows the Agent's reason under the effect (04 rule 9-15). */
export const TwoStepAction: Story = {
  args: { request: twoStepArchiveRequest, onDecide: fn() },
};

/** A Claude Code built-in tool such as `Read`, headed by the harness. */
export const ClaudeTool: Story = {
  args: {
    request: claudeToolRequest,
    choices: [
      { id: "allow", intent: "allow", label: "Allow", oneTime: true },
      { id: "deny", intent: "deny", label: "Deny" },
    ],
    onDecide: fn(),
  },
};

const widths: ReadonlyArray<{ width: number; size: ThreadSize }> = [
  { width: 1424, size: "standard" },
  { width: 710, size: "compact" },
  { width: 480, size: "floating" },
];

/** Each kind in a main tab (1424), a split tab (710), and a floating tab (480). */
export const Widths: Story = {
  decorators: [(Story) => <Story />],
  render: () => (
    <div className="flex flex-col gap-4 bg-muted p-4">
      {widths.map(({ width, size }) => (
        <div key={width} className="max-w-full bg-background" style={{ width }}>
          {[
            commandRequest,
            fileChangeRequest,
            publicChangeRequest,
            twoStepArchiveRequest,
          ].map((request, index) => (
            <AgentReply
              key={index}
              size={size}
              status="waiting_approval"
              duration="12s"
              approval={<ApprovalCard request={request} onDecide={() => {}} />}
              onStop={() => {}}
            />
          ))}
        </div>
      ))}
    </div>
  ),
};

export const LocalRequests: Story = {
  render: () => (
    <div className="flex flex-col gap-2">
      {["draft", "archive"].map((folder, index) => (
        <ApprovalCard
          key={folder}
          id={folder}
          request={{
            type: "local",
            target:
              "/projects/acme/shared/resources/workspace-for-the-design-review/documents/notes/" +
              folder +
              "/review.md",
          }}
          choices={[
            {
              id: "allow",
              intent: "allow",
              label: "Allow once",
              oneTime: true,
            },
            { id: "session", intent: "allow", label: "Allow for this session" },
            { id: "deny", intent: "deny", label: "Deny" },
          ]}
          sendError={index === 0 ? "The device is offline." : undefined}
          onRetry={fn()}
          onDecide={fn()}
        />
      ))}
    </div>
  ),
  play: async ({ canvas, canvasElement }) => {
    const groups = canvasElement.querySelectorAll("fieldset");
    await expect(groups).toHaveLength(2);
    for (const group of groups) {
      const buttons = Array.from(group.querySelectorAll("button"));
      await expect(buttons.map((button) => button.textContent)).toEqual([
        "Allow once",
        "Allow for this session",
        "Deny",
      ]);
      await expect(buttons.map((button) => button.dataset.variant)).toEqual([
        "default",
        "outline",
        "outline",
      ]);
    }
    await expect(
      canvas.getByRole("button", { name: "Try again" }),
    ).toHaveAttribute("data-variant", "outline");
  },
};
