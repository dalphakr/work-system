import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname } from "node:path";
import {
  pluginCommands,
  type pluginLocalReferenceCheck,
} from "@work-system/protocol/plugins";
import { z } from "zod";
import { fileStamp } from "../file-access.ts";
import { LocalError } from "../http.ts";
import { git } from "../lifetime.ts";
import {
  folderIdentity,
  hash,
  id,
  type Projects,
  safePath,
  verifyRemote,
} from "../projects.ts";

import {
  checkFolderAsset,
  checkFolderDocument,
  type FolderAsset,
} from "./folder-assets.ts";

// The working-copy source already binds account, project, repository, root
// and branch. Also distinguish another checkout installed at the same path.
// Keep existing draft/etag identities unchanged.
export async function jobCheckout(copy: {
  source: string;
  root: string;
  branch: string;
}) {
  if (!copy.branch) throw forbidden();
  return hash(JSON.stringify([copy.source, await folderIdentity(copy.root)]));
}

export const resourceRequest = pluginCommands.verifyView.input.pick({
  viewId: true,
  uri: true,
});
export type ResourceRequest = z.infer<typeof resourceRequest>;
export type ReceivedSave = NonNullable<
  z.input<typeof pluginCommands.verifyView.input>["save"]
>;
type WriteBinding = {
  source: string;
  root: z.output<typeof pluginCommands.verifyView.output>["writeRoot"];
};
type DocumentDevice = NonNullable<
  z.input<typeof pluginCommands.verifyView.input>["documentDevice"]
>;
type DocumentRegistration = { workspaceId: string; device: DocumentDevice };
type AssetCheck = z.input<typeof pluginCommands.verifyView.input>["asset"];
export type ServerCommand = (
  name: string,
  input: unknown,
  signal?: AbortSignal,
) => Promise<unknown>;
const identity = z.object({
  workspace: z.object({ id }),
  member: z.object({ id }),
});
export const forbidden = () =>
  new LocalError("forbidden", "This view cannot access the resource.", 403);
export const missing = () =>
  new LocalError("not_found", "Resource not found.", 404);

export type ReferenceCheck = z.output<typeof pluginLocalReferenceCheck>;

