import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@work-system/ui/components/ui/avatar";
import { Button } from "@work-system/ui/components/ui/button";
import { ButtonGroup } from "@work-system/ui/components/ui/button-group";
import { Checkbox } from "@work-system/ui/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { Separator } from "@work-system/ui/components/ui/separator";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { nameInitials } from "@work-system/ui/lib/initials";
import { cn } from "@work-system/ui/lib/utils";
import { PluginIcon } from "@work-system/ui/patterns/plugin/plugin-icon";
import type { PluginIdentity } from "@work-system/ui/patterns/plugin/plugin-types";
import {
  type ScreenContext,
  ScreenContextChips,
} from "@work-system/ui/patterns/plugin/screen-context-chips";
import { DescribedTooltip } from "@work-system/ui/patterns/thread/described-tooltip";
import {
  AtSignIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  HashIcon,
  ListPlusIcon,
  LockIcon,
  PlusIcon,
  RotateCwIcon,
  SendHorizontalIcon,
  SparklesIcon,
  SquareIcon,
  Table2Icon,
  XIcon,
} from "lucide-react";
import * as React from "react";
import { ComposerAgentNotice } from "./composer-agent-notice";
import {
  type ComposerAgentRun,
  ComposerRequestNotice,
} from "./composer-agent-run";
import { ComposerChanges, type ComposerChangesProps } from "./composer-changes";
import {
  type ComposerAIModel,
  ComposerContext,
  type ComposerContextProps,
} from "./composer-context";
import {
  ComposerContextUsage,
  ComposerUsageNotices,
} from "./composer-context-usage";
import {
  type ComposerEditorSlashMenu,
  type ComposerHarnessMenuProps,
  ComposerReviewTargets,
  harnessSlashOptions,
} from "./composer-harness-menu";
import {
  ComposerPromptQueue,
  type ComposerPromptQueueProps,
} from "./composer-prompt-queue";
import {
  ComposerPermissionMenu,
  ComposerPlanModeToggle,
  type ComposerPromptSettingsProps,
  type ComposerToolbarDensity,
  composerToolbarDensities,
  planModeSlashOption,
  showsSettingLabels,
} from "./composer-prompt-settings";

/** Standard for a main tab, Compact for a split tab, Floating for a floating tab. */
export type ComposerSize = "standard" | "compact" | "floating";

/** Focus shows the context bar above the editor. */
export type ComposerState = "default" | "focus";

/**
 * The key that sends the message. `enter` is the default, with Shift+Enter for a line break.
 * `mod-enter` sends with ⌘Enter and leaves Enter to the editor.
 */
export type ComposerSendKey = "enter" | "mod-enter";

export type ComposerDeliveryMode = "steer" | "queue";

export interface ComposerPromptDelivery {
  /** Defaults to queue; steering always requires the member to choose it. */
  value?: ComposerDeliveryMode;
  onValueChange: (value: ComposerDeliveryMode) => void;
  /** The active harness or device cannot take a steering instruction. */
  steerDisabled?: boolean;
  /** Claude Code delivers an additional instruction after its current tool finishes. */
  steerAfterCurrentTool?: boolean;
}

/** Prompt settings for a local Agent. The toolbar shows them in place of Private and Send to channel. */
export interface ComposerAgentPrompt extends ComposerPromptSettingsProps {
  /** Keep delivery and usage accessible while a resumed prompt has no usable agent. */
  hidePermissions?: boolean;
  /** Selection for the next prompt. Uses the same Breadcrumb as Write with AI. */
  model?: ComposerAIModel;
  /** Only applies to a prompt continuing an active run. The host submits the selected mode on Send or the editor's send key. */
  delivery?: ComposerPromptDelivery;
  /** The selected harness's advertised commands and skills for Write with AI on its execution device. */
  harnessMenu?: ComposerHarnessMenuProps;
}

/** Bind the editor's native slash picker to this catalog when supplied. */
export interface ComposerEditorSlotProps {
  slashMenu?: ComposerEditorSlashMenu;
}

/** The row targeted by a Table channel's Comment on row action (08 DC-08). */
export interface ComposerRowAnchor {
  table: string;
  /** A display value, including the complete key for rows with a composite primary key. */
  primaryKey: string;
  /** Detach the row while preserving the editable draft. */
  onRemove: () => void;
}

export interface ComposerAuthor {
  name: string;
  imageUrl?: string;
}

/** The original thread that the new post shares into this channel. */
export interface ComposerSharedThread {
  author: ComposerAuthor;
  /** The channel of the original, such as `# 잡담`. */
  location: string;
  /** The posted time of the original, such as `January 9, 2024`. */
  postedAt: string;
  /** The original's exact local date and time to show on hover or keyboard focus. */
  postedAtTitle?: string;
  /** The body of the original. The card shows its first three lines. */
  body: string;
}

