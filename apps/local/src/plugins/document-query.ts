import { isDeepStrictEqual } from "node:util";
import {
  compileDocumentQueryWithFiles,
  parseDocumentMetricBigValues,
  parseDocumentQueries,
} from "@work-system/markdown/document-queries";
import {
  listLocalDocumentDropdownOptions,
  runLocalDocumentMetric,
  runLocalDocumentQuery,
  sharedSqlLimits,
} from "@work-system/protocol/doc-query";
import { rdbCommands } from "@work-system/protocol/rdb";
import { z } from "zod";
import { deviceChangeSnapshot } from "../device-data-changes.ts";
import { LocalError } from "../http.ts";
import { postId } from "../post-id.ts";
import type { PrivateStore } from "../private-store.ts";
import { projectFileSource } from "../projects.ts";
import { listRunChanges } from "../run-data-read.ts";
import type { PluginFileScope } from "./file-scope.ts";
import { conflict } from "./file-transaction.ts";
import type { PluginFiles } from "./files.ts";

const input = runLocalDocumentQuery.input
  .pick({
    viewId: true,
    uri: true,
    block: true,
    variables: true,
    fresh: true,
  })
  .extend({
    etag: z.string().min(1),
    revision: z.int().nonnegative(),
    documentText: runLocalDocumentQuery.input.shape.documentText.optional(),
  })
  .strict();
const dropdownInput = input
  .omit({ block: true, variables: true, fresh: true })
  .extend(
    listLocalDocumentDropdownOptions.input.pick({ inputId: true, query: true })
      .shape,
  );
const metricInput = input
  .omit({ block: true, variables: true })
  .extend({ metric: runLocalDocumentMetric.input.shape.metric });
type FileFrame = Pick<
  z.infer<typeof input>,
  "viewId" | "uri" | "etag" | "revision" | "documentText"
>;
type Document = Awaited<ReturnType<PluginFiles["queryDocument"]>>;
const projectSql = z.object({
  path: z.string(),
  encoding: z.enum(["utf8", "base64"]),
  content: z.string(),
  source: z.string(),
  revision: z.string(),
});

async function readSharedSql(
  scope: PluginFileScope,
  viewId: string,
  doc: Document,
  path: string,
) {
  scope.check(viewId);
  const { m, root } = await scope.projects.resolve(doc.projectId);
  if (root !== doc.root) throw conflict();
  const source = projectFileSource(
    scope.projects.dir,
    m,
    root,
    path,
    doc.ref ? `ref:${doc.ref}` : doc.checkout,
  );
  let raw: unknown;
  try {
    raw = await scope.projects.command("local.files.read", {
      projectId: doc.projectId,
      path,
      ref: doc.ref,
    });
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      [
        "ENOENT",
        "EACCES",
        "EPERM",
        "ENOTDIR",
        "ELOOP",
        "invalid_path",
        "not_found",
        "ignored_file",
        "unsupported_file",
      ].includes(String(error.code))
    )
      return undefined;
    if (error instanceof LocalError) throw error;
    scope.signal.throwIfAborted();
    throw new LocalError(
      "unavailable",
      "Cannot read the shared query file.",
      503,
    );
  }
  scope.check(viewId);
  const file = projectSql.parse(raw);
  if (file.path !== path || file.source !== source) throw conflict();
  if (file.encoding !== "utf8" || file.content.includes("\0")) return undefined;
  return { path, text: file.content, revision: file.revision };
}

async function observeFile(
  request: FileFrame,
  files: PluginFiles,
  scope: PluginFileScope,
  store: PrivateStore,
  options: { workingCopyOnly?: boolean; block?: string } = {},
) {
  const { viewId, uri, etag, revision } = request;
  const checkFrame = () => {
    scope.check(viewId);
    scope.installedQueryFile?.(viewId, uri);
  };
  const state = async () => {
    const binding = await scope.queryFile(viewId, uri);
    if (binding.ref && options.workingCopyOnly)
      throw new LocalError("forbidden", "Choose a working Markdown File.", 403);
    const doc = await files.queryDocument(request);
    if (
      doc.projectId !== binding.projectId ||
      doc.workspaceId !== binding.workspaceId ||
      doc.ref !== (binding.ref ?? null)
    )
      throw conflict();
    const connection = options.block
      ? parseDocumentQueries(doc.text).byName.get(options.block)?.connection
      : undefined;
    const external = connection !== undefined && connection !== "workspace";
    let rdb = binding.workspaceId;
    let canReadLocal = true;
    if (binding.ref || external) {
      const { rdbs } = rdbCommands.list.output.parse(
        await scope.post(
          rdbCommands.list.name,
          external ? { includeExternal: true } : {},
        ),
      );
      const database = rdbs.find((entry) =>
        external ? entry.name === connection : entry.id === binding.workspaceId,
      );
      if (!database && external)
        throw new LocalError(
          "not_found",
          "Database not found or you don't have access.",
          404,
        );
      if (!database)
        throw new LocalError(
          "forbidden",
          "This database is no longer visible.",
          403,
        );
      rdb = database.id;
      canReadLocal = database.my_role !== null;
    }
    const data = binding.ref
      ? { branch: "original", changes: [], hash: null }
      : await listRunChanges(
          store,
          scope.projects,
          scope.member,
          binding.workspaceId,
          { projectId: binding.projectId },
          { rdb },
          (name, body) => scope.post(name, body),
          scope.signal,
          external ? "visible-online" : "private-online",
        );
    checkFrame();
    if (
      canReadLocal &&
      data.hash !== null &&
      deviceChangeSnapshot(store.db, {
        rdb,
        branch: data.branch,
        expectedMemberId: scope.member,
        expectedWorkspaceId: binding.workspaceId,
      }).hash !== data.hash
    )
      throw conflict();
    return { doc, data, device: binding.device, rdb };
  };
  const first = await state();
  return {
    doc: first.doc,
    rdb: first.rdb,
    body: {
      ...first.device,
      viewId,
      uri,
      query_id: postId(),
      revision: { etag, revision },
      documentText: first.doc.text,
      branch: first.data.branch,
      local_changes: first.data.changes,
    },
    signal: AbortSignal.any([scope.signal, AbortSignal.timeout(35000)]),
    async recheck() {
      const current = await state();
      if (
        current.rdb !== first.rdb ||
        current.data.branch !== first.data.branch ||
        current.data.hash !== first.data.hash ||
        !isDeepStrictEqual(first.doc, current.doc)
      )
        throw conflict();
      checkFrame();
    },
  };
}

