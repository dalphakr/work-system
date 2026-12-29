import {
  embeddedView,
  isProjectDocumentEmbed,
} from "@work-system/markdown/project-document-path";
import { pluginCommands } from "@work-system/protocol/plugins";
import { localFolderRequired } from "@work-system/protocol/server-preview";
import { CommandError, callCommand } from "../../api.ts";
import { isIPad } from "../../ipad/platform.ts";
import {
  hasProjectRuntime,
  LocalCommandError,
  localCommand,
  localRuntimeUnavailable,
} from "../local/client.ts";
import {
  availableViewer,
  type DefaultFileViews,
  resolveDefaultFileViews,
} from "./default-views.ts";
import { readDeviceStatus } from "./device-permission.ts";
import type { DocumentReference } from "./document-reference.ts";
import { openView } from "./editor-open.ts";
import type { DocumentEmbedTarget } from "./embed-document.ts";
import type { PreparedEmbed } from "./embed-lease.ts";
import type { EmbedPresentation } from "./embed-presentation.ts";
import { embedReference } from "./embed-reference.ts";
import { type FileResource, fileTargets } from "./entries.ts";
import { readFileTabIcon } from "./file-tab-icon.ts";
import type { EmbedDeclaration, PluginView } from "./gateway.ts";
import { iPadInstallation } from "./ipad-gateway.ts";
import { classify } from "./link-metadata.ts";
import type { PluginTarget } from "./location.ts";
import { ownView } from "./media.ts";
import { filePosition, referenceDestination } from "./reference-target.ts";
import { viewAccess } from "./view-access.ts";

function label(text: string): PreparedEmbed {
  return { mount: (_, port) => port.postMessage({ label: text }), close() {} };
}

type MountChild = (
  peer: Window,
  port: MessagePort,
  target: PluginTarget,
  child: PluginView,
  access: ReturnType<typeof viewAccess>,
  ancestors: readonly string[],
  widget: EmbedPresentation,
) => () => void;

function matchesFolderRelease(
  reference: DocumentReference | undefined,
  pluginId: string,
  releaseId: string,
) {
  return (
    reference?.kind !== "folder" ||
    (reference.folder.pluginId === pluginId &&
      reference.folder.releaseId === releaseId)
  );
}

type ParentFile = NonNullable<PluginView["hostContext"]["file"]>;
type EmbedFile = {
  resource: FileResource;
  name: string;
  uri: string;
  views: DefaultFileViews | null;
  declaration?: EmbedDeclaration;
};

async function resolveEmbedFile(
  markdown: string,
  raw: string,
  parent: ParentFile,
  viewId: string,
  local: boolean,
  signal: AbortSignal,
  declared?: DocumentReference,
): Promise<EmbedFile | undefined> {
  const origin = window.location.origin;
  if (
    !local &&
    "path" in parent &&
    /\.(md|markdown)$/i.test(parent.path) &&
    !raw.startsWith("ws-file://") &&
    !raw.startsWith("#") &&
    !classify(raw, origin)
  ) {
    const { filePath, projectId, resourceUri, viewer, page, remoteFileEmbed } =
      await callCommand(
        pluginCommands.resolveRemoteFileEmbed,
        { viewId, markdown },
        signal,
      );
    if (
      projectId !== parent.projectId ||
      remoteFileEmbed.markdown !== markdown ||
      remoteFileEmbed.releaseId !== viewer.releaseId
    )
      return;
    const resource: FileResource = {
      filePath,
      projectId,
      fileSource: "remote",
      kind: remoteFileEmbed.kind,
      ref: parent.ref,
      refOrigin: parent.refOrigin,
      ...filePosition(raw),
      page,
    };
    const allowed = await availableViewer(viewer, resource, signal);
    if (!allowed) return;
    // A remote declaration authorizes exactly its server-selected release.
    // When an external default was selected, only offer an ordinary File
    // link to the included handler. Never alter or replay the declaration.
    const childPreview =
      allowed.pluginId === viewer.pluginId && !!allowed.preview;
    return {
      resource,
      name: filePath.split("/").at(-1) ?? filePath,
      uri: resourceUri,
      views: {
        releaseId: allowed.releaseId,
        ...fileTargets(allowed.pluginId, resource, childPreview),
        previewHeader: allowed.preview?.header,
      },
      declaration: { remoteFileEmbed },
    };
  }
  const destination = await referenceDestination(
    raw,
    parent,
    local,
    viewId,
    origin,
    signal,
    callCommand,
    declared,
  );
  if (!("resource" in destination) || !destination.resource) return;
  const { resource } = destination;
  let uri: string;
  if ("attachmentId" in resource) {
    uri = `attachment://${resource.attachmentId}`;
  } else {
    const address = new URL(parent.resourceUri);
    address.pathname = `/${resource.filePath.split("/").map(encodeURIComponent).join("/")}`;
    uri = address.href;
  }
  return {
    resource,
    uri,
    name: destination.location.title ?? "File",
    views: await resolveDefaultFileViews(resource, signal, viewId),
    declaration: declared && { referenceId: declared.referenceId },
  };
}