/** Why the message can't be sent yet, with an optional button that fixes it. */
export interface ComposerNotice {
  message: string;
  /** A `Try again` action shows the `rotate-cw` icon like every other retry button (P-243). */
  action?: { label: string; onClick: () => void };
}

/** A step of sending a pull request (v0.1 03, PR-06). */
export type ComposerPullRequestStep =
  | "committing"
  | "pushing"
  | "opening-pull-request";

/**
 * The PR type of an Issue thread (v0.1 03, 입력창의 PR 유형): the change list, and the
 * states of generating the description and sending the pull request.
 */
export interface ComposerPullRequest
  extends Omit<ComposerChangesProps, "size" | "className"> {
  /** Shows `Regenerate description` (`sparkles`) in the toolbar. The update mode has none (PR-11). */
  onRegenerateDescription?: () => void;
  /**
   * The description is being generated (PR-05): Skeleton and `Stop` under the field.
   * Give the editor no placeholder meanwhile, and stop when the member starts typing.
   */
  generatingDescription?: boolean;
  onStopGenerating?: () => void;
  /** Locks the composer and shows the step in place of the send button (PR-06). */
  sendingStep?: ComposerPullRequestStep;
  /** The failed step and the message from Git or GitHub, shown above the composer (PR-09). */
  failure?: { step: ComposerPullRequestStep; message: string };
}

export interface ComposerProps
  extends Omit<React.ComponentProps<"div">, "children"> {
  /** The active run in this AI thread, independent of focus and the unsent reply. */
  agentRun?: ComposerAgentRun;
  /** The thread's prompt settings, initialized by the host from its Agent. */
  agentPrompt?: ComposerAgentPrompt;
  /**
   * Plan mode for a prompt without the other settings, such as a new Write with AI prompt.
   * The toolbar shows it the same way as \`agentPrompt\`, which takes precedence.
   */
  planMode?: Pick<ComposerPromptSettingsProps, "planMode" | "onPlanModeChange">;
  /** Pending prompts belonging to the AI thread, in dispatch order. */
  promptQueue?: ComposerPromptQueueProps;
  /** The host loaded a previous prompt to send as a new side chat (04 4-13). */
  editAndResend?: boolean;
  size?: ComposerSize;
  state?: ComposerState;
  /** `Message {project} > # {channel}` in a channel, `Reply...` in a reply. */
  placeholder: string;
  /** The editor from packages/editor. Without it the field shows the placeholder, caret, or `inputText`. */
  editor?:
    | React.ReactNode
    | ((props: ComposerEditorSlotProps) => React.ReactNode);
  /** Text shown in place of the editor. A non-empty value is the Figma `Filled?=True` state. */
  inputText?: string;
  /** The context bar shown while focused. Its size follows the composer size. */
  contextBar: Omit<ComposerContextProps, "size">;
  /** Write with AI always checks and locks Private, whatever this value is. */
  isPrivate?: boolean;
  onPrivateChange?: (checked: boolean) => void;
  privateDisabled?: boolean;
  /**
   * Hide Private where the post can only be public, such as a shared thread.
   * The composer also hides Private and Send to channel whenever it talks to a local Agent.
   */
  showPrivate?: boolean;
  showSendToChannel?: boolean;
  /** Private posts always display this option unchecked and disabled (v0.1 01, I-07). */
  sendToChannel?: boolean;
  onSendToChannelChange?: (checked: boolean) => void;
  /** A shared thread attached below the field. Without `onRemoveSharedThread` it can't be removed. */
  sharedThread?: ComposerSharedThread;
  onRemoveSharedThread?: () => void;
  /**
   * Text selected in a file, quoted above the field while writing a comment on that part
   * (v0.1 06, FA-02). Plugin comments quote their label.
   */
  quote?: { text: string };
  rowAnchor?: ComposerRowAnchor;
  /** The quote's `x`. The comment is then about the whole file. */
  onRemoveQuote?: () => void;
  /**
   * The screen Context of each plugin view that goes with this message (v0.1 07, AG-05).
   * Shown as chips above the toolbar, under the notice, in Write with AI only.
   */
  screenContexts?: readonly ScreenContext[];
  /** A chip's `x` (`Don't include`). It clears that view's screen Context. */
  onRemoveScreenContext?: (id: string) => void;
  /**
   * The plugin whose view put a draft in this composer (v0.1 07, AG-06). Shows
   * `Drafted by {display name}` just above the composer's top border. Leave it out once
   * the draft is sent or the field is cleared (v0.1 01, I-20).
   */
  draftedBy?: PluginIdentity;
  /** Shown above the toolbar. Pair it with `sendDisabled` when it blocks sending. */
  notice?: ComposerNotice;
  error?: string;
  /**
   * Shown while the PR tab of an Issue thread is chosen. Its `blocked` also turns off
   * the send button (PR-02).
   */
  pullRequest?: ComposerPullRequest;
  sendDisabled?: boolean;
  /**
   * Turns the send button off and says why in its Tooltip, such as `Wait for uploads to
   * finish` while an attachment is uploading or failed (v0.1 01 I-18).
   */
  sendDisabledReason?: string;
  /**
   * The attachments not ready to send, as a `ComposerUploadList`. Shown at the top of the field
   * and scrolls with the text (v0.1 01 I-18).
   */
  uploads?: React.ReactNode;
  /**
   * Names the send button, such as `Create issue` in a dialog. The name shows next to the
   * icon and becomes its accessible name.
   */
  sendLabel?: string;
  /** The host is sending. A Spinner replaces the send icon and the button turns off. */
  sending?: boolean;
  /** The selected item of the send options menu. Defaults to `enter`. */
  sendKey?: ComposerSendKey;
  onSendKeyChange?: (value: ComposerSendKey) => void;
  onAttach?: () => void;
  onMention?: () => void;
  /** Keep recording actions and alerts inside the anchor for the floating context bar. */
  recordingStatus?: React.ReactNode;
  recordingIndicator?: React.ReactNode;
  /** The host submits a private Write reply to the same AI thread and Write with AI to a new side chat. */
  onSend?: () => void;
}

