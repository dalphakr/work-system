import {
  actionApprovals,
  agentRunCommands,
} from "@work-system/protocol/agent-runs";
import { aiModel } from "@work-system/protocol/ai-model";
import { contextCommands } from "@work-system/protocol/context";
import { z } from "zod";
import {
  CommandError,
  requestCommand,
  requestCommandOutput,
  serverUnreachable,
} from "../../api.ts";
import type { Session } from "../../feature";
import { readStorageJson } from "../../storage.ts";
import { LocalCommandError, localCommand } from "./client.ts";
import { harness, harnessNames } from "./harness.ts";
import type { ChannelDisplay } from "./thread-projection";

export { harness } from "./harness.ts";

const agent = z.object({
  aiModelId: z.uuid().optional(),
  connectionId: z.string(),
  harness,
  model: z.string(),
  alias: z.string(),
  prefix: z.string(),
  efforts: z.array(z.string()),
  defaultEffort: z.string().optional(),
  permissionMode: z.enum(["ask", "full-access"]).optional(),
  // Approval settings per action group (v0.1 04, rule 9-13).
  actionApprovals: actionApprovals.optional(),
  addedAt: z.string().optional(),
});
export type Agent = z.infer<typeof agent>;
export const inspected = z.object({
  account: z.object({ email: z.string().nullish() }).nullish(),
  boundModels: z
    .array(
      z.object({
        aiModelId: z.uuid(),
        label: z.string().optional(),
        modelIds: z.array(z.string()),
      }),
    )
    .default([]),
  planModeSupported: z.boolean().default(false),
  connectionId: z.string(),
  state: z.string(),
  /** Why the last Sign in failed, until the next attempt (v0.1 04, rule 1-3). */
  signInError: z.string().optional(),
  /** Why the harness connection is in the error state, such as an unsupported CLI version (v0.1 04, rules 1-2, 1-12). */
  error: z.string().optional(),
  minVersion: z.string().optional(),
  versionUnsupported: z.boolean().optional(),
  path: z.string(),
  version: z.string().optional(),
  models: z.array(
    z.object({
      model: z.string(),
      displayName: z.string(),
      defaultReasoningEffort: z.string().nullish(),
      supportedReasoningEfforts: z.array(
        z.object({ reasoningEffort: z.string() }),
      ),
    }),
  ),
});
function prefKey(s: Session) {
  return JSON.stringify([
    "work-system",
    "local-agents",
    location.origin,
    s.workspace.id,
    s.member.id,
  ]);
}
function unavailable(e: unknown) {
  return serverUnreachable(e) || (e instanceof CommandError && e.status >= 500);
}
export async function delegation(agentId: string, signal?: AbortSignal) {
  try {
    return (
      await requestCommandOutput(
        z.object({ token: z.string() }),
        "auth.delegate",
        { agentId },
        signal,
      )
    ).token;
  } catch (e) {
    if (unavailable(e)) return undefined;
    throw e;
  }
}

const choice = z.object({
  aiModelId: z.uuid().optional(),
  connectionId: z.string(),
  model: z.string(),
  effort: z.string(),
});
export type AgentChoice = z.infer<typeof choice>;
const prefs = z.object({
  // A response-only capability of this bound device, never saved as an Agent preference.
  deviceContextAssembly: z.literal(1).optional().catch(undefined),
  agents: z.array(agent),
  selected: choice.nullable(),
  harnessPrefixes: z.partialRecord(harness, z.string()).optional(),
});
const scope = (s: Session) => ({
  expectedMemberId: s.member.id,
  expectedWorkspaceId: s.workspace.id,
});

export async function agentPreferences(s: Session) {
  let legacy: z.output<typeof prefs> | undefined;
  const key = prefKey(s);
  const agents = z.array(agent).safeParse(readStorageJson(key)).data;
  if (agents) {
    legacy = {
      agents,
      selected:
        choice.safeParse(readStorageJson(`${key}.selection`)).data ?? null,
    };
  }
  return prefs.parse(
    await localCommand("local.agent.registrations.get", {
      ...scope(s),
      legacy,
    }),
  );
}
export type AIModelRow = z.output<typeof aiModel>;
/**
 * The name and on/off an Agent takes from its AI Model's model list (v0.1 04,
 * rules 1-6, 12-9). A model missing from the list, or a removed AI Model, is
 * off. Until the list is read, as offline, the Agent keeps the alias saved
 * when it was added and stays on (rule 13-5).
 */
