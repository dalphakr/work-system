import { pluginBridge, pluginFileItem } from "@work-system/protocol/plugins";
import { z } from "zod";
import type { connectHost } from "./bridge";

type Host = Pick<ReturnType<typeof connectHost>, "request">;
export const extensions = ["md", "markdown"] as const;
export type MarkdownExtension = (typeof extensions)[number];

const location = pluginFileItem.shape.location.omit({ ref: true }).strict();
const item = pluginFileItem
  .extend({
    kind: z.literal("file"),
    location,
  })
  .refine(
    (row) =>
      row.projectId === row.location.projectId &&
      row.path === row.location.path &&
      row.source === row.location.source,
  );
const result = z.object({ items: z.array(item) });

const fileRow = z.strictObject({
  target: location,
  element: z.literal("fileRow"),
});
export const openFile = fileRow.extend({
  gesture: pluginBridge["work-system/open"].shape.gesture,
});
export const fileContextMenu = fileRow.extend({ x: z.number(), y: z.number() });

export async function loadMarkdownFiles(
  host: Host,
  extension: MarkdownExtension,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const method = "work-system/command";
  const input = pluginBridge[method].parse({
    name: "customFile.list",
    input: { extension, kind: "file" },
  });
  const response = await host.request(method, input);
  signal.throwIfAborted();
  const { items } = result.parse(response);
  if (items.some(({ path }) => !path.toLowerCase().endsWith(`.${extension}`)))
    throw new Error("Unexpected file type in the Markdown list.");
  return items;
}