export interface DeviceAllowEmbed {
  pluginId: string;
  pluginName: string;
  displayName: string;
  file: PluginTarget;
  fileName: string;
  header: boolean;
  memberId: string;
}

export interface FileEmbedOptions {
  hasLocalFolder?: (projectId: string, signal: AbortSignal) => Promise<boolean>;
  deviceAllow?: (allow: DeviceAllowEmbed) => PreparedEmbed;
  documentPreview?: (
    document: DocumentEmbedTarget,
    signal: AbortSignal,
  ) => Promise<PreparedEmbed>;
}

const projectDocumentTarget = /\.(?:canvas|base)(?:#.*)?$/i;

/**
 * A declared .canvas or .base embed in a working Markdown document, which no
 * plugin opens. The host reads it and the project's Markdown documents with
 * the reader's access, as the thread body does (P-315).
 */
async function resolveDocumentEmbed(
  markdown: string,
  raw: string,
  parent: ParentFile,
  viewId: string,
  local: boolean,
  signal: AbortSignal,
  declared?: DocumentReference,
): Promise<DocumentEmbedTarget | undefined> {
  if (!("path" in parent) || parent.ref) return;
  const filePath = local
    ? declared?.kind === "folder"
      ? undefined
      : declared?.filePath
    : (
        await callCommand(
          pluginCommands.resolveRemoteDocumentEmbed,
          { viewId, markdown },
          signal,
        )
      ).filePath;
  if (!filePath || !isProjectDocumentEmbed(filePath)) return;
  return {
    projectId: parent.projectId,
    path: filePath,
    view: embeddedView(raw),
  };
}

export async function prepareFileEmbed(
  markdown: string,
  parent: PluginView,
  target: PluginTarget,
  ancestors: readonly string[],
  signal: AbortSignal,
  mountChild: MountChild,
  fileChip: (file: PluginTarget, name: string) => PreparedEmbed,
  declared?: DocumentReference,
  options?: FileEmbedOptions,
): Promise<PreparedEmbed> {
  if (
    !parent.hostContext.file ||
    (target.entrypoint !== "file" && target.entrypoint !== "preview")
  )
    throw new CommandError("forbidden", "A file or preview is required.", 403);
  const parentId = parent.hostViewId ?? parent.viewId;
  const { target: raw, size } = embedReference(markdown);
  const lineage = [...ancestors, parent.hostContext.file.resourceUri];
  let resolved: Awaited<ReturnType<typeof resolveEmbedFile>> | undefined;
  try {
    if (projectDocumentTarget.test(raw) && options?.documentPreview) {
      const document = await resolveDocumentEmbed(
        markdown,
        raw,
        parent.hostContext.file,
        parentId,
        target.fileSource === "local",
        signal,
        declared,
      );
      signal.throwIfAborted();
      if (document) return await options.documentPreview(document, signal);
    }
    resolved = await resolveEmbedFile(
      markdown,
      raw,
      parent.hostContext.file,
      parentId,
      target.fileSource === "local",
      signal,
      declared,
    );
    signal.throwIfAborted();
    if (!resolved) return label("Preview unavailable");
    const { views } = resolved;
    if (!views || lineage.includes(resolved.uri)) return label(resolved.name);
    if (!matchesFolderRelease(declared, views.file.pluginId, views.releaseId))
      return label("Preview unavailable");
    if (!views.preview)
      return "filePath" in resolved.resource
        ? fileChip(views.file, resolved.name)
        : label(resolved.name);
    const { lines, heading, block, page } = resolved.resource;
    const preview = { ...views.preview, lines, heading, block, page };
    const installation =
      views.displayName !== undefined && views.device !== undefined
        ? { displayName: views.displayName, device: views.device }
        : isIPad()
          ? {
              displayName: (
                await iPadInstallation(
                  preview.pluginId,
                  signal,
                  views.releaseId,
                )
              ).displayName,
              device: false,
            }
          : await callCommand(
              {
                ...pluginCommands.get,
                output: pluginCommands.get.output.pick({
                  runOn: true,
                  displayName: true,
                }),
              },
              { pluginId: preview.pluginId },
              signal,
            ).then((item) => ({
              displayName: item.displayName,
              device: item.runOn === "device",
            }));
    const device = installation.device;
    if (device) {
      if (!hasProjectRuntime()) return label(localRuntimeUnavailable);
      // 06 FM-10, 07 CF-26: a project file embed on a device without the project's
      // local folder shows its chip before checking device permission.
      if ("filePath" in resolved.resource && options?.hasLocalFolder) {
        let linked = true;
        try {
          linked = await options.hasLocalFolder(
            resolved.resource.projectId,
            signal,
          );
        } catch {
          signal.throwIfAborted();
        }
        signal.throwIfAborted();
        if (!linked) return fileChip(views.file, resolved.name);
      }
      const status = await readDeviceStatus(
        preview.pluginId,
        parent.hostContext.member.id,
      );
      signal.throwIfAborted();
      if (!status.allowed || status.releaseId !== views.releaseId) {
        const viewer =
          preview.source === "installed"
            ? {
                pluginId: preview.pluginId,
                displayName: installation.displayName,
              }
            : undefined;
        const allow = options?.deviceAllow?.({
          pluginId: preview.pluginId,
          pluginName: status.pluginName,
          displayName: installation.displayName,
          file: views.file,
          fileName: resolved.name,
          header: views.previewHeader ?? true,
          memberId: parent.hostContext.member.id,
        });
        if (allow)
          return viewer && !allow.viewer ? { ...allow, viewer } : allow;
        return label(
          `${installation.displayName} needs your permission to run on this computer`,
        );
      }
    }
    signal.throwIfAborted();
    const lease = ownView(
      openView(
        preview,
        parentId,
        size,
        device ? views.releaseId : undefined,
        preview.fileSource === "local" &&
          "kind" in resolved.resource &&
          resolved.resource.kind === "folder"
          ? { ...resolved.declaration, fileKind: "folder" }
          : resolved.declaration,
      ),
      device || preview.fileSource === "local" || preview.source === "dev"
        ? (input) => localCommand("local.plugin.closeView", input)
        : undefined,
    );
    let dispose: (() => void) | undefined;
    const close = () => {
      dispose?.();
      void lease.close().catch(() => {});
    };
    try {
      const child = await lease.ready;
      signal.throwIfAborted();
      if (
        child.pluginId !== preview.pluginId ||
        child.releaseId !== views.releaseId
      )
        throw new CommandError("not_found", "Preview unavailable.", 404);
      const access = viewAccess(
        child.hostViewId ?? child.viewId,
        child.hostContext.file?.resourceUri,
      );
      await access.refresh();
      signal.throwIfAborted();
      const status = access.get();
      if (status.state === "offline")
        throw new Error("Couldn't check the preview.");
      if (
        status.state !== "active" ||
        status.writable ||
        status.canComment ||
        child.hostContext.writable ||
        child.hostContext.canComment
      )
        throw new CommandError("not_found", "Preview unavailable.", 404);
      const name = child.hostContext.file?.name ?? resolved.name;
      const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
      const header = child.header ?? views.previewHeader ?? true;
      const icon =
        header && extension
          ? await readFileTabIcon(
              preview.source,
              {
                viewId: child.hostViewId ?? child.viewId,
                pluginId: child.pluginId,
                releaseId: child.releaseId,
                expectedMemberId: child.hostContext.member.id,
                kind:
                  "kind" in resolved.resource ? resolved.resource.kind : "file",
                extension,
              },
              signal,
            ).catch(() => undefined)
          : undefined;
      signal.throwIfAborted();
      return {
        viewer:
          preview.source === "installed"
            ? {
                pluginId: child.pluginId,
                displayName: installation.displayName,
              }
            : undefined,
        mount(peer, port) {
          dispose = mountChild(peer, port, preview, child, access, lineage, {
            name,
            displayName: installation.displayName,
            header,
            icon,
            size,
          });
        },
        close,
      };
    } catch (error) {
      close();
      throw error;
    }
  } catch (error) {
    signal.throwIfAborted();
    // 06 FM-10, 07 CF-26: on a device without the project's local folder, a file
    // outside the server preview boundary shows its chip.
    if (
      (error instanceof CommandError || error instanceof LocalCommandError) &&
      error.code === localFolderRequired &&
      resolved?.views &&
      "filePath" in resolved.resource
    )
      return fileChip(resolved.views.file, resolved.name);
    if (
      error instanceof CommandError &&
      ["not_found", "forbidden"].includes(error.code)
    )
      return label("Preview unavailable");
    throw error;
  }
}