export function linkedModel(
  models: ReadonlyArray<AIModelRow> | undefined,
  agent: Pick<Agent, "aiModelId" | "model" | "alias">,
) {
  if (!agent.aiModelId || !models) return { alias: agent.alias, off: false };
  const model = models
    .find((row) => row.id === agent.aiModelId)
    ?.models.find((m) => m.modelId === agent.model);
  return { alias: model?.alias ?? agent.alias, off: !model?.enabled };
}
/**
 * The name an Agent's answer keeps, "{Prefix} {alias}" (v0.1 04, rule 1-6).
 * Pass an Agent named after the model list, as withModelList gives.
 */
export function agentPostName(agent: Pick<Agent, "prefix" | "alias">) {
  return `${agent.prefix} ${agent.alias}`;
}
export async function changeRegistration(
  s: Session,
  op: "add" | "remove",
  a: Agent,
  accountEmail?: string | null,
  displayName?: string,
) {
  if (
    op === "add" &&
    a.harness === "work-system" &&
    !a.aiModelId &&
    !accountEmail
  )
    throw new Error("Choose a model registered on this device.");
  if (op === "add" && !a.aiModelId && accountEmail) {
    const { model } = await requestCommandOutput(
      z.object({ model: aiModel }),
      "aiModel.ensureAgentSubscription",
      {
        provider: a.harness === "claude" ? "claude" : "chatgpt",
        accountEmail,
        model: {
          modelId: a.model,
          alias: a.alias,
          displayName: displayName?.slice(0, 256),
          efforts: a.efforts,
        },
      },
    );
    if (!model.models.some((m) => m.modelId === a.model && m.enabled))
      throw Error("Enable this model in Models before adding the agent.");
    await localCommand("local.agent.registrations.bindModels", {
      ...scope(s),
      harness: a.harness,
      connectionId: a.connectionId,
      aiModelId: model.id,
      modelIds: model.models.filter((m) => m.enabled).map((m) => m.modelId),
      expectedAccountEmail: accountEmail,
    });
    a = {
      ...a,
      aiModelId: model.id,
      alias: model.models.find((m) => m.modelId === a.model)?.alias ?? a.alias,
    };
  }
  return prefs.parse(
    await localCommand(`local.agent.registrations.${op}`, {
      ...scope(s),
      ...(op === "add"
        ? { agent: a }
        : {
            connectionId: a.connectionId,
            model: a.model,
            aiModelId: a.aiModelId,
          }),
    }),
  );
}
export async function changeHarnessPrefix(
  session: Session,
  selected: Agent["harness"],
  prefix: string,
) {
  return prefs.parse(
    await localCommand("local.agent.registrations.setPrefix", {
      ...scope(session),
      harness: selected,
      prefix,
    }),
  );
}
export function rememberAgentChoice(s: Session, value: AgentChoice) {
  return localCommand("local.agent.registrations.select", {
    ...scope(s),
    ...choice.parse(value),
  });
}
const threadSettings = z.object({
  aiModelId: z.uuid().optional(),
  revision: z.int().nonnegative().default(0),
  connectionId: z.string(),
  model: z.string().nullable(),
  effort: z.string().nullable(),
  permissionMode: z.enum(["ask", "full-access"]),
  planMode: z.boolean(),
});
async function savedThreadChoice(
  session: Session,
  threadId: string,
  registered: Agent[],
) {
  let local: z.output<typeof threadSettings> | undefined;
  try {
    local = threadSettings.parse(
      await localCommand("local.agent.promptSettings", {
        threadId,
        ...scope(session),
      }),
    );
  } catch (error) {
    if (!(error instanceof LocalCommandError && error.code === "not_found"))
      throw error;
  }
  try {
    const cmd = agentRunCommands.getPromptSettings;
    const { settings, revision } = await requestCommandOutput(
      cmd.output,
      cmd.name,
      { aiThreadId: threadId },
    );
    if (!settings || (local && local.revision >= revision)) return local;
    // The server keeps no AI Model ID, which a Work System Agent is chosen by,
    // so the thread's Agent on this device is preferred among those that match.
    const candidates = registered.filter(
      (a) => a.harness === settings.harness && a.model === settings.model,
    );
    const agent =
      candidates.find(
        (a) =>
          a.connectionId === local?.connectionId &&
          a.aiModelId === local?.aiModelId,
      ) ?? candidates[0];
    return {
      ...settings,
      aiModelId: agent?.aiModelId,
      revision,
      connectionId: agent?.connectionId,
    };
  } catch (error) {
    if (
      local &&
      (unavailable(error) ||
        (error instanceof CommandError && error.status === 404))
    )
      return local;
    throw error;
  }
}
export async function inspectHarness(
  session: Session,
  h: Agent["harness"],
  aiModelId?: string,
) {
  return inspected.parse(
    await localCommand("local.agent.inspect", {
      harness: h,
      ...scope(session),
      ...(h === "work-system" && aiModelId && { aiModelId }),
    }),
  );
}
export async function getAgentComposerOptions(
  session: Session,
  threadId?: string,
) {
  const { agents: registered, selected: last } =
    await agentPreferences(session);
  const inspectionErrors = new Map<string, unknown>();
  const catalogs = new Map<
    string,
    Promise<z.infer<typeof inspected> | undefined>
  >();
  const catalogOf = (a: Agent) =>
    JSON.stringify([
      a.harness,
      a.harness === "work-system" ? a.aiModelId : null,
    ]);
  for (const a of registered) {
    const key = catalogOf(a);
    if (!catalogs.has(key))
      catalogs.set(
        key,
        inspectHarness(session, a.harness, a.aiModelId).catch(
          (error: unknown) => {
            inspectionErrors.set(key, error);
            return undefined;
          },
        ),
      );
  }
  const results = new Map(
    await Promise.all(
      [...catalogs].map(async ([key, read]) => [key, await read] as const),
    ),
  );
  const agents = registered.flatMap((a): ComposerAgent[] => {
    const provider = results.get(catalogOf(a));
    if (provider?.state !== "ready" || provider.connectionId !== a.connectionId)
      return [];
    const bindings = provider?.boundModels.filter(
      (b) => b.aiModelId === a.aiModelId,
    );
    // An Agent of another account's AI Model isn't this connection's. Once its
    // model is turned off in Models the binding drops it, and the Agent stays
    // in the menu turned off (rule 12-9).
    if (a.aiModelId && !bindings?.length) return [];
    const model = provider?.models.find((m) => a.model === m.model);
    return model
      ? [
          {
            ...a,
            disabled:
              !!a.aiModelId &&
              !bindings?.some((b) => b.modelIds.includes(a.model)),
            defaultEffort:
              a.defaultEffort ?? model.defaultReasoningEffort ?? undefined,
            planModeSupported: provider?.planModeSupported ?? false,
            efforts: model.supportedReasoningEfforts.map(
              (e) => e.reasoningEffort,
            ),
          },
        ]
      : [];
  });
  const saved = threadId
    ? await savedThreadChoice(session, threadId, registered)
    : undefined;
  const selection = threadId ? saved : last;
  const matching = agents.filter(
    (a) =>
      a.connectionId === selection?.connectionId &&
      a.model === selection?.model &&
      a.aiModelId === selection?.aiModelId,
  );
  const matched = matching.length === 1 ? matching[0] : undefined;
  const a =
    matched ??
    (threadId || selection ? undefined : agents.find((v) => !v.disabled));
  const effort = saved
    ? saved.effort
    : matched
      ? last?.effort
      : a?.defaultEffort;
  const effortAvailable = !effort || a?.efforts.includes(effort);
  const selectedRegistered = selection
    ? registered.find(
        (r) =>
          r.connectionId === selection.connectionId &&
          r.model === selection.model &&
          r.aiModelId === selection.aiModelId,
      )
    : registered[0];
  // A failed read is different from a harness reporting that it is missing.
  // A working alternative must still be selectable if one inspection fails.
  const target = selectedRegistered ?? registered[0];
  if (target && inspectionErrors.size === catalogs.size)
    throw inspectionErrors.get(catalogOf(target));
  const missing =
    selectedRegistered?.harness ??
    (!agents.length ? target?.harness : undefined);
  const unavailableHarness = !a && missing ? harnessNames[missing] : undefined;
  return {
    agents,
    registrationCount: registered.length,
    settings: saved,
    unavailableHarness,
    selected:
      a && (!saved || effortAvailable)
        ? {
            ...(saved && { settingsRevision: saved.revision }),
            ...(a.aiModelId && { aiModelId: a.aiModelId }),
            connectionId: a.connectionId,
            model: a.model,
            effort: effortAvailable ? (effort ?? "") : (a.defaultEffort ?? ""),
          }
        : null,
  };
}
export type ComposerAgent = Agent & {
  /** Its model is turned off in Models, so it can't be chosen (rule 12-9). */
  disabled: boolean;
  planModeSupported: boolean;
};
export type ComposerOptions = Awaited<
  ReturnType<typeof getAgentComposerOptions>
