import { z } from "zod";
import { LocalCommandError } from "../../features/local/client.ts";
import {
  address,
  asText,
  authorize,
  base64,
  changed,
  invalid,
  pathSchema,
  type Repo,
  readOnly,
  text,
} from "./access.ts";
import {
  checkIgnored,
  checkout,
  ignored,
  inspect,
  preview,
  read,
  sourceOf,
} from "./checkout.ts";
import { fileDiff } from "./diff.ts";
import { fileOperation, save } from "./edits.ts";
import { review } from "./review.ts";
import { checkoutInfo, comparison, status, workingTree } from "./status.ts";

const operations = new Set([
  "local.files.mkdir",
  "local.files.move",
  "local.files.trash",
  "local.files.restore",
  "local.files.discard",
  "local.discard",
  "local.files.review",
]);
const opens = new Set([
  "local.files.info",
  "local.files.chunk",
  "local.files.read",
]);
const chunk = z.object({
  offset: z.int().nonnegative(),
  length: z
    .int()
    .min(1)
    .max(512 * 1024),
  stamp: z.string(),
});
const filePath = z.object({ path: pathSchema });

export async function execute(
  repo: Repo,
  command: string,
  input: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  const name = command.replace(
    /^local\.repo\.(getStatus|getDiff|getFileDiff)$/,
    "local.$1",
  );
  const args = address.parse(input);
  const create = name === "local.files.create";
  const write = name === "local.files.write";
  authorize(repo, args, undefined, create || write || operations.has(name));
  if ((args.ref && !opens.has(name)) || args.fileSource === "remote")
    throw invalid();
  const c = await checkout(repo, args.branch, signal);
  if (name === "local.getStatus") {
    const { checkoutOnly } = z
      .object({ checkoutOnly: z.boolean().optional() })
      .parse(input);
    return status(c, !!checkoutOnly && !args.branch);
  }
  if (name === "local.files.listTree") {
    const { paths, changes, commentRenames } = await workingTree(c);
    return { ...checkoutInfo(c), paths, changes, commentRenames };
  }
  if (name === "local.getDiff") {
    const { paths } = z
      .object({ paths: z.array(pathSchema).max(5000) })
      .parse(input);
    const { changes } = await workingTree(c);
    const files = [];
    for (const path of new Set(paths)) {
      signal?.throwIfAborted();
      files.push({ path, diff: (await fileDiff(c, changes, path)).diff });
    }
    const { aheadCommitMessages, comparisonError } = await comparison(c);
    return { files, aheadCommitMessages, comparisonError };
  }
  if (name === "local.files.checkIgnored") {
    const { path } = z
      .object({ path: z.union([pathSchema, z.literal("")]) })
      .parse(input);
    if (!path) return { ignored: false };
    const current = await inspect(repo, path);
    return {
      ignored: await ignored(repo, path, !current || current.isDirectory()),
    };
  }
  const { path: raw } = filePath.parse(input);
  const path =
    create && (raw.split("/").at(-1)?.lastIndexOf(".") ?? -1) <= 0
      ? pathSchema.parse(`${raw}.md`)
      : raw;
  if (name === "local.files.review") return review(c, path, input);
  if (name === "local.getFileDiff")
    return fileDiff(c, (await workingTree(c)).changes, path);
  if (name === "local.files.pathInfo") {
    const { required } = z
      .object({ required: z.array(z.array(pathSchema)).optional() })
      .parse(input);
    const info = await inspect(repo, path);
    if (info) await checkIgnored(repo, path, info.isDirectory());
    let kind = !info
      ? "missing"
      : info.isFile()
        ? "file"
        : info.isDirectory()
          ? "folder"
          : "unknown";
    if (kind === "folder" && required?.length) {
      const paths = new Set((await workingTree(c)).paths);
      if (
        required.some((group) =>
          group.every((value) => paths.has(`${path}/${value}`)),
        )
      )
        kind = "file";
    }
    return { branch: c.branch, kind };
  }
  if (name === "local.files.info")
    return (await preview(c, path, args.ref, undefined, true)).snapshot;
  if (name === "local.files.chunk")
    return {
      data: base64(
        (await preview(c, path, args.ref, chunk.parse(input))).bytes,
      ),
    };
  if (name === "local.files.read") {
    const { source, bytes, etag } = await read(c, path, args.ref);
    const content = asText(path, bytes);
    return {
      path,
      revision: etag,
      source,
      encoding: content === null ? "base64" : "utf8",
      content: content ?? base64(bytes),
    };
  }
  if (create || write) {
    const { content, source, revision } = z
      .object({
        content: z.string(),
        source: z.string().optional(),
        revision: z.string().min(1).optional(),
      })
      .parse(input);
    if (!/\.(md|markdown)$/i.test(path) && (write || content)) throw readOnly();
    if (source !== undefined && source !== sourceOf(c, path)) throw changed();
    if (write && !revision) throw invalid();
    const [saved] = await save(c, [
      {
        path,
        bytes: text.encode(content),
        ifMatch: create ? null : (revision ?? null),
      },
    ]);
    if (!saved) throw changed();
    return { path, revision: saved.etag };
  }
  if (name === "local.files.itemCount" || operations.has(name))
    return fileOperation(c, name, path, input);
  throw new LocalCommandError("not_found", "Unknown file command.");
}
