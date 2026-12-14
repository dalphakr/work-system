import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { MarkdownView } from "@work-system/markdown";
import { Button } from "@work-system/ui/components/ui/button";
import { AgentReply } from "@work-system/ui/patterns/thread/agent-reply";
import { RootPost } from "@work-system/ui/patterns/thread/root-post";
import { checkSentSkillReply } from "@work-system/ui/patterns/thread/sent-skill-reply.play";
import {
  AgentAnswerBody,
  agentSteps,
  jinsu,
} from "@work-system/ui/patterns/thread/thread.fixtures";
import { ThreadActions } from "@work-system/ui/patterns/thread/thread-actions";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { channelThreads } from "@work-system/ui/screens/channel/channel.fixtures";
import { ChannelScreen } from "@work-system/ui/screens/channel/channel-screen";
import {
  ComposerStandIn,
  ReferenceWindow,
  referenceTabs,
  TabFrame,
  TabHeaderStandIn,
  threadFloatingTabs,
} from "@work-system/ui/screens/thread/reference-window.fixtures";
import { ThreadScreen } from "@work-system/ui/screens/thread/thread-screen";
import { DrawerTab, FloatingTabDialog } from "@work-system/ui/shell/tab-frame";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { useMemo, useRef, useState } from "react";
import { expect, fn, userEvent, within } from "storybook/test";
import { MarkdownEditor } from "../../../../editor/src";
import {
  Composer,
  type ComposerDeliveryMode,
  type ComposerSendKey,
  type ComposerSize,
} from "./composer";
import type {
  ComposerAIModel,
  ComposerWritingModeValue,
} from "./composer-context";
import type {
  ComposerHarnessAction,
  ComposerHarnessSkillInput,
} from "./composer-harness-menu";
import type { ComposerQueuedPrompt } from "./composer-prompt-queue";
import type { ComposerPermissionMode } from "./composer-prompt-settings";
import {
  type PromptHarness,
  resolvePromptSkills,
  reviewPrompt,
  reviewSkillAction,
  reviewSkillReference,
} from "./composer-skill-prompt.fixtures";
import {
  channelPlaceholder,
  claudeOpus,
  currentIssue,
  replyPlaceholder,
} from "./story-data";

const initialQueue = [
  {
    id: "dashboard",
    preview: "Check the dashboard layout at 480px.",
    canManage: true,
  },
  {
    id: "widgets",
    preview: "Review the daily and weekly analytics widgets.",
    canManage: true,
  },
] as const satisfies readonly ComposerQueuedPrompt[];

const sideChatText =
  "If you select write with ai in ai chat reply thread, another ai chat will start. Which is same as Codex or Claude Code side chat.";

const claudeActions: readonly ComposerHarnessAction[] = [
  {
    id: "init",
    kind: "command",
    name: "/init",
    slash: "/init",
    description: "Initialize project instructions.",
    source: "Claude Code",
    available: true,
  },
  reviewSkillAction("claude"),
];

const codexActions: readonly ComposerHarnessAction[] = [
  reviewSkillAction("codex"),
  {
    id: "review",
    kind: "command",
    command: "review",
    name: "Review",
    description: "Review changes in the current project.",
    source: "Codex",
    available: true,
    targets: [
      { id: "working-tree", label: "Uncommitted changes" },
      { id: "main", label: "Changes against main" },
    ],
  },
  {
    id: "compact",
    kind: "command",
    command: "compact-context",
    name: "Compact context",
    description: "Compact the context of this session.",
    source: "Codex",
    available: true,
  },
  {
    id: "skill://codex/release-notes",
    kind: "skill",
    name: "release-notes",
    description: "Write release notes for a version.",
    source: "Project A",
    available: false,
    unavailableReason: "release-notes is not available on this device.",
    slash: "/release-notes",
  },
];

const catalogs = { codex: codexActions, claude: claudeActions };

type QueuedPromptExample = ComposerQueuedPrompt & {
  settings?: { model: string; effort: string };
};

function queueSettingsLabel({
  model,
  effort,
}: {
  model: string;
  effort: string;
}) {
  return [model.replace(/^Claude (\S+) [\d.]+$/, "$1"), effort]
    .filter(Boolean)
    .join(" · ");
}

interface PromptExampleProps {
  context?: "channel" | "thread";
  size?: ComposerSize;
  running?: boolean;
  focused?: boolean;
  initialQueue?: readonly QueuedPromptExample[];
  showQueueControls?: boolean;
  onQueueAction?: (action: "edit" | "remove", id: string) => void;
  initialMode?: ComposerDeliveryMode;
  initialPermission?: ComposerPermissionMode;
  initialPlan?: boolean;
  remaining?: number;
  weeklyUsage?: number;
  unknownCapacity?: boolean;
  rejectSteer?: boolean;
  alreadyStarted?: boolean;
  commands?: boolean;
  initialWritingMode?: ComposerWritingModeValue;
  initialDraft?: string;
  initialHarness?: string;
  fullAccessUnavailable?: boolean;
  showPromptSettings?: boolean;
  isExecutionDevice?: boolean;
  editAndResend?: boolean;
  onSend?: (draft: {
    harness: PromptHarness;
    text: string;
    skills: readonly ComposerHarnessSkillInput[];
  }) => void;
}

