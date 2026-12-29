import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { MarkdownEditor } from "@work-system/editor";
import { MarkdownView } from "@work-system/markdown";
import { firstLine } from "@work-system/markdown/first-line";
import { agentRunCommands } from "@work-system/protocol/agent-runs";
import { aiModelCommands } from "@work-system/protocol/ai-model";
import {
  localCacheStatus,
  localSetChosenChannelsOutput,
} from "@work-system/protocol/cache";
import { conversationCommands as conversations } from "@work-system/protocol/conversations";
import { projectCommands } from "@work-system/protocol/projects";
import { Button } from "@work-system/ui/components/ui/button";
import { Dialog } from "@work-system/ui/components/ui/dialog";
import { Separator } from "@work-system/ui/components/ui/separator";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  formatExactDateTime,
  formatPostDate,
  relativeTime,
} from "@work-system/ui/lib/date-time";
import { PersonalPlanConsent } from "@work-system/ui/patterns/ai-model/add-model-form";
import { Composer } from "@work-system/ui/patterns/composer/composer";
import { formatFileSize } from "@work-system/ui/patterns/files/file-format";
import { ThreadRow } from "@work-system/ui/patterns/thread/thread-row";
import { AddAgentDialogContent } from "@work-system/ui/screens/ai-models/add-agent-dialog";
import {
  AgentsAppMenu,
  type AgentsAppScreen,
  AgentsAppTabHeader,
} from "@work-system/ui/screens/ai-models/agents-app-menu";
import {
  type AgentsHarness,
  type AgentsScreenContent,
  AgentsScreen as AgentsView,
} from "@work-system/ui/screens/ai-models/agents-screen";
import {
  type AgentCacheChannel,
  type ChooseChannelsContent,
  ChooseChannelsDialogContent,
} from "@work-system/ui/screens/ai-models/choose-channels-dialog";
import { ScreenBody } from "@work-system/ui/screens/ai-models/screen-parts";
import {
  type WorkSystemActionSettings,
  WorkSystemActionsDialogContent,
} from "@work-system/ui/screens/ai-models/work-system-actions-dialog";
import { LoadErrorEmpty } from "@work-system/ui/screens/structured-data/structured-data-states";
import { SidebarMenuItem } from "@work-system/ui/shell/sidebar-menu";
import { LockKeyhole, RotateCwIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { z } from "zod";
import { failureText, notifyFailure } from "../../action-failure";
import { callCommand } from "../../api";
import type { ScreenProps, Session, SidebarProps } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { isIPad } from "../../ipad/platform.ts";
import { modelListKey } from "../../model-recovery";
import { noticeRefresh } from "../../notification-delivery";
import { providerName } from "../account/model-form";
import { ModelRegistration } from "../account/model-registration";
import { AgentRootBodySkeleton } from "../conversations/agent-root-body";
import { workspaceConversationLinks } from "../conversations/conversation-link";
import { Timeline } from "../conversations/timeline";
import { useData } from "../projects/data";
import { agentActivityKey } from "./agent-activity-query";
import {
  chooseHarnessExecutable,
  hasLocalRuntime,
  localCommand,
  localRuntimeUnavailable,
  msg,
  syncPrivate,
} from "./client";
import { CloudAgents } from "./cloud-agents";
import {
  type Agent,
  type AIModelRow,
  agentPostName,
  agentPreferences,
  changeHarnessPrefix,
  changeRegistration,
  getAgentComposerOptions,
  inspected,
  inspectHarness,
  linkedModel,
  sendAgentPrompt,
  withModelList,
} from "./composer";
import { harnessNames } from "./harness";
import { harnessConnection } from "./harness-connection";
import {
  availablePersonalCatalog,
  type ModelChoice,
  modelChoices,
  useDeviceAgentOptions,
  useModelList,
} from "./model-list";
import { privateThreadList } from "./private-thread-list";
import { chooseWorkspaceFolder, getWorkspaceFolder } from "./workspace-folder";

const cacheStatus = localCacheStatus.extend({
  updatedAt: z.string().nullish(),
  channels: z.array(z.string()).default([]),
});
const projectStatus = z.array(
  z.object({
    projectId: z.string(),
    name: z.string(),
    localFolder: z.string().optional(),
    codex: z
      .object({
        state: z.enum(["synced", "folder_only", "failed"]),
        reason: z.string().optional(),
      })
      .nullable(),
    claude: z.enum(["synced", "created_on_first_run"]).nullish(),
  }),
);
type HarnessId = Agent["harness"];
type Inspection = z.infer<typeof inspected>;
type RegistrationChange =
  | { op: "prefix"; harness: HarnessId; prefix: string }
  | {
      op: "add" | "remove";
      agent: Agent;
      email?: string | null;
      displayName?: string;
    };
const harnessIds: ReadonlyArray<HarnessId> = ["codex", "claude", "work-system"];
// The Agent is named {Prefix} {model alias} (v0.1 04, rule 1-6).
const label = (a: Agent, models: ReadonlyArray<AIModelRow> | undefined) =>
  agentPostName({ prefix: a.prefix, alias: linkedModel(models, a).alias });
const agentId = (a: Agent) =>
  JSON.stringify([a.connectionId, a.model, a.aiModelId ?? null]);
// Older registrations only stored the prefix on their Agents (rule 1-4).
const harnessPrefix = (
  saved: Awaited<ReturnType<typeof agentPreferences>> | undefined,
  h: HarnessId,
) =>
  saved?.harnessPrefixes?.[h] ??
  saved?.agents.find((a) => a.harness === h)?.prefix ??
  harnessNames[h];
const scope = (s: Session) => ({
  expectedMemberId: s.member.id,
  expectedWorkspaceId: s.workspace.id,
});
const registrationKey = (
  registration: ReturnType<typeof scope>,
  h: HarnessId,
) => [
  "local-inspect",
  registration.expectedWorkspaceId,
  registration.expectedMemberId,
  h,
];
const inspectKey = (s: Session, h: HarnessId) => registrationKey(scope(s), h);

function PrivateMark() {
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <LockKeyhole className="size-3" />
      Private
    </span>
  );
}
function RuntimeDisconnected() {
  return (
    <p className="p-4 text-sm text-muted-foreground">
      {localRuntimeUnavailable}
    </p>
  );
}
function useFailureNotice() {
  const notices = useFrameToastManager();
  return (error: unknown) => notices?.add({ title: msg(error), type: "error" });
}
function usePrivateSync(session: Session) {
  return useQuery({
    queryKey: ["private-agent-sync", session.workspace.id, session.member.id],
    queryFn: async () => {
      await syncPrivate(session);
      return true;
    },
    enabled: hasLocalRuntime(),
    networkMode: "always",
    refetchInterval: 2500,
  });
}
export function AgentSidebar({
  command,
  session,
  location,
  navigate,
}: SidebarProps) {
  const threads = useQuery({
    ...privateThreadList(session),
    refetchInterval: 3000,
  });
  const models = useQuery({
    queryKey: modelListKey(session.workspace.id, session.member.id),
    queryFn: ({ signal }) => command(aiModelCommands.list, {}, signal),
    staleTime: 30000,
    retry: false,
  });
  const activeRuns = useQuery({
    queryKey: [
      ...agentActivityKey(session.workspace.id, session.member.id),
      "active",
    ],
    queryFn: ({ signal }) =>
      command(agentRunCommands.list, { state: "active" }, signal),
    refetchInterval: 10000,
    retry: false,
  });
  const rootBodies = useQuery({
    queryKey: ["agent-root-bodies", session.workspace.id, session.member.id],
    queryFn: ({ signal }) => command(conversations.listAgentRoots, {}, signal),
    enabled: hasLocalRuntime(),
  });
  const refetchBodies = rootBodies.refetch;
  useEffect(() => {
    const refresh = (event: Event) => {
      const type = event instanceof CustomEvent ? event.detail : undefined;
      if (!type || (typeof type === "string" && type.startsWith("thread.")))
        void refetchBodies();
    };
    window.addEventListener(noticeRefresh, refresh);
    return () => window.removeEventListener(noticeRefresh, refresh);
  }, [refetchBodies]);
  const bodyById = new Map(
    rootBodies.data?.threads.map(({ id, body }) => [id, body]),
  );
  usePrivateSync(session);
  const needsAttentionCount = (models.data?.models ?? []).filter(
    (m) => m.status === "needs_attention",
  ).length;
  // 04 화면(AI Models & Agents 앱 사이드바): count each run waiting for approval or answer once.
  const waitingRunCount = (activeRuns.data?.runs ?? []).filter(
    (r) =>
      r.state === "waiting_approval" ||
      r.state === "waiting_input" ||
      r.pendingApprovals > 0 ||
      r.pendingInputs > 0,
  ).length;
  const selected: AgentsAppScreen | undefined =
    location.kind === "agents"
      ? "agents"
      : location.kind === "workspace-models"
        ? "models"
        : location.kind === "agent-activity"
          ? "activity"
          : undefined;
  function openScreen(screen: AgentsAppScreen) {
    if (screen === "agents") navigate({ kind: "agents", title: "Agents" });
    else if (screen === "models")
      navigate({ kind: "workspace-models", title: "Models" });
    else navigate({ kind: "agent-activity", title: "Activity" });
  }
  return (
    <>
      <AgentsAppMenu
        selected={selected}
        waitingRunCount={waitingRunCount}
        needsAttentionCount={needsAttentionCount}
        onSelect={openScreen}
      />
      {!!threads.data?.length && (
        <>
          <Separator className="my-2" />
          {/* The same side padding as the menu rows above, so both groups line up. */}
          <nav
            aria-labelledby="agent-conversations-heading"
            className="flex flex-col gap-0.5 px-1"
          >
            <h2
              id="agent-conversations-heading"
              className="px-2 py-1 text-xs font-medium text-muted-foreground"
            >
              Agent conversations
            </h2>
            {threads.data.map((t) => {
              const body = rootBodies.isSuccess
                ? bodyById.get(t.id) || t.body
                : t.body;
              const kind = t.remote
                ? "local-agent-cached"
                : "local-agent-thread";
              return (
                <SidebarMenuItem
                  key={t.id}
                  icon={<LockKeyhole />}
                  label={firstLine(body) || "Private AI thread"}
                  labelPlaceholder={
                    body.trim() ? undefined : <AgentRootBodySkeleton compact />
                  }
                  active={location.kind === kind && location.id === t.id}
                  onSelect={() =>
                    navigate({ kind, id: t.id, title: "Private thread" })
                  }
                />
              );
            })}
          </nav>
        </>
      )}
    </>
  );
}

