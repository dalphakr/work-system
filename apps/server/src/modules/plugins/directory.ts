import { createHash } from "node:crypto";
import { pluginDirectory } from "@work-system/protocol/plugins";
import type { z } from "zod";
import { CommandError } from "../../registry.ts";
import { packageSource } from "./package-upload.ts";
import { declaredSource } from "./releases.ts";

const releases = "https://github.com/dalphakr/work-system-plugin/releases/";
const indexUrl = releases + "latest/download/catalog.json";
const hosts = new Set([
  "github.com",
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
]);
type Catalog = z.output<typeof pluginDirectory>;

function unavailable(message: string) {
  return new CommandError("plugin_unavailable", message, 503);
}

// No request URL, GitHub credentials or workspace headers come from a client.
// GitHub redirects release assets to expiring signed URLs. Never persist them.
async function download(url: string, cap: number, signal: AbortSignal) {
  const deadline = AbortSignal.any([
    signal,
    AbortSignal.timeout(cap <= 512 * 1024 ? 15000 : 120000),
  ]);
  let target = new URL(url);
  for (let i = 0; i < 5; i++) {
    if (
      target.protocol !== "https:" ||
      target.port ||
      target.username ||
      target.password ||
      !hosts.has(target.hostname)
    )
      break;
    const response = await fetch(target, {
      signal: deadline,
      redirect: "manual",
      credentials: "omit",
    });
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel();
      target = new URL(location, target);
      continue;
    }
    if (
      !response.ok ||
      !response.body ||
      Number(response.headers.get("content-length")) > cap
    ) {
      await response.body?.cancel();
      break;
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) return Buffer.concat(chunks, length);
        length += part.value.byteLength;
        if (length > cap) break;
        chunks.push(part.value);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    break;
  }
  throw unavailable("Couldn’t download from the plugin directory.");
}

let current: { catalog: Catalog; until: number } | undefined;
export async function browseDirectory(signal = AbortSignal.timeout(15000)) {
  signal.throwIfAborted();
  if (current && current.until > Date.now()) return current.catalog;
  try {
    const data = await download(indexUrl, 512 * 1024, signal);
    const catalog = pluginDirectory.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data)),
    );
    current = { catalog, until: Date.now() + 60000 };
    return catalog;
  } catch {
    signal.throwIfAborted();
    throw unavailable(
      "Couldn’t load the plugin directory. Check the server’s connection to GitHub and try again.",
    );
  }
}

// Only the last verified public archive can be reused between review and Add.
// Installed releases are always read from this workspace's own storage.
let recent: { hash: string; bytes: Buffer } | undefined;
let expiry: ReturnType<typeof setTimeout> | undefined;
export async function directorySource(
  input: { name: string; packageHash: string },
  signal = AbortSignal.timeout(120000),
) {
  const { release, plugins } = await browseDirectory(signal);
  const choice = plugins.find((p) => p.name === input.name);
  if (!choice || choice.sha256 !== input.packageHash)
    throw new CommandError(
      "revision_changed",
      "The directory changed. Refresh the list and review the plugin again.",
      409,
    );
  const name = choice.name + ".zip";
  let bytes = recent?.hash === choice.sha256 ? recent.bytes : undefined;
  if (!bytes) {
    try {
      bytes = await download(
        releases + "download/v" + release + "/" + name,
        choice.size,
        signal,
      );
    } catch {
      signal.throwIfAborted();
      throw unavailable(
        "Couldn’t download " + choice.displayName + ". Try again.",
      );
    }
    if (
      bytes.length !== choice.size ||
      createHash("sha256").update(bytes).digest("hex") !== choice.sha256
    )
      throw new CommandError(
        "revision_changed",
        "Plugin download did not match the directory. Refresh and try again.",
        409,
      );
    recent = { hash: choice.sha256, bytes };
    clearTimeout(expiry);
    expiry = setTimeout(() => {
      recent = undefined;
    }, 120000);
    expiry.unref();
  }
  signal.throwIfAborted();
  const source = await packageSource(bytes, name, choice.sha256);
  const { metadata, server } = declaredSource(source);
  const types = metadata.fileTypes.map((t) => t.extension).sort();
  if (
    server ||
    metadata.name !== choice.name ||
    metadata.version !== choice.version ||
    metadata.displayName !== choice.displayName ||
    JSON.stringify(types) !== JSON.stringify([...choice.extensions].sort())
  )
    throw new CommandError(
      "invalid_plugin",
      "The package does not match the listed plugin.",
      422,
    );
  return source;
}
