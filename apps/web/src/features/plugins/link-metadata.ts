import { resolveFile } from "@work-system/markdown/syntax";
import {
  pluginBridge,
  pluginBridgeResults,
  pluginCommands,
} from "@work-system/protocol/plugins";
import { z } from "zod";
import { CommandError, callCommand, parseCommandInput } from "../../api.ts";
import { isIPad } from "../../ipad/platform.ts";
import { LocalCommandError, localCommand } from "../local/client.ts";
import { iPadCatalog } from "./ipad-gateway.ts";

type Target = z.output<
  typeof pluginCommands.resolveLinks.input
>["targets"][number];
type Item = z.output<
  (typeof pluginBridgeResults)["work-system/links.resolve"]
>["items"][number];
const missing: Item = { found: false };
const missingConversation: Item = { found: false, conversation: true };
const supported = pluginCommands.resolveLinks.input.shape.targets.element;

export function classify(
  raw: string,
  origin: string,
): Target | Item | undefined {
  const direct =
    /^(thread|member|app|attachment):\/\/([^/?#]+)(?:[?#].*)?$/.exec(raw);
  if (direct) {
    try {
      return (
        supported.safeParse({
          kind: direct[1],
          id: decodeURIComponent(direct[2] ?? ""),
        }).data ?? (direct[1] === "thread" ? missingConversation : missing)
      );
    } catch {
      return direct[1] === "thread" ? missingConversation : missing;
    }
  }
  if (/^thread:\/\//i.test(raw)) return missingConversation;
  if (
    !/^https?:\/\//i.test(raw) &&
    !raw.startsWith("/#/") &&
    !raw.startsWith("#/")
  )
    return;
  let url: URL;
  try {
    url = new URL(raw, origin);
  } catch {
    return missing;
  }
  if (url.username || url.password) return missing;
  if (url.origin !== origin)
    return { found: true, kind: "link", name: url.hostname, icon: "link" };
  const location = /^#\/(thread|member|profile)\/([^/?#]+)$/.exec(url.hash);
  if (location && url.pathname === "/") {
    try {
      return (
        supported.safeParse({
          kind: location[1] === "profile" ? "member" : location[1],
          id: decodeURIComponent(location[2] ?? ""),
        }).data ?? (location[1] === "thread" ? missingConversation : missing)
      );
    } catch {
      return location[1] === "thread" ? missingConversation : missing;
    }
  }
  const threadPath = /^\/threads\/([^/?#]+)$/.exec(url.pathname);
  if (threadPath) {
    try {
      return (
        supported.safeParse({
          kind: "thread",
          id: decodeURIComponent(threadPath[1] ?? ""),
        }).data ?? missingConversation
      );
    } catch {
      return missingConversation;
    }
  }
  if (
    /^#\/(thread|channel|dm)\b/i.test(url.hash) ||
    /^\/(threads?|channels?|dms?)\b/i.test(url.pathname)
  )
    return missingConversation;
  return;
}

/** Never send the guest a tree or unscoped results. Preserve one result per original address. */
export async function resolveLinkMetadata(
  params: unknown,
  viewId: string,
  origin: string,
  signal: AbortSignal,
  file: (raw: string) => Promise<Item | Target>,
  lookup = (targets: Target[]) =>
    callCommand(pluginCommands.resolveLinks, { viewId, targets }, signal),
) {
  const { targets } = parseCommandInput(
    pluginBridge["work-system/links.resolve"],
    params,
  );
  const items: Item[] = targets.map(() => missing);
  const remote: Target[] = [],
    positions: number[] = [];
  const files = new Map<string, Target | Item>();
  for (const [index, raw] of targets.entries()) {
    signal.throwIfAborted();
    let target = classify(raw, origin) ?? files.get(raw);
    if (!target) {
      target = await file(raw);
      files.set(raw, target);
    }
    if ("found" in target) items[index] = target;
    else {
      remote.push(target);
      positions.push(index);
    }
  }
  signal.throwIfAborted();
  if (remote.length) {
    const approved =
      isIPad() && remote.some((t) => t.kind === "app")
        ? new Set((await iPadCatalog(signal)).map((p) => p.id))
        : undefined;
    const result = await lookup(remote);
    if (result.items.length !== remote.length)
      throw new Error("The host returned an incomplete link result.");
    positions.forEach((position, index) => {
      const link = remote[index];
      if (approved && link?.kind === "app" && !approved.has(link.id)) return;
      const resolved = result.items[index] ?? missing;
      items[position] =
        !resolved.found && remote[index]?.kind === "thread"
          ? missingConversation
          : resolved;
    });
  }
  signal.throwIfAborted();
  return pluginBridgeResults["work-system/links.resolve"].parse({ items });
}

// The file of a Preview or a pinned commit can be identified without reading its bytes.
export function boundLink(
  raw: string,
  file: { path: string; name: string; resourceUri: string } | undefined,
): Item {
  if (!file) return missing;
  const plain = raw.split("#", 1)[0] ?? "";
  if (
    plain === file.resourceUri ||
    (raw.startsWith("#") && !raw.startsWith("#/"))
  )
    return { found: true, kind: "file", name: file.name, icon: "file-text" };
  return missing;
}

export function fileMetadataTarget(
  raw: string,
  file: { path: string; name: string; resourceUri: string } | undefined,
  local: boolean,
): Target | Item {
  if (local) return boundLink(raw, file);
  const address = raw.split("#", 1)[0] ?? "";
  if (address.startsWith("ws-file://"))
    return supported.safeParse({ kind: "file", id: address }).data ?? missing;
  if (!file) return missing;
  if (!address && raw.startsWith("#") && !raw.startsWith("#/"))
    return { kind: "file", id: file.resourceUri };
  const wiki = /^\[\[([^[\]\n|]+)(?:\|[^[\]\n]+)?\]\]$/u.exec(raw);
  const reference = resolveFile(wiki?.[1] ?? raw, { documentPath: file.path });
  if (!reference) return missing;
  const uri = new URL(file.resourceUri);
  uri.pathname =
    "/" + reference.path.split("/").map(encodeURIComponent).join("/");
  return { kind: "file", id: uri.href };
}

export async function localLinkMetadata(
  viewId: string,
  uri: string,
  projectId: string,
  signal: AbortSignal,
): Promise<Item> {
  try {
    const verified = await callCommand(
      pluginCommands.verifyView,
      { viewId, uri, operation: "read" },
      signal,
    );
    if (verified.projectId !== projectId || verified.resourceUri !== uri)
      return missing;
    const { regular } = z.object({ regular: z.boolean() }).parse(
      await localCommand("local.files.info", {
        projectId: verified.projectId,
        path: verified.filePath,
      }),
    );
    signal.throwIfAborted();
    if (!regular) return missing;
    return {
      found: true,
      kind: "file",
      name: verified.filePath.split("/").at(-1) ?? verified.filePath,
      icon: "file-text",
    };
  } catch (error) {
    if (
      (error instanceof CommandError || error instanceof LocalCommandError) &&
      ["not_found", "forbidden"].includes(error.code)
    )
      return missing;
    throw error;
  }
}
