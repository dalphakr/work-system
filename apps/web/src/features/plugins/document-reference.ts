import { projectResultLink } from "@work-system/markdown/syntax";
import {
  pluginFileRevision,
  pluginOpenInput,
  pluginOpenResult,
} from "@work-system/protocol/plugins";
import { relativeFilePath } from "@work-system/protocol/projects";
import { z } from "zod";
import { CommandError, readCommandOutput, requestCommand } from "../../api.ts";
import { localCommand } from "../local/client.ts";
import { documentFramePages, documentReferencesIn } from "./embed-reference.ts";

const reference = z.object({
  uri: z.string().startsWith("ws-file://"),
  filePath: relativeFilePath,
  name: z.string().min(1),
  referenceId: pluginOpenInput.shape.referenceId.unwrap(),
});
const resolved = z.discriminatedUnion("kind", [
  reference.extend({
    kind: z.literal("file").optional(),
    folder: z.never().optional(),
  }),
  reference.extend({
    kind: z.literal("folder"),
    folder: pluginOpenResult.pick({ pluginId: true, releaseId: true }),
  }),
]);
export type DocumentReference = z.output<typeof resolved>;

const documentLink = z.discriminatedUnion("found", [
  z.object({ found: z.literal(false) }),
  reference.extend({
    found: z.literal(true),
    kind: z.enum(["file", "folder"]),
    referenceId: reference.shape.referenceId.optional(),
    folder: pluginOpenResult
      .pick({ pluginId: true, releaseId: true })
      .optional(),
  }),
]);

export type DocumentLink = z.output<typeof documentLink>;

function matchesParent(uri: string, target: { uri: string; filePath: string }) {
  const expected = new URL(uri);
  expected.pathname =
    "/" + target.filePath.split("/").map(encodeURIComponent).join("/");
  return new URL(target.uri).href === expected.href;
}

/** Keep the exact bytes and revision together. Sidecar confirms each declaration before returning one target. */
export function parentDocument(
  uri: string | undefined,
  viewId: string,
  command = localCommand,
  remote = requestCommand,
) {
  let current:
    | {
        text: string;
        framePages?: Set<string>;
        version?: z.output<typeof pluginFileRevision>;
        declarations?: ReturnType<typeof documentReferencesIn>;
      }
    | undefined;
  const listeners = new Set<() => void>();
  function declarations() {
    if (!current) return;
    current.declarations ??= documentReferencesIn(current.text);
    return current.declarations;
  }
  return {
    hasFramePage(url: string) {
      if (!current) return false;
      current.framePages ??= documentFramePages(current.text);
      return current.framePages.has(url);
    },
    onRevision(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get loaded() {
      return !!current;
    },
    record(text: string | undefined, meta: unknown) {
      const version = pluginFileRevision.safeParse(meta).data;
      if (
        text === current?.text &&
        current?.version?.etag === version?.etag &&
        current?.version?.revision === version?.revision
      )
        return;
      current = text === undefined ? undefined : { text, version };
      for (const listener of listeners) listener();
    },
    watchEmbed(markdown: string, changed: () => void) {
      let present = !!declarations()?.embeds.has(markdown);
      const listen = () => {
        const next = !!declarations()?.embeds.has(markdown);
        if (next === present) return;
        present = next;
        changed();
      };
      listeners.add(listen);
      return () => {
        listeners.delete(listen);
      };
    },
    hasEmbed(markdown: string) {
      return !!declarations()?.embeds.has(markdown);
    },
    async resolveLink(
      raw: string,
      local: boolean,
      signal: AbortSignal,
    ): Promise<DocumentLink> {
      const snapshot = current;
      // A query or base result link is checked again where it resolves (P-315).
      const markdown =
        declarations()?.links.get(raw) ??
        (snapshot && projectResultLink(snapshot.text, raw) ? raw : undefined);
      if (!snapshot || !uri || !markdown || (local && !snapshot.version))
        throw new CommandError("not_found", "No current document link.", 404);
      signal.throwIfAborted();
      const result = readCommandOutput(
        documentLink,
        "resolveDocumentLink",
        local
          ? await command("local.plugin.resolveDocumentLink", {
              viewId,
              uri,
              ...snapshot.version,
              markdown,
            })
          : await remote(
              "plugin.resolveDocumentLink",
              { viewId, markdown },
              signal,
            ),
      );
      signal.throwIfAborted();
      if (snapshot !== current || (result.found && !matchesParent(uri, result)))
        throw new CommandError("not_found", "The document link changed.", 404);
      return result;
    },
    async resolve(
      raw: string,
      embed: boolean,
      signal: AbortSignal,
    ): Promise<DocumentReference | undefined> {
      const snapshot = current;
      const markdown = embed
        ? declarations()?.embeds.has(raw)
          ? raw
          : undefined
        : declarations()?.links.get(raw);
      if (!markdown) return;
      if (!uri || !snapshot?.version)
        throw new CommandError(
          "not_found",
          "No current document revision.",
          404,
        );
      signal.throwIfAborted();
      const result = readCommandOutput(
        resolved,
        "local.plugin.resolveDocumentReference",
        await command("local.plugin.resolveDocumentReference", {
          viewId,
          uri,
          ...snapshot.version,
          markdown,
        }),
      );
      signal.throwIfAborted();
      if (current !== snapshot || !matchesParent(uri, result))
        throw new CommandError(
          "not_found",
          "The document reference changed.",
          404,
        );
      return result;
    },
  };
}
