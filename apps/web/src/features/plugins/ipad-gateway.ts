import {
  pluginCommands as commands,
  type pluginOpenInput,
} from "@work-system/protocol/plugins";
import type { z } from "zod";
import {
  CommandError,
  callCommand,
  parseCommandInput,
  requestCommandOutput,
} from "../../api.ts";
import {
  allowIPadCommand,
  checkedIPadInput,
  iPadBuiltin,
  iPadScreen,
} from "../../ipad/builtins.ts";
import { localCommand } from "../local/client.ts";
import type { PluginItem, PluginView } from "./gateway.ts";
import type { PluginTarget } from "./location.ts";
import { ownView } from "./media.ts";

const denied = () =>
  new CommandError("forbidden", "This app is unavailable on iPad.", 403);

export async function iPadCatalog(signal?: AbortSignal) {
  const { plugins } = await callCommand(commands.list, {}, signal);
  return plugins.filter(iPadBuiltin);
}

// A plugin.get may contact a remote service, and a plugin.open may invoke
// its tool. Check the server catalog before issuing either request.
export async function iPadInstallation(
  pluginId: string,
  signal?: AbortSignal,
  releaseId?: string,
) {
  const item = (await iPadCatalog(signal)).find((row) => row.id === pluginId);
  if (!item || (releaseId !== undefined && item.activeReleaseId !== releaseId))
    throw denied();
  return item;
}

export async function iPadRequest<
  T extends z.ZodType<{
    pluginId: string;
    releaseId?: string;
    extension?: string;
    kind?: string;
  }>,
  O extends z.ZodType,
>(
  command: { name: string; input: T; output: O },
  input: z.input<T> & { pluginId: string; releaseId?: string },
  signal?: AbortSignal,
) {
  if (
    ![
      commands.defaultExtension.name,
      commands.installationIcon.name,
      commands.fileTypeIcon.name,
    ].some((name) => name === command.name)
  )
    throw denied();
  const item = await iPadInstallation(input.pluginId, signal, input.releaseId);
  const parsed = parseCommandInput(command.input, input);
  if (
    command.name === commands.defaultExtension.name &&
    !item.fileTypes.some(
      (type) =>
        type.kind === parsed.kind && type.extension === parsed.extension,
    )
  )
    throw denied();
  const request = checkedIPadInput(command.name, parsed, item);
  if (!allowIPadCommand(command.name, request)) throw denied();
  return requestCommandOutput(command.output, command.name, request, signal);
}

export async function iPadDetails(pluginId: string, signal: AbortSignal) {
  const item = await iPadInstallation(pluginId, signal);
  const input = checkedIPadInput(commands.get.name, { pluginId }, item);
  const details = await requestCommandOutput(
    commands.get.output,
    commands.get.name,
    input,
    signal,
  );
  if (
    iPadBuiltin(details) !== iPadBuiltin(item) ||
    details.id !== pluginId ||
    details.activeReleaseId !== item.activeReleaseId ||
    !details.releases.some(
      (r) => r.id === details.activeReleaseId && r.source === "included",
    )
  )
    throw denied();
  return {
    ...details,
    releases: details.releases.filter((r) => r.source === "included"),
  };
}

// Keep authorization with the issued resource across React object spreads.
// A tab restored from storage or a supplied view cannot manufacture a grant.
const grants = new WeakMap<
  PluginView["resource"],
  {
    item: PluginItem;
    viewId: string;
    context: PluginView["hostContext"];
  }
>();