function PromptExample({
  context = "thread",
  size = "standard",
  running = true,
  focused = true,
  initialQueue: initial = [],
  showQueueControls = false,
  onQueueAction,
  initialMode = "queue",
  initialPermission = "ask",
  initialPlan = false,
  remaining = 72,
  weeklyUsage,
  unknownCapacity = false,
  rejectSteer = false,
  alreadyStarted = false,
  commands = false,
  initialWritingMode = "write",
  initialDraft,
  initialHarness = claudeOpus.harness.value,
  fullAccessUnavailable = false,
  showPromptSettings = true,
  isExecutionDevice = true,
  editAndResend = false,
  onSend,
}: PromptExampleProps) {
  const placeholder =
    context === "channel" ? channelPlaceholder : replyPlaceholder;
  const [active, setActive] = useState(running);
  const [activity, setActivity] = useState<string>();
  const [selectedAction, setSelectedAction] = useState<string | null>(null);
  const [mode, setMode] = useState(initialMode);
  const original = useRef({
    permission: initialPermission,
    plan: initialPlan,
    harness: initialHarness,
    model: claudeOpus.model.value,
    effort: claudeOpus.reasoningEffort?.value ?? "",
  }).current;
  const [threadSettings, setThreadSettings] = useState(original);
  const [sideChatSettings, setSideChatSettings] = useState(original);
  const [writing, setWriting] = useState(initialWritingMode);
  const sideChat = writing === "write-with-ai";
  const settings = sideChat ? sideChatSettings : threadSettings;
  const setSettings = sideChat ? setSideChatSettings : setThreadSettings;
  function createExampleQueue() {
    return initial.map((entry) => ({
      ...entry,
      text: entry.preview,
      settings: { ...original, ...entry.settings },
    }));
  }
  const [queue, setQueue] = useState(createExampleQueue);
  const [declinedSteer, setDeclinedSteer] = useState(false);
  const [draft, setDraft] = useState(
    initialDraft ??
      (commands
        ? ""
        : initialWritingMode === "write-with-ai"
          ? sideChatText
          : "Check the simplified navigation menu."),
  );
  const [editing, setEditing] = useState<string>();
  const [resending, setResending] = useState(editAndResend);
  const [sendKey, setSendKey] = useState<ComposerSendKey>("enter");
  const [draftRevision, setDraftRevision] = useState(0);
  const field = useRef<HTMLDivElement>(null);
  const savedDraft = useRef({ text: "", writing, threadSettings });
  const sequence = useRef(0);
  function restoreDraft() {
    setEditing(undefined);
    setDraft(savedDraft.current.text);
    setThreadSettings(savedDraft.current.threadSettings);
    setWriting(savedDraft.current.writing);
  }
  function edit(id: string) {
    onQueueAction?.("edit", id);
    const queued = queue.find((q) => q.id === id && q.canManage);
    if (!queued) return;
    if (!editing) {
      savedDraft.current = { text: draft, writing, threadSettings };
    }
    setWriting("write");
    setThreadSettings(queued.settings);
    setEditing(id);
    setDraft(queued.text);
    field.current
      ?.querySelector<HTMLElement>("[contenteditable=true]")
      ?.focus();
  }
  const preview = draft.trim();
  const harness = settings.harness === "Claude Code" ? "claude" : "codex";
  const actions = catalogs[harness];
  const { skills, unavailable } = useMemo(
    () => resolvePromptSkills(draft, harness, isExecutionDevice ? actions : []),
    [draft, harness, actions, isExecutionDevice],
  );
  // The Markdown editor encodes boundary spaces, tabs and line breaks as character references.
  const canSend =
    !unavailable && /\S/u.test(preview.replace(/&#x(?:20|9|A|D);/gu, " "));
  function save(id: string) {
    if (
      !canSend ||
      alreadyStarted ||
      !queue.some((entry) => entry.id === id && entry.canManage)
    )
      return;
    setQueue((items) =>
      items.map((q) =>
        q.id === id
          ? {
              ...q,
              preview,
              text: draft,
              settings,
              settingsLabel: q.settingsLabel && queueSettingsLabel(settings),
            }
          : q,
      ),
    );
    restoreDraft();
  }
  function submit() {
    if (!canSend) return;
    if (editing) return save(editing);
    const continuesRun = active && writing === "write" && !resending;
    if (continuesRun && mode === "steer" && rejectSteer) {
      setDeclinedSteer(true);
      return;
    }
    if (continuesRun && mode === "queue") {
      const entry = {
        id: `queued-${++sequence.current}`,
        preview,
        text: draft,
        settings,
        settingsLabel: showQueueControls
          ? queueSettingsLabel(settings)
          : undefined,
        canManage: true,
      };
      setQueue((items) => [...items, entry]);
    }
    onSend?.({ harness, text: draft, skills });
    setDraftRevision((previous) => previous + 1);
    setDeclinedSteer(false);
    setDraft("");
    if (resending) {
      setResending(false);
      setWriting("write");
    }
  }
  const promptModel: ComposerAIModel = {
    harness: {
      ...claudeOpus.harness,
      value: settings.harness,
      onValueChange: (harness) => setSettings({ ...settings, harness }),
    },
    model: {
      ...claudeOpus.model,
      value: settings.model,
      onValueChange: (model) => setSettings({ ...settings, model }),
    },
    reasoningEffort: claudeOpus.reasoningEffort && {
      ...claudeOpus.reasoningEffort,
      value: settings.effort,
      onValueChange: (effort) => setSettings({ ...settings, effort }),
    },
  };
  const composer = (
    <Composer
      size={size}
      editAndResend={resending}
      state={focused ? "focus" : "default"}
      placeholder={placeholder}
      contextBar={{
        context,
        currentIssue,
        writingMode: {
          value: writing,
          onValueChange: setWriting,
          aiModel: promptModel,
        },
      }}
      isPrivate
      privateDisabled
      showSendToChannel={context === "thread"}
      agentRun={
        active
          ? {
              state: "running",
              activity,
              deviceName: isExecutionDevice ? undefined : "Jinsu’s MacBook Pro",
              onStop: isExecutionDevice ? () => setActive(false) : undefined,
            }
          : undefined
      }
      agentPrompt={
        showPromptSettings
          ? {
              model: promptModel,
              harnessMenu: commands
                ? {
                    isExecutionDevice,
                    reviewActionId: selectedAction,
                    onReviewActionChange: setSelectedAction,
                    actions,
                    onRunSlash: (_, slash) => {
                      setActivity(slash);
                      setActive(true);
                    },
                    onReview: (_, target) => {
                      setActivity(
                        target === "main"
                          ? "Reviewing changes against main"
                          : "Reviewing uncommitted changes",
                      );
                      setActive(true);
                    },
                    onCompactContext: () => {
                      setActivity("Compacting context…");
                      setActive(true);
                    },
                  }
                : undefined,
              planMode: settings.plan,
              onPlanModeChange: (plan) => setSettings({ ...settings, plan }),
              permissionMode: settings.permission,
              fullAccessUnavailable,
              onPermissionModeChange: (permission) =>
                setSettings({ ...settings, permission }),
              appliesToNextRun:
                active &&
                !sideChat &&
                (settings.plan !== original.plan ||
                  settings.permission !== original.permission ||
                  settings.model !== original.model ||
                  settings.harness !== original.harness ||
                  settings.effort !== original.effort),
              contextUsage: {
                lastTotalTokens: (100 - remaining) * 1000,
                modelContextWindow: unknownCapacity ? undefined : 100000,
                limits:
                  weeklyUsage !== undefined
                    ? [
                        {
                          id: "weekly",
                          label: "Weekly",
                          usedPercent: weeklyUsage,
                          resetsAtUnixSeconds: 1796227200,
                        },
                      ]
                    : undefined,
                runActive: active,
                onCompact:
                  settings.harness === "Claude Code"
                    ? undefined
                    : () => setActive(true),
              },
              delivery: {
                value: mode,
                onValueChange: setMode,
                steerAfterCurrentTool: original.harness === "Claude Code",
              },
            }
          : undefined
      }
      notice={
        unavailable
          ? { message: `${unavailable} is not available on this device.` }
          : declinedSteer
            ? {
                message: "This run can’t accept more input.",
                action: {
                  label: "Queue next",
                  onClick: () => {
                    setMode("queue");
                    setDeclinedSteer(false);
                  },
                },
              }
            : undefined
      }
      promptQueue={{
        alreadyStarted,
        prompts: queue,
        renderPreview: commands
          ? (line) => <MarkdownView source={line} />
          : undefined,
        onEdit: edit,
        onCancel: (id) => {
          onQueueAction?.("remove", id);
          setQueue((items) => items.filter((q) => q.id !== id));
        },
        onSendNow: (id) =>
          setQueue((items) => items.filter((q) => q.id !== id)),
        onQueueNext: (id) =>
          setQueue((items) =>
            items.map((q) => (q.id === id ? { ...q, state: "queued" } : q)),
          ),
        editing: editing
          ? {
              id: editing,
              onSave: save,
              onCancelEdit: restoreDraft,
              saveDisabled: !canSend,
            }
          : undefined,
      }}
      sendDisabled={!canSend}
      sendKey={sendKey}
      onSendKeyChange={setSendKey}
      onSend={submit}
      editor={({ slashMenu }) => (
        <div ref={field}>
          <MarkdownEditor
            slashMenu={slashMenu}
            skillHarness={isExecutionDevice ? harness : undefined}
            draftRevision={draftRevision}
            layout="message"
            value={draft}
            onChange={setDraft}
            placeholder={placeholder}
            ariaLabel="Prompt"
            sendKey={sendKey === "enter" ? "enter" : "mod_enter"}
            onSend={submit}
          />
        </div>
      )}
    />
  );
  if (!showQueueControls) return composer;

  return (
    <>
      <div className="flex flex-wrap justify-end gap-2 bg-background px-4 py-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            setQueue((items) => [
              ...items.slice(0, 2).reverse(),
              ...items.slice(2),
            ])
          }
        >
          Reverse saved prompts
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={Boolean(editing)}
          onClick={() => setQueue(createExampleQueue())}
        >
          Reset example queue
        </Button>
      </div>
      {composer}
    </>
  );
}

