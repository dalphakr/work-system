import type { Meta, StoryObj } from "@storybook/react-vite";
import * as React from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { Composer } from "./composer";
import {
  ComposerContext,
  type ComposerContextProps,
  type ComposerContextSize,
  ComposerPRStatus,
  ComposerReviewAction,
  type ComposerReviewActionValue,
  ComposerWritingMode,
} from "./composer-context";
import {
  ComposerIssueDueDate,
  ComposerIssuePriority,
  type ComposerIssuePriorityValue,
  ComposerIssueStatus,
  type ComposerIssueStatusValue,
} from "./composer-issue-fields";
import { at, claudeOpus, currentIssue } from "./story-data";

const meta = {
  title: "Patterns/Composer/Composer Context",
  component: ComposerContext,
  args: { context: "issue", size: "default", compose: "thread", currentIssue },
  argTypes: {
    context: {
      control: "inline-radio",
      options: ["channel", "data-channel", "thread", "issue", "pull-request"],
    },
    size: { control: "inline-radio", options: ["default", "small"] },
    compose: { control: "inline-radio", options: ["thread", "issue", "pr"] },
  },
  render: (args) => <ControlledContext {...args} />,
} satisfies Meta<typeof ComposerContext>;

export default meta;
type Story = StoryObj<typeof meta>;

function ControlledContext(props: ComposerContextProps) {
  const [compose, setCompose] = React.useState(props.compose ?? "thread");
  const [writingMode, setWritingMode] = React.useState(
    props.writingMode?.value ?? "write",
  );
  const [priority, setPriority] =
    React.useState<ComposerIssuePriorityValue>("no-priority");
  const [status, setStatus] = React.useState<ComposerIssueStatusValue>("to-do");
  const [dueDate, setDueDate] = React.useState<Date | null>(null);
  const [prStatus, setPRStatus] = React.useState(
    props.prStatus?.value ?? "draft",
  );
  const [reviewAction, setReviewAction] =
    React.useState<ComposerReviewActionValue>(
      props.reviewAction?.value ?? "comment",
    );

  return (
    <ComposerContext
      {...props}
      compose={compose}
      onComposeChange={setCompose}
      writingMode={{
        value: writingMode,
        onValueChange: setWritingMode,
        aiModel: claudeOpus,
      }}
      issueFields={{
        priority,
        onPriorityChange: setPriority,
        status,
        onStatusChange: setStatus,
        dueDate,
        onDueDateChange: setDueDate,
      }}
      prStatus={{ value: prStatus, onValueChange: setPRStatus }}
      reviewAction={{
        ...props.reviewAction,
        value: reviewAction,
        onValueChange: (value) => {
          setReviewAction(value);
          props.reviewAction?.onValueChange?.(value);
        },
      }}
    />
  );
}

export const Playground: Story = {};

function ChannelModes({ tablet = false }: { tablet?: boolean }) {
  const [setup, setSetup] = React.useState(false);
  const [writer, setWriter] = React.useState<"write" | "write-with-ai">(
    "write",
  );
  return (
    <ComposerContext
      context="channel"
      tablet={tablet}
      issueDisabled="Issues can only be created in project channels"
      writingMode={{
        value: writer,
        aiModel: claudeOpus,
        onValueChange: (next) => {
          setWriter(next);
          setSetup(false);
        },
        transcription: setup
          ? { active: true, draft: true, busy: false, help: null }
          : { onSelect: () => setSetup(true) },
      }}
    />
  );
}

export const ChannelWritingModes: Story = {
  render: () => <ChannelModes />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const transcribe = canvas.getByRole("tab", { name: "Transcribe" });
    const write = canvas.getByRole("tab", { name: "Write" });
    write.focus();
    await userEvent.keyboard("{End}");
    await expect(transcribe).toHaveFocus();
    await expect(write).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{Enter}");
    await expect(transcribe).toHaveAttribute("aria-selected", "true");
    await expect(write).toHaveAccessibleDescription("Return to your draft");
    await userEvent.click(write);
    await expect(write).toHaveAttribute("aria-selected", "true");
  },
};