// This device's agents (rule 1-8). Several changes run one at a time, and the
// list is read again afterwards, also after a partial failure.
function useAgentRegistrations(session: Session) {
  const client = useQueryClient();
  const key = [
    "device-agent-registrations",
    session.workspace.id,
    session.member.id,
  ];
  const query = useQuery({
    queryKey: key,
    queryFn: () => agentPreferences(session),
    enabled: hasLocalRuntime(),
  });
  const update = useMutation({
    mutationFn: async (changes: ReadonlyArray<RegistrationChange>) => {
      for (const change of changes) {
        if (change.op === "prefix")
          await changeHarnessPrefix(session, change.harness, change.prefix);
        else
          await changeRegistration(
            session,
            change.op,
            change.agent,
            change.email,
            change.displayName,
          );
      }
    },
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: key }),
        client.invalidateQueries({
          queryKey: [
            "composer-agents",
            session.workspace.id,
            session.member.id,
          ],
        }),
        client.invalidateQueries({
          queryKey: [
            "resume-agent-options",
            session.workspace.id,
            session.member.id,
          ],
        }),
        // The first Agent of a signed-in account adds its AI Model (rule 12-12).
        client.invalidateQueries({
          queryKey: modelListKey(session.workspace.id, session.member.id),
          exact: true,
        }),
      ]),
  });
  return { query, update };
}
function useInspection(session: Session, h: HarnessId) {
  return useQuery({
    queryKey: inspectKey(session, h),
    queryFn: async () =>
      inspected.parse(
        await localCommand("local.agent.inspect", {
          harness: h,
          ...scope(session),
        }),
      ),
    enabled: hasLocalRuntime(),
    staleTime: 30000,
    // A missing executable is an answer (rule 1-2), so it isn't retried.
    retry: false,
    // A sign-in started before this screen opened finishes in the browser.
    refetchInterval: (q) =>
      q.state.data?.state === "signing_in" ? 2000 : false,
  });
}
type PlanConsent = { acceptedRisk: true; expectedConnectionId: string };