const meta = {
  title: "Patterns/Composer/Agent prompt",
  component: PromptExample,
  args: { size: "standard" },
  argTypes: {
    size: { control: "select", options: ["standard", "compact", "floating"] },
  },
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof PromptExample>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SteerOrQueue: Story = {
  args: { initialMode: "steer", initialQueue },
};
/** Like Codex, an empty composer offers Stop while the run is active. Typing brings Send back (P-177). */
export const StopOrSend: Story = {
  args: { initialDraft: "" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const delivery = { name: /^(Queue next|Send now)$/ };
    await expect(canvas.getByRole("button", { name: "Stop" })).toBeEnabled();
    await expect(canvas.queryByRole("button", delivery)).toBeNull();
    await userEvent.click(canvas.getByRole("textbox", { name: "Prompt" }));
    await userEvent.keyboard("C");
    await expect(await canvas.findByRole("button", delivery)).toBeEnabled();
    await expect(canvas.queryByRole("button", { name: "Stop" })).toBeNull();
    await userEvent.keyboard("{Backspace}");
    await expect(
      await canvas.findByRole("button", { name: "Stop" }),
    ).toBeEnabled();
  },
};

function promptRow(canvas: HTMLElement, number: number) {
  const list = within(canvas).getByRole("list", { name: "Queued prompts" });
  const row = within(list).getAllByRole("listitem")[number - 1];
  if (!row) throw new Error(`Missing queued prompt ${number}`);
  return within(row);
}

export const QueuedPrompts: Story = {
  args: { initialQueue },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      promptRow(canvasElement, 1).getByRole("button", { name: "Edit" }),
    );
    await expect(
      canvas.getByRole("textbox", { name: "Prompt" }),
    ).toHaveTextContent("dashboard layout");
    await userEvent.click(canvas.getByRole("button", { name: /^Cancel$/ }));
    await expect(
      canvas.getByRole("textbox", { name: "Prompt" }),
    ).toHaveTextContent("simplified navigation");
  },
};

