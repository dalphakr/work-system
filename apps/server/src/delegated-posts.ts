import { createHash } from "node:crypto";
import {
  notifications,
  savedThreads,
  threadFollows,
  threads,
} from "@work-system/db/schema/conversations";
import { agentRunCommands } from "@work-system/protocol/agent-runs";
import { trackedPostCommands } from "@work-system/protocol/tracked-tools";
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import {
  changed,
  unavailableAnswerIds,
} from "./modules/agent-runs/context-access.ts";
import { rememberExcerptAccess } from "./modules/agent-runs/context-bindings.ts";
import {
  liveVersions,
  requested,
} from "./modules/agent-runs/context-sources.ts";
import { missing, visiblePost } from "./modules/conversations/access.ts";
import type { CommandContext } from "./registry.ts";

// Only the authenticated raw read path creates this state. A handler's other
// callers (UI, Cloud, plugins, writes) keep their own authorization policy.
// Nothing survives the command or crosses principals.
const reads = new WeakMap<CommandContext, DelegatedRead>();
const rawReads = new Set([
  ...trackedPostCommands,
  "unread.getSummary",
  "later.savedCount",
  "channel.get",
  "channel.list",
  "reaction.list",
]);
export const delegatedRead = (ctx: CommandContext) => reads.get(ctx);

export function beginDelegatedRead(ctx: CommandContext, name: string) {
  if (!rawReads.has(name)) return;
  const read = new DelegatedRead(ctx, name);
  reads.set(ctx, read);
  return read;
}

export const generatedPost = or(
  eq(threads.agentPostKind, "answer"),
  isNotNull(threads.authorCloudAgentId),
  and(isNotNull(threads.authorAgent), isNull(threads.agentPostKind)),
);

class DelegatedRead {
  private readonly ctx: CommandContext;
  private readonly name: string;
  private readonly checked = new Set<string>();
  private readonly denied = new Set<string>();
  private readonly delivered = new Set<string>();
  private readonly bodies = new Map<string, string>();
  constructor(ctx: CommandContext, name: string) {
    this.ctx = ctx;
    this.name = name;
  }

  // Most callers only use a channel's display name. Avoid collecting badge
  // evidence for those internal lookups.
  get channelBadges() {
    return (
      this.name === "unread.getSummary" ||
      this.name === "channel.get" ||
      this.name === "channel.list" ||
      this.name === "dm.list"
    );
  }

  // Avoid inspecting unrelated conversations for a personal feed.
  async feed(scope: SQL | undefined) {
    const { db, actor } = this.ctx;
    let subset: SQL;
    switch (this.name) {
      case "notification.get":
      case "notification.list":
        subset = inArray(
          threads.id,
          db
            .select({ id: notifications.threadId })
            .from(notifications)
            .where(eq(notifications.userId, actor.memberId)),
        );
        break;
      case "later.list":
      case "later.savedCount":
        subset = inArray(
          threads.id,
          db
            .select({ id: savedThreads.threadId })
            .from(savedThreads)
            .where(eq(savedThreads.userId, actor.memberId)),
        );
        break;
      case "thread.listSent":
        subset = eq(threads.authorId, actor.memberId);
        break;
      default:
        return;
    }
    return this.filter(and(scope, subset));
  }

  // The followed post and its descendants can both qualify a branch.
  // Limit candidate discovery to this reader's active roots and paths.
  async followed(scope: SQL | undefined) {
    const { db, actor } = this.ctx;
    const roots = db
      .select({ id: threads.rootId })
      .from(threadFollows)
      .innerJoin(threads, eq(threads.id, threadFollows.threadId))
      .where(
        and(
          eq(threadFollows.userId, actor.memberId),
          eq(threadFollows.following, true),
        ),
      );
    return this.filter(
      and(
        scope,
        inArray(threads.rootId, roots),
        sql`exists (
          select 1 from ${threadFollows} f
          where f.user_id = ${actor.memberId} and f.following
          and f.thread_id = any(array_append(${threads.path}, ${threads.id}))
        )`,
      ),
    );
  }

