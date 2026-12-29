import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  compileDocumentQueryWithFiles,
  parseDocumentMetricBigValues,
  parseDocumentQueries,
} from "@work-system/markdown/document-queries";
import {
  runLocalDocumentMetric as metric,
  listLocalDocumentDropdownOptions as options,
  runLocalDocumentQuery as query,
  sharedSqlLimits,
} from "@work-system/protocol/doc-query";
import { pluginFileRevision } from "@work-system/protocol/plugins";
import { issueCommands } from "@work-system/protocol/projects";
import { rdbCommands } from "@work-system/protocol/rdb";
import { z } from "zod";
import { callCommand } from "../../api.ts";
import { dataRequestId } from "../../features/projects/data-apply.ts";
import { asText, digest, invalid, pathSchema, text } from "../files/access.ts";
import { read } from "../files/checkout.ts";
import { tabletRequest } from "../git/disk.ts";
import {
  active,
  conflict,
  type FileBinding,
  forbidden,
  inCheckout,
  serverViewId,
  type View,
  verify,
} from "./scope.ts";
import { tabletPluginSnapshot } from "./snapshot.ts";

const frame = pluginFileRevision
  .extend({ documentText: query.input.shape.documentText.optional() })
  .strict();
const readQuery = frame.extend(
  query.input.pick({ block: true, variables: true, fresh: true }).shape,
);
const readMetric = frame.extend(
  metric.input.pick({ metric: true, fresh: true }).shape,
);
const readOptions = frame.extend(
  options.input.pick({ inputId: true, query: true }).shape,
);
const snapshot = z.object({
  hash: z.hash("sha256"),
  changes: query.input.shape.local_changes,
});

async function dataSource(
  view: View,
  projectId: string,
  branchName: string,
  connection: string | undefined,
  pinned: boolean,
  signal?: AbortSignal,
) {
  const external = !!connection && connection !== "workspace";
  const { rdbs } = await callCommand(
    rdbCommands.list,
    external ? { includeExternal: true } : {},
    signal,
  );
  const db = rdbs.find((d) =>
    external ? d.name === connection : d.id === view.workspaceId,
  );
  if (!db || (!external && db.my_role === null)) throw forbidden();
  const issue =
    !pinned && branchName
      ? await callCommand(
          issueCommands.forBranch,
          { projectId, branch: branchName },
          signal,
        )
      : null;
  if (issue && (issue.projectId !== projectId || issue.branch !== branchName))
    throw conflict();
  const branch = issue?.threadId ?? "original";
  const rdb = db.id;
  if (!pinned && db.my_role !== null && tabletPluginSnapshot) {
    const data = snapshot.parse(
      await tabletPluginSnapshot(
        {
          rdb,
          branch,
          expectedMemberId: view.memberId,
          expectedWorkspaceId: view.workspaceId,
        },
        signal,
      ),
    );
    return { rdb, branch, hash: data.hash, local_changes: data.changes };
  }
  return { rdb, branch, hash: null, local_changes: [] };
}

export async function documentQuery(
  view: View,
  file: FileBinding,
  name: string,
  body: unknown,
  signal?: AbortSignal,
) {
  if (
    view.builtin !== "markdown" ||
    view.entrypoint !== "file" ||
    file !== view.file
  )
    throw forbidden();
  const args =
    name === "local.plugin.runDocumentQuery"
      ? readQuery.parse(body)
      : name === "local.plugin.runDocumentMetric"
        ? readMetric.parse(body)
        : readOptions.parse(body);
  const { etag, revision, documentText, ...action } = args;
  const definition =
    "block" in action ? query : "metric" in action ? metric : options;
  const observe = () =>
    inCheckout(view, file, false, signal, async (c) => {
      const grant = await verify(
        view,
        file,
        "read",
        signal,
        undefined,
        c,
        true,
      );
      if (
        view.etag !== etag ||
        (view.edit?.revision ?? view.revision) !== revision
      )
        throw conflict();
      const current = await read(c, file.path, file.ref);
      const saved = asText(file.path, current.bytes);
      if (
        current.etag !== etag ||
        current.bytes.length > 2 * 1024 ** 2 ||
        saved === null
      )
        throw conflict();
      const source = documentText ?? saved;
      if (view.edit) {
        if (
          !file.writable ||
          !grant.writable ||
          !c.repo.writable ||
          documentText === undefined ||
          bytesToHex(sha256(text.encode(source))) !== view.edit.digest
        )
          throw conflict();
      } else if (source !== saved) throw conflict();
      const parsed = parseDocumentQueries(source);
      const sharedFiles: { path: string; text: string }[] = [];
      let connection: string | undefined;
      if ("block" in action) {
        const block = parsed.byName.get(action.block);
        if (!block) throw conflict();
        connection = block.connection;
        let total = 0;
        await compileDocumentQueryWithFiles(
          parsed,
          action.block,
          action.variables ?? {},
          async (path) => {
            if (!pathSchema.safeParse(path).success || !path.endsWith(".sql"))
              throw invalid();
            const shared = await read(c, path, file.ref);
            const sql = asText(path, shared.bytes);
            total += shared.bytes.length;
            if (
              sql === null ||
              sharedFiles.length >= sharedSqlLimits.files ||
              sql.length > sharedSqlLimits.characters ||
              total > sharedSqlLimits.bytes
            )
              throw invalid();
            sharedFiles.push({ path, text: sql });
            return sql;
          },
        );
      } else if ("metric" in action) {
        if (
          file.ref ||
          !parseDocumentMetricBigValues(source).some(
            (v) => v.metric === action.metric,
          )
        )
          throw conflict();
      } else if (!parsed.dropdowns.some((d) => d.id === action.inputId))
        throw conflict();
      return { source, sharedFiles, connection, branchName: c.branch };
    });
  const state = async () => {
    const observed = await observe();
    const data = await dataSource(
      view,
      file.identity.projectId,
      observed.branchName,
      observed.connection,
      !!file.ref,
      signal,
    );
    active(view, signal);
    return { observed, data };
  };
  const first = await state();
  const { branch, local_changes, rdb } = first.data;
  const { source, sharedFiles } = first.observed;
  async function recheck() {
    if (digest([first]) !== digest([await state()])) throw conflict();
  }
  // Do not keep the project lock while SQL runs. Recheck the exact document,
  // declared shared files, data branch and changes even on query failure.
  try {
    const raw = await tabletRequest(
      "runtime",
      {
        name: definition.name,
        input: {
          viewId: serverViewId(view),
          uri: file.uri,
          revision: { etag, revision },
          documentText: source,
          query_id: dataRequestId(),
          branch,
          local_changes,
          ...action,
          ...(sharedFiles.length && { sharedFiles }),
        },
      },
      signal,
    );
    const value = definition.output.parse(raw);
    if ("branch" in value && value.branch !== branch) throw conflict();
    return definition === query ? { ...value, rdbId: rdb } : value;
  } finally {
    await recheck();
  }
}