const longPrompts = [
  "the weekly activity chart with no data",
  "the monthly totals after a timezone change",
  "the export menu when access is read-only",
  "the saved filters after a reload",
  "the comparison table at 480px",
  "the navigation order with a keyboard",
].map((subject, index) => ({
  id: `dashboard-review-${index + 1}`,
  preview: `Review the dashboard redesign against the acceptance notes from last week's planning session. Report the expected and actual behavior, include the steps to reproduce any differences, and pay special attention to ${subject}.`,
  canManage: true,
}));

/** Five visible prompts with matching beginnings, then the queue scrolls. */
export const LongQueuedPrompts: Story = {
  args: { initialQueue: longPrompts },
  play: async ({ canvasElement }) => {
    const list = await within(canvasElement).findByRole("list", {
      name: "Queued prompts",
    });
    const viewport = list.closest('[data-slot="scroll-area-viewport"]');
    if (!viewport) throw new Error("Missing queue viewport");
    const rows = within(list).getAllByRole("listitem");
    await expect(rows).toHaveLength(longPrompts.length);
    for (const [index, row] of rows.entries()) {
      const prompt = longPrompts[index];
      if (!prompt) throw new Error("Missing example prompt");
      await expect(row.offsetHeight).toBe(32);
      await expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
      await expect(within(row).getByText("Queued")).toBeVisible();
      for (const name of ["Edit", "Remove from queue"]) {
        const button = within(row).getByRole("button", { name });
        await expect(button).toHaveAccessibleDescription(
          `queued prompt ${index + 1} ${prompt.preview}`,
        );
      }
    }
    await expect(viewport.clientHeight).toBeGreaterThanOrEqual(5 * 32);
    await expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight);
  },
};

export const RunAlreadyStarted: Story = { args: { alreadyStarted: true } };

const notDeliveredQueue = [
  {
    id: "steer-mobile-sidebar",
    preview: "Also check the mobile sidebar before you finish.",
    canManage: true,
    state: "not_delivered",
  },
  initialQueue[1],
] as const satisfies readonly QueuedPromptExample[];

/**
 * A Send now instruction whose receipt the harness didn't confirm comes back as
 * Not delivered. It offers Send now, Queue next, and Remove from queue, without Edit (04 3-9).
 */
export const NotDelivered: Story = {
  args: { initialQueue: notDeliveredQueue },
  play: async ({ canvasElement }) => {
    const queue = within(
      within(canvasElement).getByRole("list", { name: "Queued prompts" }),
    );
    await expect(queue.getByText("Not delivered")).toBeVisible();
    await expect(
      queue.getByRole("button", { name: "Send now: queued prompt 1" }),
    ).toBeVisible();
    await expect(
      queue.getByRole("button", { name: "Queue next: queued prompt 1" }),
    ).toBeVisible();
    await expect(
      promptRow(canvasElement, 1).getByRole("button", {
        name: "Remove from queue",
      }),
    ).toBeVisible();
    await expect(
      promptRow(canvasElement, 1).queryByRole("button", { name: "Edit" }),
    ).toBeNull();
  },
};
/** Queue next turns the Not delivered instruction into a queued prompt for the next run. */
export const NotDeliveredQueuedNext: Story = {
  args: { initialQueue: notDeliveredQueue },
  play: async ({ canvasElement }) => {
    const queue = within(
      within(canvasElement).getByRole("list", { name: "Queued prompts" }),
    );
    await userEvent.click(
      queue.getByRole("button", { name: "Queue next: queued prompt 1" }),
    );
    await expect(queue.queryByText("Not delivered")).toBeNull();
    await expect(
      promptRow(canvasElement, 1).getByRole("button", { name: "Edit" }),
    ).toBeVisible();
  },
};

