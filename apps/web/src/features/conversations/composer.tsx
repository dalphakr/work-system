import { Menu } from "@base-ui/react/menu";
import { Popover } from "@base-ui/react/popover";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MarkdownEditor, type MarkdownEditorHandle } from "@work-system/editor";
import { MarkdownView, matchingTeamMentions } from "@work-system/markdown";
import { promptSettings } from "@work-system/protocol/agent-runs";
import type {
  ConversationChannel,
  ConversationThread,
} from "@work-system/protocol/conversations";
import {
  conversationCommands,
  conversationThread,
  type SelectedFileMention,
} from "@work-system/protocol/conversations";
import {
  isDataChannel,
  type RowAnchor,
} from "@work-system/protocol/data-channels";
import type { PluginScreenContext } from "@work-system/protocol/plugin-screen-context";
import { githubCommands } from "@work-system/protocol/projects";
import { Button } from "@work-system/ui/components/ui/button";
import { DropdownMenuItem } from "@work-system/ui/components/ui/dropdown-menu";
import {
  Composer,
  type ComposerRowAnchor,
} from "@work-system/ui/patterns/composer/composer";
import type { ComposerAgentRun } from "@work-system/ui/patterns/composer/composer-agent-run";
import type {
  ComposerAgentLookup,
  ComposerComposeValue,
  ComposerWritingModeValue,
} from "@work-system/ui/patterns/composer/composer-context";
import {
  type ComposerHarnessAction,
  harnessSlashOptions,
} from "@work-system/ui/patterns/composer/composer-harness-menu";
import type {
  ComposerIssuePriorityValue,
  ComposerIssueStatusValue,
} from "@work-system/ui/patterns/composer/composer-issue-fields";
import {
  ComposerMentionMenu,
  composerMentionAgentId,
  composerMentionTeamId,
} from "@work-system/ui/patterns/composer/composer-mention-menu";
import { planModeSlashOption } from "@work-system/ui/patterns/composer/composer-prompt-settings";
import { FileIcon, LayoutGridIcon, UploadIcon } from "lucide-react";
import {
  type MouseEvent,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { z } from "zod";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { historyAccessChanged } from "../../history-access";
import { useTabletMention, useTabletReplyScroll } from "../../ipad/chat";
import { anchorMentionMenu } from "../../ipad/mention-menu";
import { isIPad } from "../../ipad/platform.ts";
import { FrameNavigation } from "../../location-link";
import { modelListKey } from "../../model-recovery";
import { useComposerPluginContexts } from "../../plugin-screen-contexts";
import {
  readStorage,
  readStorageJson,
  removeStorage,
  type StorageTarget,
  writeStorage,
} from "../../storage.ts";
import { createUuid } from "../../uuid";
import {
  conversationDraftKey,
  conversationDraftStorage,
} from "../account/shell-storage";
import { AddAgentDialog } from "../local/agent-screens";
import {
  hasLocalRuntime,
  LocalCommandError,
  localCommand,
  localRuntimeUnavailable,
} from "../local/client";
import {
  type AgentChoice,
  type AIModelRow,
  agentPostName,
  getAgentComposerOptions,
  rememberAgentChoice,
  sendAgentPrompt,
  withModelList,
} from "../local/composer";
import { harnessNames } from "../local/harness";
import { useModelList } from "../local/model-list";
import { threadBlockTransfer } from "../markdown/block-transfer";
import { createAppPicker } from "../plugins/app-picker";
import { InstalledAppIcon } from "../plugins/installed-app-icon";
import { ProjectPullComposer } from "../projects/pull-composer";
import {
  nextTableSubmissionId,
  type TableDraftSubmission,
} from "../structured-data/table-comments-draft";
import {
  draftSkillReferences,
  listSkillActions,
  matchesAgent,
  modelSteps,
} from "./agent-options";
import { compactionFailure } from "./agent-run-compaction";
import type { LocalAgentDetail } from "./agent-run-data";
import { agentLookupFailure } from "./composer-agent";
import { useComposerError } from "./composer-error";
import { useComposerFileDrop } from "./composer-file-drop";
import { useComposerFocus } from "./composer-focus";
import { useComposerIssue } from "./current-issue";
import { key } from "./data";
import { DraftQueryResults } from "./draft-query";
import { useFileMentionSelection } from "./file-mention-selection";
import { ConversationFileMentions } from "./file-mentions";
import { enqueuePost, type LocalPost, syncPost } from "./local-posts";
import {
  type PluginDraft,
  type PluginDraftAuthor,
  type PluginDraftReceiver,
  restoreDraftAuthor,
} from "./plugin-composer";
import { cloudAgentServiceNames } from "./post-author";
import {
  deliverPrompt,
  type PromptSettings,
  type QueuedPrompt,
  queuedSettingsLabel,
  useRunningPrompts,
} from "./prompt-queue";
import { type PreviousPrompt, resendPrompt } from "./resend-prompt";
import { useCaptureComposer } from "./transcription/composer";
import { UploadCancelled, useUploads, withoutAttachment } from "./upload-queue";

type Props = ScreenProps & {
  channel: ConversationChannel;
  dataTargetName?: string;
  rowAnchor?: {
    anchor: RowAnchor;
    display: ComposerRowAnchor;
  };
  onRowAnchorPosted?: () => void;
  parent?: ConversationThread;
  inlineReviewDiscussion?: boolean;
  dataReviewDiscussion?: boolean;
  projectName?: string;
  agentRootId?: string;
  agentRun?: ComposerAgentRun;
  localAgent?: LocalAgentDetail;
  resend?: { source: PreviousPrompt; requestId: string };
  onFinishResend?: () => void;
  observeContextArea?: (area: HTMLElement) => undefined | (() => void);
  /** Opens in Write with AI. Used by a PR review composer (04 2-1). */
  startWithAi?: boolean;
  /** Choosing Write returns to the host's own composer, like a PR review's. */
  onWrite?: () => void;
};
type AgentDestination =
  | { remoteThreadId: string }
  | { parentAiThreadId: string };

function defaultAgentChoice(
  options: Awaited<ReturnType<typeof getAgentComposerOptions>>,
): AgentChoice | null {
  const { selected } = options;
  if (!selected) return null;
  const model = options.agents.find((agent) => matchesAgent(agent, selected));
  return {
    ...selected,
    effort:
      model?.defaultEffort && model.efforts.includes(model.defaultEffort)
        ? model.defaultEffort
        : "",
  };
}

const statuses = {
  backlog: "backlog",
  "to-do": "todo",
  "in-progress": "in_progress",
  "need-review": "need_review",
  completed: "completed",
  closed: "closed",
} as const;

const draftTextSelection = z.object({
  anchor: z.number().int().nonnegative(),
  head: z.number().int().nonnegative(),
});

const reviewReplyAttempt = z.object({
  id: z.uuid(),
  body: z.string(),
  file_mentions: conversationThread.shape.file_mentions,
  sendToChannel: z.boolean(),
});

export function reviewReplyId(
  key: string,
  body: string,
  sendToChannel: boolean,
  fileMentions?: SelectedFileMention[],
  storage: StorageTarget = "local",
) {
  const previous = reviewReplyAttempt.safeParse(
    readStorageJson(key, storage),
  ).data;
  if (
    previous?.body === body &&
    previous.sendToChannel === sendToChannel &&
    JSON.stringify(previous.file_mentions ?? []) ===
      JSON.stringify(fileMentions ?? [])
  )
    return previous.id;
  const id = createUuid();
  writeStorage(
    key,
    JSON.stringify({ id, body, sendToChannel, file_mentions: fileMentions }),
    storage,
  );
  return id;
}

export function PostComposer(p: Props) {
  const tablet = isIPad();
  const client = useQueryClient();
  const openAppPicker = useMemo(
    () => createAppPicker(p.channel.id),
    [p.channel.id],
  );
  const blockTransfer = useMemo(
    () =>
      threadBlockTransfer({
        session: p.session,
        command: p.command,
        channelId: p.channel.id,
        projectId: p.channel.projectId ?? undefined,
        parentThreadId: p.parent?.id,
      }),
    [p.session, p.command, p.channel.id, p.channel.projectId, p.parent?.id],
  );
  const draftKey = conversationDraftKey(p.session, p.channel.id, p.parent?.id);
  const draftStorage = useMemo(
    () => conversationDraftStorage(p.session),
    [p.session],
  );
  const [body, setBody] = useState(
    () => p.resend?.source.body ?? readStorage(draftKey, draftStorage) ?? "",
  );
  const mentions = useFileMentionSelection(
    body,
    undefined,
    p.resend ? undefined : draftKey,
    draftStorage,
  );
  const [draftRevision, setDraftRevision] = useState(0);
  const bodyRef = useRef(body);
  const reviewReplyKey = `${draftKey}:review-reply`;
  const selectionKey = `${draftKey}:selection`;
  const pluginHost = useComposerPluginContexts(
    useContext(FrameNavigation)?.pluginContext,
    p.parent?.id ?? p.agentRootId,
  );
  const authorKey = `${draftKey}:plugin`;
  const [draftedBy, setDraftedBy] = useState<PluginDraftAuthor | undefined>(
    () =>
      !p.resend && body.trim()
        ? restoreDraftAuthor(authorKey, draftStorage)
        : undefined,
  );
  const focus = useComposerFocus();
  const { container } = focus;
  useTabletReplyScroll(container);
  useEffect(() => {
    if (!p.resend) return;
    const frame = requestAnimationFrame(() => {
      container.current
        ?.querySelector<HTMLElement>('[contenteditable="true"]')
        ?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [p.resend, container]);
  const editor = useRef<MarkdownEditorHandle>(null);
  const attachmentButton = useRef<HTMLButtonElement>(null);
  const focusFilePicker = useRef(false);
  const pendingAppPicker = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [attachOpen, setAttachOpen] = useState(false);
  const contextOpen = focus.focused || attachOpen;
  useLayoutEffect(() => {
    if (!contextOpen || !p.observeContextArea) return;
    const area = container.current?.querySelector<HTMLElement>(
      '[data-slot="composer-context-area"]',
    );
    if (area) return p.observeContextArea(area);
  }, [contextOpen, container, p.observeContextArea]);
  const [composing, setComposing] = useState(false);
  // Attachment nodes, including a file-only draft, serialize into the body.
  // Resending an existing prompt must not read or change the ordinary draft.
  const deliveryKey = `${draftKey}:delivery`;
  const resending = !!p.resend;
  const hasDraft = !resending && !!body.trim();
  const [restoredDelivery] = useState(() =>
    hasDraft ? readStorage(deliveryKey, draftStorage) : null,
  );
  const [ai, setAi] = useState(
    !tablet && (!!p.startWithAi || restoredDelivery === "ai"),
  );
  const [planDraft, setPlanDraft] = useState<string | null>(null);
  const planMode = planDraft === draftKey;
  const setPlanMode = (enabled: boolean) =>
    setPlanDraft(enabled ? draftKey : null);
  const [privateChecked, setPrivate] = useState(
    restoredDelivery === "private" ||
      (tablet && (restoredDelivery === "ai" || !!p.startWithAi)),
  );
  const [broadcast, setBroadcast] = useState(
    !!p.parent && !p.parent.isPrivate && !ai && restoredDelivery === "channel",
  );
  const inheritedPrivate = !!p.parent?.isPrivate;
  // Publishing just the parent must not widen an in-progress reply's audience.
  useLayoutEffect(() => {
    if (inheritedPrivate && hasDraft) setPrivate(true);
  }, [inheritedPrivate, hasDraft]);
  const delivery = ai
    ? "ai"
    : privateChecked || inheritedPrivate
      ? "private"
      : broadcast
        ? "channel"
        : null;
  const [draftSaveFailed, setDraftSaveFailed] = useState(false);
  const currentDelivery = useRef<typeof delivery>(delivery);
  useLayoutEffect(() => {
    currentDelivery.current = delivery;
    if (resending || !hasDraft) return;
    const text = bodyRef.current;
    // A second pane may have already replaced this draft.
    if (
      readStorage(deliveryKey, draftStorage) === delivery ||
      readStorage(draftKey, draftStorage) !== text
    )
      return;
    setDraftSaveFailed(!draftStorage.saveMessage(draftKey, text, delivery));
  }, [deliveryKey, delivery, draftKey, draftStorage, hasDraft, resending]);
  // A prompt remains private when moved to Write until the author opts out.
  function changeMode(next: boolean) {
    if (tablet && next) return;
    if (ai && !next && bodyRef.current.trim()) setPrivate(true);
    setAi(next);
    if (!next) setPlanMode(false);
    setBroadcast(false);
  }
  const [kind, setKind] = useState<"thread" | "issue" | "pr">("thread");
  const isPrivate = resending || ai || inheritedPrivate || privateChecked;
  const resumeWrite =
    !tablet &&
    !p.resend &&
    !ai &&
    kind === "thread" &&
    isPrivate &&
    !!p.agentRootId;
  const sendsAgentPrompt = !!p.resend || ai || resumeWrite;
  const uploads = useUploads(p, body, sendsAgentPrompt, {
    key: p.resend ? undefined : `${draftKey}:uploads`,
    storage: draftStorage,
    remove: (id) => {
      if (editor.current?.removeAttachment(id)) return;
      update(withoutAttachment(bodyRef.current, id));
      setDraftRevision((r) => r + 1);
    },
  });
  const [registration, setRegistration] = useState(false);
  const [sideChoice, setSideChoice] = useState<AgentChoice | null>(null);
  const [resumeChoice, setResumeChoice] = useState<AgentChoice | null>(null);
  const issueContext = useComposerIssue(p, p.channel.projectId, p.parent?.id);
  const agentKey = [
    "composer-agents",
    p.session.workspace.id,
    p.session.member.id,
  ];
  const settingsThreadId = resumeWrite ? p.agentRootId : undefined;
  const settingsKey = settingsThreadId
    ? [...agentKey, settingsThreadId]
    : agentKey;
  const readsAgents = sendsAgentPrompt && !p.resend && hasLocalRuntime();
  const catalog = useQuery({
    queryKey: settingsKey,
    queryFn: () => getAgentComposerOptions(p.session, settingsThreadId),
    enabled: readsAgents,
    staleTime: 30000,
  });
  // Agent names and on/off follow Models while the composer is open (rules 1-6, 12-9).
  const modelList = useModelList(p.session, readsAgents);
  // Ignore the disabled query's cache on Write, and a stale selection after a failed refresh.
  const availableCatalog =
    readsAgents && catalog.isSuccess ? catalog.data : undefined;
  const agentOptions = useMemo(
    () =>
      availableCatalog &&
      withModelList(availableCatalog, modelList.data?.models),
    [availableCatalog, modelList.data],
  );
  const sideChat = ai && !!p.agentRootId;
  let selection = agentOptions?.selected ?? null;
  if (sideChat && agentOptions)
    selection = sideChoice ?? defaultAgentChoice(agentOptions);
  if (resumeWrite && resumeChoice) selection = resumeChoice;
  const queue = useRunningPrompts(
    p,
    tablet ? undefined : p.agentRootId,
    p.localAgent,
  );
  const [steerRun, setSteerRun] = useState<string>();
  const [writePermission, setWritePermission] =
    useState<PromptSettings["permissionMode"]>();
  const [aiPermission, setAiPermission] =
    useState<PromptSettings["permissionMode"]>();
  const [writePlan, setWritePlan] = useState<boolean>();
  const [editing, setEditing] = useState<{
    row: QueuedPrompt;
    previousBody: string;
    previousChoice: AgentChoice | null;
    previousPermission: typeof writePermission;
    previousPlan: typeof writePlan;
  }>();
  const [race, setRace] = useState(false);
  const [queueAfterRefusal, setQueueAfterRefusal] = useState(false);
  const running = resumeWrite ? queue.current : undefined;
  // A resumed Write delivers a new prompt to the same Agent. Editing a queued
  // prompt or steering an active turn does not assemble a new context.
  const includesScreenContext =
    !p.resend && (ai || (resumeWrite && !editing && !steerRun));
  const localRuns =
    p.localAgent &&
    p.localAgent.thread.id === p.agentRootId &&
    p.localAgent.ownerId === p.session.member.id
      ? p.localAgent.runs
      : undefined;
  const contextRun = running
    ? localRuns?.find((run) => run.id === running.id)
    : localRuns?.at(-1);
  const contextUsage = contextRun?.contextUsage;
  const threadHarness =
    editing?.row.settings.harness ??
    running?.harness ??
    p.localAgent?.thread.harness;
  const options = (agentOptions?.agents ?? []).filter(
    (agent) =>
      !resumeWrite || !threadHarness || agent.harness === threadHarness,
  );
  const selectedAgent = options.find((agent) => matchesAgent(agent, selection));
  const hasAgent = !!selectedAgent && !selectedAgent.disabled;
  const modelDisabled =
    !!selectedAgent?.disabled ||
    (options.length > 0 && options.every((agent) => agent.disabled));
  const manageAgents = () => p.navigate({ kind: "agents", title: "Agents" });
  const missingHarness =
    resumeWrite && threadHarness && !options.length
      ? harnessNames[threadHarness]
      : agentOptions?.unavailableHarness;
  let agentLookup: ComposerAgentLookup | undefined;
  if (readsAgents && !selectedAgent) {
    if (catalog.isPending || catalog.isFetching) {
      agentLookup = { state: "loading" };
    } else if (catalog.isError) {
      agentLookup = agentLookupFailure(
        catalog.error,
        () => void catalog.refetch(),
      );
    } else if (
      agentOptions?.registrationCount &&
      missingHarness &&
      !modelDisabled
    ) {
      agentLookup = {
        state: "unavailable",
        harness: missingHarness,
        onManageAgents: manageAgents,
      };
    }
  }
  const canSetUp = !agentLookup && agentOptions?.registrationCount === 0;
  // A new Write with AI prompt starts from the Agent's default. A resumed write starts
  // from the thread's saved settings.
  const permission = ai
    ? (aiPermission ?? selectedAgent?.permissionMode ?? "ask")
    : (writePermission ??
      agentOptions?.settings?.permissionMode ??
      selectedAgent?.permissionMode ??
      "ask");
  const nextPlan = writePlan ?? agentOptions?.settings?.planMode ?? false;
  const draftSkills = sendsAgentPrompt ? draftSkillReferences(body) : [];
  const canUseSkills = sendsAgentPrompt && hasLocalRuntime();
  const skillAgent = p.resend?.source ?? selectedAgent;
  const localFolderBlocked =
    ai && hasLocalRuntime() && issueContext.localFolderMissing;
  const agentUnavailable =
    sendsAgentPrompt &&
    (!hasLocalRuntime() || localFolderBlocked || (!p.resend && !hasAgent));
  const editorHarness =
    p.resend?.source.harness ??
    (ai || resumeWrite || editing ? selectedAgent?.harness : undefined);
  const skillMenuEnabled =
    (ai || !!p.resend || resumeWrite) && canUseSkills && focus.focused;
  const skillCatalog = useQuery({
    queryKey: [
      ...agentKey,
      "skill-actions",
      skillAgent?.connectionId,
      skillAgent?.harness,
      p.channel.projectId,
      p.agentRootId,
      // Codex reported changed skill files during a run (04 4-15).
      p.localAgent?.skillsRevision,
    ],
    enabled:
      !!skillAgent &&
      canUseSkills &&
      (skillMenuEnabled || draftSkills.length > 0),
    networkMode: "always",
    staleTime: 30_000,
    retry: false,
    queryFn: () =>
      skillAgent
        ? listSkillActions(
            p.session,
            skillAgent,
            p.channel.projectId,
            p.agentRootId,
          )
        : Promise.resolve([]),
  });
  const checkingSkills =
    !!skillAgent &&
    canUseSkills &&
    draftSkills.length > 0 &&
    !skillCatalog.data &&
    skillCatalog.isFetching;
  const unavailableSkill = draftSkills.find(
    (skill) =>
      skill.harness !== skillAgent?.harness ||
      !skillCatalog.data?.some(
        (action) =>
          action.kind === "skill" &&
          action.name === skill.name &&
          action.available,
      ),
  );
  function supportsPlan(value: AgentChoice | null) {
    const agent = agentOptions?.agents.find((agent) =>
      matchesAgent(agent, value),
    );
    return agent?.planModeSupported === true;
  }
  // Plan mode is offered only where this device can run the prompt with an Agent that
  // supports it (P-178). A resumed write from another device runs here (3-9, 13-13).
  const canPlan =
    (ai || resumeWrite) && hasLocalRuntime() && supportsPlan(selection);
  const changeWritePlan = (value: boolean) => {
    if (!value || supportsPlan(selection)) setWritePlan(value);
    else setMessage("This Agent does not support Plan mode.");
  };
  // Both Agent composers offer Plan mode in the / menu (P-178). A resumed write sends its
  // own setting. A new Write with AI prompt keeps it with the draft.
  const planOption = !canPlan
    ? undefined
    : resumeWrite
      ? { planMode: nextPlan, onPlanModeChange: changeWritePlan }
      : { planMode, onPlanModeChange: setPlanMode };
  // Compact context summarizes the owner's harness session on this device. It waits
  // for an idle Agent and holds new turns until it ends (04 4-16, 4-17).
  const ownThread = localRuns ? p.localAgent : undefined;
  const compactions = ownThread?.compactions ?? [];
  const compactContext = useMutation({
    mutationFn: (threadId: string) =>
      localCommand("local.agent.compact", {
        threadId,
        requestId: createUuid(),
        expectedMemberId: p.session.member.id,
        expectedWorkspaceId: p.session.workspace.id,
      }),
    onMutate: () => setMessage(""),
    onError: (error) => setMessage(error.message),
    onSettled: (_data, _error, threadId) =>
      client.invalidateQueries({
        queryKey: [...key(p), "agent-detail", threadId],
      }),
  });
  const compacting =
    compactContext.isPending || compactions.some((c) => c.state === "running");
  const canCompact = resumeWrite && !!ownThread?.canCompact;
  // Queued prompts run next, so the agent is not idle yet.
  const compactIdle =
    canCompact && !running && !compacting && queue.rows.length === 0;
  const compact = () => {
    if (ownThread && compactIdle) compactContext.mutate(ownThread.thread.id);
  };
  const compactFailure = compactIdle
    ? compactionFailure(compactions, localRuns ?? [])
    : undefined;
  const compactAction: ComposerHarnessAction[] = canCompact
    ? [
        {
          id: "compact-context",
          kind: "command",
          command: "compact-context",
          name: "Compact context",
          description: "Compact the context of this session.",
          source: harnessNames[ownThread.thread.harness],
          available: compactIdle,
          unavailableReason: compactIdle
            ? undefined
            : "Available when the agent is idle.",
        },
      ]
    : [];
  // Review runs Codex's reviewer on the picked target as a new prompt in this session,
  // keeping the draft (04 4-15). It waits for an idle Agent, and a side chat has no
  // review/start.
  const [reviewActionId, setReviewActionId] = useState<string | null>(null);
  const reviewIdle =
    !sideChat && !running && !compacting && queue.rows.length === 0;
  const startReview = useMutation({
    mutationFn: async (target: { id: string; label: string }) => {
      if (!selection) throw new Error("Set up a local Agent before sending.");
      const { threadId } = await startAgent(
        `Review ${target.label.charAt(0).toLowerCase()}${target.label.slice(1)}`,
        selection,
        {
          destination:
            resumeWrite && p.agentRootId
              ? { remoteThreadId: p.agentRootId }
              : undefined,
          permissionMode: permission,
          settingsRevision: resumeWrite
            ? agentOptions?.settings?.revision
            : undefined,
          agentName: selectedAgent && agentPostName(selectedAgent),
          reviewTarget: JSON.parse(target.id),
        },
      );
      if (!p.parent)
        p.navigate(
          { kind: "local-agent-thread", id: threadId, title: "Private thread" },
          { element: "thread" },
        );
    },
    onMutate: () => setMessage(""),
    onError: (error) => setMessage(error.message),
  });
  const harnessActions = [
    ...compactAction,
    ...(skillMenuEnabled
      ? (skillCatalog.data ?? [])
          .filter((action) => action.kind === "skill" || !sideChat)
          .map((action) =>
            action.kind === "skill" || reviewIdle
              ? action
              : {
                  ...action,
                  available: false,
                  unavailableReason: "Available when the agent is idle.",
                },
          )
      : []),
  ];
  const harnessMenu =
    harnessActions.length > 0
      ? {
          isExecutionDevice: true,
          actions: harnessActions,
          onCompactContext: compactIdle ? compact : undefined,
          reviewActionId,
          onReviewActionChange: setReviewActionId,
          onReview: reviewIdle
            ? (actionId: string, targetId: string) => {
                const action = skillCatalog.data?.find(
                  (action) => action.id === actionId,
                );
                const target =
                  action?.kind === "command"
                    ? action.targets.find((target) => target.id === targetId)
                    : undefined;
                if (target) startReview.mutate(target);
              }
            : undefined,
        }
      : undefined;
  const slashMenu =
    harnessMenu || planOption
      ? {
          getOptions: (range: Parameters<typeof harnessSlashOptions>[1]) => [
            ...(harnessMenu ? harnessSlashOptions(harnessMenu, range) : []),
            ...(planOption ? [planModeSlashOption(planOption, range)] : []),
          ],
        }
      : undefined;
  const choose = (value: AgentChoice) => {
    if (resumeWrite && !supportsPlan(value)) setWritePlan(false);
    if (!supportsPlan(value)) setPlanMode(false);
    if (sideChat) {
      setSideChoice(value);
      return;
    }
    if (resumeWrite) {
      setResumeChoice(value);
      return;
    }
    rememberAgentChoice(p.session, value);
    if (catalog.data)
      client.setQueryData(agentKey, { ...catalog.data, selected: value });
  };
  const steps =
    agentLookup?.state === "loading"
      ? undefined
      : modelSteps(options, selection, choose, manageAgents);
  // 04 화면(입력창 단축키): ⌘⇧A toggles Write and Write with AI in the focused composer.
  useEffect(() => {
    if (isIPad() || !focus.focused || p.resend) return;
    function toggleAiShortcut(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        !event.shiftKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== "a"
      )
        return;
      event.preventDefault();
      if (editing) finishEdit(true);
      setQueueAfterRefusal(false);
      setRace(false);
      setSteerRun(undefined);
      changeMode(!ai);
      setKind("thread");
      setMessage("");
    }
    window.addEventListener("keydown", toggleAiShortcut);
    return () => window.removeEventListener("keydown", toggleAiShortcut);
  }, [focus.focused, p.resend, editing, ai]);
  const [priority, setPriority] =
    useState<ComposerIssuePriorityValue>("no-priority");
  const [status, setStatus] = useState<ComposerIssueStatusValue>("to-do");
  const [due, setDue] = useState<Date | null>(null);
  const prefQuery = useQuery({
    queryKey: [...key(p), "send-key"],
    queryFn: () => p.command(conversationCommands.getSendKey, {}),
  });
  const mod = prefQuery.data?.sendKey === "mod_enter";
  const saveKey = useMutation({
    mutationFn: (value: "enter" | "mod_enter") =>
      p.command(conversationCommands.setSendKey, { sendKey: value }),
    onSuccess: (pref) => client.setQueryData([...key(p), "send-key"], pref),
  });
  const [mention, setMention] = useState(false);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionQuery, setMentionQuery] = useState("");
  const [message, setMessage] = useState("");
  const [insertError, setInsertError] = useState("");
  const busy = useRef(false);
  // Posts in the local queue save one after another, in the order sent.
  const postSaves = useRef(Promise.resolve());
  const postRefreshes = useRef(Promise.resolve());
  const rowSubmission = useRef<TableDraftSubmission | null>(null);
  // Replies to a public thread list only people who can read it: group DM
  // members added with only new messages can't see older threads (05 DM-16).
  // A Private thread reaches every current participant once it is published.
  const mentionThreadId = p.parent?.isPrivate ? undefined : p.parent?.id;
  const people = useQuery({
    queryKey: [...key(p), "mentions", p.channel.id, mentionThreadId],
    queryFn: () =>
      p.command(conversationCommands.mentionable, {
        channelId: p.channel.id,
        threadId: mentionThreadId,
      }),
    enabled: mention,
  });
  // The server checks each agent's membership separately. A local Private
  // draft still blocks every agent independently of the project.
  const allowAgentMentions =
    !tablet ||
    (!isPrivate && p.channel.type !== "dm" && p.channel.type !== "group_dm");
  const agents = useQuery({
    queryKey: [...key(p), "mention-agents", p.channel.id, mentionThreadId],
    queryFn: ({ signal }) =>
      p.command(
        conversationCommands.mentionableAgents,
        {
          channelId: p.channel.id,
          threadId: mentionThreadId,
          withBlocked: true,
        },
        signal,
      ),
    enabled: mention && allowAgentMentions,
  });
  const mentionMenuId = useId();
  // The mention list opens over the caret like the editor's slash menu
  // (화면의 멘션 목록). A new anchor on each edit moves it with the caret.
  const mentionAnchor = useMemo(() => {
    const field = () =>
      focus.container.current?.querySelector<HTMLElement>(
        '[contenteditable="true"]',
      ) ?? undefined;
    return {
      contextElement: field(),
      getBoundingClientRect() {
        const element = field();
        const selection = document.getSelection();
        if (selection?.rangeCount && element?.contains(selection.anchorNode)) {
          const caret = selection.getRangeAt(0).cloneRange();
          caret.collapse(false);
          const rect = caret.getClientRects()[0];
          if (rect) return rect;
        }
        return element?.getBoundingClientRect() ?? new DOMRect();
      },
    };
  }, [body, focus.container]);
  const mentionPlace =
    p.channel.type === "self"
      ? "self"
      : p.channel.type === "dm" || p.channel.type === "group_dm"
        ? "dm"
        : "channel";
  const teams = useQuery({
    queryKey: [...key(p), "mention-teams"],
    queryFn: () => p.command(githubCommands.teams, { query: "" }),
    enabled: mention || /@[\w-]+\/[\w-]+/u.test(body),
  });
  const candidates = (people.data ?? []).filter((person) =>
    person.name.toLocaleLowerCase().includes(mentionQuery),
  );
  // The server leaves disconnected Agents out (P-249). The flatMap keeps an
  // older server's disconnected rows out of the menu as well.
  const listedAgents = (agents.data ?? []).filter(
    (agent) =>
      allowAgentMentions &&
      agent.status !== "disconnected" &&
      (!tablet || !agent.blocked),
  );
  // A Private post blocks every Agent; only connected ones are shown then.
  const agentsBlockedBy = isPrivate ? "private-post" : undefined;
  const agentCandidates = listedAgents.flatMap(({ status, ...agent }) =>
    status !== "disconnected" &&
    (status === "connected" || !isPrivate) &&
    agent.alias.toLocaleLowerCase().includes(mentionQuery)
      ? [
          {
            ...agent,
            status,
            service: cloudAgentServiceNames[agent.service],
          },
        ]
      : [],
  );
  const teamCandidates = (teams.data?.teams ?? []).filter((team) =>
    [`${team.organization}/${team.slug}`, team.name].some((value) =>
      value.toLocaleLowerCase().includes(mentionQuery),
    ),
  );
  const optionIds = [
    ...candidates.map((person) => person.id),
    ...agentCandidates.map(composerMentionAgentId),
    ...teamCandidates.map(composerMentionTeamId),
  ];
  // Arrow keys and Enter skip Agents that aren't connected or can't be called here.
  const unavailableAgentIds = new Set(
    agentCandidates
      .filter(
        (agent) =>
          agentsBlockedBy || agent.blocked || agent.status !== "connected",
      )
      .map(composerMentionAgentId),
  );
  const selectable = optionIds.filter((id) => !unavailableAgentIds.has(id));
  const activeIndex = selectable.includes(optionIds[mentionIndex] ?? "")
    ? mentionIndex
    : optionIds.indexOf(selectable[0] ?? "");
  useTabletMention(container, mention, optionIds[activeIndex], setMention);
  function selectMention(index: number) {
    const person = candidates[index];
    const agent = agentCandidates[index - candidates.length];
    const team =
      teamCandidates[index - candidates.length - agentCandidates.length];
    const typed = editor.current?.mentionToken();
    if (person) {
      if (editor.current?.insertMemberMention(person, typed)) setMention(false);
      return;
    }
    if (agent) {
      if (agentsBlockedBy || agent.blocked || agent.status !== "connected")
        return;
      if (
        editor.current?.insertMemberMention(
          { id: agent.id, name: agent.alias, href: `agent://${agent.id}` },
          typed,
        )
      )
        setMention(false);
      return;
    }
    if (team && editor.current?.insertTeamMention(team, typed))
      setMention(false);
  }
  function mentionKey(event: KeyboardEvent) {
    if (
      !mention ||
      event.isComposing ||
      event.keyCode === 229 ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey
    )
      return false;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        const at = selectable.indexOf(optionIds[activeIndex] ?? "");
        const next =
          selectable[
            (at + selectable.length + (event.key === "ArrowDown" ? 1 : -1)) %
              selectable.length
          ];
        if (next) setMentionIndex(optionIds.indexOf(next));
        break;
      }
      case "Tab":
      case "Enter":
        if (activeIndex >= 0) selectMention(activeIndex);
        break;
      case "Escape":
        setMention(false);
        break;
      default:
        return false;
    }
    event.preventDefault();
    return true;
  }
  const dataChannelPlaceholder = isDataChannel(p.channel.type)
    ? `Comment on ${p.dataTargetName ?? (p.channel.type === "table" ? p.channel.name.split(".").slice(1).join(".") || p.channel.name : p.channel.name)}`
    : undefined;
  const placeholder = sendsAgentPrompt
    ? p.resend || hasAgent
      ? "Ask your agent…"
      : "Draft a prompt…"
    : p.parent
      ? "Reply..."
      : p.channel.type === "file"
        ? `Comment on ${p.channel.name.split("/").at(-1) ?? p.channel.name}`
        : p.channel.type === "self"
          ? "Jot something down"
          : p.channel.type === "dm" || p.channel.type === "group_dm"
            ? `Message ${p.channel.name}`
            : (dataChannelPlaceholder ??
              `Message ${p.projectName ?? p.session.workspace.name} > # ${p.channel.name}`);
  function update(
    text: string,
    target: typeof delivery = currentDelivery.current,
  ) {
    if (!p.resend && text !== bodyRef.current)
      removeStorage(selectionKey, draftStorage);
    bodyRef.current = text;
    if (!text) mentions.change("", []);
    setBody(text);
    if (p.resend) return;
    if (!text.trim()) {
      setDraftedBy(undefined);
      // A transient empty edit (Select All, Backspace, Undo) is not a
      // dismissal. Keep Private in this editor, but not on a blank restart.
      setBroadcast(false);
      removeStorage(authorKey, draftStorage);
      removeStorage(reviewReplyKey, draftStorage);
    }
    uploads.saveOrigins(text);
    setDraftSaveFailed(!draftStorage.saveMessage(draftKey, text, target));
  }
  function startAgent(
    prompt: string,
    choice: AgentChoice,
    options: {
      destination?: AgentDestination;
      pluginContexts?: PluginScreenContext[];
      pluginMessage?: PluginDraft["pluginMessage"];
      planMode?: boolean;
      permissionMode?: "ask" | "full-access";
      settingsRevision?: number;
      agentName?: string;
      /** A Codex review/start target from the Review command (04 4-15). */
      reviewTarget?: unknown;
    } = {},
  ) {
    const input = {
      ...choice,
      agentName: options.agentName,
      ...options.destination,
      ...(options.pluginMessage && { pluginMessage: options.pluginMessage }),
      channelId: p.channel.id,
      projectId: p.channel.projectId,
      parentThreadId: p.parent?.id ?? null,
      prompt,
      pluginContexts: options.pluginContexts,
      planMode: options.planMode,
      permissionMode: options.permissionMode,
      settingsRevision: options.settingsRevision,
      reviewTarget: options.reviewTarget,
      channelDisplay: {
        name: p.channel.name,
        type: p.channel.type,
        folderPath: p.channel.folderPath,
      },
    };
    return sendAgentPrompt(p.session, input);
  }
  function consumeDraft(sent: string) {
    setInsertError("");
    if (bodyRef.current === sent) {
      update("");
      setPrivate(false);
      if (sent.includes("skill://")) setDraftRevision((value) => value + 1);
    } else if (bodyRef.current.startsWith(`${sent}\n\n`))
      update(bodyRef.current.slice(sent.length + 2));
  }
  useEffect(() => {
    if (steerRun && running?.id !== steerRun) {
      setSteerRun(undefined);
      setQueueAfterRefusal(true);
      setMessage("This run can’t accept more input.");
    }
  }, [steerRun, running?.id]);
  useEffect(() => {
    if (
      !editing ||
      busy.current ||
      queue.rows.some((row) => row.runId === editing.row.runId)
    )
      return;
    setRace(true);
    setEditing(undefined);
    setMessage("This run has already started.");
  }, [queue.rows, editing]);
  function restoreEditor(value: string) {
    update(value);
    setDraftRevision((r) => r + 1);
    requestAnimationFrame(() =>
      focus.container.current
        ?.querySelector<HTMLElement>('[contenteditable="true"]')
        ?.focus(),
    );
  }
  function editQueued(id: string) {
    const row = queue.rows.find((r) => r.runId === id && r.canManage);
    if (!row || editing || busy.current || uploads.inProgress) return;
    const agent = agentOptions?.agents.find(
      (a) =>
        a.harness === row.settings.harness &&
        a.model === row.settings.model &&
        a.aiModelId === row.aiModelId,
    );
    setSteerRun(undefined);
    setEditing({
      row,
      previousBody: body,
      previousChoice: resumeChoice,
      previousPermission: writePermission,
      previousPlan: writePlan,
    });
    setResumeChoice(
      agent
        ? {
            connectionId: agent.connectionId,
            model: agent.model,
            aiModelId: row.aiModelId,
            effort: row.settings.effort ?? "",
          }
        : {
            connectionId: "",
            aiModelId: row.aiModelId,
            model: row.settings.model ?? "",
            effort: row.settings.effort ?? "",
          },
    );
    setWritePermission(row.settings.permissionMode);
    setWritePlan(row.settings.planMode);
    setRace(false);
    setMessage("");
    restoreEditor(row.prompt);
  }
  function finishEdit(restorePrevious: boolean) {
    if (!editing) return;
    setEditing(undefined);
    if (restorePrevious) {
      setResumeChoice(editing.previousChoice);
      setWritePermission(editing.previousPermission);
      setWritePlan(editing.previousPlan);
      restoreEditor(editing.previousBody);
    }
  }
  function queueFailure(error: unknown) {
    if (
      error instanceof LocalCommandError &&
      (error.code === "queue_started" || error.code === "queue_changed")
    ) {
      setRace(error.code === "queue_started");
      finishEdit(false);
    }
    setMessage(
      error instanceof Error
        ? error.message
        : "Couldn’t change the queued prompt.",
    );
  }
  async function cancelQueued(id: string) {
    if (queue.notDelivered.some((row) => row.promptId === id)) {
      await settleNotDelivered(id);
      return;
    }
    const row = queue.rows.find((r) => r.runId === id && r.canManage);
    if (!p.agentRootId || !row || busy.current) return;
    busy.current = true;
    try {
      await deliverPrompt(p.session, p.agentRootId, "cancelQueued", {
        runId: id,
        revision: row.revision,
      });
      setMessage("");
    } catch (error) {
      queueFailure(error);
    } finally {
      busy.current = false;
      void queue.refetch();
    }
  }
  // Queue next stores the prompt with the settings chosen now (04 3-9).
  function queuedPromptInput(
    prompt: string,
    pluginContexts?: PluginScreenContext[],
  ) {
    if (!selection || !selectedAgent) throw Error("Choose an available agent.");
    return {
      channelId: p.channel.id,
      projectId: p.channel.projectId,
      parentThreadId: p.parent?.id,
      pluginContexts,
      channelDisplay: {
        name: p.channel.name,
        type: p.channel.type,
        folderPath: p.channel.folderPath,
      },
      prompt,
      connectionId: selection.connectionId,
      aiModelId: selection.aiModelId,
      harness: selectedAgent.harness,
      agentName: agentPostName(selectedAgent),
      model: selection.model,
      effort: selection.effort || null,
      permissionMode: permission,
      planMode: nextPlan,
      settingsRevision: agentOptions?.settings?.revision,
    };
  }
  /**
   * Sends an unconfirmed instruction again as a new prompt, or removes it (04 3-9).
   * The original prompt ID is retired so the harness never receives it twice.
   */
  async function settleNotDelivered(id: string, resend?: "steer" | "queue") {
    const row = queue.notDelivered.find((r) => r.promptId === id);
    if (!p.agentRootId || !row || busy.current) return;
    busy.current = true;
    try {
      if (resend === "steer") {
        if (!running?.canSteer) {
          setMessage("This run can’t accept more input.");
          return;
        }
        try {
          await deliverPrompt(p.session, p.agentRootId, "steer", {
            runId: running.id,
            prompt: row.prompt,
          });
        } catch (error) {
          // The runtime keeps an unconfirmed instruction and lists it again as
          // Not delivered when the run ends, so the old row is replaced (04 3-9).
          if (
            !(
              error instanceof LocalCommandError &&
              error.code === "steer_unconfirmed"
            )
          )
            throw error;
        }
      } else if (resend === "queue")
        await deliverPrompt(
          p.session,
          p.agentRootId,
          "queue",
          queuedPromptInput(row.prompt),
        );
      await queue.dismissNotDelivered(id);
      setMessage("");
    } catch (error) {
      setMessage(
        error instanceof LocalCommandError && error.code === "steer_unavailable"
          ? "This run can’t accept more input."
          : error instanceof Error
            ? error.message
            : "Couldn’t send the instruction.",
      );
    } finally {
      busy.current = false;
      void queue.refetch();
    }
  }
  async function refreshAfterSend() {
    await client.invalidateQueries({ queryKey: key(p) });
    if (isDataChannel(p.channel.type)) {
      await Promise.all([
        client.invalidateQueries({
          queryKey: [
            "rdb",
            p.session.workspace.id,
            p.session.member.id,
            "data-channel",
          ],
        }),
        client.invalidateQueries({
          queryKey: [
            "rdb",
            p.session.workspace.id,
            p.session.member.id,
            "tables",
          ],
        }),
        client.invalidateQueries({
          queryKey: ["table-rows", p.session.workspace.id, p.session.member.id],
        }),
      ]);
    }
  }
  function refreshSavedPost() {
    // A later refresh must read its own committed ID even if an earlier page
    // request was already in flight when the server accepted the later post.
    postRefreshes.current = postRefreshes.current
      .then(refreshAfterSend)
      .catch(() => {});
    return postRefreshes.current;
  }

  const send = useMutation({
    mutationFn: async () => {
      if (!body.trim() || busy.current) return;
      let queuedForSync = false;
      busy.current = true;
      try {
        if (tablet && sendsAgentPrompt)
          throw new Error(
            "This prompt can only be sent from its execution device.",
          );
        if (p.resend) {
          const child = await resendPrompt(
            p.session,
            p.resend.source,
            p.resend.requestId,
            body,
          );
          p.onFinishResend?.();
          p.navigate(
            {
              kind: "local-agent-thread",
              id: child.threadId,
              title: "Private thread",
            },
            { element: "thread" },
          );
          return;
        }
        if (sendsAgentPrompt) {
          const pluginContexts = includesScreenContext
            ? pluginHost.read()
            : undefined;
          if (!hasLocalRuntime()) throw new Error(localRuntimeUnavailable);
          if (!selection)
            throw new Error("Set up a local Agent before sending.");
          const destination = p.agentRootId
            ? ai
              ? { parentAiThreadId: p.agentRootId }
              : { remoteThreadId: p.agentRootId }
            : undefined;
          const savedSettings = resumeWrite
            ? agentOptions?.settings
            : undefined;
          if (
            resumeWrite &&
            p.agentRootId &&
            (editing ||
              steerRun ||
              queueAfterRefusal ||
              // A prompt sent while compacting waits in the queue (04 4-16).
              compacting ||
              (await queue.hasActiveRun()))
          ) {
            if (!selectedAgent) throw Error("Choose an available agent.");
            if (editing) {
              const settings = promptSettings.parse({
                ...editing.row.settings,
                model: selection.model,
                effort: selection.effort || null,
                permissionMode: permission,
                planMode: nextPlan,
              });
              try {
                await deliverPrompt(p.session, p.agentRootId, "editQueued", {
                  runId: editing.row.runId,
                  aiModelId: selection.aiModelId,
                  agentName: agentPostName(selectedAgent),
                  revision: editing.row.revision,
                  prompt: body,
                  settings,
                });
              } catch (error) {
                queueFailure(error);
                return;
              }
              finishEdit(bodyRef.current === body);
            } else if (steerRun) {
              // Keep the target selected by the user even when a newer run starts before submission.
              try {
                await deliverPrompt(p.session, p.agentRootId, "steer", {
                  runId: steerRun,
                  prompt: body,
                });
              } catch (error) {
                if (
                  error instanceof LocalCommandError &&
                  error.code === "steer_unavailable"
                ) {
                  setSteerRun(undefined);
                  setQueueAfterRefusal(true);
                  setMessage("This run can’t accept more input.");
                  return;
                }
                // The runtime keeps an unconfirmed instruction and shows it as
                // Not delivered when the run ends, so the draft moves there (04 3-9).
                if (
                  !(
                    error instanceof LocalCommandError &&
                    error.code === "steer_unconfirmed"
                  )
                )
                  throw error;
              }
              consumeDraft(body);
              setSteerRun(undefined);
            } else {
              await deliverPrompt(
                p.session,
                p.agentRootId,
                "queue",
                queuedPromptInput(body, pluginContexts),
              );
              consumeDraft(body);
            }
            setQueueAfterRefusal(false);
            setRace(false);
            setMessage("");
            await queue.refetch();
            return;
          }
          const { threadId } = await startAgent(body, selection, {
            destination,
            pluginContexts,
            planMode: resumeWrite ? nextPlan : canPlan ? planMode : undefined,
            permissionMode: permission,
            settingsRevision: savedSettings?.revision,
            agentName: selectedAgent && agentPostName(selectedAgent),
          });
          consumeDraft(body);
          setPlanMode(false);
          if (sideChat) {
            setSideChoice(null);
            void client.invalidateQueries({ queryKey: agentKey, exact: true });
          } else if (resumeWrite) {
            setResumeChoice(null);
            setWritePermission(undefined);
            setWritePlan(undefined);
            void client.invalidateQueries({ queryKey: settingsKey });
          }
          if (!p.parent)
            p.navigate(
              {
                kind: "local-agent-thread",
                id: threadId,
                title: "Private thread",
              },
              { element: "thread" },
            );
        } else if (
          kind !== "issue" &&
          p.inlineReviewDiscussion &&
          p.parent &&
          !isPrivate
        ) {
          const id = reviewReplyId(
            reviewReplyKey,
            body,
            broadcast,
            mentions.files,
            draftStorage,
          );
          await p.command(conversationCommands.createThread, {
            id,
            channelId: p.channel.id,
            parentThreadId: p.parent.id,
            expectedMemberId: p.session.member.id,
            expectedWorkspaceId: p.session.workspace.id,
            body,
            file_mentions: mentions.files,
            visibility: "public",
            sendToChannel: broadcast,
          });
          consumeDraft(body);
        } else if (kind !== "issue" && !p.parent && p.rowAnchor) {
          const input = {
            channelId: p.channel.id,
            expectedMemberId: p.session.member.id,
            expectedWorkspaceId: p.session.workspace.id,
            body,
            ...(mentions.files?.length && { file_mentions: mentions.files }),
            visibility: isPrivate ? ("private" as const) : ("public" as const),
            row_anchor: p.rowAnchor.anchor,
          };
          rowSubmission.current = nextTableSubmissionId(
            rowSubmission.current,
            input,
            createUuid,
          );
          try {
            await p.command(conversationCommands.createThread, {
              ...input,
              id: rowSubmission.current.id,
            });
          } catch (error) {
            if (
              error instanceof CommandError &&
              [403, 404].includes(error.status)
            ) {
              window.dispatchEvent(new Event(historyAccessChanged));
              await Promise.all([
                client.resetQueries({
                  queryKey: [
                    "rdb",
                    p.session.workspace.id,
                    p.session.member.id,
                    "data-channel",
                  ],
                }),
                client.invalidateQueries({
                  queryKey: [
                    "rdb",
                    p.session.workspace.id,
                    p.session.member.id,
                  ],
                }),
              ]);
            }
            throw error;
          }
          rowSubmission.current = null;
          consumeDraft(body);
          p.onRowAnchorPosted?.();
        } else {
          const issue: LocalPost["issue"] =
            kind === "issue"
              ? {
                  priority: priority === "no-priority" ? "none" : priority,
                  status: statuses[status],
                  dueDate: due
                    ? [
                        due.getFullYear(),
                        String(due.getMonth() + 1).padStart(2, "0"),
                        String(due.getDate()).padStart(2, "0"),
                      ].join("-")
                    : null,
                }
              : undefined;
          const local = await enqueuePost(p.session, {
            channelId: p.channel.id,
            parentThreadId: p.parent?.id,
            body,
            file_mentions: issue ? undefined : mentions.files,
            teamMentions: matchingTeamMentions(body, teams.data?.teams ?? []),
            visibility: isPrivate ? "private" : "public",
            sendToChannel: !issue && !!p.parent && !isPrivate && broadcast,
            issue,
          });
          consumeDraft(body);
          if (issue) {
            setKind("thread");
            setPriority("no-priority");
            setStatus("to-do");
            setDue(null);
          }
          // The composer is free once the post waits in the local queue, so a
          // post sent before this one saves goes out right after it (01 L-03).
          postSaves.current = postSaves.current.then(() =>
            syncPost(
              p.session,
              p.command,
              local,
              refreshSavedPost,
              "accepted",
            ).catch((error: unknown) => {
              if (
                error instanceof CommandError &&
                (error.status === 403 || error.status === 404)
              ) {
                void refreshAfterSend().catch(() => {});
              }
            }),
          );
          // enqueuePost already notified the pending list. Read server state
          // after the queued write commits, when it can include the new post.
          queuedForSync = true;
        }
        setKind("thread");
        setMessage("");
      } finally {
        busy.current = false;
        if (!queuedForSync) await refreshAfterSend();
      }
    },
  });
  const issueDisabled = !p.channel.projectId
    ? p.channel.type === "workspace"
      ? "Issues can only be created in project channels"
      : true
    : false;
  function chooseType(value: ComposerComposeValue) {
    if (value === "pr" && !ai && issueContext.issue) {
      setKind("pr");
      return;
    }
    if (value === "issue" && p.channel.projectId && !ai) {
      setKind(value);
      setMessage("");
    } else if (value === "thread") setKind(value);
    else setMessage("Use Write in a project channel to create an issue.");
  }
  function chooseWriter(value: ComposerWritingModeValue) {
    if (uploads.inProgress && (editing || (value === "write" && p.onWrite)))
      return;
    if (value === "write" && p.onWrite) {
      p.onWrite();
      return;
    }
    if (editing) finishEdit(true);
    setQueueAfterRefusal(false);
    setRace(false);
    setSteerRun(undefined);
    changeMode(value === "write-with-ai");
    setKind("thread");
    setMessage("");
  }
  const canComposeThread =
    kind === "thread" && !send.isPending && p.channel.canPost;
  const capture = useCaptureComposer(p, {
    enabled: canComposeThread && !sendsAgentPrompt,
    modes:
      canComposeThread &&
      !p.resend &&
      !editing &&
      !p.agentRun &&
      !resumeWrite &&
      !p.onWrite
        ? {
            issueDisabled,
            onEnter: () => {
              setMention(false);
              setAttachOpen(false);
            },
            onReturn: (mode) => {
              if (mode === "issue") chooseType(mode);
              else if (ai !== (mode === "write-with-ai")) chooseWriter(mode);
            },
          }
        : undefined,
    isPrivate,
    draft: !!body.trim() || uploads.inProgress,
    onError: setMessage,
    attach: (file) => insertSelectedFiles([file]),
    focus: () =>
      container.current
        ?.querySelector<HTMLElement>('[contenteditable="true"]')
        ?.focus({ preventScroll: true }),
  });
  const sendDisabled =
    capture.voiceActive ||
    !!capture.panel ||
    send.isPending ||
    uploads.busy ||
    !!uploads.sendDisabledReason ||
    !body.trim() ||
    !!unavailableSkill ||
    agentUnavailable;
  function submit() {
    if (!sendDisabled && !busy.current) send.mutate();
  }
  function attachmentError(error: unknown) {
    if (!(error instanceof UploadCancelled))
      setInsertError(
        error instanceof Error
          ? error.message
          : "Couldn't insert the attachment.",
      );
  }
  function openAttachmentMenu(event?: MouseEvent<HTMLButtonElement>) {
    const button = event?.currentTarget;
    if (!button) return;
    focusFilePicker.current = false;
    pendingAppPicker.current = false;
    attachmentButton.current = button;
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-expanded", "true");
    setAttachOpen(true);
  }
  function insertSelectedFiles(
    files: File[],
    source: "drop" | "picker" = "picker",
  ) {
    if (!files.length) return;
    setMessage("");
    setInsertError("");
    editor.current?.insertFiles(files, source);
  }
  const receivePluginDraft = useEffectEvent(
    async (
      draft: PluginDraft,
      signal: AbortSignal,
      fromLinkedFrame: boolean,
    ): ReturnType<PluginDraftReceiver> => {
      const text = draft.markdown;
      const parent = p.parent;
      const linked =
        !!parent &&
        parent.id === draft.linkedThreadId &&
        parent.id === p.agentRootId &&
        parent.isPrivate &&
        parent.authorId === p.session.member.id &&
        parent.agentPostKind === "thread";
      if (
        p.resend ||
        !text.trim() ||
        signal.aborted ||
        !p.channel.canPost ||
        parent?.deletedAt ||
        (fromLinkedFrame &&
          (!p.registerPluginDraftReceiver ||
            !parent ||
            parent.id !== draft.linkedThreadId ||
            (parent.isPrivate && !linked)))
      )
        return { status: "unavailable" };
      let reason = "";
      if (
        !tablet &&
        draft.send &&
        linked &&
        (!fromLinkedFrame || draft.pluginMessage) &&
        !busy.current &&
        !uploads.busy
      ) {
        busy.current = true;
        try {
          if (!hasLocalRuntime()) throw Error(localRuntimeUnavailable);
          const options = withModelList(
            await client.fetchQuery({
              queryKey: [...agentKey, parent.id],
              queryFn: () => getAgentComposerOptions(p.session, parent.id),
              staleTime: 30000,
            }),
            client.getQueryData<{ models: AIModelRow[] }>(
              modelListKey(p.session.workspace.id, p.session.member.id),
            )?.models,
          );
          if (signal.aborted) return { status: "unavailable" };
          const choice = options.selected;
          if (!choice) throw Error("Set up a local Agent before sending.");
          const agent = options.agents.find((a) => matchesAgent(a, choice));
          if (agent?.disabled)
            throw Error("This model is turned off in Models.");
          await startAgent(text, choice, {
            destination: { remoteThreadId: parent.id },
            pluginMessage: fromLinkedFrame ? draft.pluginMessage : undefined,
            planMode: options.settings?.planMode,
            permissionMode: options.settings?.permissionMode,
            settingsRevision: options.settings?.revision,
            agentName: agent && agentPostName(agent),
          });
          return { status: "sent" };
        } catch (e) {
          reason =
            e instanceof Error ? e.message : "Couldn't send the Agent message.";
        } finally {
          busy.current = false;
        }
      }
      if (signal.aborted) return { status: "unavailable" };
      const previous = bodyRef.current;
      const nextAi = !tablet && !(draft.send && linked);
      if (tablet) setPrivate(true);
      update(
        previous.trim() ? `${previous}\n\n${text}` : text,
        nextAi
          ? "ai"
          : tablet || privateChecked || inheritedPrivate
            ? "private"
            : null,
      );
      setKind("thread");
      setAi(nextAi);
      setBroadcast(false);
      setMessage(reason);
      setDraftedBy(draft.plugin);
      writeStorage(
        authorKey,
        JSON.stringify({
          name: draft.plugin.name,
          displayName: draft.plugin.displayName,
          pluginId: draft.plugin.pluginId,
        }),
        draftStorage,
      );
      requestAnimationFrame(() => {
        if (!signal.aborted)
          focus.container.current
            ?.querySelector<HTMLElement>("[contenteditable=true]")
            ?.focus();
      });
      return { status: "drafted" };
    },
  );
  const registerReceiver = p.registerPluginDraftReceiver;
  useEffect(() => {
    if (!registerReceiver) return;
    const lifetime = new AbortController();
    const unregister = registerReceiver((draft, visit?: AbortSignal) =>
      receivePluginDraft(
        draft,
        visit ? AbortSignal.any([lifetime.signal, visit]) : lifetime.signal,
        draft.linkedThreadId !== undefined,
      ),
    );
    return () => {
      lifetime.abort();
      unregister();
    };
  }, [registerReceiver]);
  const dropOverlay = useComposerFileDrop(
    container,
    (files) => insertSelectedFiles(files, "drop"),
    kind,
  );
  const composerError = useComposerError(
    saveKey.error?.message,
    issueContext.error?.message,
    send.error?.message,
    insertError,
    message,
    draftSaveFailed
      ? "Couldn't save this draft on this device. Keep this tab open."
      : undefined,
  );
  const mentionList = (
    <ComposerMentionMenu
      id={mentionMenuId}
      place={mentionPlace}
      people={candidates}
      agents={agentCandidates}
      agentsBlockedBy={agentsBlockedBy}
      teams={teamCandidates}
      loading={
        people.isPending ||
        teams.isPending ||
        (allowAgentMentions && agents.isPending)
      }
      activeId={optionIds[activeIndex] ?? null}
      onActiveChange={(id) => setMentionIndex(optionIds.indexOf(id))}
      onSelectPerson={(person) => selectMention(optionIds.indexOf(person.id))}
      onSelectAgent={(agent) =>
        selectMention(optionIds.indexOf(composerMentionAgentId(agent)))
      }
      onSelectTeam={(team) =>
        selectMention(optionIds.indexOf(composerMentionTeamId(team)))
      }
    />
  );
  if (kind === "pr" && !ai && p.parent && issueContext.issue)
    return (
      <>
        <ProjectPullComposer
          p={p}
          issue={issueContext.issue}
          parentPrivate={p.parent.isPrivate}
          currentIssue={issueContext.currentIssue}
          sendKey={mod ? "mod-enter" : "enter"}
          onSendKeyChange={(v) =>
            saveKey.mutate(v === "mod-enter" ? "mod_enter" : "enter")
          }
          onMode={(v) => {
            if (v !== "pr") setKind(v);
          }}
        />
        {issueContext.dialog}
      </>
    );
  const messageComposer = (
    <div
      hidden={!!capture.panel}
      ref={focus.container}
      data-ipad-composer={tablet ? kind : undefined}
      className="[&_.work-markdown-editor-content:focus]:outline-none"
      onFocusCapture={(event) => focus.onFocus(event.target)}
      onBlurCapture={(e) => focus.onBlur(e.relatedTarget)}
    >
      {dropOverlay}
      {tablet ? (
        mention &&
        contextOpen && (
          <div ref={anchorMentionMenu} data-ipad-mentions="">
            {mentionList}
          </div>
        )
      ) : (
        <Popover.Root
          open={mention}
          onOpenChange={(open, { reason, event }) => {
            if (open) return;
            // Typing, the @ button, and clicks in the composer keep it open.
            if (
              reason === "outside-press" &&
              event.target instanceof Node &&
              focus.container.current?.contains(event.target)
            )
              return;
            setMention(false);
          }}
        >
          <Popover.Portal>
            <Popover.Positioner
              anchor={mentionAnchor}
              side="top"
              align="start"
              sideOffset={4}
              collisionAvoidance={{ side: "flip", align: "shift" }}
              positionMethod="fixed"
              className="z-50 data-[anchor-hidden]:invisible"
            >
              <Popover.Popup
                initialFocus={false}
                finalFocus={false}
                className="max-h-(--available-height) overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-border outline-hidden"
              >
                {mentionList}
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      )}
      {p.resend && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={send.isPending}
          onClick={p.onFinishResend}
        >
          Cancel edit
        </Button>
      )}
      <Composer
        recordingStatus={capture.status}
        recordingIndicator={capture.pill}
        error={composerError}
        size={
          p.placement === "split"
            ? "compact"
            : p.placement === "floating" || p.placement === "drawer"
              ? "floating"
              : "standard"
        }
        editAndResend={!!p.resend}
        agentRun={
          // The composer shows Stop whenever Send is disabled. Keep it to an empty field
          // (P-177), so an upload, a pending send, or a first composed character never
          // shows Stop in place of Send.
          p.agentRun && (body.trim() || composing)
            ? { ...p.agentRun, onStop: undefined }
            : (p.agentRun ??
              (running && {
                state:
                  running.state === "waiting_approval" ||
                  running.state === "waiting_input"
                    ? running.state
                    : "running",
                deviceName: running.deviceName,
              }))
        }
        agentPrompt={
          // Both Agent composers put the permission mode and context usage where Private
          // and Send to channel would be (P-175, P-178).
          readsAgents && (hasAgent || resumeWrite)
            ? {
                model: resumeWrite ? steps : undefined,
                permissionMode: permission,
                onPermissionModeChange: ai
                  ? setAiPermission
                  : setWritePermission,
                hidePermissions: !hasAgent,
                // The composer shows Review's target picker for this menu (04 4-15).
                harnessMenu,
                planMode: resumeWrite ? nextPlan : planMode,
                onPlanModeChange: resumeWrite ? changeWritePlan : setPlanMode,
                appliesToNextRun: !!running,
                // A new prompt starts a new session, which has no usage yet.
                contextUsage: resumeWrite
                  ? {
                      lastTotalTokens: contextUsage?.last?.totalTokens,
                      modelContextWindow: contextUsage?.modelContextWindow,
                      limits: contextRun?.accountLimits?.map((w) => ({
                        id: `${w.limitId}:${w.window}`,
                        label:
                          w.limitName ??
                          (w.window === "secondary"
                            ? "Weekly limit"
                            : "Usage limit"),
                        usedPercent: w.usedPercent,
                        exhausted: w.usedPercent >= 100,
                        resetsAtUnixSeconds: w.resetsAt ?? null,
                      })),
                      runActive: compacting,
                      onCompact: canCompact ? compact : undefined,
                    }
                  : undefined,
                delivery: running
                  ? {
                      value: steerRun ? "steer" : "queue",
                      onValueChange: (mode) =>
                        setSteerRun(mode === "steer" ? running.id : undefined),
                      steerDisabled: !running.canSteer,
                      // Claude Code and the Work System harness take the instruction at the next tool boundary (04 3-9).
                      steerAfterCurrentTool: running.harness !== "codex",
                    }
                  : undefined,
              }
            : undefined
        }
        planMode={planOption}
        promptQueue={
          resumeWrite &&
          (queue.rows.length || queue.notDelivered.length || editing || race)
            ? {
                prompts: [
                  ...queue.notDelivered.map((row) => ({
                    id: row.promptId,
                    preview: row.prompt,
                    state: "not_delivered" as const,
                    canManage: true,
                  })),
                  ...queue.rows.map((row) => ({
                    id: row.runId,
                    preview: row.prompt,
                    settingsLabel: queuedSettingsLabel(
                      row.settings,
                      agentOptions?.agents.find(
                        (a) =>
                          a.harness === row.settings.harness &&
                          a.model === row.settings.model &&
                          (!row.aiModelId || a.aiModelId === row.aiModelId),
                      ),
                    ),
                    canManage: row.canManage,
                  })),
                ],
                renderPreview: (line) => <MarkdownView source={line} />,
                onEdit: uploads.inProgress ? undefined : editQueued,
                onCancel: cancelQueued,
                onSendNow: (id) => settleNotDelivered(id, "steer"),
                onQueueNext: (id) => settleNotDelivered(id, "queue"),
                alreadyStarted: race,
                editing: editing && {
                  id: editing.row.runId,
                  onCancelEdit: () => finishEdit(true),
                  onSave: submit,
                  saveDisabled:
                    uploads.busy ||
                    send.isPending ||
                    !body.trim() ||
                    !selectedAgent ||
                    !!unavailableSkill,
                },
              }
            : undefined
        }
        screenContexts={
          includesScreenContext ? pluginHost.screenContexts : undefined
        }
        onRemoveScreenContext={pluginHost.removeScreenContext}
        draftedBy={
          draftedBy?.pluginId
            ? {
                ...draftedBy,
                icon: (
                  <InstalledAppIcon
                    pluginId={draftedBy.pluginId}
                    session={p.session}
                  />
                ),
              }
            : draftedBy
        }
        placeholder={placeholder}
        rowAnchor={!sendsAgentPrompt ? p.rowAnchor?.display : undefined}
        state={
          (contextOpen || (tablet && kind === "issue")) && !capture.panel
            ? "focus"
            : "default"
        }
        contextBar={{
          tablet,
          currentIssue: issueContext.currentIssue,
          context: isDataChannel(p.channel.type)
            ? "data-channel"
            : !ai && issueContext.issue
              ? "issue"
              : p.parent
                ? "thread"
                : "channel",
          issueDisabled,
          compose: kind,
          onComposeChange: p.resend ? undefined : chooseType,
          issueFields: {
            priority,
            onPriorityChange: setPriority,
            status,
            onStatusChange: setStatus,
            dueDate: due,
            onDueDateChange: setDue,
          },
          writingMode:
            (tablet && !capture.transcription) || p.resend
              ? undefined
              : {
                  transcription: capture.transcription,
                  aiModel: steps,
                  promptModel: resumeWrite ? steps : undefined,
                  agentLookup,
                  onSetUpAgent: canSetUp
                    ? () => setRegistration(true)
                    : undefined,
                  value: ai ? "write-with-ai" : "write",
                  onValueChange: chooseWriter,
                },
        }}
        isPrivate={isPrivate}
        privateDisabled={!!p.resend || ai || !!p.parent?.isPrivate}
        onPrivateChange={(value) => {
          setPrivate(value);
          if (value) setBroadcast(false);
        }}
        showSendToChannel={
          !!p.parent &&
          !p.resend &&
          !p.dataReviewDiscussion &&
          !(tablet && inheritedPrivate)
        }
        sendToChannel={broadcast}
        onSendToChannelChange={setBroadcast}
        onSend={submit}
        uploads={uploads.status}
        sendKey={mod ? "mod-enter" : "enter"}
        onSendKeyChange={(value) =>
          saveKey.mutate(value === "mod-enter" ? "mod_enter" : "enter")
        }
        sendDisabled={sendDisabled}
        sendDisabledReason={uploads.sendDisabledReason}
        notice={
          uploads.notice ??
          (resumeWrite && queueAfterRefusal && !running
            ? {
                message: "This run can’t accept more input.",
                action: { label: "Queue next", onClick: submit },
              }
            : compactFailure
              ? {
                  message: compactFailure.error ?? "Context compaction failed.",
                  action: { label: "Try again", onClick: compact },
                }
              : sendsAgentPrompt && !hasLocalRuntime()
                ? { message: localRuntimeUnavailable }
                : localFolderBlocked
                  ? {
                      message: `Link a local folder for ${issueContext.projectName ?? "this project"} to use Write with AI here.`,
                      action: {
                        label: "Link folder",
                        onClick: issueContext.onLinkFolder,
                      },
                    }
                  : agentLookup || canSetUp
                    ? undefined
                    : modelDisabled
                      ? { message: "This model is turned off in Models." }
                      : checkingSkills
                        ? { message: "Checking local skills…" }
                        : unavailableSkill
                          ? {
                              message: `${unavailableSkill.name} is not available on this device.`,
                            }
                          : ai && issueContext.branchMismatch
                            ? {
                                message: issueContext.branchMismatch
                                  .currentIssueId
                                  ? `Current issue is ${issueContext.branchMismatch.currentIssueId}. The agent will work on its branch.`
                                  : `The agent will work on ${issueContext.branchMismatch.branch ?? "the checked-out branch"}.`,
                                action: {
                                  label: `Switch to ${issueContext.branchMismatch.ancestorIssueId}`,
                                  onClick: issueContext.branchMismatch.onSwitch,
                                },
                              }
                            : undefined)
        }
        onMention={() => {
          const token = editor.current?.mentionToken();
          setMentionQuery((token?.slice(1) ?? "").toLocaleLowerCase());
          setMentionIndex(0);
          setMention(!mention);
          focus.container.current
            ?.querySelector<HTMLElement>('[contenteditable="true"]')
            ?.focus();
        }}
        onAttach={openAttachmentMenu}
        editor={
          <ConversationFileMentions
            {...p}
            projectId={p.channel.projectId}
            source={body}
            preferLocalOriginal
            uploads={uploads.body}
          >
            <DraftQueryResults
              access={p}
              place={{ channelId: p.channel.id }}
              body={body}
            >
              <MarkdownEditor
                ref={editor}
                layout="message"
                blockTransfer={blockTransfer}
                hostPicker={openAppPicker}
                hostPickerScope="app"
                draftRevision={draftRevision}
                slashMenu={slashMenu}
                skillHarness={editorHarness}
                value={body}
                draftTextSelection={
                  p.resend
                    ? undefined
                    : {
                        read: () =>
                          draftTextSelection.safeParse(
                            readStorageJson(selectionKey, draftStorage),
                          ).data,
                        save: (selection) => {
                          if (
                            !bodyRef.current ||
                            readStorage(draftKey, draftStorage) !==
                              bodyRef.current
                          )
                            return;
                          if (selection)
                            writeStorage(
                              selectionKey,
                              JSON.stringify(selection),
                              draftStorage,
                            );
                          else removeStorage(selectionKey, draftStorage);
                        },
                      }
                }
                teamMentions={teams.data?.teams}
                selfMentionId={p.session.member.id}
                fileMentions={mentions.files}
                onFileMentionsChange={mentions.change}
                onComposingChange={setComposing}
                onChange={(text) => {
                  const token = editor.current?.mentionToken();
                  update(text);
                  setMentionIndex(0);
                  setMentionQuery((token?.slice(1) ?? "").toLocaleLowerCase());
                  setMention(Boolean(token));
                }}
                onInsertFiles={uploads.insert}
                onInsertFilesError={attachmentError}
                onRemoveUpload={uploads.removeById}
                sendKey={mod ? "mod_enter" : "enter"}
                onKeyDown={mentionKey}
                onSend={submit}
                placeholder={placeholder}
                ariaLabel={placeholder}
              />
            </DraftQueryResults>
          </ConversationFileMentions>
        }
      />
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          insertSelectedFiles(files, "picker");
        }}
      />
      <Menu.Root
        open={attachOpen}
        onOpenChange={(open) => {
          setAttachOpen(open);
          attachmentButton.current?.setAttribute("aria-expanded", String(open));
        }}
        onOpenChangeComplete={(open) => {
          if (open || !pendingAppPicker.current) return;
          // The app menu needs a focused editor, which the open menu would
          // take back, so it starts once the attach menu has closed.
          pendingAppPicker.current = false;
          if (!editor.current?.openAppPicker())
            attachmentButton.current?.focus();
        }}
      >
        <Menu.Portal>
          <Menu.Positioner
            anchor={attachmentButton}
            side="top"
            align="start"
            sideOffset={4}
            collisionAvoidance={{ side: "flip", align: "shift" }}
            className="isolate z-50"
          >
            <Menu.Popup
              aria-label="Attach"
              finalFocus={() =>
                focusFilePicker.current ? false : attachmentButton.current
              }
              className={`min-w-44 rounded-lg bg-popover p-1 shadow-md ring-1 ring-border ${capture.menu ? "w-70 max-w-[calc(100vw-2rem)]" : ""}`}
            >
              <DropdownMenuItem
                onClick={() => {
                  focusFilePicker.current =
                    editor.current?.openFilePicker() ?? false;
                }}
              >
                <FileIcon />
                Link to file
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => fileInput.current?.click()}>
                <UploadIcon />
                {tablet ? "Upload file" : "Upload from computer"}
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  pendingAppPicker.current = true;
                  focusFilePicker.current = true;
                }}
              >
                <LayoutGridIcon />
                {tablet ? "Insert built-in app…" : "Add app…"}
              </DropdownMenuItem>
              {capture.menu}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      {issueContext.dialog}

      {registration && (
        <AddAgentDialog
          session={p.session}
          onClose={() => {
            setRegistration(false);
            void catalog.refetch();
          }}
        />
      )}
    </div>
  );
  return (
    <>
      {capture.panel}
      {messageComposer}
    </>
  );
}
