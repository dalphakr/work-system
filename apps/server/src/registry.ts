import type { Transaction } from "@work-system/db";
import type { PluginSqlView } from "@work-system/db/connection";
import type { CommandDefinition, role } from "@work-system/protocol";
import type { ActionGroup } from "@work-system/protocol/agent-runs";
import {
  commandErrorDetails,
  invalidInputMessage,
} from "@work-system/protocol/command";
import type { dataChange } from "@work-system/protocol/data-pulls";
import type { SQL } from "drizzle-orm";
import type { z } from "zod";

import type { CachedDocumentRead } from "./modules/structured-data/document-result-cache.ts";

export interface Actor {
  memberId: string;
  agentId?: string;
  runId?: string;
  workspaceId: string;
  role: z.infer<typeof role>;
}

// Only the authenticated cloud runtime and server-side delivery checks create
// this identity. A delegated run, a matching ID or a copy for another reader
// must never inherit the Agent's project memberships.
export class CloudAgentActor implements Actor {
  readonly workspaceId: string;
  readonly memberId: string;
  readonly agentId: string;
  readonly role: "member" | "admin";

  constructor(
    agent: { id: string; workspaceId: string; memberId: string },
    role: Actor["role"],
  ) {
    this.workspaceId = agent.workspaceId;
    this.memberId = agent.memberId;
    this.agentId = agent.id;
    this.role = role === "member" ? "member" : "admin";
    Object.freeze(this);
  }
}

export function isAgentActor(actor: Actor) {
  return Boolean(actor.agentId || actor.runId);
}
export type Audience =
  | { type: "workspace" | "admins" }
  | {
      type:
        | "member"
        | "channel"
        | "rdb"
        | "rdbTable"
        | "project"
        | "agentRun"
        | "aiThreadOwner"
        | "thread"
        | "adminSession";
      id: string;
    };
export interface CommandTextStream {
  signal: AbortSignal;
  write(text: string): Promise<void>;
}
// The authenticator resolves the external subject to a stable workspace Agent ID
// and membership before creating this context. A display name grants no rights.
export interface AuthenticatedMentionAgent {
  // Granted by the authenticator for this connection, repository and action.
  githubInlineReply?: { accountId: string; repositoryId: string };
  workspaceId: string;
  memberId: string;
  agentId: string;
  name: string;
}

export interface ResolvedAgentMention {
  requestId: string;
  memberId: string;
  agentId: string;
}

export interface CommandContext {
  // Server adapter capabilities, never populated from command arguments.
  resolveAgentMentions?(post: {
    id: string;
    channelId: string;
    body: string;
  }): Promise<readonly ResolvedAgentMention[]>;
  authenticatedMentionAgent?: AuthenticatedMentionAgent;
  /**
   * Set when a member allows a cloud Agent's request (P-134): the member runs
   * the action and the Agent is recorded as its actor.
   */
  onBehalfOfCloudAgent?: { id: string; alias: string };
  pluginSqlView?: PluginSqlView;
  /**
   * 07 PB-07: set when a plugin view reads a list. The condition on threads
   * keeps only the posts in the view's range.
   */
  pluginPosts?: SQL;
  readQueryDocument?: () => Promise<{
    body: string;
    etag: string;
    readShared?: (path: string) => Promise<string | undefined>;
    deviceWork?: {
      branch: string;
      issueIdentifier?: string;
      changes: z.output<typeof dataChange>[];
    };
  }>;
  approvedAction?: {
    command: string;
    callId: string;
    effect: Record<string, unknown>;
  };
  textStream?: CommandTextStream;
  /** A disconnected client can cancel admission until a task is dispatched. */
  admissionSignal?: AbortSignal;
  db: Transaction;
  actor: Actor;
  emit(
    type: string,
    payload: Record<string, unknown>,
    audience: Audience,
  ): Promise<void>;
  /**
   * Commits an event in its own transaction so members see it while this command
   * is still running. Call it before this command emits, which locks the sequence.
   */
  emitNow?(
    type: string,
    payload: Record<string, unknown>,
    audience: Audience,
  ): Promise<void>;
  /** Runs after this command's transaction rolls back and releases its locks. */
  onRollback?(task: () => Promise<void>): void;
  /**
   * Runs work in its own transaction, which stays committed even if this
   * command later fails. The work must not touch rows this command has locked.
   */
  commitNow?<T>(work: (db: Transaction) => Promise<T>): Promise<T>;
}
export type Context = CommandContext;
export type TransactionRunner = <T>(
  work: (tx: Transaction) => Promise<T>,
) => Promise<T>;

