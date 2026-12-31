import { randomUUID } from "node:crypto";
import type { Database, Transaction } from "@work-system/db";
import { accountCommands } from "@work-system/protocol";
import { delegatedActionName } from "@work-system/protocol/agent-runs";
import { cloudAgentRuntimeCommands } from "@work-system/protocol/cloud-agents";
import { pluginCommands } from "@work-system/protocol/plugins";
import { APIError } from "better-auth/api";
import { ZodError } from "zod";
import {
  agentCommands,
  agentInput,
  checkAgentCommands,
} from "./agent-commands.ts";
import { hidePrivateConversationLinks } from "./agent-private-links.ts";
import { checkAgentToolNotes } from "./agent-tool-notes.ts";
import { afterRollback, commandContext } from "./context.js";
import { beginDelegatedRead } from "./delegated-posts.ts";
import { registerWebhookSecret } from "./github-webhook-secret.ts";
import { principal, type RequestState } from "./modules/account/auth.js";
import { deliverInvitation } from "./modules/account/invitation-delivery.ts";
import { registerInvitations } from "./modules/account/invitations.js";
import { sendLink } from "./modules/account/mail.js";
import { registerMembers } from "./modules/account/members.js";
import { registerModels, workspaceHasModel } from "./modules/account/model.js";
import { registerNavigation } from "./modules/account/navigation.ts";
import { registerNetworkSettings } from "./modules/account/network-settings.ts";
import { publicCommand } from "./modules/account/public.js";
import {
  type CreatedInvitation,
  type currentRequest,
  requests,
} from "./modules/account/request.js";
import { registerServerCodex } from "./modules/account/server-codex/logins.ts";
import { executeDelegatedAction } from "./modules/agent-runs/actions.ts";
import { dispatchResultSync } from "./modules/agent-runs/result-sync.ts";
import { registerCloudAgents } from "./modules/cloud-agents/index.ts";
import { registerCloudAgentAuthorization } from "./modules/cloud-agents/oauth.ts";
import { registerCloudAgentRequests } from "./modules/cloud-agents/requests.ts";
import {
  cloudAgentToken,
  connectCloudAgent,
  dispatchCloudAgent,
  registerCloudAgentRuntime,
} from "./modules/cloud-agents/runtime.ts";
import { register as registerConversations } from "./modules/conversations/index.ts";
import { featureModules } from "./modules/index.js";
import { checkRunAnswer } from "./modules/plugins/widget-results.ts";
import { registerDataBranches } from "./modules/projects/data-branches.ts";
import {
  postDataPullThread,
  registerDataPullSummary,
} from "./modules/projects/data-only-pulls.ts";
import { register as registerProjects } from "./modules/projects/index.ts";
import { registerPush } from "./modules/push/registration.ts";
import type { PushTransport } from "./modules/push/transport.ts";
import { registerDataApply } from "./modules/structured-data/data-apply.ts";
import { registerDocumentQuery } from "./modules/structured-data/document-query.ts";
import { registerEntities } from "./modules/structured-data/entities.ts";
import { registerEntityDetail } from "./modules/structured-data/entity-detail.ts";
import { executeExternalDocumentRead } from "./modules/structured-data/external-document.ts";
import { queryExternalSql } from "./modules/structured-data/external-sql.ts";
import { registerMetricQuery } from "./modules/structured-data/metric-query.ts";
import {
  registerMetricViewReads,
  registerMetricViewWrites,
} from "./modules/structured-data/metric-views.ts";
import {
  QueryRequests,
  type QueryRuntime,
  queryKey,
  registerDataQuery,
} from "./modules/structured-data/query.ts";
import { registerRdb } from "./modules/structured-data/rdb.ts";
import { registerDocumentReader } from "./modules/structured-data/reader-document.ts";
import {
  type RowOverlay,
  registerRowEdits,
} from "./modules/structured-data/row-edits.ts";
import { registerSchemaCreate } from "./modules/structured-data/schema-create.ts";
import { registerSchemaEdits } from "./modules/structured-data/schema-edit.ts";
import { registerRdbStructure } from "./modules/structured-data/structure.ts";
import { registerTableComment } from "./modules/structured-data/table-comment.ts";
import { registerTableCreate } from "./modules/structured-data/table-create.ts";
import { registerTableDrop } from "./modules/structured-data/table-drop.ts";
import { registerTableIndexes } from "./modules/structured-data/table-index.ts";
import { registerViewDdl } from "./modules/structured-data/view-ddl.ts";
import { registerTranscriptions } from "./modules/transcription/index.ts";
import {
  CommandError,
  type CommandTextStream,
  invalidInput,
  isAgentActor,
  Registry,
} from "./registry.js";

