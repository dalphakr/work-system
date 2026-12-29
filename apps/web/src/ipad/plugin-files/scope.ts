import {
  pluginCommands,
  type pluginOpenInput,
  type pluginOpenResult,
} from "@work-system/protocol/plugins";
import type { z } from "zod";
import { callCommand } from "../../api.ts";
import { LocalCommandError } from "../../features/local/client.ts";
import { issuedIPadItem } from "../../features/plugins/ipad-gateway.ts";
import { iPadBuiltin } from "../builtins.ts";
import {
  authorize,
  digest,
  pathSchema,
  type TabletIdentity,
} from "../files/access.ts";
import { type Checkout, checkout, sourceOf } from "../files/checkout.ts";
import { tabletRequest } from "../git/disk.ts";
import { requireRepository, withTabletRepo } from "../git/index.ts";
import type { Prepared } from "./assets.ts";
import {
  type EditorGrant,
  editorGrant,
  localEditorId,
  rejectAccess,
  verifyEditor,
} from "./offline.ts";

export const forbidden = () =>
  new LocalCommandError("forbidden", "This view cannot access the resource.");
export const conflict = () =>
  new LocalCommandError("conflict", "The file or its source changed.");
export const unavailable = () =>
  new LocalCommandError(
    "method_not_found",
    "This command is unavailable on iPad.",
  );
export type FileBinding = {
  identity: TabletIdentity;
  path: string;
  uri: string;
  ref?: string;
  head: boolean;
  writable: boolean;
  source: string;
  root: number;
};
export type View = {
  id: string;
  editor?: EditorGrant;
  workspaceId: string;
  memberId: string;
  builtin: NonNullable<ReturnType<typeof iPadBuiltin>>;
  extensions: Set<string>;
  file?: FileBinding;
  listed: Map<string, FileBinding[]>;
  revision: number;
  etag?: string;
  observed?: string | null;
  stamp?: string;
  edit?: { revision: number; digest: string };
  prepared: Map<string, Prepared>;
  media: Set<string>;
  detach?: () => void;
  entrypoint: string;
  parent?: { viewId: string; referenceId: string };
  declarations?: {
    generation: number;
    etag: string;
    revision: number;
    entries: Map<string, { markdown: string; uri: string }>;
  };
};
const views = new Map<string, View>();
export function findView(id: string) {
  return views.get(id);
}
export function serverViewId(view: View) {
  if (!view.editor) return view.id;
  if (!view.editor.online || !view.editor.serverId || view.editor.blocked)
    throw forbidden();
  return view.editor.serverId;
}
// A child proof on reconnect names the new server grant, while its
// lifetime remains owned by the same locally opened parent tab.
export function serverParent(id: string) {
  const view =
    views.get(id) ??
    Array.from(views.values()).find((v) => v.editor?.serverId === id);
  if (!view || serverViewId(view) !== id) throw forbidden();
  active(view);
  return view;
}
export function active(view: View, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (
    views.get(view.id) !== view ||
    view.editor?.session.signal.aborted ||
    view.editor?.blocked
  )
    throw forbidden();
}
export function lookup(id: string) {
  const view = views.get(id);
  if (!view) throw forbidden();
  return view;
}
export function canonical(identifier: string, path: string, ref?: string) {
  return `ws-file://${identifier}/${path.split("/").map(encodeURIComponent).join("/")}${ref ? `?ref=${ref}` : ""}`;
}

