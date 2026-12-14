import { createHash, randomUUID } from "node:crypto";
import { quote, UnsupportedRowPreview } from "@work-system/db/row-preview";
import { dataOnlyPulls } from "@work-system/db/schema/data-pulls";
import { projectPulls } from "@work-system/db/schema/projects";
import {
  compileDocumentQuery,
  compileDocumentQueryWithFiles,
  parseDocumentQueries,
} from "@work-system/markdown/document-queries";
import {
  listDropdownOptions,
  runDocQuery,
} from "@work-system/protocol/doc-query";
import { eq } from "drizzle-orm";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  isAgentActor,
  type Registry,
} from "../../registry.ts";
import { currentRequest } from "../account/request.ts";
import { requireChannel, requireThread } from "../conversations/access.ts";
import { requireProject } from "../projects/access.ts";
import { branchChanges } from "./branch-changes.ts";
import { executeBranchRead } from "./branch-read.ts";
import { projectQueryFiles } from "./document-query-files.ts";
import { DocumentResultCache } from "./document-result-cache.ts";
import { externalDocumentTarget } from "./external-rdb.ts";
import { type QueryRuntime, queryError, queryKey } from "./query.ts";
import type { RowOverlay } from "./row-edits.ts";

const missing = () => new CommandError("not_found", "Document not found.", 404);
type ThreadDocument = {
  body: string;
  branch: string;
  version: number;
  readShared?: ReturnType<typeof projectQueryFiles>;
  publishedPull?: { id: string; version: number };
  ref?: string;
  edition?: { private: boolean; editedAt: string | null; revision: number };
};

export async function threadDocument(
  ctx: CommandContext,
  id: string,
  allowNonProject = false,
): Promise<ThreadDocument> {
  const thread = await requireThread(ctx, id);
  const channel = await requireChannel(ctx, thread.channelId);
  const projectId = channel.projectId;
  if (thread.deletedAt) throw missing();
  const edition = {
    private: thread.isPrivate,
    editedAt: thread.editedAt,
    revision: thread.syncRevision,
  };
  if (!projectId) {
    if (!allowNonProject || thread.type === "pr") throw missing();
    return {
      body: thread.body,
      edition,
      branch: "original",
      version: 0,
      readShared: undefined,
    };
  }
  await requireProject(ctx, projectId);
  const files = (ref?: string) => projectQueryFiles(ctx, projectId, ref);
  if (thread.type !== "pr")
    return {
      body: thread.body,
      edition,
      branch: "original",
      version: 0,
      readShared: files(),
    };
  const [data] = await ctx.db
    .select({ branch: dataOnlyPulls.issueId, version: dataOnlyPulls.version })
    .from(dataOnlyPulls)
    .where(eq(dataOnlyPulls.threadId, id));
  const [git] = await ctx.db
    .select({
      branch: projectPulls.issueId,
      version: projectPulls.dataVersion,
      ref: projectPulls.headSha,
      projectId: projectPulls.projectId,
    })
    .from(projectPulls)
    .where(eq(projectPulls.threadId, id));
  const pull = data ?? git;
  if (
    !pull ||
    (data && thread.parentThreadId !== data.branch) ||
    (git &&
      (git.projectId !== projectId ||
        git.branch !== pull.branch ||
        git.version !== pull.version))
  )
    throw missing();
  return {
    body: thread.body,
    edition,
    branch: pull.branch,
    version: pull.version,
    publishedPull: { id, version: pull.version },
    ref: git?.ref,
    readShared: files(git?.ref),
  };
}

// 01 I-19, 08 EV-09: an unsent body runs where it will be posted. The row
// being edited keeps its thread's data branch (08 EV-04, EV-05).
async function draftDocument(
  ctx: CommandContext,
  source: { channelId: string; threadId?: string; body: string },
): Promise<ThreadDocument> {
  if (source.threadId)
    return {
      ...(await threadDocument(ctx, source.threadId, true)),
      body: source.body,
    };
  const channel = await requireChannel(ctx, source.channelId);
  const { projectId } = channel;
  if (!projectId)
    return {
      body: source.body,
      branch: "original",
      version: 0,
      readShared: undefined,
    };
  await requireProject(ctx, projectId);
  return {
    body: source.body,
    branch: "original",
    version: 0,
    readShared: projectQueryFiles(ctx, projectId),
  };
}
function displayType(type: string) {
  if (
    [
      "smallint",
      "integer",
      "bigint",
      "real",
      "double precision",
      "numeric",
    ].includes(type)
  )
    return "number" as const;
  if (type === "boolean") return "boolean" as const;
  if (type === "date" || type.startsWith("timestamp")) return "date" as const;
  return "text" as const;
}
type RunInput = z.infer<typeof runDocQuery.input>;
type DropdownInput = z.infer<typeof listDropdownOptions.input>;