  // Check IDs only, before loading snippets or computing counts. Limit the
  // lookup to the actual query scope, not all answers in the workspace.
  async filter(scope: SQL | undefined) {
    if (!scope) return;
    const candidates = await this.ctx.db
      .select({ id: threads.id })
      .from(threads)
      .where(
        and(
          scope,
          generatedPost,
          isNull(threads.deletedAt),
          visiblePost(this.ctx.actor.memberId),
          this.ctx.pluginPosts,
        ),
      );
    await this.check(candidates.map((r) => r.id));
    return this.condition();
  }

  async check(ids: readonly string[]) {
    const fresh = [...new Set(ids)].filter((id) => !this.checked.has(id));
    if (!fresh.length) return;
    for (const id of await unavailableAnswerIds(this.ctx, fresh))
      this.denied.add(id);
    for (const id of fresh) this.checked.add(id);
  }

  async require(id: string) {
    await this.check([id]);
    if (this.hidden(id)) missing();
  }

  hidden(id: string | null | undefined) {
    return !!id && this.denied.has(id);
  }

  condition() {
    return this.denied.size
      ? sql`not (${requested([...this.denied])})`
      : undefined;
  }

  record(id: string | null | undefined, body?: string) {
    if (!id || this.hidden(id)) return;
    this.delivered.add(id);
    if (body !== undefined) {
      const hash = createHash("sha256").update(body).digest("hex");
      if (this.bodies.has(id) && this.bodies.get(id) !== hash) changed();
      this.bodies.set(id, hash);
    }
  }

  async result(value: unknown) {
    if (this.name === "agentRun.list") {
      const page = agentRunCommands.list.output.parse(value);
      // Active runs only expose status and a title derived from the root.
      // Do not try to bind a live run to its own unfinished answer.
      const active = page.runs
        .filter((r) => !r.finishedAt)
        .map((r) => r.answerId);
      const denied = await unavailableAnswerIds(this.ctx, active, "items");
      await this.check(
        page.runs.flatMap((r) => [
          r.threadId,
          ...(r.finishedAt ? [r.answerId] : []),
          ...(r.parentThreadId ? [r.parentThreadId] : []),
        ]),
      );
      const runs = page.runs.filter(
        (r) =>
          !denied.has(r.answerId) &&
          !this.hidden(r.answerId) &&
          !this.hidden(r.threadId) &&
          !this.hidden(r.parentThreadId),
      );
      for (const run of runs) {
        this.record(run.threadId);
        if (run.finishedAt) this.record(run.answerId);
      }
      return { runs };
    }
    return value;
  }

  async finish() {
    const ids = [...this.delivered];
    if (!ids.length) return;
    // A run-bound raw read has the same provenance requirements as an
    // excerpt. The binder revalidates and flattens transitive dependencies.
    const before = this.ctx.actor.runId
      ? await liveVersions(this.ctx, ids)
      : undefined;
    if (before) await rememberExcerptAccess(this.ctx, ids);
    const after = await liveVersions(this.ctx, ids);
    if (
      ids.some(
        (id) =>
          !after.get(id)?.version ||
          (before && before.get(id)?.version !== after.get(id)?.version),
      )
    )
      changed();
    // A new revision can land between the projection and the binding. Do
    // not attach a newer version to older text, even for a legacy delegate.
    if (this.bodies.size) {
      const live = await this.ctx.db
        .select({
          id: threads.id,
          hash: sql<string>`encode(sha256(convert_to(${threads.body},'UTF8')),'hex')`,
        })
        .from(threads)
        .where(
          and(
            requested([...this.bodies.keys()]),
            isNull(threads.deletedAt),
            visiblePost(this.ctx.actor.memberId),
          ),
        );
      if (
        live.length !== this.bodies.size ||
        live.some((row) => row.hash !== this.bodies.get(row.id))
      )
        changed();
    }
    if ((await unavailableAnswerIds(this.ctx, ids)).size) changed();
  }
}
