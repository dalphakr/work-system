import { pluginName } from "@work-system/protocol/plugins";
import { z } from "zod";
import type { ScreenLocation } from "../../feature";
import { isIPad } from "../../ipad/platform.ts";
import {
  decodePlugin,
  decodePluginDetails,
  pluginLocation,
} from "./location.ts";

// 07 PE-02: Global and Thread screens and plugin details have a path made of
// the installation's workspace name (PK-05). The browser address is read
// before the catalog loads, so an unknown name opens this pending kind until
// the history check finds the installation.
export const pluginAppKind = "plugin-app";
const appAddress = z
  .object({
    name: pluginName,
    entrypoint: z.enum(["global", "thread", "details"]),
    path: z.string().startsWith("/").max(2048).optional(),
    threadId: z.string().min(1).max(256).optional(),
  })
  .refine(
    (app) =>
      !isIPad() ||
      (!app.threadId &&
        app.entrypoint !== "thread" &&
        (!app.path || app.path === "/") &&
        /^(?:markdown|text-editor|pdf|media|work-system-(?:markdown|text-editor|pdf|media)(?:-[0-9]+)?)$/.test(
          app.name,
        )),
  );
export type AppAddress = z.output<typeof appAddress>;

const namesById = new Map<string, string>();
const idsByName = new Map<string, string>();

/** Keeps the latest installed catalog. Development plugins have no workspace name. */
export function rememberAppNames(
  plugins: readonly { id: string; name: string }[],
) {
  namesById.clear();
  idsByName.clear();
  for (const { id, name } of plugins) {
    namesById.set(id, name);
    idsByName.set(name, id);
  }
}

function encodeInnerPath(path: string | undefined) {
  return path === undefined
    ? ""
    : path.split("/").map(encodeURIComponent).join("/");
}

function appPath({ name, entrypoint, path, threadId }: AppAddress) {
  if (entrypoint === "details") return `/apps/${name}/details`;
  const app = `/apps/${name}${encodeInnerPath(path)}`;
  return threadId ? `/threads/${encodeURIComponent(threadId)}${app}` : app;
}

/** The location an address names once the installation is known. */
export function appLocation(
  address: AppAddress,
  pluginId: string,
): ScreenLocation {
  if (address.entrypoint === "details")
    return {
      kind: "plugin-details",
      id: JSON.stringify(["installed", pluginId]),
    };
  return pluginLocation({
    source: "installed",
    pluginId,
    entrypoint: address.entrypoint,
    path: address.path,
    threadId: address.threadId,
  });
}

export function readPendingApp(location: ScreenLocation) {
  if (location.kind !== pluginAppKind || !location.id) return;
  try {
    return appAddress.safeParse(JSON.parse(location.id)).data;
  } catch {
    return;
  }
}

function addressOf(location: ScreenLocation): AppAddress | undefined {
  const pending = readPendingApp(location);
  if (pending) return pending;
  const details = decodePluginDetails(location);
  if (details) {
    const name = details[0] === "installed" && namesById.get(details[1]);
    return name ? { name, entrypoint: "details" } : undefined;
  }
  const target = decodePlugin(location);
  if (
    target?.source !== "installed" ||
    (target.entrypoint !== "global" && target.entrypoint !== "thread")
  )
    return;
  const name = namesById.get(target.pluginId);
  if (!name) return;
  const address: AppAddress = {
    name,
    entrypoint: target.entrypoint,
    path: target.path,
    threadId: target.threadId,
  };
  // A target with other fields keeps its full description in the fragment.
  return appLocation(address, target.pluginId).id === location.id
    ? address
    : undefined;
}

/** The PE-02 path of a plugin location, when its workspace name is known. */
export function appUrlPath(location: ScreenLocation) {
  const address = addressOf(location);
  return address && appPath(address);
}

/** Reads `/apps/{name}{path}` and `/threads/{thread ID}/apps/{name}{path}`. */
export function readAppUrl(
  pathname: string,
  search: string,
): ScreenLocation | undefined {
  const match = /^(?:\/threads\/([^/]+))?\/apps\/([^/]+)(\/.*)?$/.exec(
    pathname,
  );
  if (!match?.[2] || search) return;
  try {
    const threadId = match[1] && decodeURIComponent(match[1]);
    const rest = match[3];
    const details = !threadId && rest === "/details";
    const parsed = appAddress.safeParse({
      name: match[2],
      entrypoint: details ? "details" : threadId ? "thread" : "global",
      path:
        details || rest === undefined ? undefined : decodeURIComponent(rest),
      threadId: threadId || undefined,
    });
    if (!parsed.success) return;
    const pluginId = idsByName.get(parsed.data.name);
    return pluginId
      ? appLocation(parsed.data, pluginId)
      : { kind: pluginAppKind, id: JSON.stringify(parsed.data) };
  } catch {
    return;
  }
}