function documentQueryError(error: unknown) {
  const failure = queryError(error);
  if (failure instanceof CommandError && failure.code === "read_only")
    return new CommandError(
      "read_only",
      "Queries in documents are read-only.",
      400,
      failure.httpDetails,
    );
  if (failure instanceof UnsupportedRowPreview)
    return new CommandError("invalid_input", failure.message);
  return failure;
}

async function namedQuery(
  parsed: ReturnType<typeof parseDocumentQueries>,
  input: RunInput,
  readShared?: (path: string) => Promise<string | undefined>,
) {
  if (!parsed.byName.has(input.block))
    throw new CommandError(
      "conflict",
      "The query declaration has changed.",
      409,
    );
  if (Object.keys(input.variables ?? {}).some((key) => !parsed.inputs.has(key)))
    throw new CommandError(
      "invalid_input",
      "Choose inputs declared by the document.",
    );
  const compiled = await compileDocumentQueryWithFiles(
    parsed,
    input.block,
    input.variables ?? {},
    readShared,
  ).catch((error: unknown) => {
    if (error instanceof CommandError) throw error;
    throw new CommandError(
      "invalid_input",
      error instanceof Error ? error.message : "Invalid document query.",
    );
  });
  return {
    sql: compiled.sql,
    // The app compiles without reading shared SQL files, so it sends the
    // query with those references as written (08 EV-05, EV-13).
    declaredSql: compileDocumentQuery(parsed, input.block, input.variables).sql,
    rdb: compiled.connection ?? "workspace",
  };
}

function dropdownSql(doc: ReturnType<typeof parseDocumentQueries>, id: string) {
  const input = doc.dropdowns.find((item) => item.id === id);
  if (!input)
    throw new CommandError(
      "conflict",
      "The dropdown declaration has changed.",
      409,
    );
  const parts = input.data.split(".");
  const [schema, table] = parts;
  const identifiers = [
    ...parts,
    input.valueColumn,
    input.labelColumn ?? input.valueColumn,
  ];
  if (
    parts.length !== 2 ||
    !schema ||
    !table ||
    identifiers.some(
      (name) => !name || name.includes("\0") || Buffer.byteLength(name) > 63,
    )
  )
    throw new CommandError(
      "invalid_input",
      "Choose a table and columns for this dropdown.",
    );
  const value = quote(input.valueColumn);
  const label = quote(input.labelColumn ?? input.valueColumn);
  return {
    sql: `select distinct ${value} as option_value, ${label} as option_label from ${quote(schema)}.${quote(table)} where ${value} is not null order by option_label, option_value limit 10001`,
    rdb: "workspace",
  };
}

