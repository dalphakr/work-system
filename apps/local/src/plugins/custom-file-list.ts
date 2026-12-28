import { basename, join } from "node:path";
import {
  listedFileExtension,
  pluginCommands,
  type pluginFileItem,
  type pluginGlobalFileListInput,
  pluginLocalFileListInput,
} from "@work-system/protocol/plugins";
import type { z } from "zod";
import { changes } from "../file-operations.ts";
import { LocalError } from "../http.ts";
import { changeKinds, customFileTree } from "./custom-file-tree.ts";
import {
  forbidden,
  missing,
  type PluginFileScope,
  type ResourceRequest,
} from "./file-scope.ts";
import { conflict, type Target } from "./file-transaction.ts";
import { visibleAssets } from "./folder-assets.ts";

const scopeCommand = pluginCommands.localFileScope;
type Project = z.output<typeof scopeCommand.output>["projects"][number];
type Query = z.output<typeof pluginGlobalFileListInput> & {
  viewId: string;
  folderUri?: string;
};
type Item = z.output<typeof pluginFileItem>;
type Source = { root: string; branch: string; source: string };
type Listed = {
  item: Item;
  repository: string;
  source: string;
  extension: string;
};
const uriFor = (identifier: string, path: string) =>
  "ws-file://" +
  identifier +
  "/" +
  path.split("/").map(encodeURIComponent).join("/");

export class LocalCustomFiles {
  // A URI can be read locally only after this specific view returned its row.
  // A retained row is a lookup hint. Its grant, source and required files are
  // checked again on every read, including after an Unload or branch switch.
  private rows = new Map<string, Map<string, Listed>>();
  private readonly scope: PluginFileScope;
  constructor(scope: PluginFileScope) {
    this.scope = scope;
  }
  close(viewId: string) {
    this.rows.delete(viewId);
  }

  private async authorized(input: Query, projectIds: string[]) {
    const workspace = await this.scope.workspaceFor(input.viewId);
    const result = scopeCommand.output.parse(
      await this.scope.post(scopeCommand.name, { ...input, projectIds }),
    );
    this.scope.check(input.viewId);
    if (
      result.workspaceId !== workspace ||
      result.memberId !== this.scope.member
    )
      throw forbidden();
    return result;
  }

  private async checkout(
    project: Project,
    workspace: string,
  ): Promise<Source | null> {
    try {
      return await this.scope.workingCopy(
        project.id,
        workspace,
        project.repository,
      );
    } catch (e) {
      if (
        e instanceof LocalError &&
        ["not_connected", "folder_missing", "repository_mismatch"].includes(
          e.code,
        )
      )
        return null;
      throw e;
    }
  }