function useHarnesses(
  session: Session,
  models: readonly AIModelRow[] | undefined,
) {
  const client = useQueryClient();
  const notify = useFailureNotice();
  const queries = {
    codex: useInspection(session, "codex"),
    claude: useInspection(session, "claude"),
    "work-system": useInspection(session, "work-system"),
  };
  const piQueries = useQueries({
    queries: (models ?? [])
      .filter(
        (m) =>
          m.ownerId === session.member.id &&
          m.scope === "personal" &&
          m.method !== "subscription" &&
          (m.provider === "openai" ||
            m.provider === "compatible" ||
            m.method === "local_llm"),
      )
      .map((m) => ({
        queryKey: [...inspectKey(session, "work-system"), m.id],
        queryFn: () => inspectHarness(session, "work-system", m.id),
        enabled: hasLocalRuntime(),
        staleTime: 30000,
        retry: false,
      })),
  });
  const piCatalogs = piQueries.flatMap((q) =>
    !q.isError && q.data?.state === "ready" ? [q.data] : [],
  );
  // The harness's official sign-in command and its Cancel (rule 1-3).
  const signIn = useMutation({
    retry: false,
    mutationFn: async ({
      h,
      action,
      registration,
      consent,
    }: {
      h: HarnessId;
      action: "signIn" | "cancelSignIn";
      registration: ReturnType<typeof scope>;
      consent?: PlanConsent;
    }) =>
      inspected.parse(
        await localCommand(`local.agent.${action}`, {
          harness: h,
          ...registration,
          ...consent,
        }),
      ),
    onSuccess: (result, { h, registration }) =>
      client.setQueryData(registrationKey(registration, h), result),
    onError: (error, { h, registration }) => {
      notify(error);
      void client.invalidateQueries({
        queryKey: registrationKey(registration, h),
      });
    },
  });
  const [consentFor, setConsentFor] = useState<string>();
  const plan = queries["work-system"];
  const planConnectionId =
    session.member.active && !plan.isError && plan.data?.state === "signed_out"
      ? plan.data.connectionId
      : undefined;
  const consentKey =
    planConnectionId &&
    JSON.stringify([session.workspace.id, session.member.id, planConnectionId]);
  useEffect(() => {
    if (consentFor && consentFor !== consentKey) setConsentFor(undefined);
  }, [consentFor, consentKey]);

  function start(h: HarnessId, consent?: PlanConsent) {
    const key = inspectKey(session, h);
    if (h === "work-system") {
      const current = client.getQueryData<Inspection>(key);
      if (
        !consent ||
        current?.connectionId !== consent.expectedConnectionId ||
        current.state !== "signed_out"
      )
        return;
    }
    // Both entry points share the inspection. Lock it before scheduling the mutation.
    client.setQueryData(
      key,
      (d: Inspection | undefined) =>
        d && { ...d, state: "signing_in", signInError: undefined },
    );
    signIn.mutate({
      h,
      action: "signIn",
      registration: scope(session),
      consent,
    });
  }
  const notices = useFrameToastManager();
  const chooseExecutable = useMutation({
    mutationFn: async (h: Exclude<HarnessId, "work-system">) => {
      const selected = await chooseHarnessExecutable(h);
      if (selected)
        await client.invalidateQueries({ queryKey: inspectKey(session, h) });
    },
    onError: (error) =>
      notifyFailure(notices, "Couldn't set the harness executable.", error),
  });
  return {
    catalogs: (h: HarnessId) => {
      const data = queries[h].data;
      return [
        ...(data ? [data] : []),
        ...(h === "work-system" ? piCatalogs : []),
      ];
    },
    connection: (h: HarnessId) => {
      if (h !== "work-system") return harnessConnection(queries[h], h);
      const connection = harnessConnection(queries[h]);
      return connection?.state === "signed_out"
        ? { ...connection, signInLabel: "Sign in with ChatGPT" }
        : connection;
    },
    signIn: (h: HarnessId) => {
      if (h === "work-system") setConsentFor(consentKey);
      else start(h);
    },
    consent: consentFor && consentFor === consentKey && (
      <Dialog
        key={consentFor}
        open
        onOpenChange={(open) => {
          if (!open) setConsentFor(undefined);
        }}
      >
        <PersonalPlanConsent
          onCancel={() => setConsentFor(undefined)}
          onConnect={() => {
            setConsentFor(undefined);
            if (planConnectionId)
              start("work-system", {
                acceptedRisk: true,
                expectedConnectionId: planConnectionId,
              });
          }}
        />
      </Dialog>
    ),
    cancelSignIn: (h: HarnessId) =>
      signIn.mutate({
        h,
        action: "cancelSignIn",
        registration: scope(session),
      }),
    chooseExecutable:
      typeof window !== "undefined" &&
      window.workSystemLocal?.chooseHarnessExecutable
        ? (id: string) => {
            const h = harnessIds.find((candidate) => candidate === id);
            // The Work System harness runs inside the app and has no executable.
            if (h && h !== "work-system" && !chooseExecutable.isPending)
              chooseExecutable.mutate(h);
          }
        : undefined,
    rescan: () => {
      for (const q of [...Object.values(queries), ...piQueries])
        void q.refetch();
    },
  };
}

