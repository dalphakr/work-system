import { pluginCommands } from "@work-system/protocol/plugins";
import { z } from "zod";
import { CommandError, callCommand, parseCommandInput } from "../../api.ts";
import { readStorageJson, removeStorage, writeStorage } from "../../storage.ts";
import { confirmFolderAssets, localFolderDocument } from "./folder-assets.ts";
import type { PluginView } from "./gateway.ts";
import type { PluginTarget } from "./location.ts";

const scope = z.enum(["document", "preferences"]);
const key = z
  .string()
  .min(1)
  .max(256)
  .refine((k) => !["__proto__", "constructor", "prototype"].includes(k));
const read = z.strictObject({ scope, key: key.optional() });
const limit = 512 * 1024;
const write = z.strictObject({
  scope,
  key: key.nullable(),
  value: z.string().max(limit).nullable(),
});
const values = z.record(z.string(), z.string());

/** Preferences survive upgrades. File references remain bound to the reviewed release and document. */
export function fileWorkspace(view: PluginView, target: PluginTarget) {
  const { member, workspace, file } = view.hostContext;
  if (
    !file ||
    !("projectId" in file) ||
    file.ref ||
    target.ref ||
    target.entrypoint !== "file" ||
    target.pluginId !== view.pluginId ||
    target.source !== "installed" ||
    !file.resourceUri.startsWith("ws-file://")
  )
    return;
  const folder = localFolderDocument(view, target);
  if (file.kind === "folder" && target.fileSource === "local" && !folder)
    return;
  const prefix = [workspace.id, member.id, view.pluginId];
  const identity = [
    ...prefix,
    view.releaseId,
    file.projectId,
    target.fileSource ?? "remote",
    file.resourceUri,
  ];
  const slot = (area: string) =>
    "work-system:plugin-storage:" +
    JSON.stringify([area, ...(area === "preferences" ? prefix : identity)]);
  const get = (area: string) =>
    values.safeParse(readStorageJson(slot(area))).data ?? {};
  const remember = (area: string, state: Record<string, string>) => {
    const serialized = JSON.stringify(state);
    if (new TextEncoder().encode(serialized).byteLength > limit)
      throw new CommandError(
        "too_large",
        "This plugin has reached its device settings limit.",
        413,
      );
    if (
      !(serialized === "{}"
        ? removeStorage(slot(area))
        : writeStorage(slot(area), serialized))
    )
      throw new CommandError(
        "storage_unavailable",
        "Couldn’t save these settings on this device.",
        503,
      );
  };
  const pending = new Set<string>();
  function rememberSelection(uris: string[]) {
    if (!uris.length) return;
    const links = get("selected");
    for (const uri of uris) links[uri] = "selected";
    remember("selected", links);
  }
  return {
    read(params: unknown) {
      const { scope, key } = parseCommandInput(read, params);
      const all = get(scope);
      return {
        values: key
          ? Object.hasOwn(all, key)
            ? { [key]: all[key] }
            : {}
          : all,
      };
    },
    write(params: unknown) {
      const { scope, key, value } = parseCommandInput(write, params);
      const all = key === null ? {} : get(scope);
      if (key !== null) {
        if (value === null) delete all[key];
        else all[key] = value;
      }
      remember(scope, all);
      return {};
    },
    // Only the host picker may populate this store. Nothing supplied by the guest
    // in storage/write can turn into a permission on the next open.
    selected(uris: string[]) {
      if (!uris.length) return;
      const choices = uris.filter(
        (uri) =>
          uri.startsWith("ws-file://") &&
          (!folder ||
            (uri !== folder.resourceUri &&
              !uri.startsWith(`${folder.resourceUri}/`) &&
              !/[?#]/.test(uri))) &&
          new URL(uri).host === new URL(file.resourceUri).host,
      );
      if (folder) {
        for (const uri of choices) pending.add(uri);
      } else rememberSelection(choices);
    },
    // The local file can change after confirmation. Persist a folder link
    // only after its first successful, reauthorized read in this view.
    readSelected(uri: string, picked = false) {
      if (folder && (pending.delete(uri) || picked)) rememberSelection([uri]);
    },
    async restore(uri: string, signal: AbortSignal, picked = false) {
      if (
        uri === file.resourceUri ||
        !uri.startsWith("ws-file://") ||
        (folder &&
          (uri.startsWith(`${folder.resourceUri}/`) || /[?#]/.test(uri))) ||
        (!(folder && picked) && get("selected")[uri] !== "selected")
      )
        return;
      if (new URL(uri).host !== new URL(file.resourceUri).host) return;
      if (folder) await confirmFolderAssets(view, [uri], signal);
      await callCommand(
        pluginCommands.selectFile,
        {
          viewId: view.hostViewId ?? view.viewId,
          uri,
          fileSource: target.fileSource ?? "remote",
        },
        signal,
      );
    },
  };
}