export const ChannelModeFit: Story = {
  render: () => (
    <div data-testid="pane" style={{ width: 390 }}>
      <ChannelModes />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(canvasElement.ownerDocument.body);
    const names = ["Write", "Write with AI", "Transcribe"];
    const labels = names.map((name) => canvas.getByText(name));
    const visible = () => labels.map((label) => label.offsetWidth > 0);
    const write = canvas.getByRole("tab", { name: "Write" });
    const ai = canvas.getByRole("tab", { name: "Write with AI" });
    await waitFor(() => expect(visible()).toEqual([false, false, false]));
    write.focus();
    await userEvent.keyboard("{ArrowRight}");
    await waitFor(() =>
      expect(
        page.getByRole("tooltip", { name: "Write with AI" }),
      ).toBeVisible(),
    );
    await expect(write).toHaveAttribute("aria-selected", "true");
    canvas.getByTestId("pane").style.width = "480px";
    await waitFor(() => expect(visible()).toEqual([true, true, true]));
    await expect(ai).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(visible()).toEqual([false, false, false]));
    await expect(ai).toHaveAttribute("aria-selected", "true");
  },
};

export const TabletWritingModes: Story = {
  render: () => <ChannelModes tablet />,
};

export const ProjectAgentFit: Story = {
  args: { context: "channel", currentIssue: { onClick: fn() } },
  render: ({ currentIssue }) => (
    <div data-testid="project-pane" style={{ width: 314 }}>
      <Composer
        contextBar={{
          context: "channel",
          currentIssue,
          writingMode: {
            value: "write-with-ai",
            transcription: { onSelect: fn() },
            onSetUpAgent: fn(),
          },
        }}
        placeholder="Draft a prompt…"
        sendDisabled
      />
    </div>
  ),
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const page = within(canvasElement.ownerDocument.body);
    const pane = canvas.getByTestId("project-pane");
    const setup = canvas.getByRole("button", { name: "Set up agent" });
    const issue = canvas.getByRole("button", { name: "No current issue" });
    const modes = canvas.getByRole("tablist", { name: "Writing mode" });
    const checkFit = async (width: number, folded: boolean) => {
      pane.style.width = `${width}px`;
      await waitFor(() => {
        expect(issue.hasAttribute("data-folded-issue")).toBe(folded);
        const bounds = issue.getBoundingClientRect();
        if (folded) expect(bounds.width).toBe(28);
        else expect(issue).toHaveTextContent("No current issue");
        const row = modes.getBoundingClientRect();
        const action = setup.getBoundingClientRect();
        expect(bounds.top + bounds.height / 2).toBe(row.top + row.height / 2);
        if (width < 372) {
          expect(action.top - row.bottom).toBe(6);
        } else {
          expect(action.top + action.height / 2).toBe(row.top + row.height / 2);
          expect(bounds.left - action.right).toBeGreaterThanOrEqual(4);
        }
        expect(bounds.right).toBeLessThanOrEqual(
          pane.getBoundingClientRect().right,
        );
      });
    };
    await checkFit(314, true);
    setup.focus();
    await checkFit(371, true);
    await checkFit(372, true);
    await checkFit(314, true);
    await expect(setup).toHaveFocus();
    await userEvent.tab();
    await expect(issue).toHaveFocus();
    await expect(await page.findByRole("tooltip")).toHaveTextContent(
      "No current issue · Link local folder",
    );
    await userEvent.keyboard("{Enter}");
    await expect(args.currentIssue?.onClick).toHaveBeenCalled();
    await checkFit(384, true);
    await checkFit(474, false);
    await checkFit(314, true);
    await expect(issue).toHaveFocus();
  },
};

export const NarrowChannelAgentSetup: Story = {
  args: { context: "channel", currentIssue: undefined },
  render: ProjectAgentFit.render,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const setup = canvas.getByRole("button", { name: "Set up agent" });
    const types = canvas.getByRole("tablist", { name: "Message type" });
    const modes = canvas.getByRole("tablist", { name: "Writing mode" });
    const panel = canvasElement.querySelector('[data-slot="composer-panel"]');
    const context = setup.closest('[data-slot="composer-context"]');
    await waitFor(() => {
      const button = setup.getBoundingClientRect();
      expect(button.height).toBe(28);
      expect(button.left).toBe(types.getBoundingClientRect().left);
      expect(button.top - modes.getBoundingClientRect().bottom).toBe(6);
      expect(panel?.getBoundingClientRect().top).toBe(button.bottom + 8);
      expect(context).toHaveStyle({ boxShadow: "none" });
      expect(panel).toHaveStyle({ boxShadow: "none" });
    });
  },
};