export class PluginFileScope {
  recheckReference?: (check: ReferenceCheck) => Promise<void>;
  installedQueryFile?: (
    viewId: string,
    uri: string,
  ) =>
    | {
        projectId: string;
        workspaceId: string;
        ref?: string;
        device: DocumentDevice;
      }
    | undefined;
  checkDevAccess?: (viewId: string) => Promise<void>;
  private workspace?: string;
  private outstandingFinishes = new Map<string, Set<string>>();
  private writeBindings = new Map<string, WriteBinding>();
  private closed = new Set<string>();
  private canceling = new Set<string>();
  cancelAsset(request: ResourceRequest, id: string) {
    this.canceling.add(hash(JSON.stringify([request.viewId, request.uri, id])));
  }
  checkAssets(request: ResourceRequest, ids: string[]) {
    this.check(request.viewId);
    if (
      ids.some((id) =>
        this.canceling.has(
          hash(JSON.stringify([request.viewId, request.uri, id])),
        ),
      )
    )
      throw new LocalError("conflict", "The image input was canceled.", 409);
  }
  close(viewId: string) {
    this.closed.add(hash(viewId));
    this.writeBindings.delete(viewId);
    this.outstandingFinishes.delete(viewId);
  }
  check(viewId: string) {
    this.signal.throwIfAborted();
    if (this.closed.has(hash(viewId))) throw forbidden();
  }
  readonly projects: Projects;
  readonly member: string;
  readonly post: ServerCommand;
  readonly signal: AbortSignal;
  private readonly registration?: DocumentRegistration;
  constructor(
    projects: Projects,
    member: string,
    post: ServerCommand,
    signal: AbortSignal,
    registration?: DocumentRegistration,
  ) {
    this.projects = projects;
    this.member = member;
    this.post = post;
    this.signal = signal;
    this.registration = registration;
  }
  async workspaceFor(viewId: string) {
    this.check(viewId);
    await this.checkDevAccess?.(viewId);
    if (!this.workspace) {
      const me = identity.parse(await this.post("me.get", {}));
      if (me.member.id !== this.member) throw forbidden();
      this.workspace = me.workspace.id;
    }
    this.check(viewId);
    return this.workspace;
  }
  async queryFile(viewId: string, uri: string) {
    this.check(viewId);
    const installed = this.installedQueryFile?.(viewId, uri);
    if (installed) return installed;
    if (!this.registration) throw forbidden();
    const grant = await this.authorize({ viewId, uri }, "read", {
      documentDevice: this.registration.device,
    });
    if (
      grant.workspaceId !== this.registration.workspaceId ||
      grant.resourceUri !== uri ||
      !/\.(?:md|markdown)$/i.test(grant.filePath)
    )
      throw forbidden();
    return {
      projectId: grant.projectId,
      workspaceId: grant.workspaceId,
      ref: grant.ref ?? undefined,
      device: this.registration.device,
    };
  }
  async authorize(
    input: ResourceRequest,
    operation: "read" | "media" | "write" | "delete",
    proof?:
      | "saveImage"
      | "companions"
      | "folderAssets"
      | ReceivedSave
      | { documentDevice: DocumentDevice },
    asset?: AssetCheck,
  ) {
    const workspace = await this.workspaceFor(input.viewId);
    const checked = pluginCommands.verifyView.output.safeParse(
      await this.post(pluginCommands.verifyView.name, {
        viewId: input.viewId,
        uri: input.uri,
        operation,
        ...(typeof proof === "string"
          ? { purpose: proof }
          : proof && ("documentDevice" in proof ? proof : { save: proof })),
        ...(asset && { asset }),
      }),
    );
    if (!checked.success) throw forbidden();
    const grant = checked.data;
    if (
      grant.workspaceId !== workspace ||
      grant.memberId !== this.member ||
      ((operation === "write" || operation === "delete") && !grant.writable)
    )
      throw forbidden();
    this.check(input.viewId);
    return grant;
  }
  async verify(
    input: ResourceRequest,
    operation: "read" | "media" | "write" | "delete",
    proof?: "saveImage" | ReceivedSave,
    asset?: AssetCheck,
  ) {
    const grant = await this.authorize(input, operation, proof, asset);
    return this.resolve(input, grant);
  }
  async verifyFolderDocument(
    viewId: string,
    folder: FolderAsset,
    checkout: { root: string; source: string },
    projectId: string,
  ) {
    this.check(viewId);
    const binding = this.writeBindings.get(viewId);
    if (
      binding?.root?.kind !== "folder" ||
      binding.root.uri !== folder.uri ||
      binding.source !== checkout.source ||
      folder.projectId !== projectId
    )
      throw forbidden();
    await checkFolderDocument(checkout.root, folder);
    this.check(viewId);
  }
  async resolve(
    input: ResourceRequest,
    grant: z.output<typeof pluginCommands.verifyView.output>,
    checkAncestors = true,
  ) {
    const source = grant.ref
      ? await this.pinnedCopy(
          grant.projectId,
          grant.workspaceId,
          grant.ref,
          grant.localHeadRepository,
        )
      : await this.workingCopy(
          grant.projectId,
          grant.workspaceId,
          grant.folderAsset?.repository,
        );
    if (grant.folderAsset) {
      if (
        grant.ref ||
        grant.writable ||
        grant.writeRoot ||
        grant.referenceChecks?.length ||
        input.uri !== grant.resourceUri
      )
        throw forbidden();
      await this.verifyFolderDocument(
        input.viewId,
        grant.folderAsset,
        source,
        grant.projectId,
      );
      await checkFolderAsset(source.root, grant.folderAsset, grant.filePath);
    }
    if (checkAncestors && grant.referenceChecks?.length) {
      if (grant.writable || !this.recheckReference) throw missing();
      for (const check of grant.referenceChecks) {
        await this.recheckReference(check);
        if (check.sourceKey !== source.source) throw missing();
      }
    }
    this.check(input.viewId);
    if (grant.writable && !this.writeBindings.has(input.viewId)) {
      this.writeBindings.set(input.viewId, {
        source: source.source,
        root: grant.writeRoot,
      });
    }
    return { grant, ...source, path: safePath(source.root, grant.filePath) };
  }
  async finishWrite(viewId: string, writeId: string) {
    try {
      await this.post(pluginCommands.finishWrite.name, { viewId, writeId });
      const ids = this.outstandingFinishes.get(viewId);
      ids?.delete(writeId);
      if (!ids?.size) this.outstandingFinishes.delete(viewId);
    } catch {
      // Disk replacement can already have succeeded. Retry retirement on the
      // same session; closing the server view also removes its received writes.
      if (this.signal.aborted || this.closed.has(hash(viewId))) return;
      const ids = this.outstandingFinishes.get(viewId) ?? new Set<string>();
      ids.add(writeId);
      this.outstandingFinishes.set(viewId, ids);
    }
  }
  async writeBinding(input: ResourceRequest) {
    this.check(input.viewId);
    for (const id of this.outstandingFinishes.get(input.viewId) ?? [])
      await this.finishWrite(input.viewId, id);
    const cached = this.writeBindings.get(input.viewId);
    if (cached) return cached;
    // Creates can arrive before the first read. Ask for the server-bound root.
    const target = await this.verify(input, "read");
    if (!target.grant.writable) throw forbidden();
    return { source: target.source, root: target.grant.writeRoot };
  }
  async workingCopy(
    projectId: string,
    workspaceId: string,
    repository?: string,
  ) {
    const { root, m } = await this.projects.resolve(projectId);
    if (repository !== undefined) {
      if (repository.toLowerCase() !== m.repository.toLowerCase())
        throw new LocalError(
          "repository_mismatch",
          "The connected repository changed.",
          409,
        );
      await verifyRemote(m);
    }
    const branch =
      (await git(root, "branch", "--show-current")).trimEnd() ||
      (await git(root, "rev-parse", "HEAD")).trimEnd();
    const source = hash(
      JSON.stringify([
        workspaceId,
        this.member,
        projectId,
        m.repository,
        root,
        branch,
      ]),
    );
    return { root, branch, source };
  }
  // Ordinary fixed refs survive branch switches. A local comparison is valid
  // only while this repository still has the requested HEAD (06 FL-05).
  async pinnedCopy(
    projectId: string,
    workspaceId: string,
    ref: string,
    headRepository?: string,
  ) {
    const { root, m } = await this.projects.resolve(projectId);
    if (headRepository !== undefined) {
      if (headRepository.toLowerCase() !== m.repository.toLowerCase())
        throw forbidden();
      await verifyRemote(m);
      const head = await git(root, "rev-parse", "--verify", "HEAD").catch(
        () => "",
      );
      if (head.trimEnd() !== ref) throw missing();
    }
    const source = hash(
      JSON.stringify([
        workspaceId,
        this.member,
        projectId,
        m.repository,
        root,
        { ref },
      ]),
    );
    return { root, branch: ref, source };
  }
}

export { fileStamp };

// Stream the verified descriptor even if the path is renamed later.
export async function openRegular(path: string) {
  const parent = dirname(path);
  if ((await realpath(parent).catch(() => null)) !== parent) throw missing();
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch(() => {
    throw missing();
  });
  try {
    const info = await file.stat({ bigint: true }),
      actual = await lstat(path, { bigint: true });
    if (
      !info.isFile() ||
      !actual.isFile() ||
      info.dev !== actual.dev ||
      info.ino !== actual.ino ||
      (await realpath(path)) !== path
    )
      throw missing();
    return {
      file,
      size: Number(info.size),
      stamp: fileStamp(info),
    };
  } catch {
    await file.close();
    throw missing();
  }
}