// token-check-ignore-next-line: the composer's upward shadow is a raw Figma value used only here (02. 기초 토큰).
const upwardShadow = "shadow-[0_-1px_2px_rgb(0_0_0/5%)]";

const sendKeyOptions: ReadonlyArray<{
  value: ComposerSendKey;
  label: string;
  description: string;
}> = [
  {
    value: "enter",
    label: "Enter to send",
    description: "Shift+Enter for a new line",
  },
  {
    value: "mod-enter",
    label: "⌘Enter to send",
    description: "Enter for a new line",
  },
];

const sendingStepLabels: Record<ComposerPullRequestStep, string> = {
  committing: "Committing",
  pushing: "Pushing",
  "opening-pull-request": "Opening pull request",
};

const failedStepTitles: Record<ComposerPullRequestStep, string> = {
  committing: "Couldn't commit",
  pushing: "Couldn't push",
  "opening-pull-request": "Couldn't open the pull request",
};

function AuthorAvatar({
  author,
  size,
}: {
  author: ComposerAuthor;
  size: "default" | "sm";
}) {
  return (
    <Avatar size={size}>
      {author.imageUrl && (
        <AvatarImage src={author.imageUrl} alt={author.name} />
      )}
      <AvatarFallback>{nameInitials(author.name)}</AvatarFallback>
    </Avatar>
  );
}

function SendOption({
  label,
  Icon,
  iconOnly,
  checked,
  onCheckedChange,
  disabled,
}: {
  label: string;
  /** Replaces the label when the toolbar runs out of room. */
  Icon: React.ComponentType<React.SVGProps<SVGSVGElement>>;
  iconOnly: boolean;
  checked: boolean;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
}) {
  const checkboxId = React.useId();
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="flex" />}>
        <label
          htmlFor={checkboxId}
          className="flex h-6 items-center gap-1 text-sm whitespace-nowrap text-foreground has-data-disabled:opacity-50"
        >
          <Checkbox
            id={checkboxId}
            className="@max-[14rem]/composer:after:-inset-x-1"
            checked={checked}
            onCheckedChange={(next) => onCheckedChange?.(next)}
            disabled={disabled}
          />
          {iconOnly && <Icon aria-hidden className="size-4" />}
          <span className={cn(iconOnly && "sr-only")}>{label}</span>
        </label>
      </TooltipTrigger>
      {iconOnly && <TooltipContent>{label}</TooltipContent>}
    </Tooltip>
  );
}

// The original's author, channel, posted time, and first three lines, like the card on a shared thread.
function SharedThreadCard({
  thread,
  onRemove,
}: {
  thread: ComposerSharedThread;
  onRemove?: () => void;
}) {
  return (
    <Item
      data-slot="composer-shared-thread"
      variant="outline"
      className="flex-nowrap items-start"
    >
      <ItemMedia>
        <AuthorAvatar author={thread.author} size="sm" />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>
          {thread.author.name}
          <span className="font-normal text-muted-foreground">
            {thread.location}
          </span>
          <DescribedTooltip title={thread.postedAtTitle} focusable>
            <span className="rounded-xs font-normal text-muted-foreground focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring">
              {thread.postedAt}
            </span>
          </DescribedTooltip>
        </ItemTitle>
        <ItemDescription className="line-clamp-3 whitespace-pre-line">
          {thread.body}
        </ItemDescription>
      </ItemContent>
      {onRemove && (
        <ItemActions>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Remove shared thread"
            onClick={onRemove}
          >
            <XIcon />
          </Button>
        </ItemActions>
      )}
    </Item>
  );
}

