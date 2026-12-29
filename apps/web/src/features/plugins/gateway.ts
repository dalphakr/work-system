import {
  CallToolResultSchema,
  ReadResourceResultSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  pluginCommands as commands,
  pluginBridge,
  pluginBridgeResults,
  pluginGlobalFileListInput,
  pluginItem,
  pluginOpenInput,
  type pluginOpenResult,
} from "@work-system/protocol/plugins";
import { z } from "zod";
import { CommandError, callCommand, parseCommandInput } from "../../api.ts";
import {
  allowIPadCommand,
  filterIPadCommandResult,
  iPadBuiltin,
} from "../../ipad/builtins.ts";
import { isIPad } from "../../ipad/platform.ts";
import { createUuid } from "../../uuid.ts";
import { hasProjectRuntime, localCommand } from "../local/client.ts";
import { rememberAppNames } from "./app-address.ts";
import { checkoutStamp, workingCopyCommentAddress } from "./comment-origin.ts";
import { devView } from "./dev-view.ts";
import { fileSession } from "./file-session.ts";
import { folderAssetPicker, localFolderDocument } from "./folder-assets.ts";
import { globalFileList } from "./global-files.ts";
import { assertIPadView, openIPadView } from "./ipad-gateway.ts";
import type { PluginTarget } from "./location.ts";
import { duringToolCall } from "./tool-calls.ts";

export type PluginView = z.output<typeof pluginOpenResult> & {
  hostViewId?: string;
};
export type PluginItem = z.output<typeof pluginItem>;
export type Source = PluginTarget["source"];
export type WorkingCopyComments = {
  workspaceId: string;
  memberId: string;
  checkout: Promise<string | null | undefined>;
};
function frameComment(
  comment: z.output<typeof commands.commentsCreate.output>,
) {
  const { anchor } = comment;
  return pluginBridgeResults["work-system/comments.create"].parse({
    ...comment,
    anchor: anchor && "quote" in anchor ? { text: anchor } : anchor,
  });
}
// 07 CF-07: a file inside a custom file adds its path to the root's path. A
// pinned root keeps its `?ref=` after the inner path.
function insideCustomFile(uri: string, rootUri: string) {
  const queryAt = rootUri.indexOf("?");
  const rootPath = queryAt < 0 ? rootUri : rootUri.slice(0, queryAt);
  const rootQuery = queryAt < 0 ? "" : rootUri.slice(queryAt);
  return (
    uri.startsWith(`${rootPath}/`) &&
    uri.endsWith(rootQuery) &&
    !uri.slice(rootPath.length, uri.length - rootQuery.length).includes("?")
  );
}
const devCatalog = z.object({
  plugins: z.array(pluginItem.extend({ sourceFolder: z.string().optional() })),
});
export async function catalog(
  source: Source,
  signal?: AbortSignal,
  recheck = false,
) {
  if (source === "dev") {
    if (isIPad() || !hasProjectRuntime()) return [];
    return devCatalog.parse(
      await localCommand("local.plugin.listDev", recheck ? { recheck } : {}),
    ).plugins;
  }
  const { plugins } = await callCommand(commands.list, {}, signal);
  const available = isIPad() ? plugins.filter(iPadBuiltin) : plugins;
  rememberAppNames(available);
  return available;
}
export type EmbedDeclaration = Pick<
  z.input<typeof pluginOpenInput>,
  "referenceId" | "remoteFileEmbed"
