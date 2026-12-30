import type { CommandDefinition } from "@work-system/protocol/command";
import {
  conversationCommands,
  conversationThread,
} from "@work-system/protocol/conversations";
import {
  dataChannelAddress,
  dataChannelCommands,
  tableChannelAddress,
} from "@work-system/protocol/data-channels";
import { dataHistoryCommands } from "@work-system/protocol/data-history";
import { dataChange } from "@work-system/protocol/data-pulls";
import { listEntities } from "@work-system/protocol/entities";
import { fileCommentCommands } from "@work-system/protocol/file-comments";
import { getMetricView } from "@work-system/protocol/metrics";
import { pluginOpenInput } from "@work-system/protocol/plugins";
import {
  issueCommands,
  project,
  pullCommands,
  relativeFilePath,
  selectedFileMention,
} from "@work-system/protocol/projects";
import { type RdbSummary, rdbCommands } from "@work-system/protocol/rdb";
import {
  type OriginalTableDescription,
  schemaCommands,
  tableCommands,
} from "@work-system/protocol/rdb-structure";
import { searchCommands } from "@work-system/protocol/search";
import { z } from "zod";
import { CommandError, requestCommand } from "./api.ts";
import type { Session } from "./feature.ts";
import { localPosts } from "./features/conversations/local-posts.ts";
import {
  hasLocalRuntime,
  hasProjectRuntime,
  LocalCommandError,
  localCommand,
} from "./features/local/client.ts";
import { readFileTypes } from "./features/local/dev-file-types.ts";
import { appLocation, readPendingApp } from "./features/plugins/app-address.ts";
import { pluginCommentOrigin } from "./features/plugins/comment-origin.ts";
import { decodePlugin } from "./features/plugins/location.ts";
import { resolveAppliedStructureAddress } from "./features/structured-data/applied-structure-address.ts";
import {
  branchSchemaName,
  branchTableName,
  originalSchemaName,
  originalTableName,
} from "./features/structured-data/branch-names.ts";
import { readSelectedBranch } from "./features/structured-data/branch-selection.ts";
import { readWorkspaceCatalog } from "./features/structured-data/catalog-read.ts";
import { deviceSchemas } from "./features/structured-data/created-schema.ts";
import { findCreatedTable } from "./features/structured-data/created-table.ts";
import { listVisibleDatabases } from "./features/structured-data/database-list.ts";
import {
  deviceScope,
  deviceSnapshot,
} from "./features/structured-data/device-edits.ts";
import {
  isRetainedThread,
  issueAtAddress,
} from "./features/structured-data/issue-address.ts";
import {
  readChangesAddress,
  readEntityAddress,
  readEntityRowAddress,
  readMetricViewAddress,
  readMetricViewCommentsAddress,
  readRetainedAddress,
  readSchemaAddress,
  readSchemaCommentsAddress,
  readTableAddress,
  readTableCommentsAddress,
  readTableHistoryAddress,
  schemaLocation,
  tableLocation,
} from "./features/structured-data/location.ts";
import { readPublishedStructure } from "./features/structured-data/read-published-structure.ts";
import {
  matchesRowKey,
  rowKeyFilters,
  rowLinkLookupColumns,
} from "./features/structured-data/row-anchor.ts";
import { readSqlEditorAddress } from "./features/structured-data/sql-editor-location.ts";
import { fileCompareAddressOf } from "./file-route.ts";
import type { HistoryTarget, HistoryUpdate } from "./history-access.ts";
import { isIPad } from "./ipad/platform.ts";
import { searchReplyThread } from "./thread-tab-author.ts";

const source = z.enum(["dev", "installed"]);
const id = z.string().min(1).max(180);
const pathOrRoot = z.union([relativeFilePath, z.literal("")]);
const file = z.object({
  projectId: id,
  path: pathOrRoot.optional(),
  folder: pathOrRoot.optional(),
  ref: pluginOpenInput.shape.ref,
  refOrigin: pluginOpenInput.shape.refOrigin,
});
const commentFile = file.extend({
  path: relativeFilePath,
  fileSource: z.enum(["local", "remote"]).optional(),
  workingCopy: z.boolean().optional(),
  pluginOrigin: pluginCommentOrigin.optional(),
  movedChannel: z.object({ id, path: relativeFilePath }).optional(),
});
const pathInfo = z.object({
  kind: z.enum(["file", "folder", "missing", "unknown"]),
  branch: z.string(),
});
type FileId = z.output<typeof file>;
type FileKind = "file" | "fileComments" | "project-files";
type EntityKind =
  | "project"
  | "channel"
  | "thread"
  | "issue"
  | "pull-request"
  | "attachment";
type RemoteLocation =
  | { kind: EntityKind; id: string; replyId?: string }
  | (Pick<FileId, "projectId" | "ref" | "refOrigin"> & {
      kind: FileKind;
      path: string;
    });
