import { isUtf8 } from "node:buffer";
import { lstat, readdir, readFile, realpath, rm } from "node:fs/promises";
import { extname, join } from "node:path";
import { pluginBridge } from "@work-system/protocol/plugins";
import { z } from "zod";
import { saveDocumentImage } from "../document-image.ts";
import { LocalError } from "../http.ts";
import { hash, id, store } from "../projects.ts";
import { retirePrepared, savedAssetRevision } from "./asset-journal.ts";
import { companions } from "./companions.ts";
import { LocalCustomFiles } from "./custom-file-list.ts";
import {
  customFileSqliteStamp,
  runCustomFileSqlite,
} from "./custom-file-sqlite.ts";
import { cancelAssets, prepareAssets, writeAssets } from "./document-assets.ts";
import { DocumentReferences } from "./document-references.ts";
import {
  forbidden,
  jobCheckout,
  missing,
  openRegular,
  type PluginFileScope,
  type ResourceRequest,
  resourceRequest,
} from "./file-scope.ts";
import {
  absent,
  commitFiles,
  confirmSnapshot,
  conflict,
  contentEtag,
  type Mutation,
  type Observation,
  observeFile,
  snapshot,
  type Target,
} from "./file-transaction.ts";
import { filterFolderAssets } from "./folder-assets.ts";
import { mediaTypes } from "./media.ts";
import { pinnedFolder, readPinned } from "./pinned-view.ts";

const version = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const edit = z.object({
  editVersion: version.optional(),
  source: z.string().optional(),
});
const view = resourceRequest.pick({ viewId: true }).strip();
const draftInput = resourceRequest.extend({
  ifMatch: z.string().min(1),
  editVersion: version,
  text: z.string(),
});
const draftData = draftInput
  .pick({
    ifMatch: true,
    editVersion: true,
    text: true,
  })
  .strip();
const write = pluginBridge["openai/resources/write"];
const remove = pluginBridge["work-system/resources/delete"];
const batch = pluginBridge["work-system/resources/writeBatch"];
const textTypes = new Map(
  Object.entries({
    md: "text/markdown",
    markdown: "text/markdown",
    json: "application/json",
    csv: "text/csv",
    txt: "text/plain",
    html: "text/html",
    css: "text/css",
    js: "text/javascript",
    xml: "application/xml",
    yaml: "application/yaml",
    yml: "application/yaml",
  }),
);
function mime(path: string) {
  const ext = extname(path).slice(1).toLowerCase();
  return (
    mediaTypes.get(ext) ?? textTypes.get(ext) ?? "application/octet-stream"
  );
}
function mutation(
  op: z.output<typeof batch>["operations"][number],
  revision: number,
): Mutation {
  if (op.type === "delete")
    return {
      uri: op.uri,
      operation: "delete",
      ifMatch: op.ifMatch,
      bytes: null,
      revision,
    };
  const bytes =
    op.text === undefined
      ? Buffer.from(z.base64().parse(op.blob), "base64")
      : Buffer.from(op.text);
  return {
    operation: "write",
    uri: op.uri,
    ifMatch: op.ifMatch,
    bytes,
    revision,
  };
}
type Original = {
  source: string;
  filePath: string;
  projectId: string;
  uri: string;
};
type ViewState = {
  source: string;
  jobCheckout?: string;
  folder?: { root: string; members: Set<string>; document?: string };
  originals: Map<string, Original>;
  drafts: Map<string, { etag: string; revision: number; digest: string }>;
  readEtags: Map<string, string>;
  versions: Map<string, number>;
  observed: Map<
    string,
    { filePath: string; projectId: string; file: Observation }
  >;
};