>;
/**
 * Names the composer's Agents after the model list and turns off those whose
 * model is off (rules 1-6, 12-9). A remembered Agent that is off gives way to
 * the first one still on. A thread's saved Agent stays and can't send.
 */
export function withModelList(
  options: ComposerOptions,
  models: ReadonlyArray<AIModelRow> | undefined,
): ComposerOptions {
  const agents = options.agents.map((a) => {
    const linked = linkedModel(models, a);
    return { ...a, alias: linked.alias, disabled: a.disabled || linked.off };
  });
  const selected = options.selected;
  const current = agents.find(
    (a) =>
      a.connectionId === selected?.connectionId &&
      a.model === selected.model &&
      a.aiModelId === selected.aiModelId,
  );
  if (options.settings || !current?.disabled) return { ...options, agents };
  const next = agents.find((a) => !a.disabled);
  return {
    ...options,
    agents,
    selected: next
      ? {
          ...(next.aiModelId && { aiModelId: next.aiModelId }),
          connectionId: next.connectionId,
          model: next.model,
          effort:
            next.defaultEffort && next.efforts.includes(next.defaultEffort)
              ? next.defaultEffort
              : "",
        }
      : null,
  };
}
type ComposeInput = AgentChoice & {
  pluginContexts?: import("@work-system/protocol/plugin-screen-context").PluginScreenContext[];
  pluginMessage?: { viewId: string; requestId: string };
  settingsRevision?: number;
  channelId: string;
  channelDisplay?: ChannelDisplay;
  projectId: string | null;
  parentThreadId: string | null;
  prompt: string;
  remoteThreadId?: string;
  planMode?: boolean;
  permissionMode?: "ask" | "full-access";
  parentAiThreadId?: string;
  /** The Agent's name from the model list. Defaults to the saved alias. */
  agentName?: string;
  /** A Codex review/start target. The device validates it (04 4-15). */
  reviewTarget?: unknown;
};
const assembledContext = contextCommands.assemble.output
  .pick({ context: true, location: true, composition: true, cursor: true })
  .partial({ composition: true, cursor: true });