export class CommandError extends Error {
  readonly code: string;
  readonly status: number;
  readonly httpDetails?: z.infer<typeof commandErrorDetails>;
  constructor(
    code: string,
    message: string,
    status = 400,
    details?: z.infer<typeof commandErrorDetails>,
  ) {
    super(message);
    this.code = code;
    this.status = status;
    if (
      details &&
      ((["invalid_input", "sql_error", "read_only"].includes(code) &&
        details.statement_index) ||
        (code === "too_large" && status === 413) ||
        (code === "forbidden" && details.reason) ||
        (code === "confirmation_required" && details.confirm_token) ||
        (code === "member_unavailable" && details.memberIds) ||
        (code === "invalid_input" &&
          (details.validationErrors || details.inputIssues)))
    ) {
      const verified = commandErrorDetails.safeParse(details);
      if (verified.success) this.httpDetails = verified.data;
    }
  }
}
/** A schema refusal reads as a sentence; Agents and the CLI still get each input path and reason. */
export function invalidInput(error: z.ZodError) {
  return new CommandError("invalid_input", invalidInputMessage, 400, {
    inputIssues: error.issues.map((issue) => ({
      path: issue.path.map(String).join("."),
      message: issue.message,
    })),
  });
}
export function requireRole(actor: Actor, ...roles: Actor["role"][]) {
  if (!roles.includes(actor.role))
    throw new CommandError("forbidden", "Permission denied.", 403);
}
type AccessCheck = (
  db: Transaction,
  actor: Actor,
  id: string,
) => Promise<boolean>;
type MemberStatusHandler = (
  ctx: CommandContext,
  memberId: string,
  active: boolean,
) => Promise<void>;
type AgentActionHandler = (
  input: Record<string, unknown>,
  ctx: CommandContext,
  mode: "preview" | "replay",
) => Promise<{
  requiresApproval: boolean;
  effect: Record<string, unknown>;
  group?: ActionGroup;
  twoSteps?: boolean;
}>;
export class Registry {
  // Supplied by the authenticated external reader. The document owns branch
  // selection; the reader owns statement policy, admission and cancellation.
  readExternalDocument?: (
    ctx: CommandContext,
    input: {
      cached?: CachedDocumentRead;
      rdb: string;
      sql: string;
      query_id: string;
      limit: number;
      publishedPull?: { id: string; version: number; branch: string };
      deviceWork?: { branch: string; changes: z.output<typeof dataChange>[] };
    },
  ) => Promise<{
    columns: { name: string; type: string }[];
    rows: (string | null)[][];
    truncated: boolean;
    resultAt?: string;
  }>;

  readonly agentActions = new Map<string, AgentActionHandler>();
  onAgentAction(name: string, handler: AgentActionHandler) {
    if (this.agentActions.has(name))
      throw new Error(`Duplicate Agent action: ${name}`);
    this.agentActions.set(name, handler);
  }
  readonly memberStatusChanged: MemberStatusHandler[] = [];
  onMemberStatusChanged(handler: MemberStatusHandler) {
    this.memberStatusChanged.push(handler);
  }
  readonly commands = new Map<
    string,
    {
      definition: CommandDefinition;
      run: (raw: unknown, ctx: CommandContext) => Promise<unknown>;
      prepareTask?: (
        raw: unknown,
        ctx: CommandContext,
        transaction: TransactionRunner,
      ) => Promise<() => Promise<unknown>>;
    }
  >();
  readonly memberJoined: Array<(ctx: CommandContext) => Promise<void>> = [];
  readonly visibility = new Map<
    | "channel"
    | "rdb"
    | "rdbTable"
    | "project"
    | "agentRun"
    | "aiThreadOwner"
    | "thread",
    AccessCheck
  >();
  onMemberJoined(handler: (ctx: CommandContext) => Promise<void>) {
    this.memberJoined.push(handler);
  }
  onVisibility(
    type:
      | "channel"
      | "rdb"
      | "rdbTable"
      | "project"
      | "agentRun"
      | "aiThreadOwner"
      | "thread",
    check: AccessCheck,
  ) {
    this.visibility.set(type, check);
  }
  // Only the authenticated member dispatcher can end its transaction before
  // a task runs. Direct registry callers retain their caller-owned transaction.
  registerTask<I extends z.ZodType, O extends z.ZodType>(
    definition: CommandDefinition<I, O>,
    prepare: (
      input: z.output<I>,
      ctx: CommandContext,
      transaction?: TransactionRunner,
    ) => Promise<() => Promise<z.input<O>>>,
  ) {
    if (this.commands.has(definition.name))
      throw new Error(`Duplicate command: ${definition.name}`);
    const prepareTask = async (
      raw: unknown,
      ctx: CommandContext,
      transaction?: TransactionRunner,
    ) => {
      const result = definition.input.safeParse(raw);
      if (!result.success) throw invalidInput(result.error);
      const task = await prepare(result.data, ctx, transaction);
      return async () => definition.output.parse(await task());
    };
    this.commands.set(definition.name, {
      definition,
      prepareTask,
      run: async (raw, ctx) => (await prepareTask(raw, ctx))(),
    });
  }
  register<I extends z.ZodType, O extends z.ZodType>(
    definition: CommandDefinition<I, O> & { agentInput?: z.ZodType },
    handler: (input: z.output<I>, ctx: CommandContext) => Promise<z.input<O>>,
  ) {
    if (this.commands.has(definition.name))
      throw new Error(`Duplicate command: ${definition.name}`);
    this.commands.set(definition.name, {
      // Tool discovery and delegated action previews read this schema. The
      // handler still validates direct calls against the full command input.
      definition: definition.agentInput
        ? { ...definition, input: definition.agentInput }
        : definition,
      run: async (raw, ctx) => {
        const result = definition.input.safeParse(raw);
        if (!result.success) throw invalidInput(result.error);
        return definition.output.parse(await handler(result.data, ctx));
      },
    });
  }
}