/**
 * Add agent Dialog (v0.1 04, rule 1-5). It opens with a ready harness, its
 * Prefix, and the harness's first model checked (rule 1-9).
 */
export function AddAgentDialog({
  session,
  onClose,
}: {
  session: Session;
  onClose: () => void;
}) {
  const [addingModel, setAddingModel] = useState(false);
  const notify = useFailureNotice();
  const { query: registrations, update } = useAgentRegistrations(session);
  const aiModels = useModelList(session);
  const harnesses = useHarnesses(session, aiModels.data?.models);
  const device = useDeviceAgentOptions(
    session,
    !!aiModels.data?.models.some(
      (model) =>
        model.ownerId === session.member.id && model.method !== "subscription",
    ),
  );
  // Until the model list is read no row can be added, as one may be turned off
  // in Models (rules 1-5, 12-9).
  const listReason = aiModels.isError
    ? "Couldn't load your models. Try again later."
    : aiModels.data
      ? undefined
      : "Loading models…";
  const [chosen, setChosen] = useState<HarnessId>();
  const [prefix, setPrefix] = useState<string>();
  const [checked, setChecked] = useState<ReadonlySet<string>>();
  // The default reasoning effort per model (rule 1-10).
  const [efforts, setEfforts] = useState<Record<string, string>>({});
  const agents = registrations.data?.agents ?? [];
  // Device models have their own inspected connections. Keep the subscription
  // status on its sign-in card, and use the model connection in this picker.
  const registrationConnection = (h: HarnessId) => {
    const base = harnesses.connection(h);
    if (
      h !== "work-system" ||
      base?.state === "ready" ||
      aiModels.isError ||
      !aiModels.data
    )
      return base;
    const available = availablePersonalCatalog(
      harnesses.catalogs(h),
      aiModels.data.models,
      session.member.id,
    );
    return available ? harnessConnection({ data: available }) : base;
  };
  const harnessId =
    chosen ??
    harnessIds.find((h) => registrationConnection(h)?.state === "ready") ??
    "codex";
  const groups = harnesses
    .catalogs(harnessId)
    .filter((data) => data.state === "ready")
    .flatMap((data) =>
      modelChoices(
        harnessId,
        data,
        agents,
        aiModels.data?.models,
        session.member.id,
        device.data,
        providerName,
      ).map((g) => ({
        ...g,
        choices: g.choices.map((c) => ({
          ...c,
          connectionId: data.connectionId,
          email: data.account?.email,
          ...(listReason ? { unavailableReason: listReason } : {}),
        })),
      })),
    );
  const addable = groups
    .flatMap((g) => g.choices)
    .filter((c) => !c.registered && !c.unavailableReason);
  const checkedIds = checked ?? new Set(addable.slice(0, 1).map((c) => c.id));
  const currentPrefix = harnessPrefix(registrations.data, harnessId);
  const prefixValue = prefix ?? currentPrefix;
  const effortOf = (c: ModelChoice) =>
    efforts[c.id] ?? c.model.defaultReasoningEffort ?? undefined;
  if (addingModel)
    return (
      <ModelRegistration
        session={session}
        command={callCommand}
        initialScope="personal"
        onClose={() => setAddingModel(false)}
        onSaved={() => {
          setAddingModel(false);
          void aiModels.refetch();
          void device.refetch();
        }}
      />
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AddAgentDialogContent
        harnesses={harnessIds.map((h) => ({
          id: h,
          name: harnessNames[h],
          connection: registrationConnection(h) ?? {
            state: "error",
            message: "Checking connection…",
          },
        }))}
        harnessId={harnessId}
        onHarnessChange={(id) => {
          const next = harnessIds.find((h) => h === id);
          if (!next) return;
          setChosen(next);
          setPrefix(undefined);
          setChecked(undefined);
          setEfforts({});
        }}
        prefix={prefixValue}
        onPrefixChange={setPrefix}
        modelGroups={groups.map((g) => ({
          id: g.id,
          label: g.label,
          models: g.choices.map((c) => ({
            id: c.id,
            alias: c.alias,
            modelId: c.model.model,
            checked: checkedIds.has(c.id),
            registered: c.registered,
            efforts: c.model.supportedReasoningEfforts.map(
              (e) => e.reasoningEffort,
            ),
            ...(effortOf(c) ? { effort: effortOf(c) } : {}),
            ...(c.unavailableReason
              ? { unavailableReason: c.unavailableReason }
              : {}),
          })),
        }))}
        onModelCheckedChange={(id, on) => {
          const next = new Set(checkedIds);
          if (on) next.add(id);
          else next.delete(id);
          setChecked(next);
        }}
        onModelEffortChange={(id, effort) =>
          setEfforts({ ...efforts, [id]: effort })
        }
        onSignIn={() => harnesses.signIn(harnessId)}
        onCancelSignIn={() => harnesses.cancelSignIn(harnessId)}
        onAddModel={() => setAddingModel(true)}
        adding={update.isPending}
        onCancel={onClose}
        onAdd={() => {
          const nextPrefix = prefixValue.trim();
          if (!nextPrefix || nextPrefix.length > 20) return;
          const changes: RegistrationChange[] = addable
            .filter((c) => checkedIds.has(c.id))
            .map((c) => {
              const defaultEffort = effortOf(c);
              return {
                op: "add",
                email: c.email,
                displayName: c.model.displayName,
                agent: {
                  ...(c.aiModelId ? { aiModelId: c.aiModelId } : {}),
                  connectionId: c.connectionId,
                  harness: harnessId,
                  model: c.model.model,
                  prefix: nextPrefix,
                  alias: c.alias,
                  ...(defaultEffort ? { defaultEffort } : {}),
                  efforts: c.model.supportedReasoningEfforts.map(
                    (e) => e.reasoningEffort,
                  ),
                },
              };
            });
          if (!changes.length) return;
          if (nextPrefix !== currentPrefix)
            changes.push({
              op: "prefix",
              harness: harnessId,
              prefix: nextPrefix,
            });
          update.mutate(changes, { onSuccess: onClose, onError: notify });
        }}
      />
      {harnesses.consent}
    </Dialog>
  );
}

