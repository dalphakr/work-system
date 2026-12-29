import {
  pluginCommands as commands,
  type pluginOpenInput,
  type pluginOpenResult,
} from "@work-system/protocol/plugins";
import {
  project,
  projectCommands,
  projectFileTypesCommand,
} from "@work-system/protocol/projects";
import { z } from "zod";
import {
  CommandError,
  callCommand,
  requestCommand,
  requestCommandOutput,
} from "../../api.ts";
import { LocalCommandError } from "../../features/local/client.ts";
import {
  type EditorSession,
  editorSession,
} from "../../features/plugins/editor-session.ts";
import type { PluginItem } from "../../features/plugins/gateway.ts";
import { iPadInstallation } from "../../features/plugins/ipad-gateway.ts";
import { createUuid } from "../../uuid.ts";
import { checkedIPadInput, iPadBuiltin, iPadScreen } from "../builtins.ts";
import { pathSchema } from "../files/access.ts";
import type { Checkout } from "../files/checkout.ts";
import {
  active,
  canonical,
  type FileBinding,
  findView,
  inCheckout,
  type View,
} from "./scope.ts";

type Input = z.output<typeof pluginOpenInput>;
type Open = z.output<typeof pluginOpenResult>;
type Digest = NonNullable<Input["cachedEditor"]>;
type Request = z.input<typeof commands.verifyView.input>;
const localPrefix = "ipad-editor:";
export const localEditorId = (id: string) => id.startsWith(localPrefix);
const denied = () =>
  new CommandError("forbidden", "This editor is no longer authorized.", 403);
const disconnected = (error: unknown) =>
  error instanceof CommandError &&
  error.status === 503 &&
  (error.code === "offline_editor" || error.code === "server_unreachable");

function standalone(input: Input) {
  return (
    input.fileSource === "local" &&
    input.entrypoint === "file" &&
    input.path === "/" &&
    !input.attachmentId &&
    !input.threadId &&
    !input.modal &&
    !input.parentViewId &&
    !input.referenceId &&
    !input.ref &&
    !input.refOrigin &&
    !input.remoteFileEmbed &&
    !input.remoteFolderEmbed &&
    input.fileKind !== "folder" &&
    !!input.projectId &&
    !!input.filePath
  );
}

export type EditorGrant = {
  session: EditorSession;
  input: Input & { cachedEditor: Digest };
  serverId?: string;
  mediaId?: string;
  blocked: boolean;
  online: boolean;
  writable: boolean;
};

// IndexedDB is only a body cache. The native registration must authenticate
// its exact digest even when this session has previously seen the same app.
function current(session: EditorSession) {
  try {
    if (!session.signal.aborted && editorSession() === session) return;
  } catch {
    // The selected registration changed before its editor provider unmounted.
  }
  throw denied();
}

export function editorGrant(view: Open, input: Input): EditorGrant | undefined {
  if (!standalone(input) || !view.editor) return;
  const session = editorSession();
  if (!session) return;
  const { file, member, workspace } = view.hostContext;
  if (
    !file ||
    !("projectId" in file) ||
    workspace.id !== session.workspace ||
    member.id !== session.member
  )
    throw denied();
  const cachedEditor = {
    releaseId: view.releaseId,
    uri: view.resource.uri,
    sha256: view.editor.sha256,
  };
  const online = !localEditorId(view.viewId);
  return {
    session,
    input: { ...input, cachedEditor },
    serverId: online ? view.viewId : undefined,
    online,
    writable: file.writable,
    blocked: false,
  };
}

// An editor opened online also needs a local-only ticket identity if
// its next media renewal occurs after the connection drops.
export function offlineMedia(view: View, file: FileBinding) {
  const grant = view.editor;
  if (!grant || grant.online) return;
  check(view, grant);
  const { pluginId, cachedEditor, filePath, projectId } = grant.input;
  if (
    view.builtin !== "media" ||
    view.file !== file ||
    file.ref ||
    file.path !== filePath ||
    file.identity.projectId !== projectId ||
    cachedEditor.uri !== "ui://media/viewer.html"
  )
    throw denied();
  grant.mediaId ??= localEditorId(view.id)
    ? view.id
    : localPrefix + createUuid();
  return { viewId: grant.mediaId, pluginId, cachedEditor };
}