const externalRuntimes = new WeakMap<Registry, QueryRuntime>();

export function makeRegistry(
  sqlAvailable: () => Promise<boolean> = async () => false,
  queryRuntime?: QueryRuntime | (() => QueryRuntime | undefined),
  rowOverlay?: RowOverlay,
  push?: PushTransport,
) {
  const registry = new Registry();
  registerPush(registry, push);
  if (typeof queryRuntime !== "function" && queryRuntime?.externalReads)
    externalRuntimes.set(registry, queryRuntime);
  registerRdb(registry, sqlAvailable);
  const current =
    typeof queryRuntime === "function" ? queryRuntime : () => queryRuntime;
  const externalReads = new QueryRequests();
  registerDataQuery(registry, current, sqlAvailable, rowOverlay, externalReads);
  registerRowEdits(registry, current, rowOverlay, sqlAvailable);
  registerTableComment(registry, current, sqlAvailable, rowOverlay);
  registerTableIndexes(registry, current, sqlAvailable, rowOverlay);
  registerTableDrop(registry, current, sqlAvailable);
  registerSchemaCreate(registry, current, sqlAvailable);
  registerSchemaEdits(registry, current, sqlAvailable);
  registerTableCreate(registry, current, rowOverlay, sqlAvailable);
  registerViewDdl(registry, current, rowOverlay, sqlAvailable);
  registerMetricViewWrites(registry, current, rowOverlay);
  registry.readExternalDocument = (ctx, input) => {
    const branch = input.deviceWork?.branch ?? input.publishedPull?.branch;
    return branch && (branch !== "original" || input.deviceWork?.changes.length)
      ? queryExternalSql(
          ctx,
          {
            ...input,
            branch,
            local_changes: input.deviceWork?.changes ?? [],
            document: true,
          },
          externalReads,
          current(),
          rowOverlay,
        )
      : externalReads.run(queryKey(ctx, input.query_id), (signal) =>
          executeExternalDocumentRead(
            ctx,
            input.rdb,
            input.sql,
            input.limit,
            signal,
            input.cached,
          ),
        );
  };
  registerDocumentQuery(registry, current, rowOverlay, sqlAvailable);
  registerDocumentReader(registry);
  registerEntities(registry, current);
  registerEntityDetail(registry, current, rowOverlay);
  registerMetricQuery(registry, current, rowOverlay, sqlAvailable);
  registerMetricViewReads(registry, current, rowOverlay);
  registerRdbStructure(registry, sqlAvailable, current, rowOverlay);
  registerMembers(registry);
  registerNetworkSettings(registry);
  registerWebhookSecret(registry);
  registerNavigation(registry);
  registerServerCodex(registry);
  registerInvitations(registry);
  registerModels(registry);
  registerCloudAgents(registry);
  registerCloudAgentRuntime(registry);
  registerCloudAgentRequests(registry);
  registerCloudAgentAuthorization(registry);
  registerTranscriptions(registry);
  registerConversations(
    registry,
    undefined,
    rowOverlay
      ? (ctx, input) => {
          const runtime = current();
          if (!runtime)
            throw new CommandError(
              "rdb_unavailable",
              "Data uploads are unavailable.",
              503,
            );
          if (runtime.workspaceId !== ctx.actor.workspaceId)
            throw new CommandError("not_found", "Database not found.", 404);
          return runtime.run(randomUUID(), () =>
            postDataPullThread(ctx, input),
          );
        }
      : undefined,
  );
  registerDataApply(registry, rowOverlay ? current : undefined, sqlAvailable);
  registerDataBranches(registry);
  const mixedMergeBlock = registerDataPullSummary(
    registry,
    rowOverlay ? current : undefined,
    rowOverlay,
    sqlAvailable,
  );
  registerProjects(
    registry,
    rowOverlay ? current : undefined,
    sqlAvailable,
    mixedMergeBlock,
  );
  for (const register of featureModules) register(registry);
  checkAgentCommands(registry);
  checkAgentToolNotes();
  return registry;
}
export function commandFailure(error: unknown) {
  if (error instanceof CommandError) return error;
  if (error instanceof ZodError) return invalidInput(error);
  if (error instanceof APIError)
    return new CommandError(
      error.body?.code?.toLowerCase() ?? "authentication_failed",
      error.body?.message ?? "Authentication failed.",
      error.statusCode,
    );
  console.error(
    "Command failed",
    error instanceof Error ? error.name : "unknown",
  );
  return new CommandError(
    "internal_error",
    "The server could not complete this request.",
    500,
  );
}
function isCancellableSql(name: unknown) {
  return (
    name === "data.query" ||
    name === "data.execute" ||
    name === "docQuery.run" ||
    name === "docQuery.runMetric" ||
    name === "docQuery.listDropdownOptions" ||
    name === "reader.documentData" ||
    name === "plugin.runLocalDocumentMetric" ||
    name === "plugin.runLocalDocumentQuery" ||
    name === "plugin.listLocalDocumentDropdownOptions" ||
    name === "metricView.preview" ||
    name === "metric.query"
  );
}

