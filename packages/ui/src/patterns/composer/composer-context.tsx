import { Button, buttonVariants } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { Separator } from "@work-system/ui/components/ui/separator";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  Tabs,
  TabsList,
  TabsTrigger,
} from "@work-system/ui/components/ui/tabs";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { cn } from "@work-system/ui/lib/utils";
import {
  AudioLinesIcon,
  BotIcon,
  CircleCheckIcon,
  DiffIcon,
  GitBranchIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  ListTodoIcon,
  type LucideIcon,
  MessageCircleIcon,
  PencilIcon,
} from "lucide-react";
import * as React from "react";
import "./composer.css";
import {
  ComposerIssueFields,
  type ComposerIssueFieldsProps,
} from "./composer-issue-fields";
import { ComposerModelPicker } from "./composer-model-picker";

/** Where the composer is placed. Figma: `Context`. */
export type ComposerContextValue =
  | "channel"
  | "data-channel"
  | "thread"
  | "issue"
  | "pull-request";

/** Figma: `Size`. Default for standard tabs, Small for split and floating tabs. */
export type ComposerContextSize = "default" | "small";

/** The message type being written. Figma: `Compose`. */
export type ComposerComposeValue = "thread" | "issue" | "pr";

export type ComposerWritingModeValue = "write" | "write-with-ai";

export type ComposerPRStatusValue = "draft" | "ready-for-review";

export type ComposerReviewActionValue =
  | "comment"
  | "approve"
  | "request-changes";

export interface ComposerAIModelOption {
  value: string;
  label: string;
  /** An Agent whose model is turned off in Models. It stays in the menu but can't be chosen. */
  disabled?: boolean;
}

/** One step of the model path. Its trigger shows the label of the selected option. */
export interface ComposerAIModelStep {
  value: string;
  options: ReadonlyArray<ComposerAIModelOption>;
  onValueChange?: (value: string) => void;
}

/**
 * The local Agent that answers in Write with AI, shown as `{Prefix} > {model alias} > {effort}`.
 * Each step opens a menu of its options.
 */
export interface ComposerAIModel {
  /** Harness Prefix of a registered local Agent, such as `Codex`. */
  harness: ComposerAIModelStep;
  /** Aliases of the models registered for the harness. */
  model: ComposerAIModelStep;
  /** Efforts the model supports. Leave it out for a model without effort levels. */
  reasoningEffort?: ComposerAIModelStep;
  /** Adds `Manage agents` at the bottom of every step's menu. It opens the Agents screen. */
  onManageAgents?: () => void;
}

interface TabOption<Value extends string> {
  value: Value;
  label: string;
  icon: LucideIcon;
  iconClassName?: string;
  disabled?: boolean;
  disabledReason?: string;
}

// Tabs (segmented). Icon-only tabs keep their label for assistive technology.
function SegmentedTabs<Value extends string>({
  value,
  onValueChange,
  options,
  showLabels = false,
  showLabelTooltips = false,
  label,
}: {
  value: Value;
  onValueChange?: (value: Value) => void;
  options: ReadonlyArray<TabOption<Value>>;
  /** Below 384px of context controls the labels hide and the tabs keep only their icons. */
  showLabels?: boolean;
  showLabelTooltips?: boolean;
  label: string;
}) {
  return (
    <Tabs
      value={value}
      onValueChange={(next) => {
        const selected = options.find((option) => option.value === next);
        if (selected && !selected.disabled) onValueChange?.(selected.value);
      }}
    >
      <TabsList aria-label={label}>
        {options.map(
          ({
            value: optionValue,
            label: optionLabel,
            icon: Icon,
            iconClassName,
            disabled,
            disabledReason,
          }) => {
            const tooltip =
              disabledReason ?? (showLabelTooltips ? optionLabel : undefined);
            const tab = (
              <TabsTrigger
                key={optionValue}
                value={optionValue}
                disabled={disabled}
                className={
                  disabledReason
                    ? "aria-disabled:pointer-events-auto"
                    : undefined
                }
                aria-label={showLabels ? undefined : optionLabel}
                aria-description={disabledReason}
              >
                <Icon className={iconClassName} />
                {showLabels && (
                  <span className="@max-sm/composer-context:sr-only">
                    {optionLabel}
                  </span>
                )}
              </TabsTrigger>
            );
            return tooltip ? (
              <Tooltip key={optionValue}>
                <TooltipTrigger render={tab} />
                <TooltipContent role="tooltip">{tooltip}</TooltipContent>
              </Tooltip>
            ) : (
              tab
            );
          },
        )}
      </TabsList>
    </Tabs>
  );
}

