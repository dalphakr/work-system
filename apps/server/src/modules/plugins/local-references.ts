import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { pluginViews } from "@work-system/db/schema/plugins";
import type {
  pluginCommands,
  pluginLocalReferenceCheck,
} from "@work-system/protocol/plugins";
import { eq } from "drizzle-orm";
import type { z } from "zod";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import type { FileScope } from "./bridge.ts";
import { readableFile } from "./file-scope.ts";
import { fileUri, parseFileUri } from "./files.ts";
import {
  fileTypeEntrypoints,
  forbidden,
  installation,
  missing,
  recognizedTypes,
  releaseInfo,
} from "./releases.ts";

type Input = z.output<typeof pluginCommands.confirmLocalReferences.input>;
type Version = NonNullable<
  typeof pluginViews.$inferSelect.localReferenceVersion
>;
type Parent = FileScope & { parentScopes: FileScope[] };
const conflict = () =>
  new CommandError("conflict", "The parent document version changed.", 409);

function document(parent: Parent) {
  const { input, t } = parent;
  if (
    !input.instanceId ||
    !input.originSession ||
    !t.file ||
    input.folder ||
    input.fileSource !== "local" ||
    !["file", "preview"].includes(input.entrypoint)
  )
    throw missing();
  return { instanceId: input.instanceId, file: t.file };
}

type Folder = NonNullable<z.output<typeof pluginLocalReferenceCheck>["folder"]>;
type Selection = Pick<Folder, "pluginId" | "releaseId">;
async function activeFolder(
  ctx: CommandContext,
  path: string,
  selection: Selection,
): Promise<Folder> {
  const plugin = await installation(ctx, selection.pluginId);
  if (!plugin.enabled || plugin.activeReleaseId !== selection.releaseId)
    throw missing();
  const {
    catalog: { metadata },
  } = await releaseInfo(ctx, plugin);
  const types = await recognizedTypes(ctx, plugin, metadata.fileTypes);
  const folder = types.find(
    (t) =>
      t.kind === "folder" && path.toLowerCase().endsWith("." + t.extension),
  );
  if (!folder || !fileTypeEntrypoints(plugin, metadata, folder.extension).file)
    throw missing();
  return {
    pluginId: plugin.id,
    releaseId: selection.releaseId,
    required: folder.required,
  };
}

function handle(nonce: string, uri: string, embed: boolean, folder?: Folder) {
  return createHmac("sha256", Buffer.from(nonce, "hex"))
    .update(
      JSON.stringify(
        folder
          ? [uri, embed, folder.pluginId, folder.releaseId, folder.required]
          : [uri, embed],
      ),
    )
    .digest();
}

export async function confirmLocalReferences(
  registry: Registry,
  ctx: CommandContext,
  parent: Parent,
  request: Input,
) {
  const { file, instanceId } = document(parent);
  const boundDevice =
    "deviceSession" in parent.input
      ? parent.input.deviceId
      : parent.input.runtimeDeviceId;
  if (file.resourceUri !== request.documentUri) throw missing();
  if (boundDevice && boundDevice !== request.deviceId) throw forbidden();
  const parentUri = parseFileUri(file.resourceUri);
  const targets = [];
  for (const { uri, embed, folder } of request.targets) {
    const dest = parseFileUri(uri);
    if (
      dest.ref !== parentUri.ref ||
      dest.identifier !== parentUri.identifier ||
      uri !== fileUri(parentUri.identifier, dest.path, parentUri.ref)
    )
      throw missing();
    for (const outer of parent.parentScopes)
      await readableFile(registry, ctx, outer, uri, "local", "reference");
    targets.push({
      embed,
      resourceUri: uri,
      ...(folder && { folder: await activeFolder(ctx, dest.path, folder) }),
      projectId: file.projectId,
      filePath: dest.path,
    });
  }
  const [row] = await ctx.db
    .select()
    .from(pluginViews)
    .where(eq(pluginViews.id, instanceId))
    .for("update");
  if (!row || row.savingOnly) throw missing();
  const prior = row.localReferenceVersion;
  if (prior && prior.deviceId !== request.deviceId) throw forbidden();
  if (
    row.dirty &&
    row.pendingRevision !== null &&
    row.pendingRevision !== request.revision &&
    targets.length
  )
    throw conflict();
  if (prior && request.generation < prior.generation) throw conflict();
  if (prior && prior.sourceKey !== request.sourceKey && targets.length)
    throw conflict();
  let version: Version;
  if (prior && request.generation === prior.generation) {
    if (
      prior.sourceKey !== request.sourceKey ||
      prior.etag !== request.etag ||
      prior.revision !== request.revision ||
      !prior.nonce
    )
      throw conflict();
    version = prior;
  } else {
    // The nonce is never returned. Rotating it revokes every handle for the old document.
    version = {
      deviceId: request.deviceId,
      generation: request.generation,
      sourceKey: prior?.sourceKey ?? request.sourceKey,
      etag: request.etag,
      revision: request.revision,
      nonce: randomBytes(32).toString("hex"),
    };
    await ctx.db
      .update(pluginViews)
      .set({ localReferenceVersion: version })
      .where(eq(pluginViews.id, instanceId));
  }
  if (!version.nonce) throw conflict();
  const nonce = version.nonce;
  return {
    items: targets.map(({ embed, ...target }) => ({
      ...target,
      referenceId: handle(
        nonce,
        target.resourceUri,
        embed,
        target.folder,
      ).toString("hex"),
    })),
  };
}

export async function requireLocalEmbed(
  ctx: CommandContext,
  parent: Parent,
  parentViewId: string,
  uri: string,
  referenceId: string,
  selection?: Selection,
) {
  const { instanceId, file } = document(parent);
  const [row] = await ctx.db
    .select({
      version: pluginViews.localReferenceVersion,
      savingOnly: pluginViews.savingOnly,
    })
    .from(pluginViews)
    .where(eq(pluginViews.id, instanceId))
    .for("share");
  if (!row?.version?.nonce || row.savingOnly) throw missing();
  const nonce = row.version.nonce;
  const given = Buffer.from(referenceId, "hex");
  let folder: Folder | undefined;
  if (!timingSafeEqual(handle(nonce, uri, true), given)) {
    if (!selection) throw missing();
    folder = await activeFolder(ctx, parseFileUri(uri).path, selection);
    if (!timingSafeEqual(handle(nonce, uri, true, folder), given))
      throw missing();
  }
  const { sourceKey, etag, revision, generation } = row.version;
  return {
    parentViewId,
    documentUri: file.resourceUri,
    targetUri: uri,
    ...(folder && { folder }),
    referenceId,
    sourceKey,
    etag,
    revision,
    generation,
  };
}