  async list(raw: unknown) {
    const { expectedMemberId, ...input } = pluginLocalFileListInput.parse(raw);
    if (expectedMemberId !== this.scope.member) throw forbidden();
    const ids = (await this.scope.projects.listMappings()).map(
      (m) => m.projectId,
    );
    const first = await this.authorized(input, ids);
    const folder = first.folderAsset;
    if (
      input.folderUri !== folder?.uri ||
      (folder &&
        (first.documentUri !== folder.uri ||
          input.kind !== "file" ||
          first.types.some((type) => type.kind !== "file")))
    )
      throw forbidden();
    const type = first.types[0];
    if (!type) return { items: [], projectIds: [] };
    if (
      "extensions" in input &&
      (first.documentUri || first.types.some((t) => t.kind !== "file"))
    )
      throw forbidden();
    const extensions = new Set(first.types.map((t) => t.extension));
    const candidates = new Map<
      string,
      { project: Project; source: Source; items: Item[] }
    >();
    for (const project of first.projects) {
      if (!ids.includes(project.id)) continue;
      const source = await this.checkout(project, first.workspaceId);
      if (!source) continue;
      if (folder) {
        if (
          project.repository !== folder.repository ||
          uriFor(project.identifier, folder.path) !== folder.uri
        )
          throw forbidden();
        await this.scope.verifyFolderDocument(
          input.viewId,
          folder,
          source,
          project.id,
        );
      }
      const entries = await customFileTree(
        source.root,
        "extension" in input ? input.extension : extensions,
        type.kind,
        first.types.map((t) => t.required),
      );
      const delta = changeKinds(entries, type.kind, await changes(source.root));
      const items: Item[] = entries.map(({ path, modifiedAt }) => ({
        projectId: project.id,
        projectIdentifier: project.identifier,
        projectName: project.name,
        name: basename(path),
        path,
        source: "local",
        kind: type.kind,
        resourceUri: uriFor(project.identifier, path),
        modifiedAt: new Date(modifiedAt).toISOString(),
        changeKind: delta.get(path),
        location: {
          type: "file",
          projectId: project.id,
          path,
          source: "local",
        },
      }));
      items.sort(
        (a, b) =>
          b.modifiedAt.localeCompare(a.modifiedAt) ||
          Buffer.from(a.path.normalize("NFC")).compare(
            Buffer.from(b.path.normalize("NFC")),
          ),
      );
      candidates.set(project.id, { project, source, items });
    }
    const current = await this.authorized(input, [...candidates.keys()]);
    if (
      current.documentUri !== first.documentUri ||
      JSON.stringify(current.folderAsset) !== JSON.stringify(folder) ||
      JSON.stringify(current.types) !== JSON.stringify(first.types)
    )
      throw conflict();
    const items: Item[] = [],
      projectIds: string[] = [];
    const found: [string, Listed][] = [];
    for (const project of current.projects) {
      const candidate = candidates.get(project.id);
      if (
        !candidate ||
        project.identifier !== candidate.project.identifier ||
        project.repository !== candidate.project.repository
      )
        continue;
      if (
        (await this.checkout(project, current.workspaceId))?.source !==
        candidate.source.source
      )
        throw conflict();
      let visible: Set<string> | undefined;
      if (folder) {
        await this.scope.verifyFolderDocument(
          input.viewId,
          folder,
          candidate.source,
          project.id,
        );
        visible = await visibleAssets(
          candidate.source.root,
          folder,
          candidate.items.map((item) => item.path),
        );
      }
      projectIds.push(project.id);
      for (const item of candidate.items) {
        if (visible && !visible.has(item.path)) continue;
        item.projectName = project.name;
        // The open document keeps its original read and write grant.
        // A folder picker returns metadata only. Reads must go through the
        // exact selection in verifyView, never a list-derived resource grant.
        if (!folder && item.resourceUri !== current.documentUri)
          found.push([
            item.resourceUri,
            {
              item,
              source: candidate.source.source,
              repository: project.repository,
              extension: listedFileExtension(item.path),
            },
          ]);
        items.push(item);
      }
    }
    this.scope.check(input.viewId);
    const rows = this.rows.get(input.viewId) ?? new Map<string, Listed>();
    for (const [uri, entry] of found) rows.set(uri, entry);
    this.rows.set(input.viewId, rows);
    return { items, projectIds };
  }

  async readable(request: ResourceRequest) {
    const rows = this.rows.get(request.viewId);
    if (!rows) return null;
    let prefix = request.uri,
      listed = rows.get(prefix);
    while (!listed && prefix.lastIndexOf("/") > "ws-file://".length) {
      prefix = prefix.slice(0, prefix.lastIndexOf("/"));
      listed = rows.get(prefix);
    }
    if (!listed) return null;
    const { item } = listed;
    const input = {
      viewId: request.viewId,
      kind: item.kind,
      extension: listed.extension,
    };
    const grant = await this.authorized(input, [item.projectId]);
    const project = grant.projects.find(
      (p) =>
        p.id === item.projectId &&
        p.identifier === item.projectIdentifier &&
        p.repository === listed.repository,
    );
    if (!project || !grant.types.length) throw missing();
    const checkout = await this.checkout(project, grant.workspaceId);
    if (!checkout || checkout.source !== listed.source) throw conflict();
    const entry = (
      await customFileTree(
        checkout.root,
        input.extension,
        item.kind,
        grant.types.map((t) => t.required),
        item.path,
      )
    ).find((e) => e.path === item.path);
    if (!entry) throw missing();
    const target = (path: string): Target => ({
      ...checkout,
      path: join(checkout.root, path),
      grant: {
        workspaceId: grant.workspaceId,
        memberId: grant.memberId,
        projectId: project.id,
        filePath: path,
        resourceUri: uriFor(project.identifier, path),
        fileSource: "local",
        ref: null,
        writable: false,
      },
    });
    this.scope.check(request.viewId);
    if (request.uri === item.resourceUri)
      return {
        target: target(item.path),
        children:
          item.kind === "folder" ? entry.children.map(target) : undefined,
      };
    const child = entry.children.find(
      (path) => uriFor(project.identifier, path) === request.uri,
    );
    if (!child) throw missing();
    return { target: target(child), children: undefined };
  }
}