export async function bindTabletPluginView(
  view: z.output<typeof pluginOpenResult>,
  input: z.output<typeof pluginOpenInput>,
) {
  const item = issuedIPadItem(view, input);
  const builtin = iPadBuiltin(item);
  if (!builtin || views.has(view.viewId)) throw forbidden();
  const { workspace, member, file } = view.hostContext;
  const state: View = {
    id: view.viewId,
    editor: editorGrant(view, input),
    entrypoint: input.entrypoint,
    parent:
      input.referenceId && input.parentViewId
        ? { viewId: input.parentViewId, referenceId: input.referenceId }
        : undefined,
    workspaceId: workspace.id,
    memberId: member.id,
    builtin,
    extensions: new Set(
      item.fileTypes.filter((t) => t.kind === "file").map((t) => t.extension),
    ),
    listed: new Map(),
    revision: 0,
    prepared: new Map(),
    media: new Set(),
  };
  if (input.entrypoint !== "global") {
    if (
      input.fileSource !== "local" ||
      !file ||
      !("projectId" in file) ||
      file.kind === "folder"
    )
      throw forbidden();
    const path = pathSchema.parse(file.path);
    const identifier = /^ws-file:\/\/([a-zA-Z0-9_-]+)\//.exec(
      file.resourceUri,
    )?.[1];
    if (
      !identifier ||
      canonical(identifier, path, file.ref) !== file.resourceUri
    )
      throw forbidden();
    state.file = await withTabletRepo(file.projectId, async (repo) => {
      authorize(
        repo,
        {
          projectId: file.projectId,
          expectedWorkspaceId: workspace.id,
          expectedMemberId: member.id,
        },
        undefined,
        false,
      );
      await requireRepository(repo);
      const c = await checkout(repo);
      if (state.editor && state.editor.session.origin !== repo.identity.origin)
        throw forbidden();
      if (
        localEditorId(view.viewId) &&
        (!state.editor || !repo.writable || !file.writable)
      )
        throw forbidden();
      const head = input.refOrigin?.kind === "local-head";
      if (head && (!file.ref || file.ref !== c.headSha)) throw conflict();
      return {
        identity: { ...repo.identity },
        path,
        uri: file.resourceUri,
        ref: file.ref,
        head,
        root: (await repo.fs.promises.lstat(repo.dir)).ino,
        source: sourceOf(c, path, file.ref),
        writable:
          file.writable &&
          input.entrypoint === "file" &&
          !file.ref &&
          repo.writable,
      };
    });
  }
  if (views.has(state.id)) throw forbidden();
  views.set(state.id, state);
  const session = state.editor?.session.signal;
  if (session) {
    const expire = () => {
      if (views.get(state.id) === state) views.delete(state.id);
    };
    session.addEventListener("abort", expire, { once: true });
    state.detach = () => session.removeEventListener("abort", expire);
    if (session.aborted) {
      expire();
      throw forbidden();
    }
  }
}

async function releaseChildren(id: string) {
  await Promise.allSettled(
    Array.from(views.values())
      .filter((v) => v.parent?.viewId === id)
      .map((v) => closeTabletPluginView(v.id)),
  );
}

// Retire the signed generation as well as local child bindings. The native
// range handler checks the server ticket on subsequent requests.
export async function retireReferences(view: View, etag?: string) {
  const previous = view.declarations;
  const file = view.file;
  if (
    !file ||
    !previous?.entries.size ||
    (previous.etag === etag && previous.revision === view.revision)
  )
    return;
  const generation = previous.generation + 1;
  view.declarations = { ...previous, generation, entries: new Map() };
  await Promise.allSettled([
    releaseChildren(view.id),
    (!view.editor || (view.editor.online && !view.editor.blocked)) &&
      tabletRequest("runtime", {
        name: pluginCommands.confirmLocalReferences.name,
        input: {
          viewId: serverViewId(view),
          documentUri: file.uri,
          sourceKey: file.source,
          etag: previous.etag,
          revision: previous.revision,
          generation,
          targets: [],
        },
      }),
  ]);
}

export async function closeTabletPluginView(viewId: string) {
  const state = views.get(viewId);
  views.delete(viewId);
  state?.detach?.();
  if (state)
    await Promise.all([
      releaseChildren(viewId),
      ...Array.from(state.media, (id) =>
        tabletRequest("media/close", { viewId: id }),
      ),
      localEditorId(viewId) &&
        state.editor?.serverId &&
        callCommand(pluginCommands.closeView, {
          viewId: state.editor.serverId,
        }),
    ]);
  return { ok: true };
}

export function binding(view: View, uri: string, listed = false) {
  if (view.file?.uri === uri) return view.file;
  if (listed)
    for (const entries of view.listed.values()) {
      const selected = entries.find((row) => row.uri === uri);
      if (selected) return selected;
    }
  throw forbidden();
}