// A server predating context.assemble can only supply the visible raw path.
// Preserve both the original request and the chosen target. Never claim that
// this partial fallback is a verified baseline for a later session.
function legacyContext(rows: { id: string; body: string }[]) {
  const posts = [...new Map(rows.map((p) => [p.id, p])).values()];
  const selected = posts.length > 100 ? [posts[0], ...posts.slice(-99)] : posts;
  const limit = Math.floor(100000 / Math.max(1, selected.length));
  const omitted: string[] = posts.length > 100 ? ["Older path entries"] : [];
  const threadIds: string[] = [];
  const context = selected
    .flatMap((p) => {
      if (!p) return [];
      const head = `[${p.id}] `;
      const notice = '\n<omitted read="thread_get" />\n';
      const half = Math.floor((limit - head.length - notice.length - 2) / 2);
      if (half <= 0) return [];
      threadIds.push(p.id);
      if (p.body.length + head.length + 2 <= limit) return [head + p.body];
      omitted.push(`Abridged ${p.id}`);
      return [
        head +
          p.body.slice(0, half).replace(/[\uD800-\uDBFF]$/, "") +
          notice +
          p.body.slice(-half).replace(/^[\uDC00-\uDFFF]/, ""),
      ];
    })
    .join("\n\n");
  return {
    context,
    composition: {
      characters: context.length,
      coveredUntil: null,
      eventCount: 0,
      threadIds,
      omitted,
      sensitive: true,
    },
  };
}

