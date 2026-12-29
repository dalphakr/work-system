import {
  listedFileExtension,
  pluginCommands,
  type pluginFileItem,
  pluginLocalFileListInput,
} from "@work-system/protocol/plugins";
import { projectCommands } from "@work-system/protocol/projects";
import type { z } from "zod";
import { callCommand } from "../../api.ts";
import { authorize, errorCode } from "../files/access.ts";
import { checkout, inspect, sourceOf } from "../files/checkout.ts";
import { workingTree } from "../files/status.ts";
import { requireRepository, withTabletRepo } from "../git/index.ts";
import {
  active,
  canonical,
  conflict,
  type FileBinding,
  forbidden,
  serverViewId,
  type View,
} from "./scope.ts";

export async function listFiles(
  view: View,
  raw: unknown,
  signal?: AbortSignal,
) {
  const { expectedMemberId, viewId, folderUri, ...query } =
    pluginLocalFileListInput.parse(raw);
  if (
    view.memberId !== expectedMemberId ||
    folderUri ||
    query.kind === "folder" ||
    view.file?.ref
  )
    throw forbidden();
  const key =
    "extensions" in query
      ? "declared"
      : JSON.stringify([query.extension, query.kind]);
  const pending: FileBinding[] = [];
  view.listed.set(key, pending);
  const projectIds = view.file
    ? [view.file.identity.projectId]
    : (await callCommand(projectCommands.list, {}, signal)).projects
        .filter((p) => p.role && !p.archived && p.access === "granted")
        .map((p) => p.id);
  const scope = async () => {
    active(view, signal);
    const result = await callCommand(
      pluginCommands.localFileScope,
      { ...query, viewId: serverViewId(view), projectIds },
      signal,
    );
    if (
      result.workspaceId !== view.workspaceId ||
      result.memberId !== view.memberId ||
      result.folderAsset ||
      result.documentUri !== view.file?.uri ||
      result.projects.some((p) => !projectIds.includes(p.id))
    )
      throw forbidden();
    active(view, signal);
    return result;
  };
  const first = await scope();
  const extensions = new Set(
    first.types
      .filter(
        (type) =>
          type.kind === "file" &&
          view.extensions.has(type.extension) &&
          (!("extension" in query) || type.extension === query.extension),
      )
      .map((type) => type.extension),
  );
  const bindings: FileBinding[] = [];
  const items: z.output<typeof pluginFileItem>[] = [];
  const replaced: string[] = [];
  if (extensions.size)
    for (const project of first.projects) {
      try {
        await withTabletRepo(
          project.id,
          async (repo) => {
            active(view, signal);
            authorize(
              repo,
              {
                projectId: project.id,
                expectedWorkspaceId: view.workspaceId,
                expectedMemberId,
              },
              view.file?.identity,
              false,
            );
            if (
              repo.identity.repository.toLowerCase() !==
              project.repository.toLowerCase()
            )
              throw forbidden();
            await requireRepository(repo);
            const c = await checkout(repo, undefined, signal);
            const root = (await repo.fs.promises.lstat(repo.dir)).ino;
            if (
              view.file &&
              (view.file.source !== sourceOf(c, view.file.path) ||
                root !== view.file.root)
            )
              throw conflict();
            const { paths, changes } = await workingTree(c);
            const kinds = new Map(changes.map((row) => [row.path, row.status]));
            for (const path of paths) {
              if (!extensions.has(listedFileExtension(path))) continue;
              const info = await inspect(repo, path);
              if (!info?.isFile()) continue;
              const uri = canonical(project.identifier, path);
              bindings.push({
                uri,
                path,
                identity: { ...repo.identity },
                source: sourceOf(c, path),
                writable: false,
                head: false,
                root,
              });
              items.push({
                name: path.split("/").at(-1) ?? path,
                projectId: project.id,
                projectName: project.name,
                projectIdentifier: project.identifier,
                source: "local",
                kind: "file",
                resourceUri: uri,
                path,
                modifiedAt: new Date(info.mtimeMs).toISOString(),
                changeKind: kinds.get(path),
                location: {
                  type: "file",
                  projectId: project.id,
                  source: "local",
                  path,
                },
              });
            }
            replaced.push(project.id);
          },
          signal,
        );
      } catch (error) {
        if (view.file || errorCode(error) !== "not_connected") throw error;
      }
    }
  const current = await scope();
  if (
    view.listed.get(key) !== pending ||
    JSON.stringify(first) !== JSON.stringify(current)
  )
    throw conflict();
  view.listed.set(key, bindings);
  items.sort(
    (a, b) =>
      b.modifiedAt.localeCompare(a.modifiedAt) || a.path.localeCompare(b.path),
  );
  return { projectIds: replaced, items };
}