type Check = z.input<typeof pluginCommands.verifyView.input>;
export async function verify(
  view: View,
  file: FileBinding,
  operation: Check["operation"],
  signal?: AbortSignal,
  proof?: Pick<Check, "save" | "asset">,
  c?: Checkout,
  documentDevice = false,
) {
  active(view, signal);
  const writing = operation === "write";
  if (writing && (!file.writable || file !== view.file || file.ref))
    throw forbidden();
  const request: Check = {
    viewId: view.id,
    uri: file.uri,
    operation,
    ...proof,
    ...(proof?.asset && { purpose: "saveImage" as const }),
  };
  const grant = documentDevice
    ? pluginCommands.verifyView.output.parse(
        await tabletRequest(
          "runtime",
          {
            name: pluginCommands.verifyView.name,
            input: {
              viewId: serverViewId(view),
              uri: file.uri,
              operation: "read",
            },
          },
          signal,
        ),
      )
    : view.editor && file === view.file && c
      ? await verifyEditor(view, file, c, request, signal)
      : await callCommand(
          pluginCommands.verifyView,
          { ...request, viewId: serverViewId(view) },
          signal,
        );
  active(view, signal);
  if (
    grant.workspaceId !== view.workspaceId ||
    grant.memberId !== view.memberId ||
    grant.resourceUri !== file.uri ||
    grant.projectId !== file.identity.projectId ||
    grant.filePath !== file.path ||
    grant.ref !== (file.ref ?? null) ||
    grant.folderAsset ||
    grant.companions ||
    (file.head &&
      grant.localHeadRepository?.toLowerCase() !==
        file.identity.repository.toLowerCase()) ||
    (!file.head && grant.localHeadRepository !== undefined) ||
    (writing &&
      (!grant.writable ||
        grant.writeRoot?.kind !== "file" ||
        grant.writeRoot.uri !== file.uri))
  ) {
    const error = forbidden();
    if (file === view.file) rejectAccess(view, error);
    throw error;
  }
  if (view.parent || grant.referenceChecks?.length) {
    if (!c || writing || !grant.referenceChecks?.length) throw forbidden();
    await (await import("./references.ts")).checkParents(
      c,
      view,
      file,
      grant.referenceChecks,
    );
    active(view, signal);
  }
  return grant;
}

export async function inCheckout<T>(
  view: View,
  file: FileBinding,
  write: boolean,
  signal: AbortSignal | undefined,
  run: (c: Checkout) => Promise<T>,
  keepOriginalDraft = false,
) {
  if (write && (!file.writable || file !== view.file || file.ref))
    throw forbidden();
  let authorized = false;
  return withTabletRepo(
    file.identity.projectId,
    async (repo) => {
      active(view, signal);
      authorize(
        repo,
        {
          projectId: file.identity.projectId,
          expectedWorkspaceId: view.workspaceId,
          expectedMemberId: view.memberId,
        },
        file.identity,
        write,
      );
      await requireRepository(repo);
      const c = await checkout(repo, undefined, signal);
      if (
        file.root !== (await repo.fs.promises.lstat(repo.dir)).ino ||
        (!keepOriginalDraft &&
          file.source !== sourceOf(c, file.path, file.ref)) ||
        (file.head && c.headSha !== file.ref)
      )
        throw new LocalCommandError(
          "source_changed",
          "The file source changed.",
        );
      if (
        file !== view.file &&
        !Array.from(view.listed.values()).some((entries) =>
          entries.includes(file),
        )
      )
        throw forbidden();
      active(view, signal);
      authorized = true;
      const result = await run(c);
      active(view, signal);
      return result;
    },
    signal,
  ).catch((error) => {
    if (
      view.editor &&
      file === view.file &&
      error instanceof LocalCommandError &&
      (!authorized || error.code === "unauthenticated")
    )
      rejectAccess(view, error);
    throw error;
  });
}

// Kept outside the repository. The native lease also isolates each account.
export const draftKey = (file: FileBinding) =>
  digest([file.source, file.root, file.path, file.uri]);
