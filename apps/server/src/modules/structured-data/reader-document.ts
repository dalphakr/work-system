import { isDeepStrictEqual } from "node:util";
import { members, session } from "@work-system/db/schema/account";
import { threads } from "@work-system/db/schema/conversations";
import {
  compileDocumentQuery,
  parseDocumentQueries,
} from "@work-system/markdown/document-queries";
import {
  listDropdownOptions,
  runDocMetric,
  runDocQuery,
} from "@work-system/protocol/doc-query";
import {
  type ReaderRequest,
  type ReaderSource,
  readDocumentData,
} from "@work-system/protocol/reader-document";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { postTimes } from "../../post-times.ts";
import {
  type CommandContext,
  CommandError,
  isAgentActor,
  type Registry,
} from "../../registry.ts";
import { unauthorized } from "../account/auth.ts";
import { currentRequest } from "../account/request.ts";
import {
  missing,
  requireThread,
  type Thread,
} from "../conversations/access.ts";
import { readBundledMarkdownData } from "../plugins/bridge.ts";
import { registered } from "../plugins/files.ts";
import { requireGithubRepository, requireProject } from "../projects/access.ts";
import {
  githubApp,
  githubInstallationList,
  installationToken,
  readLinkedRepository,
} from "../projects/github.ts";

const changed = () =>
  new CommandError("conflict", "The document has changed.", 409);

async function checkSession(ctx: CommandContext) {
  const [active] = await ctx.db
    .select({ id: members.id })
    .from(session)
    .innerJoin(members, eq(members.id, session.userId))
    .where(
      and(
        eq(session.id, currentRequest().sessionId),
        gt(session.expiresAt, new Date()),
        eq(members.id, ctx.actor.memberId),
        eq(members.workspaceId, ctx.actor.workspaceId),
        eq(members.active, true),
      ),
    );
  if (!active) throw unauthorized();
}

async function posted(
  ctx: CommandContext,
  source: Extract<ReaderSource, { kind: "thread" }>,
  expected?: Thread,
) {
  const thread = await requireThread(ctx, source.threadId);
  if (thread.deletedAt || thread.isPrivate) missing();
  if (thread.path.length) {
    const [hidden] = await ctx.db
      .select({ id: threads.id })
      .from(threads)
      .where(and(inArray(threads.id, thread.path), eq(threads.isPrivate, true)))
      .limit(1);
    if (hidden) missing();
  }
  const { posted_at, updated_at } = postTimes(thread);
  if (
    new Date(updated_at ?? posted_at).toISOString() !== source.revision ||
    (expected &&
      (thread.body !== expected.body ||
        thread.syncRevision !== expected.syncRevision))
  )
    throw changed();
  return thread;
}

async function readPost(
  registry: Registry,
  ctx: CommandContext,
  source: Extract<ReaderSource, { kind: "thread" }>,
  request: ReaderRequest,
) {
  const thread = await posted(ctx, source);
  const [run] = await ctx.db.execute<{ id: string }>(
    sql`select uuidv7()::text as id`,
  );
  if (!run) missing();
  const base = {
    query_id: run.id,
    source: { kind: "thread", threadId: thread.id },
  };
  const invoke = (name: string, input: object) =>
    registered(registry, name, { ...base, ...input }, ctx);
  try {
    switch (request.kind) {
      case "dropdown":
        return await invoke(listDropdownOptions.name, {
          inputId: request.inputId,
          query: request.query,
        });
      case "metric":
        return await invoke(runDocMetric.name, {
          metric: request.metric,
          fresh: request.fresh,
        });
      case "query": {
        // The web command compares this declaration with a second compilation
        // from the stored post. Neither SQL nor a connection comes from the phone.
        const doc = parseDocumentQueries(thread.body);
        if (!doc.byName.has(request.block)) throw changed();
        let block: ReturnType<typeof compileDocumentQuery>;
        try {
          block = compileDocumentQuery(doc, request.block, request.variables);
        } catch {
          throw new CommandError("invalid_input", "Invalid document query.");
        }
        return await invoke(runDocQuery.name, {
          block: block.name,
          sql: block.sql,
          rdb: block.connection,
          variables: request.variables,
          fresh: request.fresh,
        });
      }
    }
  } finally {
    await posted(ctx, source, thread);
  }
}

async function projectBinding(
  ctx: CommandContext,
  id: string,
  opening = false,
) {
  const project = await requireProject(ctx, id);
  requireGithubRepository(project);
  const app = await githubApp(ctx, project.repository);
  const installation = (await githubInstallationList(ctx)).find(
    (row) => row.installationId === app.installationId,
  );
  if (!installation || installation.suspended) missing();
  if (opening) {
    const linked = await readLinkedRepository(
      project,
      await installationToken(app),
    );
    if (linked.default_branch !== project.defaultBranch) throw changed();
  }
  return {
    repository: project.repository,
    repositoryId: project.repositoryId,
    defaultBranch: project.defaultBranch,
    appId: app.appId,
    installationId: app.installationId,
  };
}

async function readFile(
  registry: Registry,
  ctx: CommandContext,
  source: Extract<ReaderSource, { kind: "file" }>,
  request: ReaderRequest,
) {
  const before = await projectBinding(ctx, source.projectId, true);
  const recheck = async () => {
    if (!isDeepStrictEqual(before, await projectBinding(ctx, source.projectId)))
      throw changed();
  };
  try {
    return await readBundledMarkdownData(registry, ctx, source, request);
  } finally {
    await recheck();
  }
}

export function registerDocumentReader(registry: Registry) {
  registry.register(readDocumentData, async ({ source, request }, ctx) => {
    if (isAgentActor(ctx.actor) || ctx.pluginSqlView || ctx.readQueryDocument)
      throw new CommandError("forbidden", "Choose a document in the app.", 403);
    try {
      const data =
        source.kind === "thread"
          ? await readPost(registry, ctx, source, request)
          : await readFile(registry, ctx, source, request);
      return readDocumentData.output.parse({ kind: request.kind, data });
    } finally {
      await checkSession(ctx);
    }
  });
}
