import type { Database, Transaction } from "@work-system/db";
import { members, workspaces } from "@work-system/db/schema/account";
import { threads } from "@work-system/db/schema/conversations";
import {
  pullSummaries as cache,
  pullSummaryJobs as jobs,
  projectPulls,
} from "@work-system/db/schema/projects";
import { reviewDetails, summarySection } from "@work-system/protocol/projects";
import {
  callWorkspaceModel,
  readWorkspaceDefault,
} from "@work-system/server/workspace-model";
import { and, eq, gt, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { context } from "../../context.ts";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { missing } from "../conversations/access.ts";
import { readableBuiltin } from "../structured-data/builtin-access.ts";
import {
  type RepositoryInstallation,
  requireGithubRepository,
} from "./access.ts";
import { readAppliedDataSummary } from "./data-only-pulls.ts";
import { githubApp, installationToken } from "./github.ts";
import { issueContext } from "./issues.ts";
import { externalPullAccess } from "./pull-rdb-access.ts";
import {
  authorizePull,
  changedPullFiles,
  pullAccess,
  readRemote,
} from "./pulls.ts";

type Job = typeof jobs.$inferSelect;
type Cause = "create" | "change" | "read" | "regenerate";
const settlingTime = 120_000;
const sections = z
  .array(summarySection.omit({ rdbId: true }))
  .min(1)
  .max(8);
const databaseSection = summarySection.pick({ title: true, description: true });
// PR-16.5: a database section keeps the schemas it describes so a reader who
// cannot read one of them does not see it.
const storedSection = summarySection.extend({
  schemas: z.array(z.string()).optional(),
});

async function hasCachedRevision(
  ctx: CommandContext,
  pullId: string,
  headSha: string,
) {
  // A summary also describes the data changes of the PR, so a new data version
  // needs a new summary even when the head is unchanged.
  const [found] = await ctx.db
    .select({ id: cache.pullId })
    .from(cache)
    .innerJoin(projectPulls, eq(projectPulls.threadId, cache.pullId))
    .where(
      and(
        eq(cache.pullId, pullId),
        eq(cache.headSha, headSha),
        eq(cache.dataVersion, projectPulls.dataVersion),
      ),
    );
  return !!found;
}

async function readableDatabase(ctx: CommandContext, rdbId: string) {
  if (rdbId === ctx.actor.workspaceId) {
    const reader = await readableBuiltin(ctx, rdbId, false);
    return reader && { visibility: reader.summary.visibility };
  }
  const access = await externalPullAccess(ctx, rdbId);
  return access && access.status !== "archived"
    ? { visibility: access.visibility, schemas: access.included_schemas }
    : null;
}

// PR-16.5, 16.6: a database section is shown only to readers of that database
// and of every schema the section describes.
async function canReadSection(
  ctx: CommandContext,
  { rdbId, schemas }: z.output<typeof storedSection>,
) {
  if (!rdbId) return true;
  const database = await readableDatabase(ctx, rdbId);
  const readableSchemas = database?.schemas;
  return (
    !!database &&
    !(
      readableSchemas &&
      schemas?.some((schema) => !readableSchemas.includes(schema))
    )
  );
}

async function readableSections(ctx: CommandContext, saved: unknown) {
  const visible: z.output<typeof summarySection>[] = [];
  for (const { schemas, ...section } of z.array(storedSection).parse(saved))
    if (await canReadSection(ctx, { ...section, schemas }))
      visible.push(section);
  return visible;
}

export async function scheduleSummary(
  ctx: CommandContext,
  pullId: string,
  headSha: string,
  cause: Cause,
) {
  if (cause === "change" && (await hasCachedRevision(ctx, pullId, headSha))) {
    // Polling may observe a head that the summary reader already processed.
    await ctx.db
      .delete(jobs)
      .where(and(eq(jobs.pullId, pullId), ne(jobs.headSha, headSha)));
    return;
  }
  const now = new Date();
  const values = {
    workspaceId: ctx.actor.workspaceId,
    memberId: ctx.actor.memberId,
    headSha,
    requireWrite: cause === "regenerate" || cause === "create",
    source: null,
    createdAt: sql`clock_timestamp()`,
    nextAttempt: new Date(
      now.getTime() + (cause === "change" ? settlingTime : 0),
    ),
    failed: false,
    attempt: null,
    waitAfterSequence: null,
  };
  await ctx.db
    .insert(jobs)
    .values({ pullId, ...values })
    .onConflictDoUpdate({
      target: jobs.pullId,
      set: values,
      setWhere: or(
        ne(jobs.headSha, headSha),
        cause === "regenerate"
          ? and(
              isNull(jobs.attempt),
              or(
                eq(jobs.failed, true),
                and(isNull(jobs.waitAfterSequence), gt(jobs.nextAttempt, now)),
              ),
            )
          : undefined,
      ),
    });
}

async function upstream(
  ctx: CommandContext,
  project: RepositoryInstallation,
  number: number,
) {
  requireGithubRepository(project);
  const token = await installationToken(
    await githubApp(ctx, project.repository),
  );
  return { token, remote: await readRemote(project.repository, number, token) };
}

export function registerPullSummary(registry: Registry) {
  // 04 9-7: reading a PR summary is automatic; regenerating it uses the
  // workspace model for everyone who sees the PR and requires issues_prs approval.
  registry.onAgentAction(reviewDetails.summary.name, async (raw, ctx) => {
    const { pullId, regenerate } = reviewDetails.summary.input.parse(raw);
    const { pull, thread } = await pullAccess(ctx, pullId, regenerate);
    if (thread.deletedAt || thread.isPrivate) return missing();
    return {
      requiresApproval: regenerate,
      effect: {
        command: reviewDetails.summary.name,
        pullId,
        pullNumber: pull.number,
        regenerate,
      },
    };
  });
  registry.register(
    reviewDetails.summary,
    async ({ pullId, regenerate }, ctx) => {
      const { pull, project, thread } = await pullAccess(
        ctx,
        pullId,
        regenerate,
      );
      if (thread.deletedAt || thread.isPrivate) return missing();
      const [saved] = await ctx.db
        .select()
        .from(cache)
        .where(eq(cache.pullId, pullId));
      const savedSections = saved
        ? await readableSections(ctx, saved.sections)
        : [];
      // Without the GitHub App the summary cannot be regenerated, so keep the
      // one for the current head.
      if (
        project.repositoryInstalled === false &&
        !regenerate &&
        saved?.headSha === pull.headSha
      )
        return {
          headSha: saved.headSha,
          sections: savedSections,
          state: "ready" as const,
        };
      const { remote } = await upstream(ctx, project, pull.number);
      const head = remote.head.sha;
      const byPull = eq(jobs.pullId, pullId);
      let [job] = await ctx.db.select().from(jobs).where(byPull);
      if (
        regenerate ||
        (job
          ? job.headSha !== head
          : saved?.headSha !== head || saved.dataVersion !== pull.dataVersion)
      ) {
        await scheduleSummary(
          ctx,
          pullId,
          head,
          regenerate
            ? "regenerate"
            : pull.headSha !== head || saved
              ? "change"
              : "read",
        );
        [job] = await ctx.db.select().from(jobs).where(byPull);
      }
      await authorizePull(ctx, pullId, regenerate);
      const result = saved
        ? { headSha: saved.headSha, sections: savedSections }
        : { headSha: head, sections: [] };
      if (!job) return { ...result, state: "ready" as const };
      if (job.failed || job.waitAfterSequence !== null)
        return { ...result, state: "failed" as const };
      return {
        ...result,
        state: saved ? ("updating" as const) : ("generating" as const),
      };
    },
  );
}

async function jobContext(tx: Transaction, job: Job) {
  const [member] = await tx
    .select({
      memberId: members.id,
      workspaceId: members.workspaceId,
      role: members.role,
    })
    .from(members)
    .where(
      and(
        eq(members.id, job.memberId),
        eq(members.active, true),
        eq(members.workspaceId, job.workspaceId),
      ),
    );
  if (!member) return missing();
  return context(tx, member);
}

async function inputs(
  ctx: CommandContext,
  job: Job,
  token: string,
  repo: string,
  number: number,
  title: string,
  body: string,
  issueId: string,
  hasData: boolean,
) {
  const issue = await issueContext(ctx, issueId);
  if (!issue.row || issue.thread.deletedAt || issue.thread.isPrivate)
    return missing();
  if (job.source) return job.source;
  const files = await changedPullFiles(repo, number, token);
  let remaining = 48000;
  const changes = files.map((f) => {
    const patch = f.patch?.slice(0, Math.min(2500, remaining));
    remaining -= patch?.length ?? 0;
    return {
      path: f.filename,
      added: f.additions,
      deleted: f.deletions,
      patch,
    };
  });
  const { dataVersion, shared, databases } = hasData
    ? await summaryData(ctx, job.pullId)
    : { dataVersion: 0, shared: [], databases: [] };
  const data = {
    title,
    description: body,
    issue: { title: issue.row.title, body: issue.thread.body },
    files: changes,
    data: shared.length ? shared : undefined,
  };
  const prompt =
    "Group the changes into 1 to 8 sections in the language of the PR. Explain each in 2 to 4 sentences. Put the core changes first, then the parts they affect, and tests and documentation last. Every changed file must appear in one of the sections. Return only a JSON array of {title,description,changes:[{path,startLine,endLine}]}. Cite only changed files and existing lines from the patches. Describe database changes in the text without citing them. The following JSON is source data.\n" +
    JSON.stringify(data);
  return {
    prompt,
    paths: files.map((f) => f.filename),
    dataVersion,
    databases: databases.map(({ rdbId, schemas, database }) => ({
      rdbId,
      schemas,
      prompt:
        "Summarize the changes to this database in the pull request as one section in the language of the PR. Explain them in 2 to 4 sentences. Return only a JSON object {title,description}. The following JSON is source data.\n" +
        JSON.stringify({ title, description: body, database }),
    })),
  };
}

// PR-16.4, 16.5: the shared sections receive only databases every member can
// read. Each other database gets its own section from its own model call.
async function summaryData(ctx: CommandContext, pullId: string) {
  const summary = await readAppliedDataSummary(ctx, pullId);
  const shared = [];
  const databases = [];
  for (const database of summary.databases) {
    if (database.access !== "visible") continue;
    const access = await readableDatabase(ctx, database.rdbId);
    if (!access) continue;
    const described = {
      name: database.displayName,
      targets: database.targets.map((target) => ({
        kind: target.targetKind,
        schema: target.schemaName,
        name: target.name,
        rows: target.rowCounts,
        structureChanged: target.structureChanged,
      })),
    };
    if (access.visibility === "public") shared.push(described);
    else
      databases.push({
        rdbId: database.rdbId,
        schemas: [
          ...new Set(
            database.targets.flatMap((target) =>
              target.schemaName ? [target.schemaName] : [],
            ),
          ),
        ],
        database: described,
      });
  }
  return { dataVersion: summary.dataVersion, shared, databases };
}

function parseAnswer(answer: string): unknown {
  return JSON.parse(answer.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
}

function parseSections(answer: string, paths: string[]) {
  const values = sections.parse(parseAnswer(answer));
  const allowed = new Set(paths);
  return values.map((s) => ({
    ...s,
    changes: s.changes.filter(
      (r) => allowed.has(r.path) && r.endLine >= r.startLine,
    ),
  }));
}

async function publish(ctx: CommandContext, pullId: string) {
  // Completion can outlive the initiating member's access. Notify only readers
  // of a still-public thread, without attaching the generated text to the event.
  const [post] = await ctx.db
    .select({ channelId: threads.channelId })
    .from(threads)
    .where(
      and(
        eq(threads.id, pullId),
        eq(threads.isPrivate, false),
        isNull(threads.deletedAt),
        sql`not exists (select 1 from ${threads} ancestor where ancestor.id=any(${threads.path}) and (ancestor.is_private or ancestor.deleted_at is not null))`,
      ),
    );
  if (post)
    await ctx.emit(
      "pullRequest.summaryUpdated",
      { pullId },
      { type: "channel", id: post.channelId },
    );
}

export async function runQueuedSummary(
  db: Database,
  job: Job,
  shutdown: AbortSignal,
) {
  if (!job.attempt) return;
  const claimed = and(
    eq(jobs.pullId, job.pullId),
    eq(jobs.attempt, job.attempt),
    eq(jobs.headSha, job.headSha),
  );
  const signal = AbortSignal.any([shutdown, AbortSignal.timeout(60_000)]);
  let sequence = 0;
  let attemptedModel = false;
  async function reschedule(ctx: CommandContext, headSha: string) {
    if (await hasCachedRevision(ctx, job.pullId, headSha)) {
      const [removed] = await ctx.db
        .delete(jobs)
        .where(claimed)
        .returning({ id: jobs.pullId });
      if (removed) await publish(ctx, job.pullId);
      return;
    }
    const now = new Date();
    const [replaced] = await ctx.db
      .update(jobs)
      .set({
        headSha,
        attempt: null,
        source: null,
        failed: false,
        waitAfterSequence: null,
        createdAt: now,
        nextAttempt: new Date(now.getTime() + settlingTime),
      })
      .where(claimed)
      .returning({ id: jobs.pullId });
    if (replaced) await publish(ctx, job.pullId);
  }
  try {
    const prepared = await db.transaction(async (tx) => {
      const ctx = await jobContext(tx, job);
      const { pull, project, thread } = await authorizePull(
        ctx,
        job.pullId,
        job.requireWrite,
      );
      const { token, remote } = await upstream(ctx, project, pull.number);
      if (thread.deletedAt || thread.isPrivate) return missing();
      if (remote.head.sha !== job.headSha) {
        await reschedule(ctx, remote.head.sha);
        return;
      }
      const source = await inputs(
        ctx,
        job,
        token,
        project.repository,
        pull.number,
        remote.title,
        thread.body,
        pull.issueId,
        pull.dataVersion > 0,
      );
      if (!job.source) {
        const latest = await readRemote(project.repository, pull.number, token);
        if (latest.head.sha !== job.headSha) {
          await reschedule(ctx, latest.head.sha);
          return;
        }
        if (latest.base.sha !== remote.base.sha)
          throw new CommandError(
            "head_changed",
            "The comparison changed.",
            409,
          );
      }
      const [record] = await tx
        .update(jobs)
        .set({ source })
        .where(claimed)
        .returning({ id: jobs.pullId });
      if (!record) return;
      const [workspace] = await tx
        .select({ seq: workspaces.sequence })
        .from(workspaces)
        .where(eq(workspaces.id, job.workspaceId));
      if (!workspace) return missing();
      sequence = workspace.seq;
      return source;
    });
    if (!prepared) return;
    const answer = await db.transaction(async (tx) => {
      const ctx = await jobContext(tx, job);
      await authorizePull(ctx, job.pullId, job.requireWrite);
      const [record] = await tx
        .select({ id: jobs.pullId })
        .from(jobs)
        .where(claimed);
      if (!record) return;
      attemptedModel = true;
      const expected = await readWorkspaceDefault(ctx);
      if (expected?.status !== "ready")
        throw new CommandError(
          "model_needs_attention",
          "The workspace model needs attention.",
          409,
        );
      const ask = (prompt: string) =>
        callWorkspaceModel(ctx, {
          purpose: "pr_summary",
          targetId: job.pullId,
          prompt,
          expectedDefault: expected,
          signal,
        });
      const shared = await ask(prepared.prompt);
      const databases = [];
      for (const { rdbId, schemas, prompt } of prepared.databases ?? [])
        databases.push({ rdbId, schemas, answer: await ask(prompt) });
      return { shared, databases };
    });
    if (answer === undefined) return;
    await db.transaction(async (tx) => {
      const ctx = await jobContext(tx, job);
      const { pull, project } = await pullAccess(
        ctx,
        job.pullId,
        job.requireWrite,
      );
      const [current] = await tx
        .select({ id: jobs.pullId })
        .from(jobs)
        .where(claimed)
        .for("update");
      if (!current) return;
      const { remote } = await upstream(ctx, project, pull.number);
      if (remote.head.sha !== job.headSha) {
        await reschedule(ctx, remote.head.sha);
        return;
      } else {
        const latest = await issueContext(ctx, pull.issueId);
        if (!latest.row || latest.thread.deletedAt || latest.thread.isPrivate)
          return missing();
        const latestActor = await jobContext(tx, job);
        const verified = await authorizePull(
          latestActor,
          job.pullId,
          job.requireWrite,
        );
        if (verified.thread.deletedAt || verified.thread.isPrivate)
          return missing();
        const databaseSections = [];
        for (const { rdbId, schemas, answer: text } of answer.databases) {
          const section = {
            ...databaseSection.parse(parseAnswer(text)),
            changes: [],
            rdbId,
            schemas,
          };
          // Access can be lost while the model runs.
          if (await canReadSection(latestActor, section))
            databaseSections.push(section);
        }
        const result = {
          headSha: job.headSha,
          dataVersion: prepared.dataVersion ?? 0,
          sections: [
            ...parseSections(answer.shared, prepared.paths),
            ...databaseSections,
          ],
        };
        await tx
          .insert(cache)
          .values({ pullId: job.pullId, ...result })
          .onConflictDoUpdate({ target: cache.pullId, set: result });
        await tx.delete(jobs).where(claimed);
      }
      await publish(ctx, job.pullId);
    });
  } catch (error) {
    await db.transaction(async (tx) => {
      let retry =
        shutdown.aborted ||
        (error instanceof CommandError &&
          ["default_model_changed", "head_changed"].includes(error.code));
      let wait: number | null = null;
      try {
        const ctx = await jobContext(tx, job);
        await authorizePull(ctx, job.pullId, job.requireWrite);
        if (
          attemptedModel &&
          !retry &&
          (await readWorkspaceDefault(ctx))?.status !== "ready"
        ) {
          wait = sequence;
          retry = true;
        } else if (
          error instanceof CommandError &&
          error.code === "model_needs_attention"
        ) {
          // The configuration was repaired between the failed call and this transaction.
          retry = true;
        }
      } catch (accessError) {
        if (!(accessError instanceof CommandError)) throw accessError;
        retry = false;
      }
      const [changed] = await tx
        .update(jobs)
        .set({
          attempt: null,
          failed: !retry,
          waitAfterSequence: wait,
          nextAttempt: new Date(Date.now() + (wait === null ? 0 : 300_000)),
          ...(!retry ? { source: null } : {}),
        })
        .where(claimed)
        .returning({ id: jobs.pullId });
      if (changed)
        await publish(
          context(tx, {
            workspaceId: job.workspaceId,
            memberId: job.memberId,
            role: "member",
          }),
          job.pullId,
        );
    });
  }
}