/** Plan mode lives in the `/` menu of a prompt to the Agent, here a Write that continues the session (P-178). The toolbar shows it only while it's on. */
export const PlanModeFromSlashMenu: Story = {
  args: { running: false, initialDraft: "" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.queryByRole("button", { name: "Plan mode" }),
    ).toBeNull();
    await userEvent.click(canvas.getByRole("textbox", { name: "Prompt" }));
    await userEvent.keyboard("/plan");
    await userEvent.click(
      await within(canvasElement.ownerDocument.body).findByRole("option", {
        name: /^Plan mode/,
      }),
    );
    await expect(
      canvas.getByRole("button", { name: "Plan mode" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      canvas.getByRole("textbox", { name: "Prompt" }),
    ).not.toHaveTextContent("/plan");
  },
};
export const SteerUnavailable: Story = {
  args: { rejectSteer: true, initialMode: "steer" },
  play: async ({ canvasElement }) => {
    await userEvent.click(
      within(canvasElement).getByRole("button", { name: "Send now" }),
    );
  },
};
export const NextPromptModel: Story = { args: { running: false } };

/** The idle split reply after an AI turn completes (01 I-02 and I-07). */
export const EmptyPrivateReply: Story = {
  args: { size: "compact", running: false, focused: false, initialDraft: "" },
};

export const EmptyAIChannel: Story = {
  args: {
    ...EmptyPrivateReply.args,
    context: "channel",
    initialWritingMode: "write-with-ai",
  },
};

export const ClaudeCode: Story = {
  args: {
    commands: true,
    initialHarness: "Claude Code",
    fullAccessUnavailable: true,
    initialMode: "steer",
  },
};

export const SideChat: Story = {
  args: {
    size: "compact",
    initialWritingMode: "write-with-ai",
    running: false,
    showPromptSettings: false,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole("tab", { name: "Write with AI" }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(
      canvas.getByRole("textbox", { name: "Prompt" }),
    ).toHaveTextContent(sideChatText);
    // A prompt to a local Agent is always private, so the toolbar drops both options.
    await expect(
      canvas.queryByRole("checkbox", { name: "Private" }),
    ).toBeNull();
    await expect(
      canvas.queryByRole("checkbox", { name: "Send to channel" }),
    ).toBeNull();
  },
};

export const SideChatDuringRun: Story = {
  args: { size: "compact", initialWritingMode: "write-with-ai" },
};

const slashArgs = {
  commands: true,
  running: false,
  initialWritingMode: "write-with-ai",
  onSend: fn(),
} as const;

function privateThreadWithReply(source: string): Decorator<PromptExampleProps> {
  return (Story, { args }) => (
    <div className="h-svh">
      <ThreadScreen
        header={<TabHeaderStandIn kind="thread" />}
        rootPost={
          <RootPost
            author={jinsu}
            withAgent
            size={args.size}
            timestamp="1 day ago"
            status="private"
            canShare={false}
            sectionCounts={{ replies: 1, shares: 0, issues: 0, files: 0 }}
          >
            <p>Private AI Chat example 🧵</p>
          </RootPost>
        }
        composer={<Story />}
      >
        <ThreadRow
          size={args.size}
          author={jinsu}
          timestamp="1 day ago"
          actions={<ThreadActions isPrivate />}
        >
          <MarkdownView source={source} />
        </ThreadRow>
      </ThreadScreen>
    </div>
  );
}

const inPrivateThread = privateThreadWithReply("Do something.");

/** Writing to people, or away from the execution device, the menu has blocks alone (P-178). */
async function expectBlocksOnly(canvasElement: HTMLElement) {
  const screen = within(canvasElement.ownerDocument.body);
  await expect(screen.queryByRole("group", { name: "Commands" })).toBeNull();
  await expect(screen.queryByRole("option", { name: /^Plan mode/ })).toBeNull();
}

function openSlashMenu(
  query = "",
  withHarness = false,
): NonNullable<Story["play"]> {
  return async ({ canvasElement }) => {
    const field = within(canvasElement).getByRole("textbox");
    await userEvent.click(field);
    await userEvent.keyboard(`/${query}`);
    const screen = within(canvasElement.ownerDocument.body);
    await expect(await screen.findByRole("listbox")).toBeVisible();
    if (withHarness) {
      await expect(
        await screen.findByRole("group", { name: "Commands" }),
      ).toBeVisible();
    }
  };
}

export const CommandsAndSkills: Story = {
  args: slashArgs,
  decorators: [inPrivateThread],
  play: openSlashMenu("", true),
};
export const FilteredCommandsAndSkills: Story = {
  args: slashArgs,
  decorators: [inPrivateThread],
  play: openSlashMenu("code", true),
};
export const NoSlashResults: Story = {
  args: slashArgs,
  decorators: [inPrivateThread],
  play: async (context) => {
    await openSlashMenu("unmatched")(context);
    await expect(
      await within(context.canvasElement.ownerDocument.body).findByText(
        "No results",
      ),
    ).toBeVisible();
  },
};
/** Writing in the AI thread continues the Agent's session, so its menu has commands, skills and Plan mode (P-178). */
export const SameSessionCommandsAndSkills: Story = {
  args: { ...slashArgs, initialWritingMode: "write" },
  decorators: [inPrivateThread],
  play: async (context) => {
    await openSlashMenu("", true)(context);
    await expect(
      await within(context.canvasElement.ownerDocument.body).findByRole(
        "option",
        { name: /^Plan mode/ },
      ),
    ).toBeVisible();
  },
};
/** A post to people in a channel. */
export const WriteBlocksOnly: Story = {
  args: {
    ...slashArgs,
    context: "channel",
    initialWritingMode: "write",
    showPromptSettings: false,
  },
  play: async (context) => {
    await openSlashMenu()(context);
    await expectBlocksOnly(context.canvasElement);
  },
};
/** A remote desktop or web browser can have a catalog but cannot invoke its harness. */
export const OtherDeviceBlocksOnly: Story = {
  args: { ...slashArgs, running: true, isExecutionDevice: false },
  decorators: [inPrivateThread],
  play: async (context) => {
    await openSlashMenu()(context);
    await expectBlocksOnly(context.canvasElement);
  },
};
function DocumentEditor() {
  const [value, setValue] = useState("");
  return (
    <MarkdownEditor
      layout="document"
      ariaLabel="Document"
      value={value}
      onChange={setValue}
    />
  );
}
export const DocumentBlocksOnly: Story = {
  render: () => <DocumentEditor />,
  play: openSlashMenu(),
};
export const ClaudeCommandsAndSkills: Story = {
  args: { ...slashArgs, initialHarness: "Claude Code" },
  decorators: [inPrivateThread],
  play: openSlashMenu("", true),
};

const skillPrompt = "Check the dashboard layout.";

async function insertReviewSkill(canvasElement: HTMLElement) {
  const field = within(canvasElement).getByRole("textbox", { name: "Prompt" });
  await userEvent.click(field);
  await userEvent.keyboard("/design-review");
  await userEvent.click(
    await within(canvasElement.ownerDocument.body).findByRole("option", {
      name: "design-review",
    }),
  );
  await expect(field).toHaveTextContent("design-review");
}

export const InlineSkill: Story = {
  args: slashArgs,
  decorators: [inPrivateThread],
  play: async ({ canvasElement }) => {
    await insertReviewSkill(canvasElement);
    await userEvent.keyboard(` ${skillPrompt}`);
    await expect(
      within(canvasElement).getByRole("button", { name: "Send" }),
    ).toBeEnabled();
  },
};

export const SkillOnly: Story = {
  args: { ...slashArgs, onSend: fn() },
  decorators: [inPrivateThread],
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const send = canvas.getByRole("button", { name: "Send" });
    await expect(send).toBeDisabled();
    await insertReviewSkill(canvasElement);
    await expect(send).toBeEnabled();
    await userEvent.keyboard("{Enter}");
    await expect(args.onSend).toHaveBeenCalledTimes(1);
    const harness = args.initialHarness === "Claude Code" ? "claude" : "codex";
    await expect(args.onSend).toHaveBeenCalledWith({
      harness,
      text: reviewSkillReference(harness),
      skills: [
        { type: "skill", name: "design-review", slash: "/design-review" },
      ],
    });
    await expect(send).toBeDisabled();
    await insertReviewSkill(canvasElement);
    await expect(send).toBeEnabled();
  },
};

export const ClaudeSkillOnly: Story = {
  ...SkillOnly,
  args: { ...SkillOnly.args, initialHarness: "Claude Code", onSend: fn() },
};

export const SentSkillInText: Story = {
  args: { ...slashArgs, initialWritingMode: "write", focused: false },
  decorators: [privateThreadWithReply(reviewPrompt("codex"))],
  play: checkSentSkillReply("Use design-review to check the dashboard layout."),
};

export const SentSkillOnly: Story = {
  args: {
    ...SentSkillInText.args,
    initialHarness: "Claude Code",
    isExecutionDevice: false,
  },
  decorators: [privateThreadWithReply(reviewSkillReference("codex"))],
  play: checkSentSkillReply("design-review"),
};

function skillQueue(harness: PromptHarness): readonly ComposerQueuedPrompt[] {
  return [
    { id: "review-dashboard", preview: reviewPrompt(harness), canManage: true },
    {
      id: "design-review",
      preview: reviewSkillReference(harness),
      canManage: true,
    },
  ];
}

export const QueuedSkills: Story = {
  args: {
    ...slashArgs,
    running: true,
    initialWritingMode: "write",
    initialQueue: skillQueue("codex"),
  },
  decorators: [inPrivateThread],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const queue = within(canvas.getByRole("list", { name: "Queued prompts" }));
    await expect(queue.getAllByText("design-review")).toHaveLength(2);
    await userEvent.click(
      promptRow(canvasElement, 2).getByRole("button", { name: "Edit" }),
    );
    await expect(
      canvas.getByRole("textbox", { name: "Prompt" }),
    ).toHaveTextContent(/^design-review$/);
    const save = canvas.getByRole("button", { name: "Save changes" });
    await expect(save).toBeEnabled();
    await userEvent.click(save);
    await expect(queue.getAllByText("design-review")).toHaveLength(2);
    await expect(
      queue.queryByRole("button", { name: "Remove design-review" }),
    ).not.toBeInTheDocument();
  },
};