async function context(
  input: ComposeInput,
): Promise<
  (Partial<z.output<typeof assembledContext>> & { offline?: true }) | undefined
> {
  if (input.remoteThreadId || input.parentAiThreadId) return undefined;
  try {
    const assembled = await requestCommand("context.assemble", {
      channelId: input.channelId,
      threadId: input.parentThreadId ?? undefined,
    });
    const found = assembledContext.safeParse(assembled);
    if (!found.success)
      throw new CommandError(
        "invalid_response",
        "Could not verify conversation context.",
        409,
      );
    return found.data;
  } catch (e) {
    // Without the server the device assembles Context from its caches (04 13-5).
    if (unavailable(e)) return { offline: true };
    // A guarded post may still be readable in the ordinary conversation UI.
    // Only downgrade if the command itself is absent, never on a target 404.
    if (
      !(e instanceof CommandError) ||
      e.status !== 404 ||
      !(
        e.code === "command_not_found" ||
        (e.code === "not_found" && e.message === "Command not found.")
      )
    )
      throw e;
  }
  try {
    const body = z.object({ id: z.string(), body: z.string() });
    if (input.parentThreadId) {
      const p = await requestCommandOutput(
        z.object({ thread: body, ancestors: z.array(body) }),
        "thread.get",
        { threadId: input.parentThreadId },
      );
      return legacyContext([...p.ancestors, p.thread]);
    }
    const p = await requestCommandOutput(
      z.object({ threads: z.array(body) }),
      "thread.listInChannel",
      { channelId: input.channelId, limit: 10 },
    );
    return legacyContext(p.threads);
  } catch (e) {
    if (unavailable(e)) return { offline: true };
    throw e;
  }
}
async function prepareSide(
  parentAiThreadId: string,
  channelId: string,
  account: ReturnType<typeof scope>,
  signal: AbortSignal,
) {
  try {
    const result = await localCommand(
      "local.agent.prepareSide",
      {
        ...account,
        channelId,
        parentAiThreadId,
        // The previous dispatcher looks up threadId before it can report an
        // unknown command. Supply only the same registered parent, never a time.
        threadId: parentAiThreadId,
      },
      signal,
    );
    return z.object({ handle: z.uuid() }).parse(result).handle;
  } catch (error) {
    signal.throwIfAborted();
    if (
      error instanceof LocalCommandError &&
      (error.code === "unknown_command" ||
        error.code === "command_not_found" ||
        (error.code === "not_found" &&
          (error.message === "Unknown command." ||
            error.message === "Unknown command or finished turn.")))
    )
      return undefined;
    throw error;
  }
}