// One row per Figma variant row. Values match the Figma instances.
const contextRows: ReadonlyArray<
  Omit<ComposerContextProps, "size"> & { top: number }
> = [
  {
    top: 0,
    context: "channel",
    compose: "thread",
    writingMode: { value: "write-with-ai", aiModel: claudeOpus },
  },
  { top: 72, context: "channel", compose: "issue" },
  { top: 144, context: "thread", compose: "thread" },
  { top: 216, context: "thread", compose: "issue" },
  { top: 288, context: "issue", compose: "thread" },
  { top: 360, context: "issue", compose: "issue" },
  { top: 432, context: "issue", compose: "pr" },
  {
    top: 504,
    context: "pull-request",
    reviewAction: { value: "request-changes" },
    writingMode: { value: "write-with-ai", aiModel: claudeOpus },
  },
];

const contextColumns: ReadonlyArray<{
  size: ComposerContextSize;
  left: number;
  width: number;
}> = [
  { size: "default", left: 0, width: 1422 },
  { size: "small", left: 1462, width: 480 },
];

/** The Figma Composer Context component set (307:754) at its canvas coordinates. */
export const FigmaVariants: Story = {
  parameters: { layout: "fullscreen" },
  render: () => (
    <div className="relative" style={{ width: 1942, height: 544 }}>
      {contextColumns.flatMap(({ size, left, width }) =>
        contextRows.map(({ top, ...row }) => (
          <div key={size + top} style={at(left, top, width)}>
            <ComposerContext size={size} currentIssue={currentIssue} {...row} />
          </div>
        )),
      )}
    </div>
  ),
};

/** Composer Writing Mode (315:10405). */
export const WritingModes: Story = {
  parameters: { layout: "fullscreen" },
  render: () => (
    <div className="relative" style={{ width: 464, height: 32 }}>
      <ComposerWritingMode style={at(0, 0)} value="write" />
      <ComposerWritingMode
        style={at(106, 0)}
        value="write-with-ai"
        aiModel={claudeOpus}
      />
    </div>
  ),
};

/** Composer PR Status (368:3347). */
export const PRStatuses: Story = {
  name: "PR statuses",
  parameters: { layout: "fullscreen" },
  render: () => (
    <div className="relative" style={{ width: 486, height: 32 }}>
      <div style={at(0, 0)}>
        <ComposerPRStatus value="draft" />
      </div>
      <div style={at(263, 0)}>
        <ComposerPRStatus value="ready-for-review" />
      </div>
    </div>
  ),
};

/** Composer Review Action (352:27467). */
export const ReviewActions: Story = {
  parameters: { layout: "fullscreen" },
  render: () => (
    <div className="relative" style={{ width: 400, height: 32 }}>
      <div style={at(0, 0)}>
        <ComposerReviewAction value="request-changes" />
      </div>
      <div style={at(152, 0)}>
        <ComposerReviewAction value="comment" />
      </div>
      <div style={at(304, 0)}>
        <ComposerReviewAction value="approve" />
      </div>
    </div>
  ),
};

const reviewCases: ReadonlyArray<{
  label: string;
  value: ComposerReviewActionValue;
  commentOnlyReason?: string;
}> = [
  { label: "Open pull request", value: "comment" },
  {
    label: "Your pull request",
    value: "approve",
    commentOnlyReason:
      "You can't approve or request changes on your own pull request",
  },
  {
    label: "Closed or merged pull request",
    value: "request-changes",
    commentOnlyReason:
      "Only comments are available on a closed or merged pull request",
  },
];

const changeVerdict = fn();