const composeOptions: ReadonlyArray<TabOption<ComposerComposeValue>> = [
  { value: "thread", label: "Thread", icon: MessageCircleIcon },
  { value: "issue", label: "Issue", icon: ListTodoIcon },
  { value: "pr", label: "PR", icon: GitPullRequestIcon },
];

const dataChannelComposeOptions = composeOptions.map((option) =>
  option.value === "thread"
    ? option
    : {
        ...option,
        disabled: true,
        disabledReason:
          "Issues belong to a project. Share this thread to a project channel to make it an issue.",
      },
);

const writingModeOptions: ReadonlyArray<TabOption<ComposerWritingModeValue>> = [
  { value: "write", label: "Write", icon: PencilIcon },
  { value: "write-with-ai", label: "Write with AI", icon: BotIcon },
];

/** A temporary channel mode. The underlying writer keeps its own draft and delivery. */
type TranscriptionMode =
  | { active?: false; onSelect: () => void }
  | { active: true; busy: boolean; draft: boolean; help: React.ReactNode };

function useWritingModeFit(list: React.RefObject<HTMLDivElement | null>) {
  const [iconsOnly, setIconsOnly] = React.useState(false);
  React.useLayoutEffect(() => {
    const row = list.current?.closest<HTMLElement>(
      '[data-slot="composer-writing-mode"]',
    );
    if (!row) return;
    const measure = () => {
      const available = row.getBoundingClientRect().width;
      if (!available) return;
      // Measure the same nodes at their full intrinsic width, including the
      // untruncated model path. Never use the collapsed width to decide fit.
      row.setAttribute("data-measure-modes", "");
      const required = row.getBoundingClientRect().width;
      row.removeAttribute("data-measure-modes");
      setIconsOnly(required > available);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const resize = new ResizeObserver(measure);
    resize.observe(row);
    const content = new MutationObserver(measure);
    content.observe(row, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    document.fonts?.addEventListener("loadingdone", measure);
    return () => {
      resize.disconnect();
      content.disconnect();
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, [list]);
  return iconsOnly;
}

function ChannelWritingTabs({
  value,
  onValueChange,
  transcription,
  tablet,
}: {
  value: ComposerWritingModeValue;
  onValueChange?: ComposerWritingModeProps["onValueChange"];
  transcription: TranscriptionMode;
  tablet?: boolean;
}) {
  const list = React.useRef<HTMLDivElement>(null);
  const iconsOnly = useWritingModeFit(list);
  const restoringFocus = React.useRef(false);
  const focusTranscribe = React.useCallback((tab: HTMLButtonElement | null) => {
    if (!tab) return;
    restoringFocus.current = true;
    tab.focus({ preventScroll: true });
    restoringFocus.current = false;
  }, []);
  const modes = [
    ...writingModeOptions,
    { value: "transcribe" as const, label: "Transcribe", icon: AudioLinesIcon },
  ];
  return (
    <Tabs
      className="shrink-0"
      value={transcription.active ? "transcribe" : value}
      onValueChange={(next) => {
        if (transcription.active && transcription.busy) return;
        if (next === "transcribe" && !transcription.active)
          transcription.onSelect();
        else if (next === "write" || (next === "write-with-ai" && !tablet))
          onValueChange?.(next);
      }}
    >
      <TabsList
        ref={list}
        aria-label="Writing mode"
        activateOnFocus={false}
        data-icons-only={iconsOnly || undefined}
      >
        {modes.map(({ value: mode, label, icon: Icon }) => {
          if (tablet && mode === "write-with-ai") return null;
          const draft =
            mode === "write" && transcription.active && transcription.draft;
          const tab = (
            <TabsTrigger
              value={mode}
              data-mode={mode}
              ref={
                mode === "transcribe" && transcription.active
                  ? focusTranscribe
                  : undefined
              }
              className={tablet ? "min-w-max flex-none" : undefined}
              disabled={transcription.active && transcription.busy}
              aria-label={label}
              aria-description={draft ? "Return to your draft" : undefined}
            >
              {draft ? (
                <span className="relative inline-flex shrink-0">
                  <Icon />
                  <span
                    aria-hidden
                    className="pointer-events-none absolute -top-px left-3 size-1.5 rounded-full bg-foreground ring-2 ring-muted"
                  />
                </span>
              ) : (
                <Icon />
              )}
              <span data-slot="composer-mode-label">{label}</span>
            </TabsTrigger>
          );
          return (
            <Tooltip
              key={mode}
              disabled={!iconsOnly}
              onOpenChange={(open, details) => {
                if (open && restoringFocus.current) details.cancel();
              }}
            >
              <TooltipTrigger render={tab} />
              <TooltipContent>{label}</TooltipContent>
            </Tooltip>
          );
        })}
      </TabsList>
    </Tabs>
  );
}

const prStatusOptions: ReadonlyArray<TabOption<ComposerPRStatusValue>> = [
  { value: "draft", label: "Draft", icon: GitPullRequestDraftIcon },
  {
    value: "ready-for-review",
    label: "Ready for review",
    icon: GitPullRequestIcon,
  },
];

const reviewActionOptions: ReadonlyArray<TabOption<ComposerReviewActionValue>> =
  [
    { value: "comment", label: "Comment", icon: MessageCircleIcon },
    {
      value: "approve",
      label: "Approve",
      icon: CircleCheckIcon,
      iconClassName: "text-success-foreground",
    },
    {
      value: "request-changes",
      label: "Request changes",
      icon: DiffIcon,
      iconClassName: "text-destructive",
    },
  ];

/** The lookup belongs to the active prompt, independently of any draft or upload error. */
export type ComposerAgentLookup =
  | { state: "loading" }
  | { state: "failed"; reason?: string; onRetry?: () => void }
  | { state: "unavailable"; harness: string; onManageAgents: () => void };

export interface ComposerWritingModeProps
  extends Omit<React.ComponentProps<"div">, "children"> {
  transcription?: TranscriptionMode;
  tablet?: boolean;
  value?: ComposerWritingModeValue;
  onValueChange?: (value: ComposerWritingModeValue) => void;
  /** Shown next to the tabs in Write with AI. Setup can replace it when registration is available. */
  aiModel?: ComposerAIModel;
  /** Model for this prompt, including a private Write reply that continues its AI thread. */
  promptModel?: ComposerAIModel;
  agentLookup?: ComposerAgentLookup;
  /** Opens the Add agent dialog when the member has no registered local Agent. */
  onSetUpAgent?: () => void;
}

export function ComposerWritingMode({
  value = "write",
  onValueChange,
  transcription,
  tablet,
  aiModel,
  promptModel,
  agentLookup,
  onSetUpAgent,
  className,
  ...props
}: ComposerWritingModeProps) {
  const writesWithAI = !transcription?.active && value === "write-with-ai";
  const model = promptModel ?? (writesWithAI ? aiModel : undefined);

  return (
    <div
      data-slot="composer-writing-mode"
      className={cn(
        "flex min-w-0 items-center gap-2",
        (model || agentLookup || onSetUpAgent) && "flex-1",
        transcription && "flex-1 gap-2.5",
        className,
      )}
      {...props}
    >
      {transcription ? (
        <ChannelWritingTabs
          value={value}
          onValueChange={onValueChange}
          transcription={transcription}
          tablet={tablet}
        />
      ) : (
        <SegmentedTabs
          value={value}
          onValueChange={onValueChange}
          options={writingModeOptions}
          label="Writing mode"
        />
      )}
      {model && <ComposerModelPicker model={model} />}
      {!model && agentLookup?.state === "loading" && (
        <span
          role="status"
          aria-label="Loading agents"
          className="flex shrink-0 items-center gap-1.5 text-sm whitespace-nowrap text-muted-foreground @max-[422px]/composer-context:ml-auto @max-[358px]/composer:gap-1 @max-[358px]/composer:text-xs"
        >
          <Spinner aria-hidden />
          <span className="@max-[314px]/composer-context:hidden">
            Loading agents…
          </span>
          <span className="hidden @max-[314px]/composer-context:inline">
            Loading…
          </span>
        </span>
      )}
      {!model && !agentLookup && onSetUpAgent && (
        <Button
          data-agent-setup=""
          variant="outline"
          size="sm"
          className={cn(
            "@max-[422px]/composer-context:ml-auto",
            !(transcription && writesWithAI) &&
              "@max-[358px]/composer:h-6 @max-[358px]/composer:px-2 @max-[358px]/composer:text-xs",
          )}
          onClick={onSetUpAgent}
        >
          Set up agent
        </Button>
      )}
    </div>
  );
}

export interface ComposerPRStatusProps {
  value?: ComposerPRStatusValue;
  onValueChange?: (value: ComposerPRStatusValue) => void;
}

export function ComposerPRStatus({
  value = "draft",
  onValueChange,
}: ComposerPRStatusProps) {
  // The labeled tabs and the compose tabs need about 340px. A main tab about 410px wide or a
  // floating tab leaves less beside the current Issue button, so the tabs turn icon-only
  // there and the Tooltip names them.
  return (
    <SegmentedTabs
      value={value}
      onValueChange={onValueChange}
      options={prStatusOptions}
      showLabels
      showLabelTooltips
      label="PR status"
    />
  );
}

export interface ComposerReviewActionProps {
  value?: ComposerReviewActionValue;
  onValueChange?: (value: ComposerReviewActionValue) => void;
  /** Select Comment and explain why the other verdicts are unavailable (RV-02). */
  commentOnlyReason?: string;
}

export function ComposerReviewAction({
  value = "comment",
  onValueChange,
  commentOnlyReason,
}: ComposerReviewActionProps) {
  const options = commentOnlyReason
    ? reviewActionOptions.map((option) =>
        option.value === "comment"
          ? option
          : { ...option, disabled: true, disabledReason: commentOnlyReason },
      )
    : reviewActionOptions;
  return (
    <SegmentedTabs
      value={commentOnlyReason ? "comment" : value}
      onValueChange={onValueChange}
      options={options}
      showLabelTooltips
      label="Review action"
    />
  );
}

/**
 * The current issue button of a project channel and its threads (v0.1 03, 현재 Issue 버튼).
 * Leave `id` out when the project has no current issue. The button then shows the checked-out
 * branch with the Tooltip `No current issue`, or `No current issue` without a local folder.
 */
export interface ComposerCurrentIssue {
  id?: string;
  /** The checked-out branch of the linked folder, shown when there is no current issue (P-058). */
  branch?: string;
  /** The stage of the issue's pull request. Its icon is the draft icon until the PR opens. */
  prStage?: "draft" | "open";
  /** Usually CurrentIssueMenuContent from patterns/project. With it the button opens the menu. */
  menu?: React.ReactNode;
  /** While the local runtime is disconnected the button looks off and its Tooltip says `Restart Work System and try again.` (LF-02). */
  runtimeDisconnected?: boolean;
  /** Used without a menu, such as opening Link local folder on a device without the folder (LF-04). */
  onClick?: () => void;
}

export interface ComposerContextProps
  extends Omit<React.ComponentProps<"div">, "children"> {
  context: ComposerContextValue;
  /** The tablet has no local Agent. */
  tablet?: boolean;
  size?: ComposerContextSize;
  /** Ignored when `context` is "pull-request", which always writes a review. */
  compose?: ComposerComposeValue;
  onComposeChange?: (value: ComposerComposeValue) => void;
  /**
   * Turns off the Issue tab, as in direct messages and the chat with yourself (v0.1 05, DM-10).
   * A string also says why in a Tooltip, as in a workspace channel (v0.1 03,
   * `Issues can only be created in project channels`).
   */
  issueDisabled?: boolean | string;
  writingMode?: ComposerWritingModeProps;
  issueFields?: ComposerIssueFieldsProps;
  prStatus?: ComposerPRStatusProps;
  reviewAction?: ComposerReviewActionProps;
  currentIssue?: ComposerCurrentIssue;
}

export function ComposerContext({
  context,
  size = "default",
  tablet = false,
  compose = "thread",
  onComposeChange,
  issueDisabled = false,
  writingMode,
  issueFields,
  prStatus,
  reviewAction,
  currentIssue,
  className,
  ...props
}: ComposerContextProps) {
  const isPullRequest = context === "pull-request";
  const isDataChannel = context === "data-channel";
  const activeCompose = isPullRequest || isDataChannel ? "thread" : compose;
  const transcription =
    context === "channel" && activeCompose === "thread"
      ? writingMode?.transcription
      : undefined;
  const availableComposeOptions = isDataChannel
    ? dataChannelComposeOptions
    : composeOptions
        .filter((option) => context === "issue" || option.value !== "pr")
        .map((option) =>
          option.value === "issue"
            ? {
                ...option,
                disabled: Boolean(
                  issueDisabled ||
                    (transcription?.active && transcription.busy),
                ),
                disabledReason:
                  typeof issueDisabled === "string" ? issueDisabled : undefined,
              }
            : option,
        );
  // Small sizes keep the current Issue only where a PR is being created for it.
  const showCurrentIssue =
    !isDataChannel &&
    currentIssue &&
    (size === "default" || (context === "issue" && activeCompose === "pr"));
  return (
    <div
      data-slot="composer-context"
      data-size={size}
      data-channel-modes={
        transcription
          ? transcription.active
            ? "transcribe"
            : (writingMode?.value ?? "write")
          : undefined
      }
      className={cn(
        "flex items-start gap-2.5 py-1",
        size === "default" ? "px-6" : "px-4",
        transcription && "shrink-0",
        className,
      )}
      {...props}
    >
      <div
        data-slot="composer-context-controls"
        className={cn(
          // Keep the switches together. Only agent setup moves below them in narrow channels.
          "@container/composer-context flex min-w-0 flex-1 items-center",
          size === "default" || transcription ? "gap-2.5" : "gap-2",
        )}
      >
        {isPullRequest ? (
          <ComposerReviewAction {...reviewAction} />
        ) : (
          <SegmentedTabs
            value={activeCompose}
            onValueChange={onComposeChange}
            options={availableComposeOptions}
            label="Message type"
          />
        )}
        {activeCompose === "thread" && (!tablet || transcription) && (
          <div
            data-slot={
              transcription
                ? "composer-channel-writing-controls"
                : "composer-writing-controls"
            }
            className={cn(
              "flex min-w-0 flex-1 items-center",
              size === "default" || transcription ? "gap-2.5" : "gap-2",
            )}
          >
            <Separator orientation="vertical" />
            <ComposerWritingMode
              {...writingMode}
              tablet={tablet}
              transcription={transcription}
            />
            {transcription?.active && transcription.help}
          </div>
        )}
        {activeCompose === "issue" && <ComposerIssueFields {...issueFields} />}
        {activeCompose === "pr" && <ComposerPRStatus {...prStatus} />}
      </div>
      {showCurrentIssue && (
        <CurrentIssueButton
          currentIssue={currentIssue}
          canFold={
            size === "default" &&
            !!transcription &&
            !transcription.active &&
            !tablet &&
            writingMode?.value === "write-with-ai"
          }
        />
      )}
    </div>
  );
}

// Keep the same reservation through lookup, setup and model selection. The
// standard row needs two 24px insets, 195px for the icon groups, rule and
// gaps, and 99px for Set up agent.
const projectAgentRowWidth = 48 + 195 + 99;

function CurrentIssueButton({
  currentIssue,
  canFold,
}: {
  currentIssue: ComposerCurrentIssue;
  canFold: boolean;
}) {
  const area = React.useRef<HTMLDivElement>(null);
  const fullSize = React.useRef<HTMLSpanElement>(null);
  const [compact, setCompact] = React.useState(false);
  const folded = canFold && compact;
  React.useLayoutEffect(() => {
    const row = area.current?.parentElement;
    // The icon's own width must never decide whether the label fits.
    const natural = folded ? fullSize.current : area.current;
    if (!canFold || !row || !natural) return;
    const fit = () => {
      const pane = row.getBoundingClientRect().width;
      if (!pane) return;
      // Keep the icon at the boundary when the only spare room is subpixel.
      const free = pane - natural.getBoundingClientRect().width;
      setCompact(Math.floor(free) <= projectAgentRowWidth);
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(row);
    observer.observe(natural);
    return () => observer.disconnect();
  }, [canFold, folded]);

  const {
    id,
    branch,
    prStage,
    menu,
    runtimeDisconnected = false,
    onClick,
  } = currentIssue;
  const Icon =
    prStage === "open" ? GitPullRequestIcon : GitPullRequestDraftIcon;
  const content = id ? (
    <>
      <Icon
        data-icon="inline-start"
        className={cn(prStage === "open" && "text-success-foreground")}
      />
      {id}
    </>
  ) : branch ? (
    <>
      <GitBranchIcon data-icon="inline-start" />
      <span className="max-w-40 truncate">{branch}</span>
    </>
  ) : (
    "No current issue"
  );
  const Mark = id ? Icon : GitBranchIcon;
  const name = id
    ? `Current issue ${id}`
    : branch
      ? `No current issue · ${branch}`
      : "No current issue";
  const hasMenu = !!menu && !runtimeDisconnected;
  const linkFolder = !id && !branch && !menu && onClick;
  const tooltip = runtimeDisconnected
    ? "Restart Work System and try again."
    : folded
      ? linkFolder
        ? "No current issue · Link local folder"
        : name
      : !id && branch
        ? "No current issue"
        : undefined;
  const button = (
    <Button
      variant="ghost"
      size={folded ? "icon-sm" : "default"}
      data-folded-issue={folded || undefined}
      aria-label={folded ? name : undefined}
      aria-disabled={runtimeDisconnected || undefined}
      className={cn(
        !id && "text-muted-foreground",
        runtimeDisconnected && "opacity-50",
        canFold && "transition-colors",
      )}
      onClick={hasMenu || runtimeDisconnected ? undefined : onClick}
    >
      {folded ? (
        <Mark
          aria-hidden
          className={cn(id && prStage === "open" && "text-success-foreground")}
        />
      ) : (
        content
      )}
    </Button>
  );
  const trigger = hasMenu ? <DropdownMenuTrigger render={button} /> : button;
  // Keep the same trigger mounted when the pane changes size under keyboard focus.
  const control =
    canFold || tooltip ? (
      <Tooltip disabled={!tooltip}>
        <TooltipTrigger render={trigger} />
        <TooltipContent align={folded ? "end" : "center"}>
          {folded ? (
            <span data-slot="composer-issue-tooltip" className="wrap-anywhere">
              {tooltip}
            </span>
          ) : (
            tooltip
          )}
        </TooltipContent>
      </Tooltip>
    ) : (
      trigger
    );

  return (
    <div
      ref={area}
      data-slot="composer-current-issue-area"
      className={cn("flex", folded && "self-center")}
    >
      {hasMenu ? (
        <DropdownMenu modal={false}>
          {control}
          {menu}
        </DropdownMenu>
      ) : (
        control
      )}
      {folded && (
        <span
          ref={fullSize}
          aria-hidden
          className={cn(
            buttonVariants({ variant: "ghost" }),
            "pointer-events-none invisible absolute right-full w-max",
          )}
        >
          {content}
        </span>
      )}
    </div>
  );
}
