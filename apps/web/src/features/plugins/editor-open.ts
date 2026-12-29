import { CommandError, refusedInput } from "../../api.ts";
import { iPadBuiltin } from "../../ipad/builtins.ts";
import { isIPad } from "../../ipad/platform.ts";
import { LocalCommandError, localCommand } from "../local/client.ts";
import { type EditorSession, editorSession } from "./editor-session.ts";
import { EditorStorage, fingerprint } from "./editor-storage.ts";
import {
  openView as grantView,
  type PluginItem,
  type PluginView,
} from "./gateway.ts";
import type { PluginTarget } from "./location.ts";
import { ownView } from "./media.ts";

const stores = new WeakMap<EditorSession, EditorStorage>();
function storage(session: EditorSession) {
  let store = stores.get(session);
  if (!store) {
    store = new EditorStorage();
    stores.set(session, store);
  }
  return store;
}

function identity(
  session: EditorSession,
  target: PluginTarget,
  releaseId: string,
  uri: string,
) {
  return JSON.stringify([
    session.origin,
    session.workspace,
    session.member,
    target.source,
    target.pluginId,
    releaseId,
    target.entrypoint,
    uri,
  ]);
}

function packageScreen(session: EditorSession, target: PluginTarget) {
  const items = session.client.getQueryData<PluginItem[]>([
    "plugins",
    session.workspace,
    session.member,
    "installed",
  ]);
  const item = items?.find((item) => item.id === target.pluginId);
  if (
    item?.status !== "enabled" ||
    item.source === "remote" ||
    (isIPad() && !iPadBuiltin(item))
  )
    return;
  const ext = target.filePath?.split(".").at(-1)?.toLowerCase();
  const screens = item.entrypoints.filter(
    (entry) =>
      entry.type === target.entrypoint &&
      entry.screen &&
      (!ext || entry.extensions.includes(ext)),
  );
  if (screens.length !== 1 || !screens[0]) return;
  return { releaseId: item.activeReleaseId, uri: screens[0].resourceUri };
}

function unsupported(cause: unknown) {
  if (cause instanceof CommandError && cause.code === "invalid_input")
    return /unrecognized key[^\n]*cachedEditor/i.test(refusedInput(cause));
  return (
    cause instanceof LocalCommandError &&
    cause.code === "invalid_input" &&
    cause.inputIssues?.some((issue) =>
      /unrecognized key[^\n]*cachedEditor/i.test(issue.message),
    )
  );
}

// Only the immutable HTML is shared. Every call goes through the regular
// gateway for a new instance, CSP, file binding, and current permissions.
export async function openView(
  ...args: Parameters<typeof grantView>
): Promise<PluginView> {
  const [target, parent, size, device, declaration] = args;
  const session = editorSession();
  if (!session || target.source !== "installed" || target.modal)
    return grantView(...args);
  const screen = packageScreen(session, target);
  if (!screen || (device && screen.releaseId !== device))
    return grantView(...args);
  const store = storage(session);
  const key = identity(session, target, screen.releaseId, screen.uri);
  const cached = await store.get(key);
  session.signal.throwIfAborted();
  const request = cached
    ? { ...target, cachedEditor: { ...screen, sha256: cached.sha256 } }
    : target;
  const grant = await grantView(
    request,
    parent,
    size,
    device,
    declaration,
  ).catch((cause) => {
    if (cached && unsupported(cause)) return grantView(...args);
    throw cause;
  });
  try {
    if (
      editorSession() !== session ||
      grant.hostContext.workspace.id !== session.workspace ||
      grant.hostContext.member.id !== session.member ||
      grant.pluginId !== target.pluginId ||
      grant.entrypoint !== target.entrypoint
    )
      throw new Error("The plugin view belongs to another session.");
    const { editor, resource } = grant;
    if (!editor) return grant;
    const data = editor.reused ? cached : await fingerprint(resource.text);
    if (
      !data ||
      data.sha256 !== editor.sha256 ||
      grant.toolName !== null ||
      (editor.reused &&
        (resource.text !== "" ||
          grant.releaseId !== screen.releaseId ||
          resource.uri !== screen.uri))
    )
      throw new Error("The editor package failed verification.");
    session.signal.throwIfAborted();
    store.keep(
      identity(session, target, grant.releaseId, resource.uri),
      data,
      !editor.reused,
    );
    // Retain the iPad grant attached to this response after the cached
    // body has passed the same digest and identity checks as desktop.
    if (isIPad()) {
      if (editor.reused) {
        resource.text = data.text;
        Object.freeze(resource);
      }
      return grant;
    }
    return { ...grant, resource: { ...resource, text: data.text } };
  } catch (error) {
    await ownView(
      Promise.resolve(grant),
      grant.hostViewId
        ? (input) => localCommand("local.plugin.closeView", input)
        : undefined,
    )
      .close()
      .catch(() => {});
    throw error;
  }
}
