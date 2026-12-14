import type { Meta, StoryObj } from "@storybook/react-vite";
import { MarkdownEditor } from "@work-system/editor";
import { formatExactDateTime } from "@work-system/ui/lib/date-time";
import { CurrentIssueMenuContent } from "@work-system/ui/patterns/project/current-issue-menu";
import * as React from "react";
import { expect, fn, userEvent, within } from "storybook/test";
import {
  Composer,
  type ComposerProps,
  type ComposerSendKey,
  type ComposerSize,
  type ComposerState,
} from "./composer";
import type {
  ComposerComposeValue,
  ComposerPRStatusValue,
  ComposerReviewActionValue,
  ComposerWritingModeValue,
} from "./composer-context";
import type {
  ComposerIssuePriorityValue,
  ComposerIssueStatusValue,
} from "./composer-issue-fields";
import {
  ComposerAttachmentLoading,
  ComposerDropOverlay,
  ComposerUpload,
  ComposerUploadList,
} from "./composer-uploads";
import {
  at,
  channelPlaceholder,
  claudeOpus,
  currentIssue,
  replyPlaceholder,
  sampleInputText,
  sharedThread,
} from "./story-data";

// Keeps every value in React state so the controls behave as they will in the app.
function ControlledComposer(props: ComposerProps) {
  const [isPrivate, setIsPrivate] = React.useState(props.isPrivate ?? false);
  const [sendToChannel, setSendToChannel] = React.useState(
    props.sendToChannel ?? false,
  );
  const [compose, setCompose] = React.useState<ComposerComposeValue>(
    props.contextBar.compose ?? "thread",
  );
  const [writingMode, setWritingMode] =
    React.useState<ComposerWritingModeValue>(
      props.contextBar.writingMode?.value ?? "write",
    );
  const [priority, setPriority] =
    React.useState<ComposerIssuePriorityValue>("no-priority");
  const [status, setStatus] = React.useState<ComposerIssueStatusValue>("to-do");
  const [dueDate, setDueDate] = React.useState<Date | null>(null);
  const [prStatus, setPRStatus] =
    React.useState<ComposerPRStatusValue>("draft");
  const [reviewAction, setReviewAction] =
    React.useState<ComposerReviewActionValue>("comment");
  const [harness, setHarness] = React.useState(claudeOpus.harness.value);
  const [model, setModel] = React.useState(claudeOpus.model.value);
  const [effort, setEffort] = React.useState(
    claudeOpus.reasoningEffort?.value ?? "",
  );
  const [sendKey, setSendKey] = React.useState<ComposerSendKey>("enter");
  const [attached, setAttached] = React.useState(props.sharedThread);
  const [quote, setQuote] = React.useState(props.quote);

  return (
    <Composer
      {...props}
      isPrivate={isPrivate}
      onPrivateChange={setIsPrivate}
      sendToChannel={sendToChannel}
      onSendToChannelChange={setSendToChannel}
      sendKey={sendKey}
      onSendKeyChange={setSendKey}
      sharedThread={attached}
      onRemoveSharedThread={() => setAttached(undefined)}
      quote={quote}
      onRemoveQuote={() => setQuote(undefined)}
      contextBar={{
        ...props.contextBar,
        compose,
        onComposeChange: setCompose,
        writingMode: {
          value: writingMode,
          onValueChange: setWritingMode,
          aiModel: {
            ...claudeOpus,
            harness: {
              ...claudeOpus.harness,
              value: harness,
              onValueChange: setHarness,
            },
            model: {
              ...claudeOpus.model,
              value: model,
              onValueChange: setModel,
            },
            reasoningEffort: claudeOpus.reasoningEffort && {
              ...claudeOpus.reasoningEffort,
              value: effort,
              onValueChange: setEffort,
            },
          },
        },
        issueFields: {
          priority,
          onPriorityChange: setPriority,
          status,
          onStatusChange: setStatus,
          dueDate,
          onDueDateChange: setDueDate,
        },
        prStatus: { value: prStatus, onValueChange: setPRStatus },
        reviewAction: { value: reviewAction, onValueChange: setReviewAction },
      }}
    />
  );
}