export function registerDocumentQuery(
  registry: Registry,
  activeRuntime: (workspaceId: string) => QueryRuntime | undefined,
  overlay: RowOverlay | undefined,
  available: () => Promise<boolean>,
) {
  const caches = new WeakMap<QueryRuntime, DocumentResultCache>();
  const externalCache = new DocumentResultCache();
  async function read(input: RunInput | DropdownInput, ctx: CommandContext) {
    const runtime = activeRuntime(ctx.actor.workspaceId);
    if (
      isAgentActor(ctx.actor) ||
      (input.source.kind === "file"
        ? !ctx.readQueryDocument || !ctx.pluginSqlView
        : !!ctx.pluginSqlView)
    )
      throw new CommandError("forbidden", "Choose a document in the app.", 403);
    const resolve = async () => {
      const file =
        input.source.kind === "file"
          ? await ctx.readQueryDocument?.()
          : undefined;
      const doc =
        input.source.kind === "thread"
          ? // A thread outside a project reads Original and has no shared
            // queries (08 EV-04, EV-05).
            await threadDocument(ctx, input.source.threadId, true)
          : input.source.kind === "draft"
            ? await draftDocument(ctx, input.source)
            : {
                ...file,
                branch: file?.deviceWork?.branch ?? "original",
                version: 0,
              };
      if (doc.body === undefined) throw missing();
      const parsed = parseDocumentQueries(doc.body);
      const block =
        "inputId" in input
          ? dropdownSql(parsed, input.inputId)
          : await namedQuery(parsed, input, doc.readShared);
      if (
        "sql" in input &&
        (input.sql !==
          ("declaredSql" in block ? block.declaredSql : block.sql) ||
          (input.rdb ?? "workspace") !== block.rdb)
      )
        throw new CommandError(
          "conflict",
          "The query declaration has changed.",
          409,
        );
      const publishedPull =
        "publishedPull" in doc ? doc.publishedPull : undefined;
      if (block.rdb !== "workspace") {
        if (
          (doc.branch !== "original" && !publishedPull && !file?.deviceWork) ||
          !("block" in input)
        )
          throw missing();
        return {
          ...doc,
          ...block,
          external: await externalDocumentTarget(ctx, block.rdb),
          publishedPull,
          deviceWork: file?.deviceWork,
        };
      }
      const changes = await branchChanges(
        {
          rdb: block.rdb,
          branch: doc.branch,
          publishedPull,
          local_changes: file?.deviceWork?.changes ?? [],
        },
        ctx,
        runtime,
        "read",
        "Database not found or you don't have access.",
      );
      return {
        ...doc,
        ...block,
        changes,
        device: !!file?.deviceWork,
        issueIdentifier: file?.deviceWork?.issueIdentifier,
      };
    };
    const source = await resolve();
    const deviceChanges =
      "external" in source ? source.deviceWork?.changes.length : source.device;
    const key = deviceChanges
      ? undefined
      : createHash("sha256")
          .update(
            JSON.stringify([
              ctx.actor.workspaceId,
              ctx.actor.memberId,
              currentRequest().sessionId,
              ctx.pluginSqlView,
              input.source,
              "inputId" in input ? ["dropdown", input.inputId] : input.block,
              "variables" in input ? input.variables : undefined,
              source,
            ]),
          )
          .digest("hex");
    const fresh = "fresh" in input && input.fresh === true;
    if ("external" in source) {
      if (!registry.readExternalDocument)
        throw new CommandError(
          "rdb_unavailable",
          "External database reads are unavailable.",
          503,
        );
      try {
        const result = await registry.readExternalDocument(ctx, {
          cached: key ? { cache: externalCache, key, fresh } : undefined,
          rdb: source.external.id,
          sql: source.sql,
          query_id: input.query_id ?? randomUUID(),
          limit: 10000,
          ...(source.publishedPull && {
            publishedPull: { ...source.publishedPull, branch: source.branch },
          }),
          ...(source.deviceWork && { deviceWork: source.deviceWork }),
        });
        if (JSON.stringify(source) !== JSON.stringify(await resolve()))
          throw new CommandError("conflict", "The document has changed.", 409);
        return {
          sql: source.sql,
          databaseName: source.external.displayName,
          rdb: source.external.id,
          branch: source.branch,
          ...(source.deviceWork?.issueIdentifier && {
            issueIdentifier: source.deviceWork.issueIdentifier,
          }),
          columns: result.columns.map((c) => ({
            ...c,
            displayType: displayType(c.type),
          })),
          rows: result.rows,
          truncated: result.truncated,
          resultAt: result.resultAt ?? new Date().toISOString(),
        };
      } catch (error) {
        await resolve();
        throw documentQueryError(error);
      }
    }
    if (!runtime) {
      if (!(await available()))
        throw new CommandError(
          "sql_setup_required",
          "Database roles are required to run SQL or change the schema.",
          503,
        );
      throw new CommandError(
        "rdb_unavailable",
        "Database reads are unavailable during maintenance.",
        503,
      );
    }
    let cache = caches.get(runtime);
    if (!cache) {
      cache = new DocumentResultCache();
      caches.set(runtime, cache);
    }
    try {
      const result = await runtime.run(
        queryKey(ctx, input.query_id ?? randomUUID()),
        async (signal) => {
          const result = await executeBranchRead(
            ctx,
            runtime,
            overlay,
            source.changes,
            source.sql,
            10000,
            signal,
            key ? { cache, key, fresh } : undefined,
            "inputId" in input ? 0 : undefined,
          );
          return {
            sql: source.sql,
            rdb: source.rdb,
            branch: source.branch,
            ...(source.issueIdentifier
              ? { issueIdentifier: source.issueIdentifier }
              : {}),
            columns: result.columns.map((c) => ({
              ...c,
              displayType: displayType(c.type),
            })),
            rows: result.rows,
            truncated: result.truncated,
            resultAt: result.resultAt,
          };
        },
      );
      if (JSON.stringify(source) !== JSON.stringify(await resolve()))
        throw new CommandError("conflict", "The document has changed.", 409);
      return result;
    } catch (error) {
      await resolve();
      throw documentQueryError(error);
    }
  }
  registry.register(runDocQuery, read);
  registry.register(listDropdownOptions, async (input, ctx) => {
    const { rows, columns, truncated } = await read(input, ctx);
    const search = input.query?.toLowerCase();
    const options = [];
    for (const [text, display] of rows) {
      if (text == null) continue;
      const label = display ?? text;
      if (search && !label.toLowerCase().includes(search)) continue;
      const type = columns[0]?.type;
      const value =
        type === "boolean"
          ? text === "t"
          : type === "smallint" || type === "integer"
            ? Number(text)
            : text;
      options.push({ value, label });
    }
    return { options, truncated };
  });
}