export class PluginFiles {
  private scope: PluginFileScope;
  readonly customFiles: LocalCustomFiles;
  private views = new Map<string, ViewState>();
  private readonly references?: DocumentReferences;
  constructor(
    scope: PluginFileScope,
    device?: { deviceId: string; deviceKey: string },
  ) {
    this.scope = scope;
    this.customFiles = new LocalCustomFiles(scope);
    if (device) {
      const refs = new DocumentReferences(scope, device, (r, source) => {
        const state = this.views.get(r.viewId);
        return state?.source === source ? state.versions.get(r.uri) : undefined;
      });
      this.references = refs;
      scope.recheckReference = (check) => refs.recheck(check);
    }
  }
  invalidate(name: string, input: unknown) {
    if (name === "local.plugin.closeView")
      this.scope.close(
        resourceRequest.pick({ viewId: true }).parse(input).viewId,
      );
    if (name === "local.plugin.cancelAssets") {
      const args = resourceRequest
        .extend({ operationId: z.uuid() })
        .strip()
        .parse(input);
      this.scope.cancelAsset(args, args.operationId);
    }
  }
  close(viewId: string) {
    this.customFiles.close(viewId);
    this.scope.close(viewId);
    retirePrepared(this.scope.projects, hash(viewId));
    this.views.delete(viewId);
    this.references?.close(viewId);
  }
  sqlite(
    name: "local.customFile.sqliteQuery" | "local.customFile.sqliteExec",
    input: unknown,
  ) {
    return runCustomFileSqlite(this.scope, name, input);
  }
  sqliteStamp(input: unknown) {
    return customFileSqliteStamp(this.scope, input);
  }
  private state(viewId: string, source: string) {
    let state = this.views.get(viewId);
    if (!state) {
      state = {
        source,
        originals: new Map(),
        drafts: new Map(),
        readEtags: new Map(),
        versions: new Map(),
        observed: new Map(),
      };
      this.views.set(viewId, state);
    }
    return state;
  }
  private draftFile(source: string, filePath: string) {
    return join(
      this.scope.projects.dir,
      "plugin-drafts",
      `${hash(JSON.stringify([source, filePath]))}.json`,
    );
  }
  private async readDraft(source: string, filePath: string) {
    const json = await readFile(this.draftFile(source, filePath), "utf8").catch(
      (error) => {
        if (absent(error)) return null;
        throw error;
      },
    );
    return json === null ? null : draftData.parse(JSON.parse(json));
  }