function matches(item: PluginItem, target: PluginTarget, view: PluginView) {
  const screen = iPadScreen(item, target);
  if (
    target.source !== "installed" ||
    !screen ||
    view.pluginId !== item.id ||
    view.releaseId !== item.activeReleaseId ||
    view.entrypoint !== screen.type ||
    view.resource.uri !== screen.resourceUri ||
    view.toolName !== null ||
    view.result !== null ||
    view.hostViewId ||
    view.hostContext.threadId ||
    view.hostContext.path !== "/"
  )
    return false;
  const file = view.hostContext.file;
  if (target.entrypoint === "global") return !file;
  if (
    !file ||
    !screen.extensions.some((ext) =>
      file.name.toLowerCase().endsWith(`.${ext}`),
    )
  )
    return false;
  if ("attachmentId" in file) return file.attachmentId === target.attachmentId;
  if (
    file.writable &&
    (target.entrypoint !== "file" ||
      target.fileSource !== "local" ||
      target.ref)
  )
    return false;
  return (
    file.kind !== "folder" &&
    file.projectId === target.projectId &&
    file.path === target.filePath &&
    file.ref === target.ref
  );
}

export function assertIPadView(target: PluginTarget, view: PluginView) {
  const grant = grants.get(view.resource);
  if (
    !grant ||
    !Object.isFrozen(view.resource) ||
    grant.viewId !== view.viewId ||
    grant.context !== view.hostContext ||
    !matches(grant.item, target, view)
  )
    throw denied();
}

// Only the checked response can bind disk access, including a cached editor
// whose body will be filled in by editor-open before the guest is mounted.
export function issuedIPadItem(
  view: PluginView,
  input: z.output<typeof pluginOpenInput>,
) {
  const grant = grants.get(view.resource);
  if (
    !grant ||
    grant.viewId !== view.viewId ||
    grant.context !== view.hostContext ||
    !matches(grant.item, { ...input, source: "installed" }, view)
  )
    throw denied();
  return grant.item;
}

export async function openIPadView(
  target: PluginTarget,
  input: z.output<typeof pluginOpenInput>,
) {
  const item = await iPadInstallation(target.pluginId);
  if (target.source !== "installed" || !iPadScreen(item, input)) throw denied();
  const localHead = input.refOrigin?.kind === "local-head";
  const name = localHead ? "local.plugin.openServerHead" : commands.open.name;
  let remote = input;
  if (input.parentViewId?.startsWith("ipad-editor:")) {
    const { lookup, serverViewId } = await import(
      "../../ipad/plugin-files/scope.ts"
    );
    const parent = lookup(input.parentViewId);
    if (!parent.file || parent.file.identity.projectId !== input.projectId)
      throw denied();
    remote = { ...input, parentViewId: serverViewId(parent) };
  }
  const request = checkedIPadInput(name, remote, item);
  if (!allowIPadCommand(name, request)) throw denied();
  const view = localHead
    ? commands.open.output.parse(await localCommand(name, request))
    : await requestCommandOutput(commands.open.output, name, request).catch(
        async (error) => {
          if (
            input.fileSource !== "local" ||
            input.entrypoint !== "file" ||
            !input.cachedEditor
          )
            throw error;
          const { offlineOpen } = await import(
            "../../ipad/plugin-files/offline.ts"
          );
          return offlineOpen(item, input, error);
        },
      );
  Reflect.get(window,"recordPadStep")?.("pluginOrigin",view.hostContext?.file&& "writable" in view.hostContext.file&&view.hostContext.file.writable? "write":"read");
  if (!matches(item, target, view)) {
    await ownView(Promise.resolve(view))
      .close()
      .catch(() => {});
    throw denied();
  }
  if (!view.editor?.reused) Object.freeze(view.resource);
  grants.set(view.resource, {
    item,
    viewId: view.viewId,
    context: view.hostContext,
  });
  if (
    typeof window !== "undefined" &&
    (input.fileSource === "local" || input.entrypoint === "global")
  ) {
    try {
      const { bindTabletPluginView } = await import(
        "../../ipad/plugin-files/index.ts"
      );
      await bindTabletPluginView(view, input);
    } catch (error) {
      Reflect.get(window,"recordPadStep")?.("bindFailed", error instanceof Error ? error.name:"unknown");
      grants.delete(view.resource);
      await ownView(Promise.resolve(view))
        .close()
        .catch(() => {});
      throw error;
    }
  }
  return view;
}