// Every action group starts at Ask (rule 9-13).
function actionSettings(agent: Agent): WorkSystemActionSettings {
  const saved = agent.actionApprovals ?? {};
  return {
    posts: saved.posts ?? "ask",
    issues_prs: saved.issues_prs ?? "ask",
    channels: saved.channels ?? "ask",
    projects: saved.projects ?? "ask",
    local_git: saved.local_git ?? "ask",
    workspace: saved.workspace ?? "ask",
    data: saved.data ?? "ask",
    plugin_tools: saved.plugin_tools ?? "ask",
  };
}
const addedDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** The Agents screen of the AI Models & Agents app (v0.1 04, 화면). */
export function AgentSettings(props: ScreenProps) {
  if (!isIPad()) return <DeviceAgentSettings {...props} />;
  const layout =
    props.placement === "drawer"
      ? "drawer"
      : props.placement === "floating"
        ? "narrow"
        : "wide";
  return (
    <div className="flex h-full min-h-0 flex-col" data-ipad-cloud="">
      <AgentsAppTabHeader layout={layout} screen="agents" />
      <ScreenBody
        size={
          layout === "narrow"
            ? "floating"
            : props.placement === "split" || layout === "drawer"
              ? "compact"
              : "standard"
        }
      >
        <CloudAgents session={props.session} command={props.command} />
      </ScreenBody>
    </div>
  );
}