export async function sendAgentPrompt(
  session: Session,
  request: ComposeInput,
  signal?: AbortSignal,
) {
  const input = { ...request };
  signal?.throwIfAborted();
  if (
    input.pluginMessage &&
    (!input.remoteThreadId ||
      (input.parentThreadId != null &&
        input.parentThreadId !== input.remoteThreadId) ||
      input.parentAiThreadId)
  )
    throw new Error("Open your original private Agent thread on this device.");
  const account = scope(session);
  if (!input.parentAiThreadId)
    return dispatchAgentPrompt(session, input, account, signal);

  // P-109: sending is the boundary. Do not start preference lookup,
  // delegation or any other async setup until the device has frozen it.
  const lifetime = new AbortController();
  const stop = () => lifetime.abort();
  const active = signal
    ? AbortSignal.any([signal, lifetime.signal])
    : lifetime.signal;
  window.addEventListener?.("work-system:unauthenticated", stop);
  try {
    const handle = await prepareSide(
      input.parentAiThreadId,
      input.channelId,
      account,
      active,
    );
    return await dispatchAgentPrompt(session, input, account, active, handle);
  } finally {
    window.removeEventListener?.("work-system:unauthenticated", stop);
  }
}

async function dispatchAgentPrompt(
  session: Session,
  input: ComposeInput,
  account: ReturnType<typeof scope>,
  signal?: AbortSignal,
  sideHandle?: string,
) {
  const check = () => {
    signal?.throwIfAborted();
    if (
      session.member.id !== account.expectedMemberId ||
      session.workspace.id !== account.expectedWorkspaceId
    )
      throw new LocalCommandError(
        "wrong_account",
        "The desktop account changed.",
      );
  };
  check();
  const preferences = await agentPreferences(session);
  const matching = preferences.agents.filter(
    (v) =>
      v.connectionId === input.connectionId &&
      v.model === input.model &&
      input.aiModelId === v.aiModelId,
  );
  check();
  const a = matching.length === 1 ? matching[0] : undefined;
  if (!a) throw new Error("Choose a registered agent.");
  const effort =
    input.effort ||
    (input.parentAiThreadId ? a.defaultEffort : undefined) ||
    null;
  if (effort && !a.efforts.includes(effort))
    throw new Error("Choose a supported reasoning effort.");
  const capable =
    preferences.deviceContextAssembly === 1 &&
    !input.remoteThreadId &&
    !input.parentAiThreadId &&
    !input.pluginMessage &&
    input.reviewTarget === undefined;
  const [mcpToken, assembledByWeb] = await Promise.all([
    delegation(a.connectionId, signal),
    capable ? undefined : context(input),
  ]);
  check();
  // Offline, retain the established cache path. A capable online device
  // assembles once with its actual model limits and the selected anchor.
  const device = capable && !!mcpToken;
  const assembled = capable && !device ? await context(input) : assembledByWeb;
  const contextAssembly: "device-v1" | undefined = device
    ? "device-v1"
    : undefined;
  check();
  await rememberAgentChoice(session, {
    ...input,
    aiModelId: a.aiModelId,
    effort: effort ?? "",
  });
  check();
  const result = z.object({ threadId: z.uuid(), runId: z.uuid() }).parse(
    await localCommand(
      input.pluginMessage
        ? "local.agent.reply"
        : input.parentAiThreadId
          ? "local.agent.startSide"
          : "local.agent.start",
      {
        ...input,
        ...(input.pluginMessage
          ? { threadId: input.remoteThreadId }
          : { workspaceName: session.workspace.name }),
        ...account,
        sideHandle,
        aiModelId: a.aiModelId,
        harness: a.harness,
        agentName: input.agentName ?? agentPostName(a),
        permissionMode:
          input.permissionMode ??
          (input.remoteThreadId ? undefined : a.permissionMode),
        effort,
        contextAssembly,
        context: assembled?.context,
        contextOffline: assembled?.offline,
        contextLocation: assembled?.location,
        // 04 8-11 and 8-8: the run log records the composition and later runs
        // of the session ask only for what changed after this cursor.
        contextComposition: assembled?.composition,
        contextCursor: assembled?.cursor,
        mcpToken,
      },
      signal,
    ).catch((error: unknown) => {
      // The bridge keeps the code but drops HTTP status. Preserve the
      // composer's missing-origin contract on the device assembly route.
      if (
        device &&
        error instanceof LocalCommandError &&
        error.code === "not_found"
      )
        throw new CommandError("not_found", error.message, 404);
      throw error;
    }),
  );
  return result;
}