const meta = {
  title: "Patterns/Composer/Composer",
  component: Composer,
  args: {
    size: "standard",
    state: "focus",
    placeholder: channelPlaceholder,
    inputText: "",
    contextBar: { context: "channel", currentIssue },
  },
  argTypes: {
    size: {
      control: "inline-radio",
      options: ["standard", "compact", "floating"],
    },
    state: { control: "inline-radio", options: ["default", "focus"] },
  },
  render: (args) => <ControlledComposer {...args} />,
} satisfies Meta<typeof Composer>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Playground: Story = {};

export const Default: Story = { args: { state: "default" } };

export const Focus: Story = { args: { state: "focus" } };

export const Filled: Story = {
  args: { state: "focus", inputText: sampleInputText },
};

const dataChannelArgs = {
  size: "floating",
  placeholder: "Comment on customers",
  contextBar: { context: "data-channel" },
  showSendToChannel: false,
} satisfies Partial<ComposerProps>;

export const DataChannelRestrictions: Story = {
  args: dataChannelArgs,
  play: async ({ canvasElement }) => {
    const tabs = within(canvasElement);
    await expect(tabs.getByRole("tab", { name: "PR" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    const issue = tabs.getByRole("tab", { name: "Issue" });
    await userEvent.hover(issue);
    await expect(
      await within(canvasElement.ownerDocument.body).findByRole("tooltip"),
    ).toHaveTextContent(
      "Issues belong to a project. Share this thread to a project channel to make it an issue.",
    );
  },
};

function RowCommentDraft(props: ComposerProps) {
  const [pinned, setPinned] = React.useState(true);
  const [draft, setDraft] = React.useState("");
  return (
    <ControlledComposer
      {...props}
      rowAnchor={
        pinned
          ? {
              table: "customers",
              primaryKey: "1",
              onRemove: () => setPinned(false),
            }
          : undefined
      }
      editor={
        <MarkdownEditor
          layout="message"
          ariaLabel={props.placeholder}
          placeholder={props.placeholder}
          value={draft}
          onChange={setDraft}
        />
      }
    />
  );
}

export const DataRowComment: Story = {
  args: dataChannelArgs,
  render: (args) => <RowCommentDraft {...args} />,
};

export const Reply: Story = {
  args: {
    state: "focus",
    sendDisabled: true,
    placeholder: replyPlaceholder,
    contextBar: { context: "thread", currentIssue },
  },
};

/** Write with AI checks and locks Private. Each step of the model path opens a menu. */
export const WriteWithAI: Story = {
  name: "Write with AI",
  args: {
    inputText: "Do something.",
    showSendToChannel: false,
    contextBar: {
      context: "channel",
      writingMode: { value: "write-with-ai" },
      currentIssue,
    },
  },
};

/** Open a model step from the keyboard, with the current model selected (P-036, P-112). */
export const ModelMenu: Story = {
  args: WriteWithAI.args,
  play: async ({ canvasElement }) => {
    const path = within(canvasElement).getByRole("navigation", {
      name: "AI model",
    });
    const trigger = within(path).getByRole("button", {
      name: claudeOpus.model.value,
    });
    trigger.focus();
    await userEvent.keyboard("{Enter}");
    const menu = await within(canvasElement.ownerDocument.body).findByRole(
      "menu",
    );
    await expect(
      within(menu).getByRole("menuitemradio", { name: claudeOpus.model.value }),
    ).toBeChecked();
  },
};

/** 01 I-12: each send key option says on its second line how to start a new line. */
export const SendOptions: Story = {
  args: { state: "focus" },
  play: async ({ canvasElement }) => {
    const trigger = within(canvasElement).getByRole("button", {
      name: "Send options",
    });
    await userEvent.click(trigger);
    const menu = await within(canvasElement.ownerDocument.body).findByRole(
      "menu",
    );
    const enter = within(menu).getByRole("menuitemradio", {
      name: "Enter to send",
    });
    await expect(enter).toBeChecked();
    await expect(enter).toHaveAccessibleDescription(
      "Shift+Enter for a new line",
    );
    await expect(
      within(menu).getByRole("menuitemradio", { name: "⌘Enter to send" }),
    ).toHaveAccessibleDescription("Enter for a new line");
  },
};

/**
 * 01 I-18: attachments without a placeholder sit above the field with their progress, failure,
 * or expiry, and the send button waits for them with a Tooltip.
 */
export const Uploads: Story = {
  args: {
    inputText: "Here are the drafts from this morning's review.",
    sendDisabledReason: "Wait for uploads to finish",
    uploads: (
      <ComposerUploadList>
        <li>
          <ComposerUpload
            name="dashboard-redesign-v3.fig"
            size={8_400_000}
            state="uploading"
            progress={0.42}
          />
        </li>
        <li>
          <ComposerUpload
            name="mobile-walkthrough.mov"
            size={48_000_000}
            state="uploading"
          />
        </li>
        <li>
          <ComposerUpload
            name="weekly-metrics-january-8-final-with-comments-from-the-design-review.xlsx"
            size={2_100_000}
            state="failed"
          />
        </li>
        <li>
          <ComposerUpload
            name="client-notes.pdf"
            size={120_000}
            state="expired"
          />
        </li>
      </ComposerUploadList>
    ),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("alert")).toHaveTextContent(
      "Couldn't upload.",
    );
    const send = canvas.getByRole("button", { name: "Send" });
    await expect(send).toHaveAttribute("aria-disabled", "true");
    await userEvent.hover(send);
    await expect(
      await within(document.body).findByRole("tooltip"),
    ).toHaveTextContent("Wait for uploads to finish");
  },
};

/** 01 I-17: files dragged over the frame that holds the composer. */
export const DropFiles: Story = {
  render: (args) => (
    <div className="relative flex h-120 flex-col justify-end rounded-xl border bg-background">
      <ControlledComposer {...args} />
      <ComposerDropOverlay />
    </div>
  ),
};

/** No registered local Agent: `Set up agent` takes the place of the model path (v0.1 04, rule 1-9). */
export const SetUpAgent: Story = {
  render: (args) => (
    <Composer
      {...args}
      inputText="Do something."
      sendDisabled
      showSendToChannel={false}
      contextBar={{
        context: "channel",
        writingMode: { value: "write-with-ai", onSetUpAgent: fn() },
        currentIssue,
      }}
    />
  ),
};

/** With the local runtime disconnected the unavailable action has a reason above the tools (04 2-4). */
export const RuntimeDisconnected: Story = {
  args: {
    inputText: "Write a fixture release note.",
    contextBar: {
      context: "channel",
      writingMode: { value: "write-with-ai" },
      currentIssue: { runtimeDisconnected: true },
    },
    showSendToChannel: false,
    sendDisabled: true,
    notice: { message: "Restart Work System and try again." },
  },
  render: (args) => <Composer {...args} />,
};

/** Direct messages and the chat with yourself can't create an Issue (v0.1 05, DM-10). */
export const DirectMessage: Story = {
  args: {
    placeholder: "Message Anna",
    showSendToChannel: false,
    sendDisabled: true,
    contextBar: { context: "channel", issueDisabled: true },
  },
};

/** A workspace channel can't create an Issue and says why on the Issue tab (v0.1 03). */
export const WorkspaceChannel: Story = {
  args: {
    contextBar: {
      context: "channel",
      issueDisabled: "Issues can only be created in project channels",
    },
  },
};

/** A comment on selected text in a file quotes it above the field until `x` removes it (v0.1 06, FA-02). */
export const Quote: Story = {
  args: {
    placeholder: "Comment on README.md",
    quote: {
      text: "Run pnpm install, then pnpm --filter @work-system/web dev to start the web app on a free port.",
    },
  },
};

/** The current issue button opens its menu (v0.1 03, 현재 Issue 버튼). This Issue thread isn't the current issue. */
export const CurrentIssueMenu: Story = {
  args: {
    placeholder: replyPlaceholder,
    contextBar: {
      context: "issue",
      currentIssue: {
        ...currentIssue,
        menu: (
          <CurrentIssueMenuContent
            threadIssueId="PRA-004"
            currentIssueId={currentIssue.id}
          />
        ),
      },
    },
  },
};

/** The project has no current issue. */
export const NoCurrentIssue: Story = {
  args: {
    placeholder: replyPlaceholder,
    contextBar: {
      context: "issue",
      currentIssue: {
        menu: <CurrentIssueMenuContent threadIssueId="PRA-004" />,
      },
    },
  },
};

/** With a linked folder and no current issue the button shows the checked-out branch (P-058, 04 7-3). */
export const NoCurrentIssueOnBranch: Story = {
  args: {
    placeholder: replyPlaceholder,
    contextBar: {
      context: "issue",
      currentIssue: {
        branch: "main",
        menu: <CurrentIssueMenuContent threadIssueId="PRA-004" />,
      },
    },
  },
};

/** With the local runtime disconnected the button is off and says why in a Tooltip (v0.1 03, LF-02). */
export const CurrentIssueRuntimeDisconnected: Story = {
  args: {
    contextBar: {
      context: "channel",
      currentIssue: { runtimeDisconnected: true },
    },
  },
};

/** A condition for sending is not met (v0.1 04, rule 2-4). */
export const SendBlocked: Story = {
  render: (args) => (
    <Composer
      {...args}
      inputText="Do something."
      sendDisabled
      notice={{
        message: "Link a local folder for Project A to use Write with AI here.",
        action: { label: "Link folder", onClick: () => {} },
      }}
      contextBar={{
        context: "channel",
        writingMode: { value: "write-with-ai", aiModel: claudeOpus },
        currentIssue,
      }}
    />
  ),
};
/** A notice whose action retries a failed step shows the `rotate-cw` icon (P-243, P-257). */
export const NoticeTryAgain: Story = {
  args: {
    notice: {
      message:
        "Couldn't generate a description. The workspace model isn't set.",
      action: { label: "Try again", onClick: fn() },
    },
  },
};

/** A thread shared into this channel, before the post is sent. The card can be removed. */
export const SharedThread: Story = {
  args: {
    state: "default",
    inputText: "Let's continue this here.",
    sharedThread,
  },
};

const sharedThreadExactTime = formatExactDateTime(new Date(2024, 0, 9, 15, 42));

export const SharedThreadTimestamp: Story = {
  args: {
    ...SharedThread.args,
    sharedThread: { ...sharedThread, postedAtTitle: sharedThreadExactTime },
    onSend: fn(),
  },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const page = within(canvasElement.ownerDocument.body);
    const time = canvas.getByText(sharedThread.postedAt);
    await userEvent.click(canvas.getByRole("button", { name: "Send" }));
    await expect(args.onSend).toHaveBeenCalledTimes(1);
    canvas.getByRole("button", { name: "Remove shared thread" }).focus();
    await userEvent.tab({ shift: true });
    await expect(time).toHaveFocus();
    await expect(await page.findByRole("tooltip")).toHaveTextContent(
      sharedThreadExactTime,
    );
    await expect(time).toHaveAccessibleDescription(sharedThreadExactTime);
  },
};

/** In the share dialog the card is the thing being shared, and a shared thread is always public. */
export const SharedThreadInShareDialog: Story = {
  render: (args) => (
    <Composer
      {...args}
      state="default"
      inputText="Let's continue this here."
      sharedThread={sharedThread}
      showPrivate={false}
      showSendToChannel={false}
    />
  ),
};

/** The share dialog while sharing: the send button shows a Spinner and can't be pressed again. */
export const SharedThreadSending: Story = {
  render: (args) => (
    <Composer
      {...args}
      state="default"
      inputText="Let's continue this here."
      sharedThread={sharedThread}
      showPrivate={false}
      showSendToChannel={false}
      sending
    />
  ),
  play: async ({ canvasElement }) => {
    const send = within(canvasElement).getByRole("button", { name: "Send" });
    await expect(send).toBeDisabled();
    await expect(send).toHaveAttribute("aria-busy", "true");
  },
};

/** A dialog names the send button after what it does (08 DC-11 `Create issue in project`). */
export const SendLabel: Story = {
  render: (args) => {
    const [sending, setSending] = React.useState(false);
    return (
      <Composer
        {...args}
        state="default"
        inputText="Let's continue this here."
        sharedThread={sharedThread}
        showPrivate={false}
        showSendToChannel={false}
        sendLabel="Create issue"
        sending={sending}
        onSend={() => setSending(true)}
      />
    );
  },
  play: async ({ canvasElement }) => {
    const send = within(canvasElement).getByRole("button", {
      name: "Create issue",
    });
    await expect(send).toHaveTextContent("Create issue");
    await userEvent.click(send);
    await expect(send).toBeDisabled();
  },
};

/** The shared thread card at the three widths. */
export const SharedThreadSizes: Story = {
  parameters: { layout: "fullscreen" },
  render: () => (
    <div className="flex flex-col gap-10 bg-sidebar p-4">
      {sizes.map((size) => (
        <div key={size} style={{ width: sizeLayout[size].width }}>
          <Composer
            size={size}
            placeholder={channelPlaceholder}
            inputText="Let's continue this here."
            sharedThread={sharedThread}
            contextBar={{ context: "channel", currentIssue }}
          />
        </div>
      ))}
    </div>
  ),
};

const sizeLayout: Record<ComposerSize, { left: number; width: number }> = {
  standard: { left: 0, width: 1422 },
  compact: { left: 1462, width: 708 },
  floating: { left: 2210, width: 480 },
};

const sizes: ReadonlyArray<ComposerSize> = ["standard", "compact", "floating"];

const variantRows: ReadonlyArray<{
  state: ComposerState;
  filled: boolean;
  top: number;
}> = [
  { state: "default", filled: false, top: 1 },
  { state: "focus", filled: false, top: 162 },
  { state: "default", filled: true, top: 365 },
  { state: "focus", filled: true, top: 526 },
];

/** The Figma Composer component set (307:1661) at its canvas coordinates. */
export const FigmaVariants: Story = {
  parameters: { layout: "fullscreen" },
  render: () => (
    <div className="relative" style={{ width: 2690, height: 684 }}>
      {variantRows.flatMap((row) =>
        sizes.map((size) => {
          const { left, width } = sizeLayout[size];
          // Floating variants sit one pixel higher in the Figma set.
          const top =
            size === "floating" && row.state === "default"
              ? row.top - 1
              : row.top;
          return (
            <div key={size + row.top} style={at(left, top, width)}>
              <Composer
                size={size}
                state={row.state}
                placeholder={channelPlaceholder}
                inputText={row.filled ? sampleInputText : ""}
                isPrivate={size === "standard"}
                contextBar={{ context: "thread", currentIssue }}
              />
            </div>
          );
        }),
      )}
    </div>
  ),
};

/** Narrower than its frame, the toolbar folds its labels one step at a time and keeps one row (P-176). */
async function expectOneRowToolbars(canvasElement: HTMLElement) {
  for (const toolbar of canvasElement.querySelectorAll<HTMLElement>(
    '[data-slot="composer-toolbar"]',
  )) {
    await expect(toolbar.scrollWidth).toBeLessThanOrEqual(toolbar.clientWidth);
  }
}

const toolbarWidths = [
  { size: "standard", width: 1424 },
  { size: "standard", width: 640 },
  { size: "compact", width: 710 },
  { size: "compact", width: 404 },
  { size: "floating", width: 480 },
  { size: "floating", width: 340 },
] as const;

/** The reply toolbar in frames at and below their usual width, as in a narrowed main or split tab. */
export const ToolbarWidths: Story = {
  parameters: { layout: "fullscreen" },
  render: () => (
    <div className="flex flex-col items-start gap-6 bg-sidebar p-4">
      {toolbarWidths.map(({ size, width }) => (
        <div
          key={size + width}
          data-frame={`${size}-${width}`}
          style={{ width }}
        >
          <ControlledComposer
            size={size}
            state="default"
            placeholder={replyPlaceholder}
            inputText="Let's continue this here."
            contextBar={{ context: "thread", currentIssue }}
          />
        </div>
      ))}
    </div>
  ),
  play: async ({ canvasElement }) => {
    await expectOneRowToolbars(canvasElement);
    const narrowest = within(
      canvasElement.querySelector<HTMLElement>('[data-frame="floating-340"]') ??
        canvasElement,
    );
    await expect(
      narrowest.getByRole("checkbox", { name: "Send to channel" }),
    ).toBeVisible();
  },
};

export const InlineAttachment: Story = {
  args: {
    size: "floating",
    editor: (
      <>
        See <ComposerAttachmentLoading /> and{" "}
        <ComposerUpload
          className="inline-flex align-middle"
          state="failed"
          name="notes-with-a-long-name-before-the-final-version-number-002.pdf"
          size={120000}
        />
      </>
    ),
    sendDisabled: true,
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Loading attachment…")).toBeVisible();
    await expect(
      canvas.getAllByRole("button", { name: "Try again" }),
    ).toHaveLength(1);
  },
};
export const SaveDraftFailed: Story = {
  args: {
    inputText: "Leave this text in place.",
    error: "Couldn't save this draft on this device. Keep this tab open.",
  },
  play: async ({ canvas }) => {
    const alert = canvas.getByRole("alert");
    await expect(alert.nextElementSibling).toHaveAttribute(
      "data-slot",
      "composer-toolbar",
    );
  },
};