function DeviceAgentSettings({ session, placement, command }: ScreenProps) {
  const client = useQueryClient();
  const notify = useFailureNotice();
  const { query: registrations, update } = useAgentRegistrations(session);
  const modelList = useModelList(session, hasLocalRuntime());
  const harnesses = useHarnesses(session, modelList.data?.models);
  const workspaceFolderKey = [
    "agent-workspace-folder",
    session.workspace.id,
    session.member.id,
    session.workspace.name,
  ];
  const workspaceFolder = useQuery({
    queryKey: workspaceFolderKey,
    queryFn: () => getWorkspaceFolder(session),
    enabled: hasLocalRuntime(),
    retry: false,
  });
  const notices = useFrameToastManager();
  const changeFolder = useMutation({
    mutationFn: () => chooseWorkspaceFolder(session),
    onSuccess: (next) => {
      if (next) client.setQueryData(workspaceFolderKey, next);
    },
    onError: (error) =>
      notifyFailure(notices, "Couldn't change the workspace folder.", error),
  });
  const cache = useQuery({
    queryKey: ["agent-cache-size", session.workspace.id, session.member.id],
    queryFn: async () =>
      cacheStatus.parse(await localCommand("local.agent.cacheStatus")),
    enabled: hasLocalRuntime(),
    refetchInterval: 10000,
  });
  const workspaceProjects = useData(
    { session, command },
    projectCommands.list,
    {},
    hasLocalRuntime(),
  );
  const projects = useQuery({
    queryKey: [
      "harness-project-status",
      session.workspace.id,
      session.member.id,
    ],
    queryFn: async ({ signal }) =>
      projectStatus.parse(
        await localCommand("local.agent.projectStatus", scope(session), signal),
      ),
    enabled: hasLocalRuntime(),
    refetchInterval: 8000,
  });
  const device = useMutation({
    mutationFn: ({ name, input }: { name: string; input?: unknown }) =>
      localCommand(name, input),
    onSettled: () => Promise.all([cache.refetch(), projects.refetch()]),
    onError: notify,
  });
  const [adding, setAdding] = useState(false);
  const [choosingChannels, setChoosingChannels] = useState(false);
  const [chosenDraft, setChosenDraft] = useState<string[]>([]);
  const [actions, setActions] = useState<{
    agent: Agent;
    settings: WorkSystemActionSettings;
  }>();
  const visibleChannels = useQuery({
    queryKey: [
      "agent-cache-visible-channels",
      session.workspace.id,
      session.member.id,
    ],
    queryFn: async () => {
      const [channels, projectsList, agentRoots] = await Promise.all([
        command(conversations.listChannels, {
          joinedOnly: false,
          archived: false,
        }),
        command(projectCommands.browse, { archived: false }),
        command(conversations.listAgentRoots, {}),
      ]);
      const projectNames = new Map(
        projectsList.projects.map((p) => [p.id, p.name]),
      );
      const agentRootChannels = new Set(
        agentRoots.threads.map((t) => t.channelId),
      );
      return { channels, projectNames, agentRootChannels };
    },
    enabled: choosingChannels && hasLocalRuntime(),
    retry: false,
  });
  const saveChosenChannels = useMutation({
    mutationFn: async (channelIds: string[]) =>
      localSetChosenChannelsOutput.parse(
        await localCommand("local.agent.cacheSetChosenChannels", {
          channelIds,
        }),
      ),
    onSuccess: async () => {
      setChoosingChannels(false);
      await cache.refetch();
    },
    onError: notify,
  });
  const agents = registrations.data?.agents ?? [];
  const byId = (id: string) => agents.find((a) => agentId(a) === id);
  const save = (changes: ReadonlyArray<RegistrationChange>) =>
    update.mutate(changes, { onError: notify });
  const cards = harnessIds.flatMap((h): AgentsHarness[] => {
    const connection = harnesses.connection(h);
    return connection
      ? [
          {
            id: h,
            name: harnessNames[h],
            prefix: harnessPrefix(registrations.data, h),
            connection,
          },
        ]
      : [];
  });
  const cacheUpdatedAt = cache.data?.updatedAt;
  const folders = new Map(
    projects.data?.map((project) => [project.projectId, project]),
  );
  const visibleProjects = (workspaceProjects.data?.projects ?? []).map(
    ({ id, name }) => ({
      projectId: id,
      name,
      localFolder: folders.get(id)?.localFolder,
      codex: folders.get(id)?.codex ?? null,
      claude: folders.get(id)?.claude ?? null,
    }),
  );
  const workspaceProject = folders.get("workspace-folder");
  if (workspaceProject)
    visibleProjects.unshift({
      ...workspaceProject,
      localFolder: workspaceProject.localFolder,
      claude: workspaceProject.claude ?? null,
    });
  const registrationError = registrations.isError && (
    <div role="alert" className="flex shrink-0 items-center gap-2 px-4 text-sm">
      <span className="text-destructive">{msg(registrations.error)}</span>
      <Button
        size="sm"
        variant="outline"
        disabled={registrations.isFetching}
        onClick={() => void registrations.refetch()}
      >
        {registrations.isFetching ? (
          <Spinner data-icon="inline-start" />
        ) : (
          <RotateCwIcon data-icon="inline-start" />
        )}
        Try again
      </Button>
    </div>
  );
  let content: AgentsScreenContent;
  if (!hasLocalRuntime()) content = { state: "runtime-disconnected" };
  else if (registrations.isLoadingError)
    content = { state: "load-error", notice: registrationError };
  else if (!registrations.data || cards.length < harnessIds.length)
    content = { state: "loading" };
  else
    content = {
      state: "ready",
      harnesses: cards,
      agents: agents.map((a) => ({
        id: agentId(a),
        name: label(a, modelList.data?.models),
        harness: harnessNames[a.harness],
        modelId: a.model,
        permission: a.permissionMode ?? "ask",
        addedAt: a.addedAt ? addedDate(a.addedAt) : "earlier",
      })),
      projects: visibleProjects.map((p) => ({
        id: p.projectId,
        name: p.name,
        ...(p.localFolder ? { localFolder: p.localFolder } : {}),
        syncs: [
          ...(harnesses.connection("codex")?.state === "ready"
            ? p.codex
              ? [
                  {
                    harness: "Codex",
                    state: p.codex.state,
                    ...(p.codex.reason ? { error: p.codex.reason } : {}),
                  },
                ]
              : p.localFolder
                ? []
                : [{ harness: "Codex", state: "no_local_folder" as const }]
            : []),
          ...(harnesses.connection("claude")?.state === "ready"
            ? [
                {
                  harness: "Claude Code",
                  state:
                    p.claude ??
                    (p.localFolder
                      ? "created_on_first_run"
                      : "no_local_folder"),
                } as const,
              ]
            : []),
        ],
      })),
      device: {
        ...(workspaceFolder.data
          ? { workspaceFolder: workspaceFolder.data.displayPath }
          : {}),
        cacheSize: formatFileSize(cache.data?.bytes ?? 0),
        cacheUpdatedAt: cacheUpdatedAt
          ? relativeTime(cacheUpdatedAt).toLowerCase()
          : "not yet",
        chosenChannelCount: cache.data?.chosenChannelIds.length ?? 0,
      },
    };
  const layout =
    placement === "floating"
      ? "narrow"
      : placement === "drawer"
        ? "drawer"
        : "wide";
  const addAgent = hasLocalRuntime() ? () => setAdding(true) : undefined;
  return (
    <>
      <AgentsView
        header={
          <>
            <AgentsAppTabHeader
              screen="agents"
              layout={layout}
              onAdd={addAgent}
            />
            {layout !== "wide" && addAgent && (
              <Button
                size="sm"
                variant="outline"
                className="self-end"
                onClick={addAgent}
              >
                Add agent
              </Button>
            )}
            {content.state !== "load-error" && registrationError}
          </>
        }
        size={
          layout === "narrow"
            ? "floating"
            : layout === "drawer" || placement === "split"
              ? "compact"
              : "standard"
        }
        content={content}
        cloudAgents={<CloudAgents session={session} command={command} />}
        onAddAgent={addAgent}
        onRescan={() => {
          harnesses.rescan();
          void projects.refetch();
          void workspaceFolder.refetch();
        }}
        onSignIn={(id) => {
          const h = harnessIds.find((candidate) => candidate === id);
          if (h) harnesses.signIn(h);
        }}
        onCancelSignIn={(id) => {
          const h = harnessIds.find((candidate) => candidate === id);
          if (h) harnesses.cancelSignIn(h);
        }}
        onChooseExecutable={harnesses.chooseExecutable}
        onPrefixChange={(id, value) => {
          const prefix = value.trim();
          const harness = harnessIds.find((candidate) => candidate === id);
          if (!harness || !prefix || prefix.length > 20) return;
          if (prefix !== harnessPrefix(registrations.data, harness))
            save([{ op: "prefix", harness, prefix }]);
        }}
        onPermissionChange={(id, permissionMode) => {
          const agent = byId(id);
          if (agent) save([{ op: "add", agent: { ...agent, permissionMode } }]);
        }}
        onOpenWorkSystemActions={(id) => {
          const agent = byId(id);
          if (!agent) return;
          update.reset();
          setActions({ agent, settings: actionSettings(agent) });
        }}
        onRemoveAgent={(id) => {
          const agent = byId(id);
          if (agent) save([{ op: "remove", agent }]);
        }}
        onSyncNow={(projectId) =>
          device.mutate({
            name: "local.agent.projectSync",
            input: { ...scope(session), projectId },
          })
        }
        onChangeFolder={
          workspaceFolder.data
            ? () => {
                if (!changeFolder.isPending) changeFolder.mutate();
              }
            : undefined
        }
        onClearCache={() => device.mutate({ name: "local.agent.cacheClear" })}
        onChooseChannels={() => {
          setChosenDraft(cache.data?.chosenChannelIds ?? []);
          setChoosingChannels(true);
        }}
      />
      {harnesses.consent}
      {choosingChannels && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !saveChosenChannels.isPending)
              setChoosingChannels(false);
          }}
        >
          <ChooseChannelsDialogContent
            content={(() => {
              if (visibleChannels.isError) {
                return {
                  state: "error",
                  onRetry: () => void visibleChannels.refetch(),
                } satisfies ChooseChannelsContent;
              }
              if (!visibleChannels.data) {
                return { state: "loading" } satisfies ChooseChannelsContent;
              }
              const automatic = new Set([
                ...(cache.data?.automaticChannelIds ?? []),
                ...visibleChannels.data.agentRootChannels,
              ]);
              const items: AgentCacheChannel[] =
                visibleChannels.data.channels.map((ch) => ({
                  id: ch.id,
                  name: ch.name,
                  group: ch.projectId
                    ? (visibleChannels.data.projectNames.get(ch.projectId) ??
                      "Project")
                    : "Workspace",
                  cachedAutomatically: ch.joined || automatic.has(ch.id),
                }));
              return {
                state: "ready",
                channels: items,
              } satisfies ChooseChannelsContent;
            })()}
            chosenIds={chosenDraft}
            onChosenIdsChange={setChosenDraft}
            onSave={() => saveChosenChannels.mutate(chosenDraft)}
            saving={saveChosenChannels.isPending}
          />
        </Dialog>
      )}
      {adding && (
        <AddAgentDialog session={session} onClose={() => setAdding(false)} />
      )}
      {actions && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setActions(undefined);
          }}
        >
          <WorkSystemActionsDialogContent
            agentName={label(actions.agent, modelList.data?.models)}
            permission={actions.agent.permissionMode ?? "ask"}
            settings={actions.settings}
            onSettingChange={(group, setting) =>
              setActions({
                ...actions,
                settings: { ...actions.settings, [group]: setting },
              })
            }
            onSave={() =>
              update.mutate(
                [
                  {
                    op: "add",
                    agent: {
                      ...actions.agent,
                      actionApprovals: actions.settings,
                    },
                  },
                ],
                { onSuccess: () => setActions(undefined) },
              )
            }
            saving={update.isPending}
            saveFailed={
              update.isError &&
              failureText("Couldn't save changes.", update.error)
            }
          />
        </Dialog>
      )}
    </>
  );
}
// Restored desktop addresses must go through the current member's server
// thread read on iPad. Never attempt to read or resume a device session.
function SharedAgentThread(p: ScreenProps) {
  return <Timeline {...p} location={{ ...p.location, kind: "thread" }} />;
}

