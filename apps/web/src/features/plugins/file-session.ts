import { ReadResourceResultSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  pluginBridge,
  pluginFileRevision,
} from "@work-system/protocol/plugins";
import { z } from "zod";
import { CommandError, parseCommandInput } from "../../api.ts";
import type { PasteVersion } from "./observed-paste";

const version = pluginFileRevision.shape.revision;
const versioned = z
  .object({ revision: version.optional(), editVersion: version.optional() })
  .transform(({ revision, editVersion }, ctx) => {
    if (
      (revision === undefined && editVersion === undefined) ||
      (revision !== undefined &&
        editVersion !== undefined &&
        revision !== editVersion)
    ) {
      ctx.addIssue({
        code: "custom",
        message: "Missing or inconsistent file revision.",
      });
      return z.NEVER;
    }
    return revision ?? editVersion;
  })
  .pipe(version);
interface BoundFile {
  uri: string;
  local: boolean;
  writable: boolean;
}
type Send = (name: string, input: Record<string, unknown>) => Promise<unknown>;

export function fileSession(
  viewId: string,
  file: BoundFile | undefined,
  send: Send,
) {
  const writable = () => {
    if (!file?.local || !file.writable)
      throw new CommandError("forbidden", "This view is read-only.", 403);
  };
  const legacy = new Set<string>();
  let observed: PasteVersion | undefined;
  function counter(uri: string, revision: number) {
    return legacy.has(uri) ? { editVersion: revision } : { revision };
  }
  function document(uri: string) {
    writable();
    if (uri !== file?.uri)
      throw new CommandError(
        "forbidden",
        "The open document is required.",
        403,
      );
  }
  return {
    version: () => observed,
    noteEdit(revision: number) {
      writable();
      if (observed && revision > observed.revision)
        observed = { ...observed, revision };
    },
    async read(uri: string) {
      const response = await send("local.plugin.read", { viewId, uri });
      const read = ReadResourceResultSchema.parse(response);
      const contents = read.contents.map((content) => {
        if (content.uri !== uri)
          throw new Error("The local host returned a different resource.");
        const meta = z
          .object({
            etag: z.string().optional(),
            revision: version.optional(),
            editVersion: version.optional(),
          })
          .parse(content._meta ?? {});
        if (meta.revision === undefined && meta.editVersion !== undefined)
          legacy.add(uri);
        else legacy.delete(uri);
        const revision =
          meta.revision === undefined && meta.editVersion === undefined
            ? undefined
            : versioned.parse(meta);
        if (
          file?.local &&
          file.writable &&
          file.uri === uri &&
          meta.etag &&
          revision !== undefined
        )
          observed = {
            uri,
            ifMatch: meta.etag,
            revision: Math.max(observed?.revision ?? 0, revision),
          };
        return {
          ...content,
          _meta: { etag: meta.etag, revision, editVersion: revision },
        };
      });
      return { contents };
    },
    async write(params: unknown) {
      writable();
      const { revision, ...input } = parseCommandInput(
        pluginBridge["openai/resources/write"].strict(),
        params,
      );
      // Older sidecars record this counter under editVersion.
      const result = await send("local.plugin.write", {
        viewId,
        ...input,
        ...(revision === undefined ? {} : counter(input.uri, revision)),
      });
      const ack = pluginFileRevision.parse({
        etag: z.object({ etag: z.string() }).parse(result).etag,
        revision: versioned.parse(result),
      });
      if (revision !== undefined && ack.revision !== revision)
        throw new CommandError(
          "conflict",
          "The save acknowledgment belongs to another edit.",
          409,
        );
      if (input.uri === file?.uri)
        observed = {
          uri: input.uri,
          ifMatch: ack.etag,
          revision: Math.max(observed?.revision ?? 0, ack.revision),
        };
      return ack;
    },
    async draft(
      operation: "keepDraft" | "readDraft" | "discardDraft",
      params: unknown,
    ) {
      const target = z.object({ uri: z.string() });
      if (operation === "readDraft") {
        const { uri } = parseCommandInput(target.strict(), params);
        document(uri);
        const { draft } = z
          .object({
            draft: z
              .object({ text: z.string(), ifMatch: z.string() })
              .passthrough()
              .nullable(),
          })
          .parse(await send("local.plugin.readDraft", { viewId, uri }));
        if (
          draft &&
          draft.revision === undefined &&
          draft.editVersion !== undefined
        )
          legacy.add(uri);
        if (draft && observed?.ifMatch === draft.ifMatch)
          observed = {
            uri,
            ifMatch: draft.ifMatch,
            revision: Math.max(observed.revision, versioned.parse(draft)),
          };
        return {
          draft: draft && {
            text: draft.text,
            ifMatch: draft.ifMatch,
            revision: versioned.parse(draft),
          },
        };
      }
      const expected = target.extend({
        ifMatch: z.string().min(1),
        revision: version,
      });
      const input = parseCommandInput(
        (operation === "keepDraft"
          ? expected.extend({ text: z.string() })
          : expected
        ).strict(),
        params,
      );
      document(input.uri);
      const { revision: requested, ...body } = input;
      const response = await send(`local.plugin.${operation}`, {
        viewId,
        ...body,
        ...counter(input.uri, requested),
      });
      if (operation === "discardDraft")
        return z.object({ discarded: z.literal(true) }).parse(response);
      const { kept } = z.object({ kept: z.literal(true) }).parse(response);
      const revision = versioned.parse(response);
      if (revision !== input.revision)
        throw new CommandError(
          "conflict",
          "The draft acknowledgment belongs to another edit.",
          409,
        );
      if (observed?.ifMatch === input.ifMatch)
        observed = {
          uri: input.uri,
          ifMatch: input.ifMatch,
          revision: Math.max(observed.revision, revision),
        };
      return { kept, revision };
    },
  };
}