// A signed-in recorder can capture and reopen the processing post before
// a workspace model exists. Each handler still checks access to the channel.
function recordingCommand(name: string) {
  return (
    name.startsWith("transcription.") ||
    name === "channel.list" ||
    name === "channel.get" ||
    name === "thread.listInChannel" ||
    name === "thread.get" ||
    name === "thread.listReplies"
  );
}

export async function execute(
  db: Database,
  registry: Registry,
  name: string,
  input: unknown,
  state: RequestState,
  mcp = false,
  textStream?: CommandTextStream,
  admissionSignal?: AbortSignal,
) {
  const external =
    !mcp && name === pluginCommands.callRunTool.name ? randomUUID() : null;
  const rollbacks: (() => Promise<void>)[] = [];
  let task: (() => Promise<unknown>) | undefined;
  let agentCall = false;
  let createdInvitationId: string | undefined;
  let createdInvitation: CreatedInvitation | undefined;
  const sync = state.headers
    .get("authorization")
    ?.match(/^Bearer (wsrs_[^ ]+)$/i)?.[1];
  const cloudAgent = mcp ? undefined : cloudAgentToken(state);
  // principal can update the session. Release that row before a long-running
  // query, so data.cancel from the same login can authenticate immediately.
  const queryIdentity =
    (isCancellableSql(name) ||
      (name === pluginCommands.hostCommand.name &&
        typeof input === "object" &&
        input !== null &&
        "name" in input &&
        isCancellableSql(input.name))) &&
    !sync
      ? await db.transaction((tx) => principal(tx, state, mcp))
      : undefined;
  const invoke = async (tx: Transaction, reserve: boolean) => {
    if (sync) return dispatchResultSync(tx, sync, name, input);
    // Cloud Agent credentials reach only their own commands (P-249).
    if (cloudAgent)
      return dispatchCloudAgent(
        db,
        tx,
        registry,
        state,
        cloudAgent,
        name,
        input,
        rollbacks,
      );
    if (
      !mcp &&
      !state.headers.has("authorization") &&
      name === cloudAgentRuntimeCommands.connect.name
    )
      return connectCloudAgent(tx, input);
    if (!mcp && !state.headers.has("authorization")) {
      const result = await publicCommand(name, input, tx, state, registry);
      if (result !== undefined) return result;
    }
    const { actor, sessionId } =
      queryIdentity ?? (await principal(tx, state, mcp));
    externalRuntimes.get(registry)?.bindWorkspaceId(actor.workspaceId);
    const agent = mcp || isAgentActor(actor);
    if (
      !name.startsWith("auth.") &&
      !name.startsWith("serverCodex.") &&
      !name.startsWith("aiModel.") &&
      !name.startsWith("workspace_model.") &&
      name !== "server.getInfo" &&
      name !== "server.getNetworkSettings" &&
      name !== "server.setPublicAddress" &&
      name !== "server.setLanAccess" &&
      name !== "push.unregister" &&
      name !== "me.get" &&
      (agent || !recordingCommand(name)) &&
      !(await workspaceHasModel(tx))
    )
      throw new CommandError(
        "workspace_model_required",
        "Add a workspace model first.",
        409,
      );
    const command = registry.commands.get(name);
    if (!command)
      throw new CommandError("not_found", "Command not found.", 404);
    agentCall = agent;
    const runWrite =
      !mcp &&
      actor.runId &&
      (external !== null ||
        name === "data.attestRecordedChange" ||
        name === "pluginToolResult.create" ||
        name === "thread.syncPrivate");
    // Run-bound writes come from the device runtime, never from the harness.
    // 04 9-7, 9-8: excluded server commands return forbidden (403) when called
    // with a delegated credential (unknown commands already threw 404 above).
    if (agent && !agentCommands.has(name) && !runWrite)
      throw new CommandError(
        "forbidden",
        "This command is not available to agents.",
        403,
      );
    const args = agent ? agentInput(name, input) : input;
    if (external && (!actor.agentId || !actor.runId))
      throw new CommandError(
        "forbidden",
        "Use the delegation for the active run.",
        403,
      );
    const ctx = { ...commandContext(db, tx, actor, rollbacks), textStream };
    if (name === "thread.syncPrivate") await checkRunAnswer(ctx, args);
    const request: ReturnType<typeof currentRequest> = { ...state, sessionId };
    if (!agent && command.prepareTask) {
      const prepare = command.prepareTask;
      const dispatch = await requests.run(request, () =>
        prepare(args, { ...ctx, admissionSignal }, (work) =>
          db.transaction(work),
        ),
      );
      task = () => requests.run(request, dispatch);
      return;
    }
    const read = agent && !runWrite ? beginDelegatedRead(ctx, name) : undefined;
    const result = await requests.run(request, () =>
      actor.agentId && delegatedActionName.safeParse(name).success
        ? executeDelegatedAction(
            registry,
            ctx,
            name,
            args,
            external ? { id: external, reserve } : undefined,
          )
        : command.run(args, ctx),
    );
    createdInvitationId = request.createdInvitationId;
    createdInvitation = request.createdInvitation;
    // 04 9-6: what the Agent reads hides links to conversations the owner
    // can't see. Device runtime writes keep the stored text.
    if (!agent || runWrite) return result;
    const projected = read ? await read.result(result) : result;
    const output = await hidePrivateConversationLinks(ctx, projected);
    await read?.finish();
    return output;
  };
  // An MCP process or remote endpoint cannot roll back with our SQL transaction.
  // Persist the dispatch claim before sending, even if the response is lost.
  if (external) {
    const replay = await db
      .transaction((tx) => invoke(tx, true))
      .catch((error) => afterRollback(error, rollbacks, name));
    if (replay !== undefined) return replay;
  }
  const failed = (error: unknown) =>
    afterRollback(
      admissionSignal?.aborted && admissionSignal.reason === error
        ? new CommandError("cancelled", "The client disconnected.", 499)
        : error,
      rollbacks,
      name,
    );
  const result = await db.transaction((tx) => invoke(tx, false)).catch(failed);
  if (task) return task().catch(failed);
  if (state.resetEmail)
    void sendLink(state.resetEmail.email, state.resetEmail.link, "reset");
  if (name === accountCommands.createInvite.name) {
    const invite = accountCommands.createInvite.output.parse(result);
    const emailStatus = await deliverInvitation(db, invite);
    return {
      ...invite,
      // P-215, 04 9-8: a delegated call can hand off only the invitation it
      // just created, never the link from a replayed receipt.
      link: agentCall && createdInvitationId !== invite.id ? null : invite.link,
      emailStatus,
      emailSent: emailStatus === "sent",
    };
  }
  if (createdInvitation) await deliverInvitation(db, createdInvitation);
  if (agentCall && name === accountCommands.listInvites.name) {
    const { invites } = accountCommands.listInvites.output.parse(result);
    return { invites: invites.map((invite) => ({ ...invite, link: null })) };
  }
  return result;
}
