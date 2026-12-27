import { ReadResourceResultSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  pluginBridge,
  pluginFileRevision,
} from "@work-system/protocol/plugins";
import { relativeFilePath } from "@work-system/protocol/projects";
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
// Only the unversioned, host-issued root listing can identify a member.
// A text document (even one containing identical JSON) never grants access.
export function folderMembers(
  root: string,
  response: z.output<typeof ReadResourceResultSchema>,
) {
  const [content] = response.contents;
  if (
    !content ||
    response.contents.length !== 1 ||
    content.uri !== root ||
    content.mimeType !== "application/json" ||
    !("text" in content) ||
    content._meta?.etag !== undefined ||
    content._meta?.revision !== undefined ||
    content._meta?.editVersion !== undefined
  )
    throw new Error("Expected a folder resource.");
  const items = z
    .array(
      z.object({
        path: relativeFilePath,
        uri: z.string(),
        etag: z.string().min(1),
      }),
    )
    .parse(JSON.parse(content.text));
  const members = new Set<string>();
  for (const { path, uri } of items) {
    if (
      uri !== `${root}/${path.split("/").map(encodeURIComponent).join("/")}` ||
      members.has(uri)
    )
      throw new Error("The folder returned an invalid member.");
    members.add(uri);
  }
  return members;
}
interface BoundFile {
  kind?: "file" | "folder";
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
  let recovered: PasteVersion | undefined;
  let members: Set<string> | undefined;
  let member: string | undefined;
  const sourceUri = () => (file?.kind === "folder" ? member : file?.uri);
  function counter(uri: string, revision: number) {
    return legacy.has(uri) ? { editVersion: revision } : { revision };
  }
  function document(uri: string) {
    writable();
    if (file?.kind === "folder" && !member && members?.has(uri)) member = uri;
    if (uri !== sourceUri())
      throw new CommandError(
        "forbidden",
        "The open document is required.",
        403,
      );
  }
  function recovery(uri: string, response: unknown) {
    const { draft } = z
      .object({
        draft: z
          .object({ text: z.string(), ifMatch: z.string() })
          .passthrough()
          .nullable(),
      })
      .parse(response);
    if (
      draft &&
      draft.revision === undefined &&
      draft.editVersion !== undefined
    )
      legacy.add(uri);
    recovered = undefined;
    if (!draft) return { draft: null };
    const revision = versioned.parse(draft);
    if (observed?.uri === uri && observed.ifMatch === draft.ifMatch)
      observed = {
        ...observed,
        revision: Math.max(observed.revision, revision),
      };
    else if (!observed) recovered = { uri, ifMatch: draft.ifMatch, revision };
    return { draft: { text: draft.text, ifMatch: draft.ifMatch, revision } };
  }
  return {
    sourceUri,
    assertDocument: document,
    version: () => observed,
    noteEdit(revision: number) {
      writable();
      if (observed && revision > observed.revision)
        observed = { ...observed, revision };
    },
    async read(uri: string, withDraft = false) {
      if (withDraft) document(uri);
      const response = withDraft
        ? await send("local.plugin.readDraft", {
            viewId,
            uri,
            includeResource: true,
          })
        : await send("local.plugin.read", { viewId, uri });
      const {
        sourceVerified,
        deleted,
        contents: rawContents,
      } = z
        .object({
          contents: z.unknown().optional(),
          sourceVerified: z.literal(true).optional(),
          deleted: z.literal(true).optional(),
        })
        .parse(response);
      // Older runtimes return only the draft. The caller will do a regular
      // read, preserving the same recovery path as older hosts.
      if (withDraft && rawContents === undefined)
        return { contents: [], recovery: recovery(uri, response) };
      const read = ReadResourceResultSchema.parse(response);
      if (
        withDraft &&
        (deleted ? read.contents.length !== 0 : read.contents.length !== 1)
      )
        throw new Error("Unexpected document response.");
      if (file?.local && file.kind === "folder" && uri === file.uri)
        members = folderMembers(uri, read);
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
          !member &&
          members?.has(uri) &&
          meta.etag &&
          revision !== undefined &&
          (members.size === 1 || !file?.writable)
        )
          member = uri;
        if (
          file?.local &&
          file.writable &&
          sourceUri() === uri &&
          meta.etag &&
          revision !== undefined
        ) {
          // Folder editors can ask for recovery before the member's first read.
          const restored =
            recovered?.uri === uri && recovered.ifMatch === meta.etag
              ? recovered.revision
              : 0;
          recovered = undefined;
          observed = {
            uri,
            ifMatch: meta.etag,
            revision: Math.max(observed?.revision ?? 0, revision, restored),
          };
        }
        return {
          ...content,
          _meta: { etag: meta.etag, revision, editVersion: revision },
        };
      });
      return {
        contents,
        sourceVerified,
        recovery: withDraft
          ? { ...recovery(uri, response), deleted }
          : undefined,
      };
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
      if (input.uri === sourceUri())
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
        return recovery(
          uri,
          await send("local.plugin.readDraft", { viewId, uri }),
        );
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
      if (operation === "discardDraft") {
        const result = z.object({ discarded: z.literal(true) }).parse(response);
        recovered = undefined;
        return result;
      }
      const { kept } = z.object({ kept: z.literal(true) }).parse(response);
      const revision = versioned.parse(response);
      if (revision !== input.revision)
        throw new CommandError(
          "conflict",
          "The draft acknowledgment belongs to another edit.",
          409,
        );
      if (observed?.uri === input.uri && observed.ifMatch === input.ifMatch)
        observed = {
          uri: input.uri,
          ifMatch: input.ifMatch,
          revision: Math.max(observed.revision, revision),
        };
      return { kept, revision };
    },
  };
}