export const ClaudeQueuedSkills: Story = {
  ...QueuedSkills,
  args: {
    ...QueuedSkills.args,
    initialHarness: "Claude Code",
    initialQueue: skillQueue("claude"),
  },
};

const sharedSkillPreview = reviewPrompt("codex");
const opusDraftDetail = "Check the mobile sidebar.";
const sonnetDraftDetail = "Check the navigation toolbar.";
const queueWithSettings = [
  {
    id: "review-with-opus",
    preview: [sharedSkillPreview, opusDraftDetail].join("\n\n"),
    canManage: true,
    settingsLabel: "Opus · High",
    settings: { model: claudeOpus.model.value, effort: "High" },
  },
  {
    id: "review-with-sonnet",
    preview: [sharedSkillPreview, sonnetDraftDetail].join("\n\n"),
    canManage: true,
    settingsLabel: "Sonnet · Medium",
    settings: { model: "Claude Sonnet 5.5", effort: "Medium" },
  },
  initialQueue[1],
] as const satisfies readonly QueuedPromptExample[];
const queueAction = fn();

export const QueuedPromptSettings: Story = {
  args: {
    ...QueuedSkills.args,
    initialQueue: queueWithSettings,
    showQueueControls: true,
    onQueueAction: queueAction,
  },
  decorators: [inPrivateThread],
  play: async ({ canvasElement }) => {
    queueAction.mockClear();
    const canvas = within(canvasElement);
    const queue = within(canvas.getByRole("list", { name: "Queued prompts" }));
    const [opus, sonnet, legacy] = queueWithSettings;
    const visibleSkillPreview = sharedSkillPreview.replace(
      reviewSkillReference("codex"),
      "design-review",
    );

    async function checkRows(entries: readonly QueuedPromptExample[]) {
      const rows = queue.getAllByRole("listitem");
      await expect(rows).toHaveLength(entries.length);
      for (const [index, entry] of entries.entries()) {
        const row = rows[index];
        const label = row?.querySelector(
          '[data-slot="queued-prompt-settings"]',
        );
        if (!entry.settingsLabel) {
          await expect(row).toHaveTextContent(entry.preview);
          await expect(label).not.toBeInTheDocument();
          continue;
        }

        const chip = row?.querySelector('[data-slot="composer-skill-chip"]');
        await expect(chip).toBeVisible();
        await expect(chip?.closest("p")?.textContent).toBe(visibleSkillPreview);
        await expect(chip?.closest("a, button")).toBeNull();
        await expect(chip?.querySelector("a, button")).toBeNull();
        await expect(label).toBeVisible();
        await expect(label?.textContent).toBe(entry.settingsLabel);
        await expect(label).toHaveAttribute("title", entry.settingsLabel);
      }
      return rows;
    }

    const [opusRow, sonnetRow, legacyRow] = await checkRows(queueWithSettings);
    await userEvent.click(
      canvas.getByRole("button", { name: "Reverse saved prompts" }),
    );
    const [movedSonnet, movedOpus, unchangedLegacy] = await checkRows([
      sonnet,
      opus,
      legacy,
    ]);
    await expect(movedSonnet).toBe(sonnetRow);
    await expect(movedOpus).toBe(opusRow);
    await expect(unchangedLegacy).toBe(legacyRow);

    await userEvent.click(
      promptRow(canvasElement, 1).getByRole("button", { name: "Edit" }),
    );
    await expect(queueAction).toHaveBeenNthCalledWith(1, "edit", sonnet.id);
    await expect(movedSonnet).toHaveAttribute("aria-current", "true");
    await expect(
      canvas.getByRole("textbox", { name: "Prompt" }),
    ).toHaveTextContent(sonnetDraftDetail);
    await userEvent.click(canvas.getByRole("button", { name: /^Cancel$/ }));

    await userEvent.click(
      promptRow(canvasElement, 2).getByRole("button", {
        name: "Remove from queue",
      }),
    );
    await expect(queueAction).toHaveBeenNthCalledWith(2, "remove", opus.id);
    await expect(queueAction).toHaveBeenCalledTimes(2);
    await expect(opusRow).not.toBeInTheDocument();
    await checkRows([sonnet, legacy]);

    await userEvent.click(
      canvas.getByRole("button", { name: "Reset example queue" }),
    );
    await checkRows(queueWithSettings);
  },
};