const actor = z.object({
  workspace: z.object({ id: z.string(), name: z.string() }),
  member: z.object({ id: z.string(), name: z.string() }),
});
async function permission(
  session: EditorSession,
  item: PluginItem,
  input: Input & { cachedEditor: Digest },
  signal?: AbortSignal,
) {
  current(session);
  const { projectId, filePath, cachedEditor } = input;
  const screen = iPadScreen(item, input);
  if (
    !standalone(input) ||
    !projectId ||
    !filePath ||
    !screen?.screen ||
    !iPadBuiltin(item) ||
    item.activeReleaseId !== cachedEditor.releaseId ||
    screen.resourceUri !== cachedEditor.uri
  )
    throw denied();
  const path = pathSchema.parse(filePath);
  const ext = path.split(".").at(-1)?.toLowerCase();
  const [info, types] = await Promise.all([
    requestCommandOutput(
      project,
      projectCommands.get.name,
      { projectId },
      signal,
    ),
    callCommand(projectFileTypesCommand, { projectId }, signal),
  ]);
  current(session);
  if (
    info.id !== projectId ||
    !info.role ||
    info.archived ||
    info.access !== "granted" ||
    !types.types.some(
      (t) =>
        t.pluginId === item.id &&
        t.releaseId === cachedEditor.releaseId &&
        t.kind === "file" &&
        t.extension === ext,
    )
  )
    throw denied();
  return { info, path, uri: canonical(info.identifier, path), screen };
}

export async function offlineOpen(
  item: PluginItem,
  input: Input,
  error: unknown,
): Promise<Open> {
  if (!disconnected(error) || !standalone(input) || !input.cachedEditor)
    throw error;
  const session = editorSession();
  const cachedEditor = input.cachedEditor;
  if (
    !session ||
    !(error instanceof CommandError) ||
    error.code !== "offline_editor"
  )
    throw error;
  const { info, path, uri, screen } = await permission(
    session,
    item,
    { ...input, cachedEditor },
    session.signal,
  );
  const { member, workspace } = actor.parse(
    session.client.getQueryData([
      "account",
      session.workspace,
      session.member,
      "me",
    ]),
  );
  if (member.id !== session.member || workspace.id !== session.workspace)
    throw denied();
  const { lines, heading, block, page } = input;
  const position = { lines, heading, block, page };
  const file = { name: path.split("/").at(-1), resourceUri: uri, ...position };
  // editor-open fills and fingerprints the cached bytes before the iframe
  // can use this resource. No server ticket is persisted or reconstructed.
  return commands.open.output.parse({
    viewId: localPrefix + createUuid(),
    pluginId: item.id,
    releaseId: item.activeReleaseId,
    entrypoint: "file",
    toolName: null,
    result: null,
    input: { file },
    header: screen.header,
    displayOptions: item.displayOptions,
    resource: {
      uri: screen.resourceUri,
      mimeType: "text/html;profile=mcp-app",
      text: "",
    },
    editor: { sha256: cachedEditor.sha256, reused: true },
    csp: screen.screen?.csp,
    hostContext: {
      workspace,
      member,
      path: "/",
      canComment: false,
      attachment: false,
      writable: true,
      file: {
        ...file,
        projectId: info.id,
        path,
        kind: "file",
        writable: true,
        canComment: false,
        attachment: false,
      },
    },
  });
}

export function rejectAccess(view: View, error: unknown) {
  if (
    view.editor &&
    (error instanceof CommandError || error instanceof LocalCommandError) &&
    [
      "forbidden",
      "not_found",
      "unauthenticated",
      "wrong_account",
      "wrong_repository",
      "repository_mismatch",
      "read_only",
      "plugin_unavailable",
    ].includes(error.code)
  ) {
    view.editor.blocked = true;
  }
}

function check(view: View, grant: EditorGrant, signal?: AbortSignal) {
  active(view, signal);
  current(grant.session);
  if (grant.blocked || grant.session.origin !== view.file?.identity.origin)
    throw denied();
}

async function restore(
  view: View,
  grant: EditorGrant,
  item: PluginItem,
  signal?: AbortSignal,
) {
  const request = checkedIPadInput(commands.open.name, grant.input, item);
  let next: Open;
  try {
    next = await requestCommandOutput(
      commands.open.output,
      commands.open.name,
      request,
      signal,
    );
  } catch (error) {
    if (
      disconnected(error) &&
      error instanceof CommandError &&
      error.code === "offline_editor"
    )
      return;
    throw error;
  }
  const { file, workspace, member } = next.hostContext;
  try {
    check(view, grant, signal);
    if (
      next.pluginId !== item.id ||
      next.releaseId !== item.activeReleaseId ||
      next.entrypoint !== "file" ||
      next.toolName !== null ||
      next.result !== null ||
      localEditorId(next.viewId) ||
      next.resource.uri !== grant.input.cachedEditor.uri ||
      !next.editor?.reused ||
      next.editor.sha256 !== grant.input.cachedEditor.sha256 ||
      next.resource.text !== "" ||
      !file ||
      !("projectId" in file) ||
      file.kind === "folder" ||
      file.ref ||
      file.path !== view.file?.path ||
      file.resourceUri !== view.file.uri ||
      file.projectId !== view.file.identity.projectId ||
      member.id !== view.memberId ||
      workspace.id !== view.workspaceId
    )
      throw denied();
    if (!file.writable) grant.writable = false;
    grant.serverId = next.viewId;
    grant.online = true;
  } catch (error) {
    await callCommand(commands.closeView, { viewId: next.viewId }).catch(
      () => {},
    );
    throw error;
  }
}