>;
// Old tabs, Open With, and direct links can lack the tree selection. Only
// overlapping registrations need an extra check of the current working copy.
async function localFileKind(
  target: PluginTarget,
  types: PluginItem["fileTypes"] | undefined,
) {
  if (target.fileSource !== "local" || !target.filePath || !target.projectId)
    return;
  const extension = target.filePath.split(".").at(-1)?.toLowerCase();
  const matches = types?.filter((t) => t.extension === extension);
  if (
    !matches?.some((t) => t.kind === "folder") ||
    !matches.some((t) => t.kind === "file")
  )
    return;
  const info = z.object({ regular: z.boolean() }).parse(
    await localCommand("local.files.info", {
      projectId: target.projectId,
      path: target.filePath,
      ref: target.ref,
    }),
  );
  return info.regular ? "file" : "folder";
}
export async function openView(
  target: PluginTarget,
  parentViewId?: string,
  size?: z.input<typeof pluginOpenInput>["size"],
  deviceReleaseId?: string,
  options?: EmbedDeclaration & {
    fileTypes?: PluginItem["fileTypes"];
    fileKind?: "file" | "folder";
  },
): Promise<PluginView> {
  if (
    isIPad() &&
    (target.source !== "installed" ||
      deviceReleaseId !== undefined ||
      options?.fileKind === "folder")
  )
    throw new CommandError(
      "forbidden",
      "This app is unavailable on iPad.",
      403,
    );
  const { source, ref, ...rest } = target;
  const { fileTypes, fileKind, ...declaration } = options ?? {};
  const kind = isIPad()
    ? fileKind
    : (fileKind ?? (await localFileKind(target, fileTypes)));
  const input = parseCommandInput(pluginOpenInput, {
    ...rest,
    // 06 FS-03: a pinned commit stays local on a device with a linked folder.
    ...(ref ? { ref } : {}),
    parentViewId,
    ...declaration,
    ...(kind && { fileKind: kind }),
    size: target.entrypoint === "preview" ? size : undefined,
  });
  if (isIPad()) return openIPadView(target, input);
  if (source === "installed" && !deviceReleaseId) {
    if (input.refOrigin?.kind === "local-head")
      return commands.open.output.parse(
        await localCommand("local.plugin.openServerHead", input),
      );
    return callCommand(commands.open, input);
  }
  const result = devView.parse(
    await localCommand(
      "local.plugin.open",
      deviceReleaseId ? { ...input, releaseId: deviceReleaseId } : input,
    ),
  );
  if (
    deviceReleaseId &&
    (result.pluginId !== target.pluginId ||
      result.releaseId !== deviceReleaseId ||
      result.hostViewId !== result.viewId)
  ) {
    await localCommand("local.plugin.closeView", { viewId: result.viewId });
    throw Error("The device returned a different plugin view.");
  }
  return result;
}
export function viewGateway(
  target: PluginTarget,
  view: PluginView,
  signal: AbortSignal,
  workingCopyComments?: WorkingCopyComments,
  builtinQueryFile = false,
) {
  if (isIPad()) assertIPadView(target, view);
  const local = !!view.hostViewId;
  function check() {
    signal.throwIfAborted();
  }
  const viewId = view.viewId;
  const hostViewId = view.hostViewId ?? viewId;
  async function remoteId() {
    if (!isIPad() || !hostViewId.startsWith("ipad-editor:")) return hostViewId;
    const { serverViewId, lookup } = await import(
      "../../ipad/plugin-files/scope.ts"
    );
    return serverViewId(lookup(hostViewId));
  }
  const linked = view.hostContext.file;
  const files = fileSession(
    hostViewId,
    linked && {
      uri: linked.resourceUri,
      kind: "kind" in linked ? linked.kind : undefined,
      local: target.fileSource === "local" && !target.ref,
      writable: linked.writable && target.entrypoint === "file",
    },
    localCommand,
  );
  const folder = localFolderDocument(view, target);
  const assets = folder
    ? folderAssetPicker(() => performance.now())
    : undefined;
  const listLocalFiles = (input: z.output<typeof pluginGlobalFileListInput>) =>
    localCommand(
      "local.customFile.listByExtension",
      {
        ...input,
        ...(folder && { folderUri: folder.resourceUri }),
        viewId: hostViewId,
        expectedMemberId: view.hostContext.member.id,
      },
      signal,
    );
  const globalFiles =
    target.entrypoint === "global" &&
    !target.ref &&
    !linked &&
    hasProjectRuntime()
      ? globalFileList(
          (input) =>
            callCommand(
              commands.hostCommand,
              { viewId: hostViewId, name: commands.listFiles.name, input },
              signal,
            ),
          listLocalFiles,
          signal,
        )
      : undefined;
  // A File reads ws-file resources from its own working copy. Never mix in
  // default-branch rows or fall back to them on a failed local lookup.
  const localFile =
    target.source === "installed" &&
    target.entrypoint === "file" &&
    target.fileSource === "local" &&
    !target.ref &&
    linked &&
    "projectId" in linked &&
    !linked.ref
      ? linked
      : undefined;
  async function listProjectFiles(
    file: NonNullable<typeof localFile>,
    query: z.output<typeof commands.listFiles.input>,
  ) {
    if (
      (file.kind === "folder" && (!folder || query.kind !== "file")) ||
      file.projectId !== target.projectId ||
      file.path !== target.filePath
    )
      throw new CommandError(
        "forbidden",
        "This file isn't part of this view.",
        403,
      );
    const complete = assets?.begin();
    const result = commands.listFiles.output.parse(await listLocalFiles(query));
    check();
    for (const row of result.items) {
      const prefix = `ws-file://${row.projectIdentifier}/`;
      if (
        row.kind !== "file" ||
        row.source !== "local" ||
        row.projectId !== file.projectId ||
        (folder &&
          (row.path === file.path || row.path.startsWith(`${file.path}/`))) ||
        !file.resourceUri.startsWith(prefix) ||
        row.resourceUri !==
          prefix + row.path.split("/").map(encodeURIComponent).join("/") ||
        row.location.projectId !== row.projectId ||
        row.location.source !== row.source ||
        row.location.path !== row.path ||
        row.location.ref ||
        row.location.refOrigin ||
        !row.path.toLowerCase().endsWith(`.${query.extension}`)
      )
        throw new Error("The device returned a mismatched file location.");
    }
    complete?.(result.items);
    return result;
  }
  return {
    assets,
    fileVersion: files.version,
    sourceUri: files.sourceUri,
    assertDocument: files.assertDocument,
    noteEdit: files.noteEdit,
    async draft(
      op: "keepDraft" | "readDraft" | "discardDraft",
      params: unknown,
    ) {
      check();
      const result = await files.draft(op, params);
      check();
      return result;
    },
    async writeFile(params: unknown) {
      check();
      const ack = await files.write(params);
      check();
      return ack;
    },
    async tool(name: string, args: Record<string, unknown> = {}) {
      check();
      if (isIPad())
        throw new CommandError("forbidden", "This view has no tools.", 403);
      const input = { viewId, name, arguments: args };
      // The tool can ask for the member's input over this view (07 PB-09).
      const result = await duringToolCall(viewId, () =>
        local
          ? localCommand("local.plugin.callTool", input)
          : callCommand(commands.callTool, input, signal),
      );
      check();
      return CallToolResultSchema.parse(result);
    },
    async resource(uri: string, readSignal = signal, withDraft = false) {
      check();
      const input = { viewId, uri };
      if (isIPad() && !allowIPadCommand(commands.readResource.name, input))
        throw new CommandError(
          "forbidden",
          "This resource is unavailable.",
          403,
        );
      let result: unknown;
      let localRead: Awaited<ReturnType<typeof files.read>> | undefined;
      const hostFile = uri.startsWith("ws-file://");
      if (linked && hostFile && target.fileSource === "local") {
        localRead = await files.read(uri, withDraft);
        result = { contents: localRead.contents };
      } else if (withDraft) {
        throw new CommandError(
          "forbidden",
          "A local document is required.",
          403,
        );
      } else if (hostFile && globalFiles) {
        result = await globalFiles.read(
          uri,
          () => files.read(uri),
          () =>
            callCommand(
              commands.readResource,
              { viewId: hostViewId, uri },
              readSignal,
            ),
        );
      } else if (hostFile || uri.startsWith("attachment://") || !local) {
        result = await callCommand(
          commands.readResource,
          { viewId: await remoteId(), uri },
          readSignal,
        );
      } else {
        result = await localCommand("local.plugin.readResource", input);
      }
      check();
      readSignal.throwIfAborted();
      return {
        ...ReadResourceResultSchema.parse(result),
        sourceVerified: localRead?.sourceVerified,
        recovery: localRead?.recovery,
      };
    },
    async media(
      input: { viewId: string; uri: string },
      readSignal: AbortSignal,
    ) {
      const local = () =>
        localCommand("local.plugin.mediaUrl", input, readSignal);
      const remote = async () =>
        callCommand(
          commands.mediaUrl,
          isIPad() ? { ...input, viewId: await remoteId() } : input,
          readSignal,
        );
      const isFile = input.uri.startsWith("ws-file://");
      if (isFile && globalFiles)
        return globalFiles.read(input.uri, local, remote);
      return isFile && linked && target.fileSource === "local"
        ? local()
        : remote();
    },
    async command(params: unknown) {
      check();
      const input = {
        ...parseCommandInput(pluginBridge["work-system/command"], params),
        viewId: hostViewId,
      };
      if (
        input.name === commands.listFiles.name &&
        (globalFiles || localFile)
      ) {
        if (globalFiles)
          return globalFiles.list(
            parseCommandInput(pluginGlobalFileListInput, input.input),
          );
        const query = parseCommandInput(commands.listFiles.input, input.input);
        if (
          localFile &&
          (folder || builtinQueryFile || query.kind !== "folder")
        )
          return listProjectFiles(localFile, query);
      }
      if (isIPad() && !allowIPadCommand(commands.hostCommand.name, input))
        throw new CommandError(
          "forbidden",
          "This command is unavailable.",
          403,
        );
      const result = await callCommand(
        commands.hostCommand,
        { ...input, viewId: await remoteId() },
        signal,
      );
      check();
      return isIPad() ? filterIPadCommandResult(input.name, result) : result;
    },
    async write(params: unknown) {
      check();
      const file = view.hostContext.file;
      if (
        !file?.writable ||
        !hasProjectRuntime() ||
        target.ref ||
        target.entrypoint !== "file"
      )
        throw new CommandError("forbidden", "This file is read-only.", 403);
      const { operations } = parseCommandInput(
        pluginBridge["work-system/resources/writeBatch"],
        params,
      );
      const result = await localCommand("local.plugin.writeBatch", {
        viewId: hostViewId,
        operations,
      });
      check();
      return result;
    },
    // 07 CF-23: SQLite files inside the linked custom file run on this
    // device's runtime. Only a writable File view of the working copy writes.
    async sqlite(
      method: "work-system/sqlite.query" | "work-system/sqlite.exec",
      params: unknown,
      embedded: boolean,
    ) {
      check();
      const request = parseCommandInput(pluginBridge[method], params);
      if (!linked || !insideCustomFile(request.uri, linked.resourceUri))
        throw new CommandError(
          "forbidden",
          "This file isn't part of this view.",
          403,
        );
      if (target.fileSource !== "local" || !hasProjectRuntime())
        throw new CommandError(
          "forbidden",
          "Link a local folder to open this file.",
          403,
        );
      const exec = method === "work-system/sqlite.exec";
      if (
        exec &&
        (embedded ||
          !linked.writable ||
          target.ref ||
          target.entrypoint !== "file")
      )
        throw new CommandError("read_only", "This file is read-only.", 403);
      const result = await localCommand(
        exec ? "local.customFile.sqliteExec" : "local.customFile.sqliteQuery",
        { ...request, viewId: hostViewId },
      );
      check();
      return pluginBridgeResults[method].parse(result);
    },
    // A stamp of the SQLite files under the linked folder. It changes when a
    // transaction outside this frame commits (07 CF-25).
    async sqliteStamp() {
      check();
      if (!linked) return null;
      const { stamp } = z.object({ stamp: z.string().nullable() }).parse(
        await localCommand("local.customFile.sqliteStamp", {
          viewId: hostViewId,
          uri: linked.resourceUri,
        }),
      );
      check();
      return stamp;
    },
    async comments(params: unknown) {
      check();
      parseCommandInput(pluginBridge["work-system/comments.list"], params);
      if (target.entrypoint === "preview")
        throw new CommandError(
          "forbidden",
          "Preview has no file comments.",
          403,
        );
      let workingCopyCommentPath: string | undefined;
      const scope = workingCopyComments;
      async function checkCheckout() {
        if (!scope) return;
        const expected = await scope.checkout;
        if (
          !expected ||
          expected !==
            (await checkoutStamp(target, scope.memberId, scope.workspaceId))
        )
          throw new CommandError(
            "conflict",
            "The file checkout has changed.",
            409,
          );
        check();
      }
      if (
        scope &&
        target.entrypoint === "file" &&
        target.fileSource === "local" &&
        !target.ref &&
        linked &&
        "projectId" in linked &&
        linked.projectId === target.projectId &&
        linked.path === target.filePath
      ) {
        const address = { projectId: linked.projectId, path: linked.path };
        await checkCheckout();
        const resolved = await workingCopyCommentAddress(
          address,
          scope.memberId,
          scope.workspaceId,
          signal,
        );
        if (resolved.path !== address.path)
          workingCopyCommentPath = resolved.path;
      }
      const { comments } = await callCommand(
        commands.commentsList,
        { viewId: await remoteId(), workingCopyCommentPath },
        signal,
      );
      if (workingCopyCommentPath) await checkCheckout();
      check();
      return { comments: comments.map(frameComment) };
    },
    async comment(params: unknown) {
      check();
      if (!view.hostContext.file || target.entrypoint !== "file")
        throw new CommandError(
          "forbidden",
          "Open a file before adding a comment.",
          403,
        );
      const { anchor, ...body } = parseCommandInput(
        pluginBridge["work-system/comments.create"],
        params,
      );
      const input = {
        viewId: await remoteId(),
        ...body,
        anchor: anchor && "text" in anchor ? anchor.text : anchor,
        requestId: createUuid(),
      };
      const result = await callCommand(commands.commentsCreate, input, signal);
      check();
      return frameComment(result);
    },
  };
}