function SendOptionsMenu({
  value,
  onValueChange,
  delivery,
}: {
  value?: ComposerSendKey;
  onValueChange?: (value: ComposerSendKey) => void;
  delivery?: ComposerPromptDelivery;
}) {
  const steerTimingId = React.useId();
  const sendKeyId = React.useId();
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        render={
          <Button
            variant="outline"
            size="icon"
            aria-label="Send options"
            className="@max-[14rem]/composer:size-7"
          />
        }
      >
        <ChevronDownIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        sideOffset={8}
        align="end"
        className={delivery?.steerAfterCurrentTool ? "w-64" : "w-50"}
      >
        {delivery && (
          <>
            <DropdownMenuGroup>
              <DropdownMenuLabel>While the agent is working</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={delivery.value ?? "queue"}
                onValueChange={(mode) => {
                  if (mode === "queue" || mode === "steer")
                    delivery.onValueChange(mode);
                }}
              >
                <DropdownMenuRadioItem
                  value="steer"
                  aria-label="Send now"
                  aria-describedby={
                    delivery.steerAfterCurrentTool ? steerTimingId : undefined
                  }
                  disabled={delivery.steerDisabled}
                  closeOnClick
                >
                  <span>
                    Send now
                    {delivery.steerAfterCurrentTool && (
                      <span
                        id={steerTimingId}
                        className="block text-xs text-muted-foreground"
                      >
                        After the current tool finishes
                      </span>
                    )}
                  </span>
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="queue" closeOnClick>
                  Queue next
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            const option = sendKeyOptions.find(
              (candidate) => candidate.value === next,
            );
            if (option) onValueChange?.(option.value);
          }}
        >
          {sendKeyOptions.map((option) => (
            <DropdownMenuRadioItem
              key={option.value}
              value={option.value}
              aria-label={option.label}
              aria-describedby={`${sendKeyId}-${option.value}`}
              closeOnClick
            >
              <span>
                {option.label}
                <span
                  id={`${sendKeyId}-${option.value}`}
                  className="block text-xs text-muted-foreground"
                >
                  {option.description}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// Lines of the description being generated, then Stop (v0.1 03, PR-05).
function GeneratingDescription({ onStop }: { onStop?: () => void }) {
  return (
    <div
      data-slot="composer-generating-description"
      role="status"
      aria-label="Generating a description"
      className="flex flex-col items-start gap-2"
    >
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-4/5" />
      <Skeleton className="h-4 w-3/5" />
      {onStop && (
        <Button variant="outline" size="xs" onClick={onStop}>
          <SquareIcon />
          Stop
        </Button>
      )}
    </div>
  );
}

export function Composer({
  size = "standard",
  state = "default",
  placeholder,
  editor,
  inputText = "",
  contextBar,
  agentRun,
  agentPrompt,
  planMode,
  promptQueue,
  editAndResend = false,
  isPrivate = false,
  onPrivateChange,
  privateDisabled = false,
  showPrivate = true,
  showSendToChannel = true,
  sendToChannel = false,
  onSendToChannelChange,
  sharedThread,
  onRemoveSharedThread,
  quote,
  rowAnchor,
  onRemoveQuote,
  screenContexts = [],
  onRemoveScreenContext,
  draftedBy,
  notice,
  error,
  pullRequest,
  sendDisabled = false,
  sendDisabledReason,
  uploads,
  sendLabel: hostSendLabel,
  sending = false,
  sendKey = "enter",
  onSendKeyChange,
  onAttach,
  onMention,
  recordingStatus,
  recordingIndicator,
  onSend,
  className,
  ...props
}: ComposerProps) {
  // Threads written with a local Agent are always private (v0.1 04, rule 2-3).
  const isThreadDraft =
    contextBar.context === "data-channel" ||
    (contextBar.compose ?? "thread") === "thread";
  const inlineModes =
    isThreadDraft &&
    contextBar.context === "channel" &&
    !!contextBar.writingMode?.transcription;
  const writesWithAI =
    contextBar.writingMode?.value === "write-with-ai" &&
    (contextBar.context === "pull-request" || isThreadDraft);
  const requirePrivate = writesWithAI || editAndResend;
  const privatePost = isPrivate || requirePrivate;
  const nextPrompt =
    requirePrivate || (isPrivate && isThreadDraft) ? agentPrompt : undefined;
  const lookup = contextBar.writingMode?.agentLookup;
  const agentNotice = lookup && lookup.state !== "loading" ? lookup : undefined;
  const usage = nextPrompt?.contextUsage;
  const showUsage = Boolean(
    usage &&
      (usage.lastTotalTokens != null ||
        usage.modelContextWindow != null ||
        usage.limits?.length ||
        usage.warnings?.length ||
        usage.onCompact),
  );
  const plan = nextPrompt ?? planMode;
  // What's sent here becomes the Agent's prompt: Write with AI, a Write that continues the
  // AI thread's session, or Edit and resend (P-178). It is always private and never sent to the
  // channel, so the toolbar gives that room to the permission mode and context usage.
  const talksToAgent =
    requirePrivate || nextPrompt !== undefined || agentRun !== undefined;
  const policyNoticeId = React.useId();
  function clearBroadcastIfPrivate(nextPrivate: boolean) {
    if ((privatePost || nextPrivate) && sendToChannel)
      onSendToChannelChange?.(false);
  }
  const editing = promptQueue?.editing;
  const fieldRef = React.useRef<HTMLDivElement>(null);
  const runActive = Boolean(agentRun || nextPrompt?.contextUsage?.runActive);
  const catalog = nextPrompt?.harnessMenu;
  // Commands, skills and Plan mode run the harness, which only the execution device can do.
  const onExecutionDevice =
    talksToAgent &&
    !agentRun?.deviceName &&
    catalog?.isExecutionDevice !== false;
  const planOption = onExecutionDevice ? plan : undefined;
  const harnessMenu =
    onExecutionDevice && catalog?.isExecutionDevice
      ? {
          ...catalog,
          onReview: runActive ? undefined : catalog.onReview,
          onCompactContext: runActive ? undefined : catalog.onCompactContext,
        }
      : undefined;
  const slashMenu: ComposerEditorSlashMenu | undefined =
    harnessMenu || planOption
      ? {
          getOptions: (range) => [
            ...(harnessMenu ? harnessSlashOptions(harnessMenu, range) : []),
            ...(planOption ? [planModeSlashOption(planOption, range)] : []),
          ],
        }
      : undefined;
  const canSave =
    editing &&
    promptQueue?.prompts.some(
      (prompt) => prompt.id === editing.id && prompt.canManage,
    );
  const delivery =
    agentRun &&
    !editing &&
    !editAndResend &&
    !writesWithAI &&
    nextPrompt?.delivery
      ? {
          ...nextPrompt.delivery,
          steerDisabled: Boolean(
            agentRun.deviceName || nextPrompt.delivery.steerDisabled,
          ),
        }
      : undefined;
  const deliveryLabel = delivery?.value === "steer" ? "Send now" : "Queue next";
  const sendLabel =
    hostSendLabel ??
    (editAndResend ? "Send as side chat" : delivery && deliveryLabel);
  // Approve and Request changes send a review, so the icon button says so (v0.1 03, PR 스레드의 입력창).
  const submitsReview =
    contextBar.context === "pull-request" &&
    !contextBar.reviewAction?.commentOnlyReason &&
    (contextBar.reviewAction?.value ?? "comment") !== "comment";
  const sendIconLabel = submitsReview ? "Submit review" : "Send";
  // Like Codex, an empty composer offers Stop in place of Send while the run is active (P-177).
  const stopRun = agentRun?.onStop && sendDisabled ? agentRun : undefined;
  const activePullRequest =
    contextBar.context === "issue" && contextBar.compose === "pr"
      ? pullRequest
      : undefined;
  const generatingDescription =
    activePullRequest?.generatingDescription ?? false;
  const sendingStep = activePullRequest?.sendingStep;
  // The composer is locked while a pull request is being sent (PR-06).
  const locked = sendingStep !== undefined;
  const failure = activePullRequest?.failure;
  const toolbarRef = React.useRef<HTMLDivElement>(null);
  const [toolbarFit, setToolbarFit] = React.useState<{
    width: number;
    density: ComposerToolbarDensity;
  }>({ width: 0, density: "full" });
  const toolbarDensity = toolbarFit.density;
  // Like Codex, the toolbar keeps one row and folds its labels one step at a time while it overflows.
  React.useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar?.clientWidth) return;
    // Overflow can consume the trailing padding before scrollWidth changes.
    const style = getComputedStyle(toolbar);
    const room =
      toolbar.getBoundingClientRect().width -
      Number.parseFloat(style.paddingLeft) -
      Number.parseFloat(style.paddingRight);
    const demand = Array.from(toolbar.children).reduce(
      (sum, item) => sum + item.getBoundingClientRect().width,
      toolbar.childElementCount > 1 ? Number.parseFloat(style.columnGap) : 0,
    );
    if (demand <= room) return;
    const next =
      composerToolbarDensities[
        composerToolbarDensities.indexOf(toolbarDensity) + 1
      ];
    if (next) setToolbarFit((fit) => ({ ...fit, density: next }));
  });
  // More room, or a shorter label set, starts again from full labels.
  const toolbarContent = [
    sendLabel,
    sendingStep,
    editing?.id,
    plan?.planMode,
    talksToAgent,
    nextPrompt?.permissionMode,
    nextPrompt?.hidePermissions,
    showUsage,
    usage?.lastTotalTokens,
    usage?.modelContextWindow,
    Boolean(stopRun),
  ].join("|");
  React.useLayoutEffect(() => {
    setToolbarFit((fit) => ({ ...fit, density: "full" }));
  }, [toolbarContent]);
  React.useEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar) return;
    const observer = new ResizeObserver(() => {
      const width = toolbar.clientWidth;
      setToolbarFit((fit) => {
        if (width === fit.width) return fit;
        return { width, density: width > fit.width ? "full" : fit.density };
      });
    });
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, []);
  const paddingX = size === "standard" ? "px-6" : "px-4";
  const paddingRight = size === "standard" ? "pr-6" : "pr-4";

  let fallbackField: React.ReactNode;
  if (inputText) {
    fallbackField = (
      <p className="whitespace-pre-wrap text-foreground">{inputText}</p>
    );
  } else if (generatingDescription) {
    fallbackField = null;
  } else if (state === "focus") {
    fallbackField = <span aria-hidden className="h-5 w-px bg-foreground" />;
  } else {
    fallbackField = <p className="text-muted-foreground">{placeholder}</p>;
  }

  return (
    <div
      data-slot="composer"
      data-agent-composer={talksToAgent || undefined}
      data-size={size}
      data-state={state}
      className={cn(
        "@container/composer relative flex min-h-0 w-full min-w-0 flex-col bg-background data-[state=focus]:z-30",
        className,
      )}
      {...props}
    >
      {recordingStatus && (
        <div
          data-slot="composer-recording-status"
          className="min-w-0 shrink-0 wrap-anywhere"
        >
          {recordingStatus}
        </div>
      )}
      {promptQueue && (
        <ComposerPromptQueue
          {...promptQueue}
          className={cn(paddingX, promptQueue.className)}
        />
      )}
      {draftedBy && (
        <p
          data-slot="composer-drafted-by"
          className={cn(
            "flex items-center gap-1.5 py-1 text-xs text-muted-foreground",
            paddingX,
          )}
        >
          <PluginIcon icon={draftedBy.icon} className="size-3.5" />
          <span className="min-w-0 truncate">
            Drafted by {draftedBy.displayName}
          </span>
        </p>
      )}
      {inlineModes && (
        <ComposerContext
          size={size === "standard" ? "default" : "small"}
          {...contextBar}
          className={cn(
            "border-t",
            contextBar.tablet ? "border-input" : upwardShadow,
            contextBar.className,
          )}
        />
      )}
      <div
        data-slot="composer-panel"
        className={cn(
          // token-check-ignore-next-line: the editor panel is capped at half the viewport; the queue above it scrolls separately.
          "flex max-h-[50vh] min-h-0 flex-col",
          !(inlineModes && contextBar.tablet) && "border-t",
          !inlineModes && upwardShadow,
        )}
      >
        {failure && (
          <div
            data-slot="composer-failure"
            className={cn("pt-3 pb-1", paddingX)}
          >
            <Alert variant="destructive">
              <CircleAlertIcon />
              <AlertTitle>{failedStepTitles[failure.step]}</AlertTitle>
              <AlertDescription className="whitespace-pre-wrap">
                {failure.message}
              </AlertDescription>
            </Alert>
          </div>
        )}
        {state === "focus" && !inlineModes && (
          <div
            data-slot="composer-context-area"
            // Anchor above the whole composer so the queue and attribution stay usable.
            className={cn(
              "absolute inset-x-0 bottom-full z-30 flex flex-col bg-background",
              upwardShadow,
            )}
            inert={locked}
          >
            <ComposerContext
              size={size === "standard" ? "default" : "small"}
              {...contextBar}
              writingMode={{
                ...contextBar.writingMode,
                promptModel:
                  nextPrompt?.model ?? contextBar.writingMode?.promptModel,
                onValueChange: (mode) => {
                  if (!contextBar.writingMode?.onValueChange) return;
                  clearBroadcastIfPrivate(mode === "write-with-ai");
                  contextBar.writingMode.onValueChange(mode);
                },
              }}
            />
            <Separator />
          </div>
        )}
        {activePullRequest && (
          <div
            data-slot="composer-changes-area"
            className="flex min-h-0 flex-col"
            inert={locked}
          >
            <ComposerChanges
              size={size === "standard" ? "default" : "small"}
              {...activePullRequest}
            />
          </div>
        )}
        {nextPrompt && (
          <div
            data-slot="composer-prompt-status"
            role="status"
            className={cn(
              "flex shrink-0 flex-col gap-1 py-1 text-xs empty:sr-only",
              paddingX,
            )}
          >
            {nextPrompt.fullAccessUnavailable && (
              <p id={policyNoticeId} className="text-badge-amber-foreground">
                Full access is unavailable on this device.
              </p>
            )}
            {nextPrompt.appliesToNextRun && (
              <p className="text-muted-foreground">Applies to the next run</p>
            )}
            <ComposerUsageNotices {...nextPrompt.contextUsage} />
          </div>
        )}
        {agentRun?.requests && (
          <ComposerRequestNotice {...agentRun.requests} className={paddingX} />
        )}
        <div
          data-slot="composer-editor"
          // Two 24px block controls and an 8px inset sit to the left of the text.
          className={cn(
            "flex min-h-0 pt-4 ml-2 pl-12 @max-[14rem]/composer:pr-2",
            paddingRight,
          )}
        >
          <div
            data-slot="composer-input"
            className="flex min-h-0 min-w-0 flex-1 flex-col self-stretch"
          >
            {rowAnchor && contextBar.context === "data-channel" && (
              <div
                data-slot="composer-row-anchor"
                className="flex min-w-0 items-center gap-1 pb-2 text-sm text-muted-foreground"
              >
                <Table2Icon aria-hidden className="size-3 shrink-0" />
                <span
                  className="truncate"
                  title={`${rowAnchor.table} · ${rowAnchor.primaryKey}`}
                >
                  {rowAnchor.table} · {rowAnchor.primaryKey}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Remove row anchor"
                  onClick={rowAnchor.onRemove}
                >
                  <XIcon aria-hidden />
                </Button>
              </div>
            )}
            {quote && (
              <div
                data-slot="composer-quote"
                className="flex items-center gap-2 pb-2"
              >
                <p className="min-w-0 flex-1 truncate border-l-2 border-border pl-2 text-sm text-muted-foreground">
                  {quote.text}
                </p>
                {onRemoveQuote && (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label="Remove quote"
                    onClick={onRemoveQuote}
                  >
                    <XIcon />
                  </Button>
                )}
              </div>
            )}
            <div
              ref={fieldRef}
              data-slot="composer-field"
              className={cn(
                "flex flex-col gap-3 overflow-y-auto pb-3 text-sm @max-[14rem]/composer:min-h-13",
                agentNotice
                  ? "min-h-8"
                  : size === "floating"
                    ? "min-h-0"
                    : "min-h-13",
              )}
              inert={locked}
            >
              {uploads}
              {typeof editor === "function"
                ? editor({ slashMenu })
                : (editor ?? fallbackField)}
              {generatingDescription && (
                <GeneratingDescription
                  onStop={activePullRequest?.onStopGenerating}
                />
              )}
            </div>
            {harnessMenu && (
              <ComposerReviewTargets menu={harnessMenu} anchorRef={fieldRef} />
            )}
            {sharedThread && (
              <div data-slot="composer-attachments" className="pb-3">
                <SharedThreadCard
                  thread={sharedThread}
                  onRemove={onRemoveSharedThread}
                />
              </div>
            )}
            {notice && (
              <div
                data-slot="composer-notice"
                className="flex items-center gap-2 pb-3 text-sm text-muted-foreground"
              >
                {/* The message wraps so the reason after the first sentence stays readable (P-257). */}
                <span className="min-w-0 wrap-anywhere">{notice.message}</span>
                {notice.action && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="shrink-0"
                    onClick={notice.action.onClick}
                  >
                    {notice.action.label === "Try again" && (
                      <RotateCwIcon data-icon="inline-start" />
                    )}
                    {notice.action.label}
                  </Button>
                )}
              </div>
            )}
            {(writesWithAI || nextPrompt) && screenContexts.length > 0 && (
              // The chip row measures its chips in a hidden copy, which mustn't widen the composer.
              <div
                data-slot="composer-screen-contexts"
                className="overflow-hidden pb-3"
              >
                <ScreenContextChips
                  contexts={screenContexts}
                  onRemove={onRemoveScreenContext}
                />
              </div>
            )}
            {delivery?.value === "steer" && delivery.steerAfterCurrentTool && (
              <p className="pb-1 text-xs text-muted-foreground">
                After the current tool finishes
              </p>
            )}
          </div>
        </div>
        {agentNotice && (
          <ComposerAgentNotice
            lookup={agentNotice}
            small={size !== "standard"}
          />
        )}
        {error && (
          <p
            role="alert"
            data-slot="composer-error"
            className={cn(
              "shrink-0 pb-2 text-sm text-destructive wrap-anywhere",
              paddingX,
            )}
          >
            {error}
          </p>
        )}
        <div
          ref={toolbarRef}
          data-slot="composer-toolbar"
          data-density={toolbarDensity}
          // The tools line up with the context bar's tabs above, at the composer's edge padding.
          className={cn(
            talksToAgent ? "items-center" : "items-end",
            "flex shrink-0 justify-between gap-2 pb-4 @max-[14rem]/composer:gap-1 @max-[14rem]/composer:px-2",
            paddingX,
          )}
        >
          {/* The tools give their room to the sending step, which is longer than the send button. */}
          {!locked && (
            <div
              data-slot="composer-tools"
              className="flex flex-none items-center gap-2 @max-[14rem]/composer:gap-1 @max-[14rem]/composer:[&>button]:size-6"
            >
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Attach"
                onClick={onAttach}
              >
                <PlusIcon />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Mention"
                onClick={onMention}
              >
                <AtSignIcon />
              </Button>
              {recordingIndicator}
              {activePullRequest?.onRegenerateDescription &&
                activePullRequest.mode !== "update" && (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label="Regenerate description"
                          disabled={
                            generatingDescription ||
                            activePullRequest.blocked !== undefined
                          }
                          onClick={activePullRequest.onRegenerateDescription}
                        />
                      }
                    >
                      <SparklesIcon />
                    </TooltipTrigger>
                    <TooltipContent>Regenerate description</TooltipContent>
                  </Tooltip>
                )}
              {plan?.planMode && (
                <ComposerPlanModeToggle
                  density={toolbarDensity}
                  onPlanModeChange={plan.onPlanModeChange}
                />
              )}
            </div>
          )}
          <div
            data-slot="composer-send-options"
            className="ml-auto flex flex-none items-center gap-2 @max-[14rem]/composer:gap-1"
          >
            {nextPrompt && !nextPrompt.hidePermissions && (
              <ComposerPermissionMenu
                density={toolbarDensity}
                permissionMode={nextPrompt.permissionMode}
                onPermissionModeChange={nextPrompt.onPermissionModeChange}
                fullAccessUnavailable={nextPrompt.fullAccessUnavailable}
                policyNoticeId={policyNoticeId}
              />
            )}
            {showUsage && (
              <ComposerContextUsage
                density={toolbarDensity}
                {...usage}
                runActive={runActive}
              />
            )}
            {showPrivate && !talksToAgent && (
              <SendOption
                label="Private"
                Icon={LockIcon}
                iconOnly={!showsSettingLabels(toolbarDensity)}
                checked={privatePost}
                onCheckedChange={(checked) => {
                  if (!onPrivateChange) return;
                  clearBroadcastIfPrivate(checked);
                  onPrivateChange(checked);
                }}
                disabled={privateDisabled || requirePrivate || locked}
              />
            )}
            {showSendToChannel && !talksToAgent && (
              <SendOption
                label="Send to channel"
                Icon={HashIcon}
                iconOnly={toolbarDensity !== "full"}
                checked={!privatePost && sendToChannel}
                onCheckedChange={onSendToChannelChange}
                disabled={privatePost || locked}
              />
            )}
            {sendingStep ? (
              <span
                data-slot="composer-sending"
                role="status"
                className="flex h-8 items-center gap-2 text-sm whitespace-nowrap text-muted-foreground"
              >
                <Spinner aria-hidden />
                {sendingStepLabels[sendingStep]}
              </span>
            ) : editing ? (
              <ButtonGroup>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => editing.onCancelEdit(editing.id)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={
                    !canSave ||
                    sendDisabled ||
                    editing.saveDisabled ||
                    promptQueue?.alreadyStarted
                  }
                  onClick={() => editing.onSave(editing.id)}
                >
                  Save changes
                </Button>
              </ButtonGroup>
            ) : (
              <ButtonGroup>
                {stopRun ? (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          variant="outline"
                          size="icon"
                          type="button"
                          aria-label="Stop"
                          className="@max-[14rem]/composer:size-7"
                          disabled={stopRun.stopDisabled}
                          onClick={stopRun.onStop}
                        />
                      }
                    >
                      <SquareIcon className="size-3 fill-current" />
                    </TooltipTrigger>
                    <TooltipContent>Stop</TooltipContent>
                  </Tooltip>
                ) : (
                  <Tooltip
                    disabled={
                      !sendDisabledReason &&
                      !submitsReview &&
                      (!sendLabel || toolbarDensity !== "tight")
                    }
                  >
                    <TooltipTrigger
                      render={
                        <Button
                          variant="outline"
                          size={
                            sendLabel && toolbarDensity !== "tight"
                              ? "sm"
                              : "icon"
                          }
                          type="button"
                          aria-label={sendLabel ?? sendIconLabel}
                          aria-description={sendDisabledReason}
                          aria-busy={sending || undefined}
                          disabled={
                            sending ||
                            sendDisabled ||
                            sendDisabledReason !== undefined ||
                            activePullRequest?.blocked !== undefined ||
                            (delivery?.value === "steer" &&
                              delivery.steerDisabled)
                          }
                          focusableWhenDisabled={Boolean(sendDisabledReason)}
                          className={cn(
                            "aria-disabled:opacity-50",
                            (!sendLabel || toolbarDensity === "tight") &&
                              "@max-[14rem]/composer:size-7",
                          )}
                          onClick={onSend}
                        />
                      }
                    >
                      {sending ? (
                        <Spinner aria-hidden />
                      ) : delivery && delivery.value !== "steer" ? (
                        <ListPlusIcon />
                      ) : (
                        <SendHorizontalIcon />
                      )}
                      {toolbarDensity !== "tight" && sendLabel}
                    </TooltipTrigger>
                    <TooltipContent>
                      {sendDisabledReason ?? sendLabel ?? sendIconLabel}
                    </TooltipContent>
                  </Tooltip>
                )}
                <SendOptionsMenu
                  value={sendKey}
                  onValueChange={onSendKeyChange}
                  delivery={delivery}
                />
              </ButtonGroup>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