export function AgentThread(p: ScreenProps) {
  return isIPad() ? <SharedAgentThread {...p} /> : <DeviceAgentThread {...p} />;
}
function DeviceAgentThread(p: ScreenProps) {
  usePrivateSync(p.session);
  return <Timeline {...p} />;
}

export function CachedThread(p: ScreenProps) {
  return isIPad() ? (
    <SharedAgentThread {...p} />
  ) : (
    <DeviceCachedThread {...p} />
  );
}
function DeviceCachedThread({ session, location, navigate }: ScreenProps) {
  const read = useQuery({
    queryKey: [
      "cached-agent",
      session.workspace.id,
      session.member.id,
      location.id,
    ],
    queryFn: async () =>
      z
        .object({
          thread: z.object({
            id: z.uuid(),
            projectId: z.string().nullable(),
            channelId: z.string(),
          }),
          messages: z.array(
            z.object({
              role: z.string(),
              content: z.array(z.object({ text: z.string() })),
              metadata: z.object({
                thread_id: z.string(),
                author: z.string().optional(),
                agent: z.string().nullish(),
                posted_at: z.string().optional(),
              }),
            }),
          ),
        })
        .parse(
          await localCommand("local.agent.cachedThread", {
            ...scope(session),
            threadId: location.id,
          }),
        ),
    enabled: hasLocalRuntime() && session.member.active,
    retry: false,
  });
  if (!hasLocalRuntime()) return <RuntimeDisconnected />;
  if (
    !session.member.active ||
    read.isError ||
    (read.data && read.data.thread.id !== location.id)
  )
    return (
      <LoadErrorEmpty
        message="Couldn't load this conversation."
        description={read.error ? msg(read.error) : undefined}
        onRetry={
          session.member.active && !read.isFetching
            ? () => void read.refetch()
            : undefined
        }
      />
    );
  const data = read.data;
  if (!data)
    return (
      <p role="status" className="p-4 text-sm">
        Loading conversation…
      </p>
    );
  return (
    <section className="flex h-full min-h-0 flex-col">
      <div className="px-4 py-2">
        <PrivateMark />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {data.messages.map(({ role, metadata, content }) => {
          const isAgent = role === "assistant";
          const name = (isAgent ? metadata.agent : metadata.author) ?? "";
          const posted =
            metadata.posted_at &&
            Number.isFinite(Date.parse(metadata.posted_at))
              ? metadata.posted_at
              : undefined;
          return (
            <ThreadRow
              key={metadata.thread_id}
              author={{ name, isAgent }}
              timestamp={posted ? formatPostDate(posted) : ""}
              timestampTitle={posted ? formatExactDateTime(posted) : undefined}
            >
              <MarkdownView source={content.map((c) => c.text).join("\n")} />
            </ThreadRow>
          );
        })}
      </div>
      <ResumeCached
        key={JSON.stringify([
          session.workspace.id,
          session.member.id,
          data.thread.id,
        ])}
        session={session}
        navigate={navigate}
        thread={data.thread}
      />
    </section>
  );
}