export const EditAndResendSkill: Story = {
  args: {
    ...slashArgs,
    editAndResend: true,
    initialDraft: reviewPrompt("codex"),
  },
  decorators: [privateThreadWithReply(reviewPrompt("codex"))],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole("textbox", { name: "Prompt" }),
    ).toHaveTextContent("Use design-review to check the dashboard layout.");
    await expect(
      canvas.getByRole("button", { name: "Remove design-review" }),
    ).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "Send as side chat" }),
    ).toBeEnabled();
  },
};

export const ClaudeEditAndResendSkill: Story = {
  ...EditAndResendSkill,
  args: {
    ...EditAndResendSkill.args,
    initialHarness: "Claude Code",
    initialDraft: reviewPrompt("claude"),
  },
  decorators: [privateThreadWithReply(reviewPrompt("claude"))],
};

export const UnavailableResendSkill: Story = {
  args: { ...EditAndResendSkill.args, initialHarness: "Claude Code" },
  decorators: [privateThreadWithReply(reviewPrompt("codex"))],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByText("design-review is not available on this device."),
    ).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "Send as side chat" }),
    ).toBeDisabled();
  },
};

/** The side-chat draft in the split AI thread of Figma 374:16869, decision P-104. */
export const InAIThread: Story = {
  render: () => (
    <ReferenceWindow
      tabs={referenceTabs.split}
      floatingTabs={threadFloatingTabs}
    >
      <TabFrame>
        <ChannelScreen
          header={<TabHeaderStandIn kind="channel" />}
          composer={
            <ComposerStandIn
              size="compact"
              placeholder="Message Project A > # 잡담"
              context="channel"
            />
          }
        >
          {channelThreads("compact", { withPrivateThread: true })}
        </ChannelScreen>
      </TabFrame>
      <TabFrame>
        <ThreadScreen
          header={<TabHeaderStandIn kind="thread" />}
          rootPost={
            <RootPost
              size="compact"
              author={jinsu}
              withAgent
              status="private"
              canShare={false}
              timestamp="1 day ago"
              sectionCounts={{ replies: 10, shares: 0, issues: 0, files: 0 }}
            >
              <p>Private AI Chat example 🧵</p>
            </RootPost>
          }
          composer={
            <PromptExample
              size="compact"
              running={false}
              initialWritingMode="write-with-ai"
            />
          }
        >
          <ThreadRow
            size="compact"
            author={jinsu}
            timestamp="1 day ago"
            actions={<ThreadActions />}
          >
            <p>Do something.</p>
          </ThreadRow>
          <AgentReply
            size="compact"
            status="completed"
            duration="1m 44s"
            steps={agentSteps}
            actions={<ThreadActions />}
          >
            <AgentAnswerBody />
          </AgentReply>
        </ThreadScreen>
      </TabFrame>
    </ReferenceWindow>
  ),
};
export const PlanAndFullAccess: Story = {
  args: { initialPlan: true, initialPermission: "full-access", focused: false },
};
export const UsageLimit: Story = {
  args: {
    remaining: 8,
    weeklyUsage: 90,
  },
};
export const UnknownContextSize: Story = { args: { unknownCapacity: true } };