  private async list(
    request: ResourceRequest,
    root: Target,
    children?: Target[],
  ) {
    const items: {
      path: string;
      uri: string;
      size: number;
      etag: string;
      mimeType: string;
    }[] = [];
    async function append(path: string, target: Target) {
      const data = await snapshot(target);
      if (!data) throw conflict();
      items.push({
        path,
        uri: target.grant.resourceUri,
        size: data.bytes.length,
        etag: data.etag,
        mimeType: mime(path),
      });
    }
    const visit = async (folder: string, prefix: string) => {
      if ((await realpath(folder)) !== folder) throw missing();
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        if (
          entry.name.toLowerCase() === ".git" ||
          entry.name.includes("\\") ||
          entry.isSymbolicLink()
        )
          continue;
        const path = prefix + entry.name;
        if (entry.isDirectory()) {
          await visit(join(folder, entry.name), `${path}/`);
          continue;
        }
        if (!entry.isFile()) continue;
        const uri =
          root.grant.resourceUri +
          "/" +
          path.split("/").map(encodeURIComponent).join("/");
        const target = await this.scope.verify(
          { viewId: request.viewId, uri },
          "read",
        );
        if (
          target.source !== root.source ||
          target.path !== join(folder, entry.name)
        )
          throw forbidden();
        await append(path, target);
      }
    };
    if (children) {
      for (const target of children)
        await append(
          target.grant.filePath.slice(root.grant.filePath.length + 1),
          target,
        );
    } else await visit(root.path, "");
    return items.sort((a, b) => a.path.localeCompare(b.path));
  }
  // A folder grant alone is insufficient for recovery. Require the exact
  // member returned by this view's own verified root listing, on this source.
  private checkDraft(
    request: ResourceRequest,
    grant: Target["grant"],
    source: string,
  ) {
    const { uri, viewId } = request;
    if (!grant.writable || grant.ref || grant.resourceUri !== uri)
      throw forbidden();
    const root = grant.writeRoot;
    if (!root) return; // Compatibility with servers predating writeRoot.
    if (root.kind === "file") {
      if (root.uri !== uri) throw forbidden();
      return;
    }
    const state = this.views.get(viewId);
    const folder = state?.folder;
    if (
      !folder ||
      folder.root !== root.uri ||
      !folder.members.has(uri) ||
      (folder.document && folder.document !== uri)
    )
      throw forbidden();
    if (state?.source !== source) throw conflict();
    folder.document = uri;
  }
  private async read(request: ResourceRequest, withDraft = false) {
    // A recovery read is always for the writable document, never a listed file.
    const listed = withDraft ? null : await this.customFiles.readable(request);
    const resolve = async () =>
      listed
        ? (await this.customFiles.readable(request))?.target
        : this.scope.verify(request, "read");
    const target = listed?.target ?? (await this.scope.verify(request, "read"));
    const checkDocument = (file: Target) => {
      this.checkDraft(request, file.grant, file.source);
      const state = this.views.get(request.viewId);
      if (state && state.source !== file.source) throw conflict();
    };
    if (withDraft) checkDocument(target);
    const prior = this.views.get(request.viewId);
    if (
      prior?.folder?.members.has(request.uri) &&
      prior.source !== target.source
    )
      throw conflict();
    if (target.grant.ref) {
      const result = await this.readPinned(request, target);
      if (
        target.grant.localHeadRepository &&
        (await resolve())?.source !== target.source
      )
        throw missing();
      return result;
    }
    const uri = target.grant.resourceUri;
    const info = await lstat(target.path).catch((error) => {
      if (withDraft && absent(error)) return null;
      throw missing();
    });
    if (info && (await realpath(target.path).catch(() => null)) !== target.path)
      throw missing();
    const root = target.grant.writeRoot;
    // Remember the checkout of the document read, before a later job can
    // be requested. A project asset read must never retarget the editor.
    const checkout =
      root?.uri === uri && !prior?.jobCheckout
        ? await jobCheckout(target).catch(() => undefined)
        : undefined;
    if (
      root?.uri === uri &&
      info &&
      info.isDirectory() !== (root.kind === "folder")
    )
      throw conflict();
    if (info?.isDirectory()) {
      if (withDraft || (listed && !listed.children)) throw missing();
      const items = await this.list(request, target, listed?.children);
      if (listed || root?.uri === uri) {
        const current = await resolve();
        if (
          !current ||
          current.source !== target.source ||
          current.path !== target.path ||
          current.grant.resourceUri !== uri
        )
          throw conflict();
        if (
          root &&
          (!current.grant.writable ||
            current.grant.writeRoot?.kind !== root.kind ||
            current.grant.writeRoot.uri !== root.uri)
        )
          throw forbidden();
      }
      this.scope.check(request.viewId);
      const state = this.state(request.viewId, target.source);
      if (root?.kind === "folder" && root.uri === uri) {
        if (state.source !== target.source) throw conflict();
        state.jobCheckout ??= checkout;
        state.folder = {
          root: uri,
          members: new Set(items.map((item) => item.uri)),
          document: state.folder?.document,
        };
      }
      return {
        contents: [
          { uri, mimeType: "application/json", text: JSON.stringify(items) },
        ],
      };
    }
    // Share only this read's resolved checkout. The second verification must
    // still see a live grant and the same checkout after both reads finish.
    const [file, draft] = await Promise.all([
      snapshot(target),
      withDraft
        ? this.readDraft(target.source, target.grant.filePath)
        : undefined,
    ]);
    if (!file && !draft) throw missing();
    const current = await resolve();
    if (
      !current ||
      current.source !== target.source ||
      current.path !== target.path ||
      current.grant.resourceUri !== uri
    )
      throw conflict();
    if (withDraft) checkDocument(current);
    await confirmSnapshot(current, file?.stamp);
    this.scope.check(request.viewId);
    if (!file) return { contents: [], draft, deleted: true };
    const state = this.state(request.viewId, target.source);
    if (state.source === target.source) {
      state.jobCheckout ??= checkout;
      state.observed.set(uri, {
        filePath: current.grant.filePath,
        projectId: current.grant.projectId,
        file: { etag: file.etag, stamp: file.stamp },
      });
    }
    if (current.grant.writable && state.source === target.source)
      state.originals.set(file.etag, {
        source: target.source,
        filePath: target.grant.filePath,
        projectId: target.grant.projectId,
        uri,
      });
    const editVersion = Math.max(
      state.versions.get(uri) ?? 0,
      savedAssetRevision(
        this.scope.projects,
        hash(request.viewId),
        uri,
        file.etag,
      ),
    );
    state.versions.set(uri, editVersion);
    if (state.source === target.source) state.readEtags.set(uri, file.etag);
    await this.references?.changed(
      request.viewId,
      uri,
      file.etag,
      editVersion,
      target.source,
    );
    this.scope.check(request.viewId);
    const body =
      isUtf8(file.bytes) && !file.bytes.includes(0)
        ? { text: file.bytes.toString("utf8") }
        : { blob: file.bytes.toString("base64") };
    return {
      ...(state.source === target.source && { sourceVerified: true }),
      ...(withDraft && { draft }),
      contents: [
        {
          uri,
          mimeType: mime(target.path),
          ...body,
          _meta: { etag: file.etag, revision: editVersion, editVersion },
        },
      ],
    };
  }
  // 06 FS-03: a pinned commit is read from this device's Git objects and
  // stays read-only, so no originals or drafts are kept for it.
  private async readPinned(request: ResourceRequest, target: Target) {
    const uri = target.grant.resourceUri;
    const files = await pinnedFolder(this.scope, target);
    if (files) {
      const items = [];
      for (const file of files) {
        const filePath = `${target.grant.filePath}/${file.path}`;
        const child = new URL(uri);
        child.pathname = `/${filePath.split("/").map(encodeURIComponent).join("/")}`;
        const verified = await this.scope.verify(
          { viewId: request.viewId, uri: child.href },
          "read",
        );
        if (
          verified.source !== target.source ||
          verified.grant.filePath !== filePath
        )
          throw forbidden();
        items.push({
          path: file.path,
          uri: verified.grant.resourceUri,
          size: file.size,
          etag: contentEtag(verified, file.object),
          mimeType: mime(file.path),
        });
      }
      items.sort((a, b) => a.path.localeCompare(b.path));
      this.scope.check(request.viewId);
      return {
        contents: [
          { uri, mimeType: "application/json", text: JSON.stringify(items) },
        ],
      };
    }
    const file = await readPinned(this.scope, target);
    this.scope.check(request.viewId);
    // Embedded references in a pinned Markdown file check this version.
    const state = this.state(request.viewId, target.source);
    const editVersion = state.versions.get(uri) ?? 0;
    if (state.source === target.source) {
      state.versions.set(uri, editVersion);
      state.readEtags.set(uri, file.etag);
    }
    const body =
      isUtf8(file.bytes) && !file.bytes.includes(0)
        ? { text: file.bytes.toString("utf8") }
        : { blob: file.bytes.toString("base64") };
    return {
      contents: [
        {
          uri,
          mimeType: mime(target.path),
          ...body,
          _meta: { etag: file.etag, revision: editVersion, editVersion },
        },
      ],
    };
  }

  private savedDocument(
    state: ViewState,
    uri: string,
    revision: number,
    etag: string | null | undefined,
    previous: string | null | undefined,
  ) {
    if (revision < (state.versions.get(uri) ?? 0)) return;
    state.versions.set(uri, revision);
    const edit = state.drafts.get(uri);
    if (etag && edit && edit.revision > revision && edit.etag === previous)
      edit.etag = etag;
    else state.drafts.delete(uri);
    if (etag) state.readEtags.set(uri, etag);
    else state.readEtags.delete(uri);
  }

  private noteEdit(
    viewId: string,
    uri: string,
    edit: { etag: string; revision: number; digest?: string },
  ) {
    const state = this.views.get(viewId);
    if (
      !state ||
      state.readEtags.get(uri) !== edit.etag ||
      edit.revision < (state.versions.get(uri) ?? 0)
    )
      throw conflict();
    const prior = state.drafts.get(uri);
    if (
      prior &&
      prior.etag === edit.etag &&
      (prior.revision > edit.revision ||
        (prior.revision === edit.revision && prior.digest !== edit.digest))
    )
      throw conflict();
    // Undo can return to the saved bytes at a newer editing revision.
    if (edit.digest === undefined) {
      state.drafts.delete(uri);
      state.versions.set(uri, edit.revision);
    } else {
      if (edit.revision === state.versions.get(uri)) throw conflict();
      state.drafts.set(uri, { ...edit, digest: edit.digest });
    }
  }

  async queryDocument(
    request: ResourceRequest & {
      etag: string;
      revision: number;
      documentText?: string;
    },
  ) {
    const target = await this.scope.verify(request, "read");
    const { uri, etag, revision } = request;
    const state = this.views.get(request.viewId);
    if (
      !state ||
      state.source !== target.source ||
      target.grant.resourceUri !== uri ||
      state.readEtags.get(uri) !== etag
    )
      throw conflict();
    const limit = 2 * 1024 * 1024;
    const file = target.grant.ref
      ? await readPinned(this.scope, target, limit)
      : await snapshot(target, limit);
    if (
      !file ||
      file.etag !== etag ||
      !isUtf8(file.bytes) ||
      file.bytes.includes(0)
    )
      throw conflict();
    const draft = state.drafts.get(uri);
    let text = file.bytes.toString("utf8");
    if (draft) {
      if (
        !target.grant.writable ||
        target.grant.ref ||
        draft.etag !== etag ||
        draft.revision !== revision
      )
        throw conflict();
      const candidate = request.documentText;
      if (candidate === undefined || hash(candidate) !== draft.digest)
        throw conflict();
      text = candidate;
    } else if (state.versions.get(uri) !== revision) throw conflict();
    if (request.documentText !== undefined && request.documentText !== text)
      throw conflict();
    this.scope.check(request.viewId);
    return {
      text,
      root: target.root,
      checkout: target.branch,
      source: target.source,
      ref: target.grant.ref,
      workspaceId: target.grant.workspaceId,
      projectId: target.grant.projectId,
    };
  }

  private async observedTarget(request: ResourceRequest) {
    const grant = await this.scope.authorize(request, "read");
    const state = this.views.get(request.viewId);
    const observed = state?.observed.get(grant.resourceUri);
    if (!state || !observed)
      throw new LocalError(
        "source_uninitialized",
        "Read this file first.",
        409,
      );
    if (
      observed.filePath !== grant.filePath ||
      observed.projectId !== grant.projectId
    )
      throw missing();
    try {
      const target = await this.scope.resolve(request, grant);
      return target.source === state.source ? { target, observed } : null;
    } catch (error) {
      if (
        error instanceof LocalError &&
        (error.code === "not_connected" || error.code === "folder_missing")
      )
        return null;
      throw error;
    }
  }
  private async sourceStatus(request: ResourceRequest) {
    try {
      const initial = await this.observedTarget(request);
      const file =
        initial &&
        (await observeFile(
          initial.target,
          initial.observed.file,
          this.scope.signal,
        ));
      const current = await this.observedTarget(request);
      this.scope.check(request.viewId);
      if (!current) return { sameSource: false, state: "sourceChanged" };
      if (!initial) throw conflict();
      const { writable } = current.target.grant;
      if (!file) return { sameSource: true, state: "deleted", writable };
      current.observed.file = file;
      return { sameSource: true, state: "present", etag: file.etag, writable };
    } catch (error) {
      if (this.scope.signal.aborted) throw missing();
      if (error instanceof LocalError) {
        if ([401, 403, 404].includes(error.status)) throw missing();
        if (error.code === "source_uninitialized" || error.code === "conflict")
          throw error;
      }
      throw new LocalError(
        "source_unavailable",
        "File status is unavailable.",
        503,
      );
    }
  }

  // Only the host calls this command. A caller needs a real observation
  // of its exact document. A separate host-owned job grant has no bytes,
  // so it can only confirm the checkout already pinned by the caller.
  private async jobSource(input: unknown) {
    const {
      viewId,
      uri,
      rootUri,
      expected,
      expectedMemberId,
      expectedWorkspaceId,
    } = resourceRequest
      .extend({
        rootUri: resourceRequest.shape.uri,
        expectedMemberId: id,
        expectedWorkspaceId: id,
        expected: z.hash("sha256").optional(),
      })
      .parse(input);
    const target = await this.scope.verify({ viewId, uri }, "read");
    const { grant } = target;
    if (
      grant.memberId !== expectedMemberId ||
      grant.workspaceId !== expectedWorkspaceId ||
      !grant.writable ||
      grant.ref !== null ||
      grant.resourceUri !== uri ||
      grant.writeRoot?.uri !== rootUri ||
      grant.referenceChecks?.length ||
      (expected && uri !== rootUri)
    )
      throw forbidden();
    const checkout = await jobCheckout(target);
    this.scope.check(viewId);
    if (expected) {
      if (checkout !== expected) throw conflict();
    } else {
      const state = this.views.get(viewId);
      if (
        state?.jobCheckout !== checkout ||
        state.source !== target.source ||
        !state.observed.has(uri) ||
        (grant.writeRoot.kind === "folder"
          ? state.folder?.root !== rootUri ||
            !state.folder.members.has(uri) ||
            (state.folder.document && state.folder.document !== uri)
          : uri !== rootUri)
      )
        throw conflict();
    }
    return { checkout };
  }

  async command(name: string, input: unknown) {
    if (name === "local.plugin.filterFolderAssets")
      return filterFolderAssets(this.scope, input);
    if (
      name === "local.plugin.companions" ||
      name === "local.plugin.writeCompanion"
    ) {
      const { viewId } = view.parse(input);
      const state = this.views.get(viewId);
      const result = await companions(
        this.scope,
        input,
        name === "local.plugin.writeCompanion",
        state,
      );
      if (state && "etag" in result && result.etag)
        this.savedDocument(
          state,
          result.uri,
          (state.versions.get(result.uri) ?? 0) + 1,
          result.etag,
          state.readEtags.get(result.uri),
        );
      return result;
    }
    if (
      name === "local.plugin.resolveDocumentReference" ||
      name === "local.plugin.resolveDocumentLink"
    ) {
      if (!this.references) throw missing();
      return this.references.resolve(
        input,
        name === "local.plugin.resolveDocumentLink",
      );
    }
    if (name === "local.plugin.noteDocumentEdit") {
      const args = resourceRequest
        .extend({
          etag: z.string().min(1),
          revision: version,
          digest: z.hash("sha256").optional(),
        })
        .strict()
        .parse(input);
      await this.scope.queryFile(args.viewId, args.uri);
      const target = await this.scope.verify(args, "read");
      const state = this.views.get(args.viewId);
      if (
        !target.grant.writable ||
        target.grant.ref ||
        (state && state.source !== target.source)
      )
        throw forbidden();
      this.scope.check(args.viewId);
      this.scope.installedQueryFile?.(args.viewId, args.uri);
      this.noteEdit(args.viewId, args.uri, {
        etag: args.etag,
        revision: args.revision,
        digest: args.digest,
      });
      return { revision: args.revision };
    }
    if (name === "local.plugin.cancelAssets")
      return cancelAssets(this.scope, input);
    if (name === "local.plugin.prepareAssets") {
      const { viewId, uri, ifMatch } = resourceRequest
        .extend({ ifMatch: z.string() })
        .strip()
        .parse(input);
      const state = this.views.get(viewId),
        original = state?.originals.get(ifMatch);
      return prepareAssets(
        this.scope,
        input,
        state && {
          source: state.source,
          etag: original?.uri === uri ? ifMatch : undefined,
          revision: state.versions.get(uri) ?? 0,
        },
      );
    }
    const counter = z
      .object({ revision: version.optional(), editVersion: version.optional() })
      .passthrough()
      .parse(input);
    if (counter.revision !== undefined) {
      if (
        counter.editVersion !== undefined &&
        counter.editVersion !== counter.revision
      )
        throw conflict();
      const { revision, ...rest } = counter;
      if (
        name === "local.plugin.keepDraft" ||
        name === "local.plugin.discardDraft"
      )
        input = { ...rest, editVersion: revision };
      else if (name === "local.plugin.write")
        input = { ...counter, editVersion: revision };
    }
    if (name === "local.plugin.jobSource") return this.jobSource(input);
    if (name === "local.plugin.sourceStatus")
      return this.sourceStatus(resourceRequest.parse(input));
    if (name === "local.plugin.read")
      return this.read(resourceRequest.parse(input));
    if (name === "local.plugin.saveImage") {
      const request = resourceRequest.strip().parse(input);
      return saveDocumentImage(input, this.scope.projects.dir, async () => {
        const target = await this.scope.verify(request, "write", "saveImage");
        const state = this.views.get(request.viewId);
        if (
          !state ||
          state.source !== target.source ||
          !Array.from(state.originals.values()).some(
            (o) =>
              o.source === target.source && o.uri === target.grant.resourceUri,
          )
        )
          throw conflict();
        const { file } = await openRegular(target.path);
        await file.close();
        return { path: target.path, root: target.root };
      });
    }
    if (name === "local.plugin.keepDraft") {
      const args = draftInput.parse(input);
      const grant = await this.scope.authorize(args, "write");
      const original = this.views.get(args.viewId)?.originals.get(args.ifMatch);
      if (
        !original ||
        original.uri !== grant.resourceUri ||
        original.projectId !== grant.projectId ||
        original.filePath !== grant.filePath
      )
        throw conflict();
      this.checkDraft(args, grant, original.source);
      const previous = await this.readDraft(original.source, original.filePath);
      if (previous && previous.editVersion > args.editVersion) throw conflict();
      this.scope.check(args.viewId);
      await store(
        this.draftFile(original.source, original.filePath),
        draftData.parse(args),
      );
      return { kept: true, editVersion: args.editVersion };
    }
    if (
      name === "local.plugin.readDraft" &&
      z.object({ includeResource: z.boolean().optional() }).parse(input)
        .includeResource
    )
      return this.read(resourceRequest.strip().parse(input), true);
    if (
      name === "local.plugin.readDraft" ||
      name === "local.plugin.discardDraft"
    ) {
      const args = resourceRequest.strip().parse(input);
      const target = await this.scope.verify(args, "read");
      this.checkDraft(args, target.grant, target.source);
      const draft = await this.readDraft(target.source, target.grant.filePath);
      if (target.grant.writeRoot?.kind === "folder") {
        const current = await this.scope.verify(args, "read");
        this.checkDraft(args, current.grant, current.source);
        if (target.source !== current.source || target.path !== current.path)
          throw conflict();
      }
      this.scope.check(args.viewId);
      if (name === "local.plugin.readDraft") return { draft };
      if (draft) {
        const expected = draftInput
          .pick({ editVersion: true, ifMatch: true })
          .strip()
          .parse(input);
        if (
          draft.editVersion !== expected.editVersion ||
          draft.ifMatch !== expected.ifMatch
        )
          throw conflict();
        await rm(this.draftFile(target.source, target.grant.filePath), {
          force: true,
        });
      }
      if (draft) {
        const state = this.views.get(args.viewId),
          current = state?.drafts.get(args.uri);
        if (
          current?.etag === draft.ifMatch &&
          current.revision === draft.editVersion
        )
          state?.drafts.delete(args.uri);
      }
      return { discarded: true };
    }
    const { viewId } = view.parse(input);
    const { source, editVersion } = edit.parse(input);
    let operations: z.output<typeof batch>["operations"];
    if (name === "local.plugin.write") {
      const args = write.parse(input);
      if (args.assetOperationIds) {
        const result = await writeAssets(
          this.scope,
          viewId,
          args,
          this.views.get(viewId)?.versions.get(args.uri) ?? 0,
        );
        const { target, etag, revision } = result;
        const state = this.state(viewId, target.source);
        this.savedDocument(state, args.uri, revision, etag, args.ifMatch);
        state.originals.set(etag, {
          source: target.source,
          filePath: target.grant.filePath,
          projectId: target.grant.projectId,
          uri: args.uri,
        });
        await this.references?.changed(
          viewId,
          args.uri,
          etag,
          revision,
          target.source,
        );
        return { etag, revision };
      }
      operations = [{ type: "write", ...args }];
    } else if (name === "local.plugin.delete")
      operations = [{ type: "delete", ...remove.parse(input) }];
    else if (name === "local.plugin.writeBatch")
      operations = batch.parse(input).operations;
    else throw missing();
    const versions = this.views.get(viewId)?.versions;
    const mutations = operations.map((op) => {
      const requested = op.type === "write" ? op.revision : undefined;
      if (
        editVersion !== undefined &&
        requested !== undefined &&
        editVersion !== requested
      )
        throw conflict();
      return mutation(
        op,
        requested ?? editVersion ?? (versions?.get(op.uri) ?? 0) + 1,
      );
    });
    const targets: Target[] = [];
    const results = await commitFiles(
      this.scope,
      viewId,
      mutations,
      (target, m) => {
        const state = this.state(viewId, target.source);
        targets.push(target);
        if (
          (source && source !== target.source) ||
          (state && state.source !== target.source)
        )
          throw conflict();
        const prior = state.versions.get(target.grant.resourceUri);
        if (prior !== undefined && prior >= m.revision) throw conflict();
      },
    );
    const items = results.map((item, index) => {
      const target = targets[index];
      const m = mutations[index];
      if (!target || !m) throw new Error("Missing verified target.");
      const state = this.state(viewId, target.source);
      const saved = m.revision;
      this.savedDocument(state, item.uri, saved, item.etag, m.ifMatch);
      if (item.etag)
        state.originals.set(item.etag, {
          source: target.source,
          filePath: target.grant.filePath,
          projectId: target.grant.projectId,
          uri: item.uri,
        });
      return { ...item, editVersion: saved };
    });
    for (const [index, item] of items.entries()) {
      const target = targets[index];
      if (target)
        await this.references?.changed(
          viewId,
          item.uri,
          item.etag ?? null,
          item.editVersion,
          target.source,
        );
    }
    if (name === "local.plugin.writeBatch") return { items };
    const [item] = items;
    if (!item) throw conflict();
    return {
      etag: item.etag,
      revision: item.editVersion,
      editVersion: item.editVersion,
    };
  }
}