// This runs inside withTabletRepo. The same lease guards the identity,
// source, checkout root and conditional replacement, including on reconnect.
async function authorize(
  view: View,
  grant: EditorGrant,
  c: Checkout,
  signal?: AbortSignal,
) {
  check(view, grant, signal);
  // A server downgrade, including save-only retirement, must never
  // become an active offline grant on the next loss of connectivity.
  if (!grant.writable) throw denied();
  const { input } = grant;
  const item = await iPadInstallation(
    input.pluginId,
    signal,
    input.cachedEditor.releaseId,
  );
  const { info, uri } = await permission(grant.session, item, input, signal);
  if (
    uri !== view.file?.uri ||
    info.repository.toLowerCase() !==
      c.repo.identity.repository.toLowerCase() ||
    info.defaultBranch !== c.repo.identity.defaultBranch ||
    !c.repo.writable
  )
    throw denied();
  if (!grant.serverId) await restore(view, grant, item, signal);
  check(view, grant, signal);
}

export async function verifyEditor(
  view: View,
  file: FileBinding,
  c: Checkout,
  request: Request,
  signal?: AbortSignal,
) {
  const grant = view.editor;
  if (!grant) throw denied();
  try {
    check(view, grant, signal);
    if (!grant.serverId) await authorize(view, grant, c, signal);
    if (grant.serverId) {
      try {
        const proof = await callCommand(
          commands.verifyView,
          { ...request, viewId: grant.serverId },
          signal,
        );
        check(view, grant, signal);
        grant.online = true;
        if (!proof.writable) grant.writable = false;
        return proof;
      } catch (error) {
        if (!disconnected(error)) throw error;
        grant.online = false;
        await authorize(view, grant, c, signal);
      }
    }
    if (
      view.file !== file ||
      file.ref ||
      request.asset ||
      request.purpose ||
      (request.operation !== "read" &&
        request.operation !== "write" &&
        !(request.operation === "media" && view.builtin === "media"))
    )
      throw new CommandError(
        "server_unreachable",
        "Connect to the workspace to use this feature.",
        503,
      );
    const writable = grant.writable && file.writable && c.repo.writable;
    if (request.operation === "write" && !writable) throw denied();
    return commands.verifyView.output.parse({
      workspaceId: view.workspaceId,
      memberId: view.memberId,
      resourceUri: file.uri,
      projectId: file.identity.projectId,
      filePath: file.path,
      ref: null,
      fileSource: "local",
      writable,
      ...(writable && { writeRoot: { kind: "file", uri: file.uri } }),
    });
  } catch (error) {
    rejectAccess(view, error);
    throw error;
  }
}

const forwarding = new WeakSet<object>();
export async function tabletEditorLifecycle(
  name: string,
  input: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  if (
    !input ||
    typeof input !== "object" ||
    forwarding.has(input) ||
    (name !== commands.viewStatus.name && name !== commands.setEditing.name)
  )
    return;
  const editing = name === commands.setEditing.name;
  const data = editing
    ? commands.setEditing.input.parse(input)
    : commands.viewStatus.input.parse(input);
  const view = findView(data.viewId);
  const grant = view?.editor;
  if (!view?.file || !grant) {
    if (localEditorId(data.viewId)) throw denied();
    return;
  }
  const file = view.file;
  try {
    return await inCheckout(
      view,
      file,
      false,
      signal,
      async (c) => {
        check(view, grant, signal);
        if (!grant.serverId) await authorize(view, grant, c, signal);
        if (grant.serverId) {
          const params = { ...data, viewId: grant.serverId };
          forwarding.add(params);
          try {
            const result = await requestCommand(name, params, signal);
            check(view, grant, signal);
            grant.online = true;
            if (!editing) {
              const status = commands.viewStatus.output.parse(result);
              if (!status.writable || status.state !== "active")
                grant.writable = false;
            }
            return result;
          } catch (error) {
            if (!disconnected(error)) throw error;
            grant.online = false;
            await authorize(view, grant, c, signal);
          }
        }
        const writable = grant.writable && file.writable && c.repo.writable;
        if (editing) {
          if (
            !writable ||
            !("dirty" in data) ||
            "pending" in data ||
            "sourceKey" in data
          )
            throw denied();
          return { ok: true };
        }
        return {
          state: "active",
          attachment: false,
          canComment: false,
          writable,
        };
      },
      true,
    );
  } catch (error) {
    rejectAccess(view, error);
    if (grant.blocked) throw denied();
    throw error;
  }
}
