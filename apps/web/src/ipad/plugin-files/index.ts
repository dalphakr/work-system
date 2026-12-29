import { mime } from "@work-system/protocol/plugin-file-mime";
import {
  pluginBridge,
  pluginCommands,
  pluginOpenInput,
} from "@work-system/protocol/plugins";
import { z } from "zod";
import { CommandError } from "../../api.ts";
import { LocalCommandError } from "../../features/local/client.ts";
import { allowIPadCommand } from "../builtins.ts";
import { base64, invalid, localResult } from "../files/access.ts";
import { checkout, preview } from "../files/checkout.ts";
import { tabletRequest } from "../git/disk.ts";
import { requireRepository, withTabletRepo } from "../git/index.ts";
import { cancelImages, prepareImages } from "./assets.ts";
import { draft, note, resource, status, writeDocument } from "./documents.ts";
import { listFiles } from "./listing.ts";
import { offlineMedia } from "./offline.ts";
import {
  binding,
  closeTabletPluginView,
  conflict,
  type FileBinding,
  forbidden,
  inCheckout,
  lookup,
  serverViewId,
  unavailable,
  type View,
  verify,
} from "./scope.ts";

export { bindTabletPluginView, closeTabletPluginView } from "./scope.ts";
export { setTabletPluginSnapshot } from "./snapshot.ts";

async function media(view: View, file: FileBinding, signal?: AbortSignal) {
  const type = mime(file.path);
  if (!/^(?:image|audio|video)\//.test(type) && type !== "application/pdf")
    throw forbidden();
  return inCheckout(view, file, false, signal, async (c) => {
    await verify(view, file, "media", signal, undefined, c);
    const { snapshot, bytes } = await preview(
      c,
      file.path,
      file.ref,
      undefined,
      !file.ref,
    );
    if (!snapshot.regular) throw forbidden();
    if (
      snapshot.tooLarge &&
      (type.startsWith("image/") || type === "application/pdf")
    )
      throw new LocalCommandError(
        "too_large",
        "This file is too large to preview.",
      );
    const offline = offlineMedia(view, file);
    const proof = offline ?? {
      viewId: serverViewId(view),
      ...(file.ref && { ref: file.ref, base64: base64(bytes) }),
    };
    view.media.add(proof.viewId);
    const ticket = pluginCommands.mediaUrl.output.parse(
      await tabletRequest(
        offline ? "media/offline" : "media",
        { lease: c.repo.lease, path: file.path, uri: file.uri, ...proof },
        signal,
      ),
    );
    const url = new URL(ticket.url);
    if (
      url.origin !== window.location.origin ||
      !/^\/api\/local-media\/[a-f0-9]{64}$/.test(url.pathname) ||
      url.search ||
      url.hash ||
      url.username ||
      url.password ||
      Date.parse(ticket.expiresAt) <= Date.now() ||
      (ticket.byteSize !== undefined && ticket.byteSize !== snapshot.size)
    )
      throw forbidden();
    await verify(view, file, "media", signal, undefined, c);
    return ticket;
  });
}
async function openHead(raw: unknown, signal?: AbortSignal) {
  const input = pluginOpenInput.parse(raw);
  if (
    input.refOrigin?.kind !== "local-head" ||
    !input.ref ||
    !input.projectId ||
    !input.filePath ||
    input.fileSource !== "local" ||
    input.parentViewId ||
    input.attachmentId ||
    !["file", "preview"].includes(input.entrypoint)
  )
    throw forbidden();
  return withTabletRepo(
    input.projectId,
    async (repo) => {
      await requireRepository(repo);
      if ((await checkout(repo, undefined, signal)).headSha !== input.ref)
        throw conflict();
      return pluginCommands.open.output.parse(
        await tabletRequest(
          "runtime",
          { name: pluginCommands.open.name, input },
          signal,
        ),
      );
    },
    signal,
  );
}

const frame = pluginCommands.verifyView.input
  .pick({ viewId: true, uri: true })
  .loose();
async function dispatch(name: string, raw: unknown, signal?: AbortSignal) {
  if (
    (!name.startsWith("local.plugin.") &&
      name !== "local.customFile.listByExtension") ||
    !allowIPadCommand(name, raw)
  )
    throw unavailable();
  if (name === "local.plugin.openServerHead") return openHead(raw, signal);
  const input = structuredClone(raw);
  const { viewId } = pluginCommands.closeView.input.strip().parse(input);
  if (name === "local.plugin.closeView") return closeTabletPluginView(viewId);
  const view = lookup(viewId);
  if (name === "local.customFile.listByExtension")
    return listFiles(view, input, signal);
  if (name === "local.plugin.writeBatch") {
    const { operations } = pluginBridge["work-system/resources/writeBatch"]
      .strict()
      .parse(withoutView(input));
    const op = operations[0];
    if (operations.length !== 1 || op?.type !== "write" || op.assetOperationIds)
      throw forbidden();
    const { type, ...args } = op;
    const result = await writeDocument(
      view,
      binding(view, op.uri),
      args,
      signal,
    );
    return {
      items: [{ uri: op.uri, etag: result.etag, editVersion: result.revision }],
    };
  }
  const { uri, viewId: _, ...body } = frame.parse(input);
  const file = binding(
    view,
    uri,
    name === "local.plugin.read" || name === "local.plugin.mediaUrl",
  );
  switch (name) {
    case "local.plugin.read":
    case "local.plugin.readDraft":
      return resource(view, file, name.endsWith("Draft"), body, signal);
    case "local.plugin.sourceStatus":
      return status(view, file, signal);
    case "local.plugin.keepDraft":
    case "local.plugin.discardDraft":
      return draft(view, file, name, body, signal);
    case "local.plugin.write":
      return writeDocument(view, file, { uri, ...body }, signal);
    case "local.plugin.noteDocumentEdit":
      return note(view, file, body, signal);
    case "local.plugin.prepareAssets":
      return prepareImages(view, file, body, signal);
    case "local.plugin.cancelAssets":
      return cancelImages(view, file, body, signal);
    case "local.plugin.mediaUrl":
      return media(view, file, signal);
    case "local.plugin.resolveDocumentReference":
    case "local.plugin.resolveDocumentLink":
      return (await import("./references.ts")).resolveReference(
        view,
        file,
        body,
        name.endsWith("Link"),
        signal,
      );
    case "local.plugin.runDocumentQuery":
    case "local.plugin.runDocumentMetric":
    case "local.plugin.listDocumentDropdownOptions":
      return (await import("./queries.ts")).documentQuery(
        view,
        file,
        name,
        body,
        signal,
      );
    default:
      throw unavailable();
  }
}

function withoutView(input: unknown) {
  const { viewId, ...other } = pluginCommands.closeView.input
    .loose()
    .parse(input);
  return other;
}

export async function tabletPluginFile(
  name: string,
  input: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  return localResult(async () => {
    try {
      return await dispatch(name, input, signal);
    } catch (error) {
      if (error instanceof CommandError)
        throw new LocalCommandError(error.code, error.message);
      if (error instanceof z.ZodError) throw invalid();
      throw error;
    }
  }, signal);
}