async function expectQueueButtons(row: HTMLElement, compact: boolean) {
  const edit = within(row).getByRole("button", { name: "Edit" });
  const remove = within(row).getByRole("button", { name: "Remove from queue" });
  for (const button of [edit, remove]) {
    await expect(button.offsetHeight).toBe(compact ? 28 : 32);
    await expect(
      button.querySelector("svg")?.getBoundingClientRect().width,
    ).toBe(16);
    if (compact) await expect(button.offsetWidth).toBe(28);
  }
  if (compact) {
    await expect(within(edit).getByText("Edit")).not.toBeVisible();
    await expect(within(remove).getByText("Remove")).not.toBeVisible();
    await expect(remove.offsetLeft - edit.offsetLeft).toBe(28);
  } else {
    await expect(within(edit).getByText("Edit")).toBeVisible();
    await expect(within(remove).getByText("Remove")).toBeVisible();
  }
  return { edit, remove };
}

export const FloatingAndDrawer: Story = {
  render: () => {
    const title = "Dashboard redesign";
    const footer = (
      <PromptExample
        size="floating"
        initialPlan
        initialPermission="full-access"
        initialQueue={initialQueue}
      />
    );
    const content = (
      <ThreadRow size="floating" author={jinsu} timestamp="1 day ago">
        Check the dashboard layout at 480px.
      </ThreadRow>
    );
    return (
      <div className="flex flex-wrap gap-6 bg-sidebar py-4 sm:px-4">
        <FloatingTabDialog
          title={title}
          header={
            <TabHeader
              layout="narrow"
              path={["Project A"]}
              current={{ label: title }}
            />
          }
          footer={footer}
        >
          {content}
        </FloatingTabDialog>
        <div className="relative h-180 w-120">
          <DrawerTab
            title={title}
            header={
              <TabHeader
                layout="drawer"
                path={["Project A"]}
                current={{ label: title }}
              />
            }
            footer={footer}
          >
            {content}
          </DrawerTab>
        </div>
      </div>
    );
  },
  play: async ({ canvasElement }) => {
    const lists = await within(canvasElement).findAllByRole("list", {
      name: "Queued prompts",
    });
    await expect(lists).toHaveLength(2);
    for (const list of lists) {
      const rows = within(list).getAllByRole("listitem");
      await expect(rows).toHaveLength(initialQueue.length);
      for (const [index, row] of rows.entries()) {
        const { edit, remove } = await expectQueueButtons(row, true);
        const prompt = initialQueue[index];
        if (!prompt) throw new Error("Unexpected queued prompt");
        const preview = within(row).getByText(prompt.preview);
        await expect(preview.clientWidth).toBeGreaterThan(
          edit.offsetWidth + remove.offsetWidth,
        );
        await expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
      }
    }
  },
};
export const UsageLimitReached: Story = {
  args: { weeklyUsage: 100, remaining: 4 },
};
export const Widths: Story = {
  render: () => (
    <div className="flex flex-col items-start gap-6 overflow-auto bg-sidebar p-4">
      {(
        [
          { size: "standard", width: 1424 },
          { size: "compact", width: 710 },
          { size: "floating", width: 480 },
        ] as const
      ).map(({ size, width }) => (
        <div key={size} data-frame={size} style={{ width }}>
          <PromptExample
            size={size}
            initialQueue={initialQueue}
            initialPermission="full-access"
            initialPlan
            remaining={18}
          />
        </div>
      ))}
    </div>
  ),
  play: async ({ canvasElement }) => {
    const lists = await within(canvasElement).findAllByRole("list", {
      name: "Queued prompts",
    });
    await expect(lists).toHaveLength(3);
    for (const list of lists) {
      const compact = !!list.closest('[data-frame="floating"]');
      for (const row of within(list).getAllByRole("listitem")) {
        await expectQueueButtons(row, compact);
        await expect(row.offsetHeight).toBe(32);
        await expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
      }
    }
  },
};

/** Narrower than its frame, the toolbar folds its labels one step at a time and keeps one row (P-176). */
async function expectOneRowToolbars(canvasElement: HTMLElement) {
  for (const toolbar of canvasElement.querySelectorAll<HTMLElement>(
    '[data-slot="composer-toolbar"], [data-slot="composer-context-controls"]',
  )) {
    await expect(toolbar.scrollWidth).toBeLessThanOrEqual(toolbar.clientWidth);
  }
}

/** A Full access prompt with Plan mode on, in frames at and below their usual width (P-176). */
export const ToolbarFolding: Story = {
  render: () => (
    <div className="flex flex-col items-start gap-6 overflow-auto bg-sidebar p-4">
      {(
        [
          { size: "standard", width: 1424 },
          { size: "standard", width: 760 },
          { size: "compact", width: 710 },
          { size: "compact", width: 560 },
          { size: "floating", width: 480 },
          { size: "floating", width: 380 },
        ] as const
      ).map(({ size, width }) => (
        <div
          key={size + width}
          data-frame={`${size}-${width}`}
          style={{ width }}
        >
          <PromptExample
            size={size}
            initialPermission="full-access"
            initialPlan
            remaining={18}
            editAndResend
          />
        </div>
      ))}
    </div>
  ),
  play: async ({ canvasElement }) => expectOneRowToolbars(canvasElement),
};
