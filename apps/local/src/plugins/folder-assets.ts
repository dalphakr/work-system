import { lstat, realpath } from "node:fs/promises";
import {
  folderAssetPath,
  listedFileExtension,
  type pluginCommands,
} from "@work-system/protocol/plugins";
import { z } from "zod";
import { git, ignoredProjectPaths } from "../lifetime.ts";
import { verifyParents } from "../native-files.ts";
import { safePath } from "../projects.ts";
import { customFileTree } from "./custom-file-tree.ts";
import {
  forbidden,
  missing,
  type PluginFileScope,
  resourceRequest,
} from "./file-scope.ts";

export type FolderAsset = NonNullable<
  z.output<typeof pluginCommands.verifyView.output>["folderAsset"]
>;

export async function checkFolderDocument(root: string, folder: FolderAsset) {
  if (!folderAssetPath(folder.path, folder.extensions)) throw missing();
  const required = folder.required.map((item) => `${folder.path}/${item}`);
  verifyParents(root, required);
  if ((await ignoredProjectPaths(root, required)).size) throw missing();
  const entries = await customFileTree(
    root,
    listedFileExtension(folder.path),
    "folder",
    [folder.required],
    folder.path,
  );
  if (!entries.some(({ path }) => path === folder.path)) throw missing();
}

// Even tracked files can subsequently become ignored. Never offer those,
// hard links, nested checkouts or files inside another compound document.
export async function visibleAssets(
  root: string,
  folder: FolderAsset,
  paths: string[],
) {
  const candidates = paths.filter((path) =>
    folderAssetPath(path, folder.extensions),
  );
  const visible = new Set<string>();
  if (!candidates.length) return visible;
  const ignored = await ignoredProjectPaths(root, candidates);
  for (const path of candidates) {
    if (ignored.has(path)) continue;
    try {
      verifyParents(root, [path]);
      const full = safePath(root, path);
      const info = await lstat(full);
      if (info.isFile() && info.nlink === 1 && (await realpath(full)) === full)
        visible.add(path);
    } catch {
      // Inaccessible or concurrently removed items are not picker candidates.
    }
  }
  return visible;
}

// Explicit Project Files selections need no suffix. Ask Git for the
// exact regular entries, independently of the editor's declared-type list.
async function eligible(root: string, folder: FolderAsset, paths: string[]) {
  const candidates = paths.filter((path) =>
    folderAssetPath(path, folder.extensions),
  );
  if (!candidates.length) return new Set<string>();
  const entries = new Set(
    (
      await git(
        root,
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
        "--",
        ...candidates,
      )
    ).split("\0"),
  );
  return visibleAssets(
    root,
    folder,
    candidates.filter((path) => entries.has(path)),
  );
}

export async function checkFolderAsset(
  root: string,
  folder: FolderAsset,
  path: string,
) {
  if (!(await eligible(root, folder, [path])).has(path)) throw missing();
}

// Only the host can request this intersection. Neither the candidates nor
// their bytes are sent to the server. No selection or read grant is recorded.
export async function filterFolderAssets(
  scope: PluginFileScope,
  input: unknown,
) {
  const args = resourceRequest
    .extend({
      expectedMemberId: z.string(),
      expectedWorkspaceId: z.string(),
      uris: z
        .array(z.string().startsWith("ws-file://").max(32768))
        .min(1)
        .max(128),
    })
    .strict()
    .parse(input);
  const grant = await scope.authorize(args, "read", "folderAssets");
  const folder = grant.folderAsset;
  if (
    !folder ||
    grant.ref ||
    grant.referenceChecks?.length ||
    !grant.writable ||
    grant.memberId !== args.expectedMemberId ||
    grant.workspaceId !== args.expectedWorkspaceId ||
    grant.resourceUri !== args.uri ||
    folder.uri !== args.uri ||
    grant.writeRoot?.kind !== "folder" ||
    grant.writeRoot.uri !== args.uri ||
    grant.filePath !== folder.path
  )
    throw forbidden();
  const checkout = await scope.workingCopy(
    grant.projectId,
    grant.workspaceId,
    folder.repository,
  );
  await scope.verifyFolderDocument(
    args.viewId,
    folder,
    checkout,
    grant.projectId,
  );
  const prefix = /^ws-file:\/\/[A-Za-z0-9_-]+\//.exec(args.uri)?.[0];
  if (!prefix) throw forbidden();
  const candidates = new Map<string, string>();
  for (const uri of args.uris) {
    if (!uri.startsWith(prefix)) throw forbidden();
    const path = uri
      .slice(prefix.length)
      .split("/")
      .map(decodeURIComponent)
      .join("/");
    if (prefix + path.split("/").map(encodeURIComponent).join("/") !== uri)
      throw forbidden();
    candidates.set(path, uri);
  }
  const visible = await eligible(checkout.root, folder, [...candidates.keys()]);
  scope.check(args.viewId);
  return {
    uris: [...candidates]
      .filter(([path]) => visible.has(path))
      .map(([, uri]) => uri),
  };
}