function ResumeCached({
  session,
  navigate,
  thread,
}: {
  session: Session;
  navigate: ScreenProps["navigate"];
  thread: { id: string; channelId: string; projectId: string | null };
}) {
  const options = useQuery({
    queryKey: ["resume-agent-options", session.workspace.id, session.member.id],
    queryFn: () => getAgentComposerOptions(session),
  });
  const modelList = useModelList(session);
  const resolved =
    options.data && withModelList(options.data, modelList.data?.models);
  const [prompt, setPrompt] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [settingUp, setSettingUp] = useState(false);
  const choice = resolved?.selected;
  if (!choice)
    return options.isPending ? (
      <p>Checking agents…</p>
    ) : (
      <>
        <Button variant="outline" onClick={() => setSettingUp(true)}>
          Set up agent
        </Button>
        {settingUp && (
          <AddAgentDialog
            session={session}
            onClose={() => {
              setSettingUp(false);
              void options.refetch();
            }}
          />
        )}
      </>
    );
  return (
    <div className="min-w-0 p-4">
      <Composer
        placeholder="Private reply"
        contextBar={{ context: "thread" }}
        isPrivate
        showPrivate={false}
        showSendToChannel={false}
        editor={
          <MarkdownEditor
            ariaLabel="Private reply"
            value={prompt}
            onChange={setPrompt}
            resolveConversationLink={workspaceConversationLinks}
          />
        }
        sending={busy}
        sendDisabled={busy || !prompt.trim()}
        sendLabel="Continue on this device"
        onSend={async () => {
          if (busy || !prompt.trim()) return;
          setBusy(true);
          setError("");
          try {
            const agent = resolved?.agents.find(
              (a) =>
                a.connectionId === choice.connectionId &&
                a.model === choice.model &&
                a.aiModelId === choice.aiModelId,
            );
            const r = await sendAgentPrompt(session, {
              ...choice,
              agentName: agent && agentPostName(agent),
              prompt,
              channelId: thread.channelId,
              projectId: thread.projectId,
              parentThreadId: null,
              remoteThreadId: thread.id,
            });
            navigate({
              kind: "local-agent-thread",
              id: r.threadId,
              title: "Private thread",
            });
          } catch (e) {
            setError(msg(e));
          } finally {
            setBusy(false);
          }
        }}
      />
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