/** RV-02 also applies to private review drafts (RV-09), including a previously selected verdict. */
export const ReviewActionAvailability: Story = {
  args: { context: "pull-request", currentIssue: undefined },
  render: (args) => (
    <div className="grid gap-4">
      {reviewCases.map(({ label, value, commentOnlyReason }) => (
        <fieldset key={label}>
          <legend className="text-sm font-medium">{label}</legend>
          <ControlledContext
            {...args}
            reviewAction={{
              value,
              commentOnlyReason,
              onValueChange: changeVerdict,
            }}
          />
        </fieldset>
      ))}
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(canvasElement.ownerDocument.body);
    for (const { label, commentOnlyReason } of reviewCases) {
      const group = within(canvas.getByRole("group", { name: label }));
      const tabs = within(
        group.getByRole("tablist", { name: "Review action" }),
      );
      const comment = tabs.getByRole("tab", {
        name: "Comment",
        selected: true,
      });
      changeVerdict.mockClear();
      await userEvent.click(comment);

      for (const name of ["Approve", "Request changes", "Comment"]) {
        const tab = tabs.getByRole("tab", { name });
        const reason = name === "Comment" ? undefined : commentOnlyReason;
        await userEvent.keyboard("{ArrowRight}");
        await waitFor(() => expect(tab).toHaveFocus());
        await waitFor(() =>
          expect(page.getByRole("tooltip")).toHaveTextContent(reason ?? name),
        );
        await userEvent.keyboard(name === "Request changes" ? " " : "{Enter}");
        await expect(reason ? comment : tab).toHaveAttribute(
          "aria-selected",
          "true",
        );
        if (reason) {
          await expect(tab).toHaveAttribute("aria-disabled", "true");
          await expect(tab).toHaveAccessibleDescription(reason);
          await userEvent.click(tab);
        }
      }

      await expect(changeVerdict.mock.calls).toEqual(
        commentOnlyReason
          ? []
          : [["approve"], ["request-changes"], ["comment"]],
      );
    }
  },
};

const priorityColumns: ReadonlyArray<{
  value: ComposerIssuePriorityValue;
  left: number;
}> = [
  { value: "no-priority", left: 8 },
  { value: "high", left: 244 },
  { value: "medium", left: 480 },
  { value: "low", left: 716 },
];

/** Composer Issue Priority (368:3320) with each menu open. */
export const IssuePriorityMenus: Story = {
  parameters: { layout: "fullscreen" },
  render: () => (
    <div className="relative bg-background" style={{ width: 924, height: 256 }}>
      {priorityColumns.flatMap(({ value, left }) => [
        <div key={`${value}-closed`} style={at(left, 8)}>
          <ComposerIssuePriority value={value} />
        </div>,
        <div key={`${value}-open`} style={at(left, 216)}>
          <ComposerIssuePriority value={value} open />
        </div>,
      ])}
    </div>
  ),
};

const statusCells: ReadonlyArray<{
  value: ComposerIssueStatusValue;
  left: number;
  top: number;
}> = [
  { value: "to-do", left: 128, top: 8 },
  { value: "backlog", left: 348, top: 8 },
  { value: "in-progress", left: 564, top: 8 },
  { value: "need-review", left: 84, top: 368 },
  { value: "completed", left: 329, top: 368 },
  { value: "closed", left: 592, top: 368 },
];

/** Composer Issue Status (368:3329) with each menu open. */
export const IssueStatusMenus: Story = {
  parameters: { layout: "fullscreen" },
  render: () => (
    <div className="relative bg-background" style={{ width: 688, height: 672 }}>
      {statusCells.flatMap(({ value, left, top }) => [
        <div key={`${value}-closed`} style={at(left, top)}>
          <ComposerIssueStatus value={value} />
        </div>,
        <div key={`${value}-open`} style={at(left, top + 264)}>
          <ComposerIssueStatus value={value} open />
        </div>,
      ])}
    </div>
  ),
};

/** Composer Issue Due Date (368:3342) with each calendar open. */
export const IssueDueDatePopovers: Story = {
  parameters: { layout: "fullscreen" },
  render: () => (
    <div className="relative bg-background" style={{ width: 474, height: 429 }}>
      <div style={at(129, 8)}>
        <ComposerIssueDueDate value={null} />
      </div>
      <div style={at(129, 389)}>
        <ComposerIssueDueDate value={null} open />
      </div>
      <div style={at(378, 8)}>
        <ComposerIssueDueDate value={new Date(2026, 10, 27)} />
      </div>
      <div style={at(378, 389)}>
        <ComposerIssueDueDate value={new Date(2026, 10, 27)} open />
      </div>
    </div>
  ),
};