export async function listDocumentDropdownOptions(
  raw: unknown,
  files: PluginFiles,
  scope: PluginFileScope,
  store: PrivateStore,
) {
  const request = dropdownInput.parse(raw);
  const frame = await observeFile(request, files, scope, store);
  if (
    !parseDocumentQueries(frame.doc.text).dropdowns.some(
      (d) => d.id === request.inputId,
    )
  )
    throw conflict();
  try {
    const value = await scope.post(
      listLocalDocumentDropdownOptions.name,
      { ...frame.body, inputId: request.inputId, query: request.query },
      frame.signal,
    );
    return listLocalDocumentDropdownOptions.output.parse(value);
  } finally {
    await frame.recheck();
  }
}

export async function runDocumentMetric(
  raw: unknown,
  files: PluginFiles,
  scope: PluginFileScope,
  store: PrivateStore,
) {
  const request = metricInput.parse(raw);
  const frame = await observeFile(request, files, scope, store, {
    workingCopyOnly: true,
  });
  if (
    !parseDocumentMetricBigValues(frame.doc.text).some(
      ({ metric }) => metric === request.metric,
    )
  )
    throw conflict();
  try {
    const response = await scope.post(
      runLocalDocumentMetric.name,
      { ...frame.body, metric: request.metric, fresh: request.fresh },
      frame.signal,
    );
    const result = runLocalDocumentMetric.output.parse(response);
    if (result.branch !== frame.body.branch) throw conflict();
    return result;
  } finally {
    await frame.recheck();
  }
}

export async function runDocumentQuery(
  raw: unknown,
  files: PluginFiles,
  scope: PluginFileScope,
  store: PrivateStore,
) {
  const request = input.parse(raw);
  const { viewId, block, variables, fresh } = request;
  const frame = await observeFile(request, files, scope, store, { block });
  const shared: { path: string; text: string; revision: string }[] = [];
  let sharedBytes = 0;
  const parsed = parseDocumentQueries(frame.doc.text);
  if (!parsed.byName.has(block)) throw conflict();
  try {
    await compileDocumentQueryWithFiles(
      parsed,
      block,
      variables ?? {},
      async (path) => {
        const file = await readSharedSql(scope, viewId, frame.doc, path);
        if (file) {
          sharedBytes += Buffer.byteLength(file.text);
          if (
            shared.length >= sharedSqlLimits.files ||
            file.text.length > sharedSqlLimits.characters ||
            sharedBytes > sharedSqlLimits.bytes
          )
            throw new LocalError(
              "invalid_input",
              "The shared queries exceed the request limit.",
            );
          shared.push(file);
        }
        return file?.text;
      },
    );
  } catch (error) {
    if (error instanceof LocalError) throw error;
    scope.signal.throwIfAborted();
    throw new LocalError(
      "invalid_input",
      error instanceof Error ? error.message : "Invalid document query.",
    );
  }
  const recheck = async () => {
    for (const file of shared) {
      const current = await readSharedSql(scope, viewId, frame.doc, file.path);
      if (current?.revision !== file.revision) throw conflict();
    }
    await frame.recheck();
  };
  if (shared.length) await recheck();
  let response: unknown;
  try {
    response = await scope.post(
      runLocalDocumentQuery.name,
      {
        ...frame.body,
        block,
        ...(shared.length > 0 && {
          sharedFiles: shared.map(({ path, text }) => ({
            path,
            text,
          })),
        }),
        ...(variables && { variables }),
        ...(fresh !== undefined && { fresh }),
      },
      frame.signal,
    );
  } finally {
    // SQL errors can also contain document data. Check the frame on either outcome.
    await recheck();
  }
  const result = runLocalDocumentQuery.output.parse(response);
  if (result.branch !== frame.body.branch) throw conflict();
  return { ...result, rdbId: frame.rdb };
}