type RemoteCheck = { location: RemoteLocation; targets: HistoryTarget[] };
type Resolution = RemoteLocation | boolean;
type Rpc = (
  name: string,
  input: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<unknown>;
const retainedPost = z.object({
  thread: conversationThread.pick({ id: true, isIssue: true, deletedAt: true }),
});
const attachment = z.object({
  attachmentId: z.uuid(),
  attachmentSource: z.enum(["local", "remote"]).optional(),
});
const localThread = z.object({
  ownerId: z.string(),
  thread: z.object({ id: z.string() }),
  rootSynced: z.boolean(),
  sync: z.object({ state: z.string() }).nullish(),
});
const pluginList = z.object({
  plugins: z.array(z.object({ id: z.string(), name: z.string().optional() })),
});
const tree = z.object({
  paths: z.array(z.string()),
  headSha: pluginOpenInput.shape.ref.nullable(),
});
const repositoryAddress = z.strictObject({ projectId: z.uuid() });
const repositoryAccess = project.pick({ id: true, role: true, access: true });
const mentionAddress = selectedFileMention.omit({ ordinal: true });
const mentionPost = z.object({
  thread: z.object({
    id,
    deletedAt: z.string().nullable(),
    agentPostKind: z.string().nullable(),
    file_mentions: z.array(selectedFileMention).optional(),
  }),
});
function parseId(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}
const defaults = {
  remote: requestCommand,
  local: localCommand,
  desktop: hasLocalRuntime,
  project: hasProjectRuntime,
  posts: localPosts,
};

/** Send only server locations and report the verdicts that could be established. */
export async function checkHistoryLocations(
  session: Session,
  targets: readonly HistoryTarget[],
  signal: AbortSignal,
  apply: (
    targets: HistoryTarget[],
    readable: boolean[],
    updates?: ReadonlyMap<HistoryTarget, HistoryUpdate>,
  ) => void,
  io: {
    remote: Rpc;
    local: Rpc;
    desktop: () => boolean;
    project?: () => boolean;
    posts: typeof localPosts;
  } = defaults,
  onOriginalTable?: (
    target: HistoryTarget,
    databases: { rdbs: RdbSummary[] },
    rdb: string,
    description: OriginalTableDescription,
  ) => void,
) {
  // iPad owns a checkout and data journal without a desktop Agent or dev plugins.
  const tablet = isIPad();
  const desktop = !tablet && io.desktop();
  const projectRuntime = io.project?.() ?? desktop;
  const scope = {
    expectedMemberId: session.member.id,
    expectedWorkspaceId: session.workspace.id,
  };
  const local = (name: string, input: Record<string, unknown>) =>
    io.local(name, { ...input, ...scope }, signal);
  async function command<I extends z.ZodType, O extends z.ZodType>(
    definition: CommandDefinition<I, O>,
    input: z.input<I>,
  ) {
    return definition.output.parse(
      await io.remote(
        definition.name,
        z.record(z.string(), z.unknown()).parse(definition.input.parse(input)),
        signal,
      ),
    );
  }
  function describeTable(rdb: string, schema: string, table: string) {
    const read = () => command(tableCommands.describe, { rdb, schema, table });
    return rdb === session.workspace.id
      ? readWorkspaceCatalog(signal, read)
      : read();
  }
  const updates = new Map<HistoryTarget, HistoryUpdate>();
  const appliedPages = new Map<
    string,
    Promise<z.output<typeof dataHistoryCommands.list.output>>
  >();
  const structures = new Map<string, Promise<z.output<typeof dataChange>[]>>();
  function branchStructure(rdb: string, branch: string, readDevice: boolean) {
    const key = JSON.stringify([rdb, branch, readDevice]);
    let changes = structures.get(key);
    if (!changes) {
      changes = (async () => {
        const own = readDevice
          ? z
              .object({ changes: z.array(dataChange) })
              .parse(await local("local.data.getChanges", { rdb, branch }))
              .changes
          : [];
        if (branch === "original") return own;
        const pulls = await command(pullCommands.list, {
          issueId: branch,
          includeDataPull: true,
        });
        const pull = pulls.dataPull;
        if (!pull) return own;
        const published = await readPublishedStructure(
          command,
          rdb,
          pull.threadId,
          signal,
        );
        const ids = new Set(own.map(({ id }) => id));
        return [...published.filter(({ id }) => !ids.has(id)), ...own];
      })();
      structures.set(key, changes);
    }
    return changes;
  }
  let selectedBranch: Promise<string> | undefined;
  function readableSelectedBranch() {
    selectedBranch ??= (async () => {
      const selected = readSelectedBranch(session);
      if (selected === "original") return selected;
      try {
        await command(issueCommands.get, { threadId: selected });
        return selected;
      } catch (error) {
        if (error instanceof CommandError && [403, 404].includes(error.status))
          return "original";
        throw error;
      }
    })();
    return selectedBranch;
  }
  // Per check only. A local file may establish an empty discussion on this device.
  let readableDatabases: Promise<{ rdbs: RdbSummary[] }> | undefined;
  const schemas = new Map<string, Promise<Set<string>>>();
  async function readableDatabaseInfo(name: string) {
    readableDatabases ??= listVisibleDatabases((input) =>
      readWorkspaceCatalog(signal, () =>
        io.remote(rdbCommands.list.name, input, signal),
      ),
    ).then((value) => rdbCommands.list.output.parse(value));
    return (await readableDatabases).rdbs.find(
      (database) => database.name === name,
    );
  }
  async function readableDatabase(name: string) {
    return (await readableDatabaseInfo(name))?.id;
  }
  const workingComments = new Set<string>();
  const trees = new Map<string, Promise<z.output<typeof tree> | undefined>>();
  const catalogs = new Map<
    z.output<typeof source>,
    Promise<z.output<typeof pluginList>["plugins"]>
  >();
  const mentionPosts = new Map<string, Promise<z.output<typeof mentionPost>>>();
  let drafts: Promise<Set<string>> | undefined;
  function knownDrafts() {
    drafts ??= io
      .posts(session)
      .then(
        (rows) =>
          new Set(
            rows
              .filter(
                (row) => row.visibility === "private" && row.state !== "synced",
              )
              .map((row) => row.id),
          ),
      );
    return drafts;
  }
  function pluginRows(src: z.output<typeof source>) {
    let rows = catalogs.get(src);
    if (!rows) {
      const result =
        src === "dev"
          ? desktop
            ? local("local.plugin.listDev", { recheck: true })
            : Promise.resolve({ plugins: [] })
          : io.remote("plugin.list", {}, signal);
      rows = result.then((value) => pluginList.parse(value).plugins);
      catalogs.set(src, rows);
    }
    return rows;
  }
  async function hasPlugin(src: z.output<typeof source>, pluginId: string) {
    return (await pluginRows(src)).some((row) => row.id === pluginId);
  }
  function localTree(projectId: string) {
    let paths = trees.get(projectId);
    if (!paths) {
      paths = local("local.files.listTree", { projectId })
        .then((value) => tree.parse(value))
        .catch((error) => {
          if (
            error instanceof LocalCommandError &&
            error.code === "not_connected"
          )
            return undefined;
          throw error;
        });
      trees.set(projectId, paths);
    }
    return paths;
  }
  async function fileLocation(
    kind: FileKind,
    data: FileId,
    binding?: "local" | "remote",
  ): Promise<Resolution> {
    const { projectId, ref, refOrigin } = data;
    const path = data.path || data.folder || "";
    if ((refOrigin && !ref) || (!path && kind !== "project-files"))
      return false;
    // A single Deleted side opens a File of its own (07 CF-21). Its title can
    // be restored only on the linked device while that commit is still HEAD.
    if (ref && refOrigin?.kind === "local-head") {
      if (!projectRuntime || binding === "remote" || kind !== "file" || !path)
        return false;
      if ((await localTree(projectId))?.headSha !== ref) return false;
      await local("local.files.info", { projectId, path, ref });
      const access = repositoryAccess.parse(
        await io.remote("projects.get", { projectId }, signal),
      );
      return (
        access.id === projectId && !!access.role && access.access === "granted"
      );
    }
    if (!ref && kind !== "fileComments" && binding !== "remote") {
      const paths = projectRuntime
        ? (await localTree(projectId))?.paths
        : undefined;
      if (paths) {
        if (path && !paths.some((p) => p === path || p.startsWith(`${path}/`)))
          return false;
        return { kind: "project", id: projectId };
      }
      if (binding === "local") return false;
    }
    return {
      kind,
      projectId,
      path,
      ...(ref && { ref }),
      ...(refOrigin && { refOrigin }),
    };
  }
  async function checkWorkingComment(projectId: string, path: string) {
    try {
      // fileChannel.get grants access to the address even before its first visible post.
      fileCommentCommands.get.output.parse(
        await io.remote("fileChannel.get", { projectId, path }, signal),
      );
      signal.throwIfAborted();
      const inspect = async (required?: readonly (readonly string[])[]) =>
        pathInfo.parse(
          await local("local.files.pathInfo", {
            projectId,
            path,
            ...(required && { required }),
          }),
        );
      const info = await inspect();
      if (!info.branch || info.kind !== "folder")
        return !!info.branch && info.kind === "file";
      const { types } = await readFileTypes(
        projectId,
        signal,
        session.member.id,
      );
      const required = types
        .filter(
          (type) =>
            type.kind === "folder" &&
            path.toLowerCase().endsWith(`.${type.extension}`),
        )
        .map((type) => type.required);
      if (!required.length) return false;
      const checked = await inspect(required);
      return info.branch === checked.branch && checked.kind === "file";
    } catch (error) {
      signal.throwIfAborted();
      if (
        error instanceof CommandError &&
        [401, 403, 404].includes(error.status)
      )
        return false;
      if (
        error instanceof LocalCommandError &&
        [
          "not_connected",
          "folder_missing",
          "not_found",
          "forbidden",
          "wrong_account",
          "wrong_workspace",
          "ignored_file",
          "unknown_command",
          "command_not_found",
        ].includes(error.code)
      )
        return false;
      return undefined;
    }
  }
  async function resolve(target: HistoryTarget): Promise<Resolution> {
    const { kind, id: key, replyId, selectedFileMention: from } = target;
    if (from) {
      const address = mentionAddress.safeParse(parseId(key)).data;
      if (
        kind !== "file" ||
        !address ||
        replyId ||
        !id.safeParse(from.threadId).success
      )
        return false;
      let response = mentionPosts.get(from.threadId);
      if (!response) {
        response = io
          .remote("thread.get", { threadId: from.threadId }, signal)
          .then((value) => mentionPost.parse(value));
        mentionPosts.set(from.threadId, response);
      }
      const { thread } = await response;
      return (
        thread.id === from.threadId &&
        thread.deletedAt === null &&
        thread.agentPostKind !== "answer" &&
        !!thread.file_mentions?.some(
          (mention) =>
            mention.ordinal === from.ordinal &&
            mention.projectId === address.projectId &&
            mention.path === address.path &&
            mention.line === address.line,
        )
      );
    }
    if (replyId !== undefined && !id.safeParse(replyId).success) return false;
    const anchor = replyId ? { replyId } : {};
    switch (kind) {
      case "database-settings":
      case "database":
        return !!(await readableDatabase(key));
      case "database-sql-editor": {
        const address = readSqlEditorAddress(key);
        if (!address) return false;
        const databases = await readableDatabaseInfo(address[0]);
        if (databases) return true;
        return (
          (await readableDatabases)?.rdbs.some(
            (database) => database.id === address[0],
          ) ?? false
        );
      }
      case "database-local-changes": {
        const retained = readRetainedAddress(key);
        const address = readChangesAddress(key) ?? retained;
        if (!address) return false;
        const rdbId = await readableDatabase(address[0]);
        if (!rdbId) return false;
        const db = rdbCommands.get.output.parse(
          await io.remote(rdbCommands.get.name, { rdbId }, signal),
        );
        if (!db.my_role) return false;
        if (retained) {
          if (!projectRuntime) return false;
          const branch = retained[1].threadId;
          const { thread } = retainedPost.parse(
            await io.remote(
              conversationCommands.getThread.name,
              { threadId: branch },
              signal,
            ),
          );
          if (!isRetainedThread(thread, branch)) return false;
          const snapshot = z
            .object({ changes: z.array(z.object({ recordedBy: z.string() })) })
            .parse(
              await local("local.data.getChanges", { rdb: rdbId, branch }),
            );
          return (
            snapshot.changes.some(
              (c) => c.recordedBy === session.member.id,
            ) && { kind: "thread", id: branch }
          );
        }
        if (typeof address[1] !== "string") return false;
        if (address[1] === "original") return true;
        const threadId = await issueAtAddress(address[1], (input) =>
          io.remote(searchCommands.threads.name, input, signal),
        );
        return threadId ? { kind: "issue", id: threadId } : false;
      }
      case "database-metrics":
        return !!key && !!(await readableDatabase(key));
      case "database-entities":
      case "database-entity": {
        const address =
          kind === "database-entity" ? readEntityAddress(key) : undefined;
        const database = kind === "database-entity" ? address?.[0] : key;
        if (!database) return false;
        const db = await readableDatabaseInfo(database);
        if (!db) return false;
        // The definition address has no branch. Its screen reads the selected one,
        // where an Issue's Entity may exist only in this device's changes (08 DV-01, DV-05).
        const branch =
          kind === "database-entity" ? readSelectedBranch(session) : "original";
        const snapshot =
          branch !== "original" && db.my_role && projectRuntime
            ? await deviceSnapshot(
                deviceScope(session, db.id, branch),
                (command, input) => io.local(command, input, signal),
              )
            : undefined;
        const { entities } = listEntities.output.parse(
          await io.remote(
            listEntities.name,
            branch === "original"
              ? { rdb: db.id }
              : {
                  rdb: db.id,
                  branch,
                  local_changes: snapshot?.changes ?? [],
                },
            signal,
          ),
        );
        return (
          kind === "database-entities" ||
          entities.some((entity) => entity.name === address?.[1])
        );
      }
      case "database-entity-row": {
        const address = readEntityRowAddress(key);
        if (!address) return false;
        const db = await readableDatabaseInfo(address.database);
        if (!db) return false;
        const issue = address.branch
          ? await issueAtAddress(address.branch, (input) =>
              io.remote(searchCommands.threads.name, input, signal),
            )
          : undefined;
        if (address.branch && !issue) return false;
        // An Issue's Entity may exist only in this device's changes (08 DV-01, DV-05).
        const snapshot =
          issue && db.my_role && projectRuntime
            ? await deviceSnapshot(
                deviceScope(session, db.id, issue),
                (command, input) => io.local(command, input, signal),
              )
            : undefined;
        const { entities } = listEntities.output.parse(
          await io.remote(
            listEntities.name,
            issue
              ? {
                  rdb: db.id,
                  branch: issue,
                  local_changes: snapshot?.changes ?? [],
                }
              : { rdb: db.id },
            signal,
          ),
        );
        if (
          !entities.some(
            (entity) =>
              entity.name === address.entity &&
              (!address.entityId || entity.id === address.entityId),
          )
        )
          return false;
        return issue ? { kind: "issue", id: issue } : true;
      }
      case "database-metric-view": {
        const address = readMetricViewAddress(key);
        if (!address) return false;
        const [database, name, branch] = address;
        const db = await readableDatabaseInfo(database);
        if (!db) return false;
        const issue = branch
          ? await issueAtAddress(branch, (input) =>
              io.remote(searchCommands.threads.name, input, signal),
            )
          : undefined;
        if (branch && !issue) return false;
        const snapshot =
          issue && db.my_role && projectRuntime
            ? await deviceSnapshot(
                deviceScope(session, db.id, issue),
                (command, input) => io.local(command, input, signal),
              )
            : undefined;
        getMetricView.output.parse(
          await io.remote(
            getMetricView.name,
            {
              rdb: db.id,
              name,
              branch: issue ?? "original",
              local_changes: snapshot?.changes ?? [],
            },
            signal,
          ),
        );
        return issue ? { kind: "issue", id: issue } : true;
      }
      case "database-metric-view-comments":
      case "database-comments":
      case "database-schema-comments": {
        const address =
          kind === "database-comments"
            ? key
              ? ([key] as const)
              : undefined
            : kind === "database-metric-view-comments"
              ? readMetricViewCommentsAddress(key)
              : readSchemaCommentsAddress(key);
        if (!address) return false;
        const [name, targetName] = address;
        const rdb = await readableDatabase(name);
        if (!rdb) return false;
        const target = dataChannelAddress.safeParse(
          kind === "database-metric-view-comments"
            ? { rdb, metric_view: targetName }
            : targetName === undefined
              ? { rdb }
              : { rdb, schema: targetName },
        );
        if (!target.success) return false;
        dataChannelCommands.get.output.parse(
          await io.remote(dataChannelCommands.get.name, target.data, signal),
        );
        return true;
      }
      case "database-table-comments": {
        const address = readTableCommentsAddress(key);
        if (!address) return false;
        const [name, schema, table] = address;
        const rdb = await readableDatabase(name);
        if (!rdb) return false;
        const target = tableChannelAddress.safeParse({ rdb, schema, table });
        if (!target.success) return false;
        dataChannelCommands.get.output.parse(
          await io.remote(dataChannelCommands.get.name, target.data, signal),
        );
        return true;
      }
      case "database-table-history": {
        const address = readTableHistoryAddress(key);
        if (!address) return false;
        const [name, schema, table] = address;
        const db = await readableDatabaseInfo(name);
        if (!db) return false;
        const rdb = db.id;
        // The schema listing can retain a dropped or renamed relation until refresh.
        try {
          const detail = await describeTable(rdb, schema, table);
          return detail.schema === schema && detail.name === table;
        } catch (error) {
          if (
            db.kind !== "postgres" ||
            !(error instanceof CommandError) ||
            error.status !== 404
          )
            throw error;
          const page = await command(dataHistoryCommands.list, {
            rdb,
            schema,
            table,
          });
          return page.items.length > 0;
        }
      }
      case "database-table": {
        const address = readTableAddress(key);
        if (!address) return false;
        const { database: name, schema, table, row, branch } = address;
        const db = await readableDatabaseInfo(name);
        if (!db) return false;
        const rdb = db.id;
        const branchThreadId = branch
          ? await issueAtAddress(branch, (input) =>
              io.remote(searchCommands.threads.name, input, signal),
            )
          : undefined;
        if (branch && !branchThreadId) return false;
        const builtin = rdb === session.workspace.id;
        const describe = async (schema: string, table: string) => {
          const detail = await describeTable(rdb, schema, table);
          return detail.schema === schema && detail.name === table
            ? detail
            : undefined;
        };
        const externalTable = db.kind === "postgres" && !row && !branch;
        const useDevice = builtin && !!db.my_role && projectRuntime;
        const changes =
          builtin && (branchThreadId || useDevice)
            ? await branchStructure(
                rdb,
                branchThreadId ?? (await readableSelectedBranch()),
                useDevice,
              )
            : [];
        const canonical = originalTableName(changes, rdb, address);
        let original = canonical;
        let detail = await describe(original.schema, original.table).catch(
          (error: unknown) => {
            if (
              !(error instanceof CommandError) ||
              error.status !== 404 ||
              (!builtin && !externalTable)
            )
              throw error;
            return undefined;
          },
        );
        if (
          detail &&
          !row &&
          !branch &&
          !changes.length &&
          readableDatabases &&
          onOriginalTable
        ) {
          const databases = await readableDatabases;
          signal.throwIfAborted();
          onOriginalTable(target, databases, rdb, detail);
        }
        if (!detail && !row) {
          detail = findCreatedTable(changes, { rdb, schema, table })?.detail;
        }
        if (!detail && (builtin || externalTable)) {
          const applied = await resolveAppliedStructureAddress(
            command,
            rdb,
            original,
            signal,
            appliedPages,
          );
          if (applied === null) {
            if (row) return false;
            updates.set(target, { deleted: true });
            return branchThreadId
              ? { kind: "issue", id: branchThreadId }
              : true;
          }
          if (!applied?.table) return false;
          original = { schema: applied.schema, table: applied.table };
          detail = await describe(original.schema, original.table);
        }
        if (!detail) return false;
        const shown = branchTableName(changes, rdb, original);
        if (!shown) {
          if (row) return false;
          updates.set(target, { deleted: true });
          return branchThreadId ? { kind: "issue", id: branchThreadId } : true;
        }
        if (shown.schema !== schema || shown.table !== table) {
          updates.set(target, {
            location: {
              ...tableLocation(name, shown.schema, shown.table, address),
              title: shown.table,
            },
          });
        }
        if (!row)
          return branchThreadId ? { kind: "issue", id: branchThreadId } : true;
        const lookupColumns = rowLinkLookupColumns(detail);
        if (!lookupColumns || lookupColumns.length !== row.length) return false;
        let localChanges: unknown[] = [];
        if (branchThreadId && db.my_role && projectRuntime) {
          const snapshot = z.object({ changes: z.array(z.unknown()) }).parse(
            await local("local.data.getChanges", {
              rdb,
              branch: branchThreadId,
            }),
          );
          localChanges = snapshot.changes;
        }
        try {
          const page = tableCommands.rows.output.parse(
            await io.remote(
              tableCommands.rows.name,
              {
                rdb,
                schema: branchThreadId ? shown.schema : original.schema,
                table: branchThreadId ? shown.table : original.table,
                filters: rowKeyFilters(lookupColumns, row).map(
                  ({ column, operator, value }) => ({
                    column,
                    operator,
                    value,
                  }),
                ),
                limit: 2,
                ...(branchThreadId
                  ? { branch: branchThreadId, local_changes: localChanges }
                  : {}),
              },
              signal,
            ),
          );
          return page.rows.some((item) =>
            matchesRowKey(item, lookupColumns, row),
          );
        } catch (error) {
          if (
            error instanceof CommandError &&
            error.code === "invalid_input" &&
            error.message ===
              "The comparison or sort is not valid for this column type."
          )
            return false;
          throw error;
        }
      }
      case "database-schema": {
        const address = readSchemaAddress(key);
        if (!address) return false;
        const [name, schema, branch] = address;
        const db = await readableDatabaseInfo(name);
        if (!db) return false;
        const rdb = db.id;
        const issue = branch
          ? await issueAtAddress(branch, (input) =>
              io.remote(searchCommands.threads.name, input, signal),
            )
          : undefined;
        if (branch && !issue) return false;
        let names = schemas.get(rdb);
        if (!names) {
          names = io
            .remote(schemaCommands.list.name, { rdb }, signal)
            .then(
              (value) =>
                new Set(
                  schemaCommands.list.output
                    .parse(value)
                    .schemas.map((row) => row.name),
                ),
            );
          schemas.set(rdb, names);
        }
        const original = await names;
        const builtin = rdb === session.workspace.id;
        const useDevice = builtin && !!db.my_role && projectRuntime;
        const changes =
          builtin && (issue || useDevice)
            ? await branchStructure(
                rdb,
                issue ?? (await readableSelectedBranch()),
                useDevice,
              )
            : [];
        let canonical = originalSchemaName(changes, rdb, schema);
        if (
          !original.has(canonical) &&
          !deviceSchemas(changes, rdb).has(schema)
        ) {
          if (!builtin) return false;
          const applied = await resolveAppliedStructureAddress(
            command,
            rdb,
            { schema: canonical },
            signal,
            appliedPages,
          );
          if (applied === null) {
            updates.set(target, { deleted: true });
            return issue ? { kind: "issue", id: issue } : true;
          }
          if (!applied || !original.has(applied.schema)) return false;
          canonical = applied.schema;
        }
        const shown = branchSchemaName(changes, rdb, canonical);
        if (shown && shown !== schema) {
          updates.set(target, {
            location: { ...schemaLocation(name, shown, branch), title: shown },
          });
        }
        return issue ? { kind: "issue", id: issue } : true;
      }
      case "project":
      case "channel":
      case "issue":
      case "pull-request":
        return id.safeParse(key).success && { kind, id: key, ...anchor };
      case "search-reply": {
        const reply = searchReplyThread(key);
        return reply
          ? { kind: "thread", id: reply.parentId, replyId: reply.replyId }
          : false;
      }
      case "thread":
        if (!id.safeParse(key).success) return false;
        if ((await knownDrafts()).has(key)) return !replyId || replyId === key;
        return { kind, id: key, ...anchor };
      case "pull-conflicts":
        return id.safeParse(key).success && { kind: "pull-request", id: key };
      case "ipad-repository": {
        const address = repositoryAddress.safeParse(parseId(key)).data;
        return (
          tablet && !!address && { kind: "project", id: address.projectId }
        );
      }
      case "project-issues":
        return id.safeParse(key).success && { kind: "project", id: key };
      case "local-agent-cached":
      case "local-agent-thread": {
        // The tablet can only restore a server-visible post and its exact reply.
        // Never use an unsynced private draft as proof of an Agent thread.
        if (tablet || (desktop && kind === "local-agent-cached"))
          return (
            id.safeParse(key).success && { kind: "thread", id: key, ...anchor }
          );
        if (!desktop) return false;
        const row = localThread.parse(
          await local("local.agent.read", { threadId: key }),
        );
        if (
          row.ownerId !== session.member.id ||
          row.thread.id !== key ||
          row.sync?.state === "rejected"
        )
          return false;
        if (!row.rootSynced) return !replyId || replyId === key;
        return { kind: "thread", id: key, ...anchor };
      }
      case "plugin-details": {
        const row = z.tuple([source, id]).safeParse(parseId(key)).data;
        return !!row && hasPlugin(row[0], row[1]);
      }
      case "plugin-app": {
        // 07 PE-02: an address read before the catalog names the installation.
        const address = readPendingApp({ kind, id: key });
        if (!address) return false;
        const row = (await pluginRows("installed")).find(
          (plugin) => plugin.name === address.name,
        );
        if (!row) return false;
        const location = appLocation(address, row.id);
        updates.set(target, { location });
        return address.threadId
          ? resolve({ kind: "thread", id: address.threadId })
          : true;
      }
      case "plugin": {
        const row = decodePlugin({ kind, id: key });
        if (!row || !(await hasPlugin(row.source, row.pluginId))) return false;
        if (row.attachmentId)
          return { kind: "attachment", id: row.attachmentId };
        if (row.threadId) return resolve({ kind: "thread", id: row.threadId });
        if (row.projectId && row.filePath)
          return fileLocation(
            "file",
            {
              projectId: row.projectId,
              path: row.filePath,
              ref: row.ref,
              refOrigin: row.refOrigin,
            },
            row.fileSource,
          );
        return row.projectId ? { kind: "project", id: row.projectId } : true;
      }
      case "project-change-diff": {
        const raw = parseId(key);
        const run = z
          .object({ threadId: z.uuid(), answerId: z.uuid(), runId: z.uuid() })
          .safeParse(raw).data;
        if (run) {
          if (!desktop) return false;
          const { projectId } = z
            .object({ projectId: id })
            .parse(await local("local.agent.getRunChanges", run));
          const owner = await resolve({
            kind: "local-agent-thread",
            id: run.threadId,
          });
          return owner === true ? { kind: "project", id: projectId } : owner;
        }
        const thread = z.object({ threadId: id }).safeParse(raw).data;
        if (!thread && raw && typeof raw === "object" && "threadId" in raw)
          return false;
        if (thread) {
          if (!projectRuntime) return false;
          const bound = z.object({ projectId: z.uuid().optional() }).parse(raw);
          const issue = issueCommands.get.output
            .pick({ projectId: true, threadId: true, branch: true })
            .parse(
              await io.remote(
                issueCommands.get.name,
                { threadId: thread.threadId },
                signal,
              ),
            );
          if (
            issue.threadId !== thread.threadId ||
            !issue.branch ||
            (bound.projectId && bound.projectId !== issue.projectId)
          )
            return false;
          const status = z
            .object({ branch: z.string() })
            .parse(
              await local("local.getStatus", { projectId: issue.projectId }),
            );
          return (
            status.branch === issue.branch && {
              kind: "issue",
              id: issue.threadId,
            }
          );
        }
        const row = file.safeParse(raw).data;
        // Diffs may describe a deleted working-tree file. Only its project is remote.
        return (
          !!row &&
          projectRuntime &&
          (await localTree(row.projectId)) !== undefined && {
            kind: "project",
            id: row.projectId,
          }
        );
      }
      case "fileComments": {
        const address = commentFile.safeParse(parseId(key)).data;
        if (!address) return false;
        const origin = address.pluginOrigin;
        if (
          origin &&
          (origin.memberId !== session.member.id ||
            origin.workspaceId !== session.workspace.id ||
            origin.target.projectId !== address.projectId ||
            origin.target.filePath !== address.path)
        )
          return false;
        const ref = origin?.target.ref ?? address.ref;
        const refOrigin = origin?.target.refOrigin ?? address.refOrigin;
        const binding = origin
          ? (origin.target.fileSource ?? "remote")
          : (address.fileSource ??
            (address.workingCopy === false ? "remote" : undefined));
        if (
          projectRuntime &&
          !ref &&
          !refOrigin &&
          !address.movedChannel &&
          binding !== "remote"
        )
          workingComments.add(key);
        return fileLocation(kind, { ...address, ref, refOrigin });
      }
      case "file":
      case "project-files": {
        const raw = parseId(key);
        const item = kind === "file" && attachment.safeParse(raw).data;
        if (item) {
          if (item.attachmentSource !== "local")
            return { kind: "attachment", id: item.attachmentId };
          if (!desktop) return false;
          const row = z.object({ id: z.string(), ready: z.boolean() }).parse(
            await local("local.agent.attachment.get", {
              id: item.attachmentId,
            }),
          );
          return row.id === item.attachmentId && row.ready;
        }
        const row = file.safeParse(raw).data;
        return !!row && fileLocation(kind, row);
      }
      case "fileCompare": {
        // A compare tab is readable while its After side is (07 CF-21).
        const compare = fileCompareAddressOf({ kind, id: key });
        if (!compare) return false;
        if (compare.head === "working")
          return (
            projectRuntime &&
            fileLocation(
              "file",
              { projectId: compare.projectId, path: compare.path },
              "local",
            )
          );
        return fileLocation("file", {
          projectId: compare.projectId,
          path: compare.path,
          ref: compare.head,
          refOrigin: compare.pullId
            ? { kind: "pull", pullId: compare.pullId }
            : { kind: "project" },
        });
      }
      default:
        return false;
    }
  }
  const remote = new Map<string, RemoteCheck>();
  const known: HistoryTarget[] = [],
    verdicts: boolean[] = [];
  for (const target of targets) {
    signal.throwIfAborted();
    let result: Resolution;
    try {
      result = await resolve(target);
    } catch (error) {
      if (
        (error instanceof LocalCommandError || error instanceof CommandError) &&
        ["not_found", "forbidden", "wrong_account"].includes(error.code)
      )
        result = false;
      else continue;
    }
    if (typeof result === "boolean") {
      known.push(target);
      verdicts.push(result);
      continue;
    }
    const key = JSON.stringify(result);
    const row = remote.get(key);
    if (row) row.targets.push(target);
    else remote.set(key, { location: result, targets: [target] });
  }
  signal.throwIfAborted();
  if (known.length) apply(known, verdicts, updates);
  async function checkRemoteRows(rows: RemoteCheck[]) {
    let readable: boolean[] | undefined;
    try {
      const result = await io.remote(
        "navigation.checkLocations",
        { locations: rows.map((r) => r.location) },
        signal,
      );
      signal.throwIfAborted();
      ({ readable } = z
        .object({ readable: z.array(z.boolean()).length(rows.length) })
        .parse(result));
    } catch (error) {
      signal.throwIfAborted();
      if (
        !(error instanceof CommandError) ||
        error.status !== 502 ||
        !["github_unreachable", "github_error"].includes(error.code)
      )
        return;
    }
    const checked: HistoryTarget[] = [],
      results: boolean[] = [];
    const pending: {
      projectId: string;
      path: string;
      targets: HistoryTarget[];
    }[] = [];
    for (const [index, { location, targets }] of rows.entries()) {
      const deviceTargets: HistoryTarget[] = [];
      for (const target of targets) {
        if (
          readable?.[index] !== true &&
          location.kind === "fileComments" &&
          workingComments.has(target.id)
        )
          deviceTargets.push(target);
        else if (readable) {
          checked.push(target);
          results.push(readable[index] === true);
        }
      }
      if (deviceTargets.length && "projectId" in location)
        pending.push({
          projectId: location.projectId,
          path: location.path,
          targets: deviceTargets,
        });
    }
    if (checked.length) apply(checked, results, updates);
    for (const row of pending) {
      const allowed = await checkWorkingComment(row.projectId, row.path);
      signal.throwIfAborted();
      if (allowed !== undefined)
        apply(
          row.targets,
          row.targets.map(() => allowed),
        );
    }
  }

  // A repository lookup can fail the server's entire batch. Check workspace
  // access separately, including project checks for verified working files.
  const workspace: RemoteCheck[] = [];
  const repository: RemoteCheck[] = [];
  for (const row of remote.values()) {
    const location = row.location;
    if ("projectId" in location && (location.path || location.ref))
      repository.push(row);
    else workspace.push(row);
  }
  for (const group of [workspace, repository])
    for (let offset = 0; offset < group.length; offset += 1000) {
      signal.throwIfAborted();
      await checkRemoteRows(group.slice(offset, offset + 1000));
    }
}
