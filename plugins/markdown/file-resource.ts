import {
  pluginBridge,
  pluginFileRevision,
} from "@work-system/protocol/plugins";
import { z } from "zod";
import type { connectHost } from "./bridge";
import type { FileDraft, FileSnapshot, FileWrite } from "./file-sync";

type Host = Pick<ReturnType<typeof connectHost>, "request">;
const documentUri = z.string().startsWith("ws-file://");
export const resourceUri = z.union([
  documentUri,
  z.string().startsWith("attachment://"),
]);
const revision = pluginFileRevision.shape.revision;
const readResult = z.object({
  contents: z.array(
    z.object({
      uri: resourceUri,
      text: z.string(),
      _meta: pluginFileRevision
        .partial()
        .extend({ editVersion: revision.optional() })
        .refine(
          ({ revision, editVersion }) =>
            revision === undefined ||
            editVersion === undefined ||
            revision === editVersion,
        )
        .optional(),
    }),
  ),
});
const draftRecord = z.object({
  ifMatch: z.string().min(1),
  revision,
  text: z.string(),
});
const draftResult = z.object({ draft: draftRecord.nullable() });
const keptDraft = z.object({ kept: z.literal(true), revision });
export async function readMarkdownFile(
  host: Host,
  uri: string,
): Promise<FileSnapshot> {
  return snapshot(
    readResult.parse(await host.request("resources/read", { uri })),
    uri,
  );
}

function snapshot(
  { contents }: z.output<typeof readResult>,
  uri: string,
): FileSnapshot {
  const content = contents.find((item) => item.uri === uri);
  if (!content) throw new Error("The host did not return the linked file.");
  return {
    text: content.text,
    etag: content._meta?.etag ?? "",
    revision: content._meta?.revision ?? content._meta?.editVersion,
  };
}

export async function writeMarkdownFile(
  host: Host,
  uri: string,
  input: FileWrite,
) {
  const params = pluginBridge["openai/resources/write"].parse({
    ...input,
    uri,
  });
  return pluginFileRevision.parse(
    await host.request("openai/resources/write", params),
  );
}

export async function readMarkdownDraft(host: Host, uri: string) {
  const result = await host
    .request("work-system/resources/readWithDraft", { uri })
    .catch((error: unknown) => {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        (error.code === "-32601" || error.code === "method_not_found")
      )
        return host.request("work-system/resources/readDraft", { uri });
      throw error;
    });
  const { draft, contents, deleted } = draftResult
    .extend({
      contents: readResult.shape.contents.optional(),
      deleted: z.literal(true).optional(),
    })
    .parse(result);
  // Legacy hosts and runtimes can only return the draft.
  return {
    draft,
    file: deleted
      ? null
      : contents?.length
        ? snapshot({ contents }, uri)
        : undefined,
  };
}

export async function keepMarkdownDraft(
  host: Host,
  uri: string,
  draft: FileDraft,
) {
  return keptDraft.parse(
    await host.request("work-system/resources/keepDraft", { uri, ...draft }),
  );
}

export async function discardMarkdownDraft(
  host: Host,
  uri: string,
  draft: Pick<FileDraft, "ifMatch" | "revision">,
) {
  await host.request("work-system/resources/discardDraft", {
    uri,
    ifMatch: draft.ifMatch,
    revision: draft.revision,
  });
}
