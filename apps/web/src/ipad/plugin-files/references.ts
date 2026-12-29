import { readWikiAliases } from "@work-system/markdown/frontmatter";
import {
  fileReference,
  matchWikiPath,
  projectResultLink,
  resolveFile,
} from "@work-system/markdown/syntax";
import {
  pluginCommands,
  pluginFileRevision,
  type pluginLocalReferenceCheck,
} from "@work-system/protocol/plugins";
import git from "isomorphic-git";
import { z } from "zod";
import {
  documentReferencesIn,
  embedReference,
} from "../../features/plugins/embed-reference.ts";
import { asText, missing, pathSchema } from "../files/access.ts";
import { type Checkout, preview, read, sourceOf } from "../files/checkout.ts";
import { workingTree } from "../files/status.ts";
import { tabletRequest } from "../git/disk.ts";
import {
  active,
  canonical,
  conflict,
  type FileBinding,
  forbidden,
  inCheckout,
  serverParent,
  serverViewId,
  type View,
  verify,
} from "./scope.ts";

const request = pluginFileRevision
  .extend({ markdown: z.string().min(1).max(8192) })
  .strict();
async function resolveDeclared(
  c: Checkout,
  file: FileBinding,
  etag: string,
  markdown: string,
  linkOnly: boolean,
) {
  const doc = await read(c, file.path, file.ref);
  if (doc.etag !== etag) throw conflict();
  const source = asText(file.path, doc.bytes);
  if (!source || doc.bytes.length > 2 * 1024 ** 2) throw missing();
  const { embeds, links } = documentReferencesIn(source);
  const embed = embeds.has(markdown);
  if (embed && linkOnly) throw missing();
  const link = [...links].find(([, raw]) => raw === markdown)?.[0];
  const result =
    !embed && !link ? projectResultLink(source, markdown) : undefined;
  const address = embed ? embedReference(markdown).target : (link ?? result);
  if (!address) throw missing();
  const wiki =
    markdown.startsWith("![[") ||
    !!link?.startsWith("[[") ||
    result !== undefined;
  const raw = link?.startsWith("[[") ? link.slice(2, -2) : address;
  const reference = fileReference(raw);
  if (!reference) throw missing();
  const directive = link?.startsWith("/") && !markdown.startsWith("[");
  let path: string | undefined;
  if (wiki && !/^(?:\.{1,2}\/|\/)/.test(reference.path)) {
    const paths = file.ref
      ? await git.listFiles({ fs: c.repo.fs, dir: c.repo.dir, ref: file.ref })
      : (await workingTree(c)).paths;
    const regular = paths.filter((p) => pathSchema.safeParse(p).success);
    const aliases = new Map<string, string[]>();
    if (!reference.path.includes("/") && !reference.path.includes(".")) {
      for (const p of regular) {
        if (!/\.(?:md|markdown)$/i.test(p)) continue;
        const doc = await read(c, p, file.ref).catch(() => undefined);
        if (doc && doc.bytes.length <= 2 * 1024 ** 2)
          aliases.set(p, readWikiAliases(asText(p, doc.bytes) ?? ""));
      }
    }
    path = matchWikiPath(reference.path, regular, file.path, aliases);
  } else {
    path = resolveFile(directive ? raw.slice(1) : raw, {
      documentPath: directive ? undefined : file.path,
    })?.path;
  }
  if (!path || !pathSchema.safeParse(path).success) return;
  const meta = await preview(c, path, file.ref, undefined, true).catch(
    (e: unknown) => {
      if (
        e instanceof Error &&
        "code" in e &&
        ["not_found", "ignored_file", "unsupported_file"].includes(
          String(e.code),
        )
      )
        return;
      throw e;
    },
  );
  const identifier = file.uri.split("/")[2];
  if (!meta?.snapshot.regular || !identifier) return;
  return { uri: canonical(identifier, path, file.ref), path, embed };
}

export function resolveReference(
  view: View,
  file: FileBinding,
  raw: unknown,
  linkOnly: boolean,
  signal?: AbortSignal,
) {
  const { etag, revision, markdown } = request.parse(raw);
  if (view.builtin !== "markdown" || file !== view.file) throw forbidden();
  return inCheckout(view, file, false, signal, async (c) => {
    await verify(view, file, "read", signal, undefined, c);
    if (etag !== view.etag || revision !== view.revision) throw conflict();
    const target = await resolveDeclared(c, file, etag, markdown, linkOnly);
    if (!target) {
      if (linkOnly) return { found: false };
      throw missing();
    }
    const previous = view.declarations;
    const current =
      previous?.etag === etag && previous.revision === revision
        ? previous
        : {
            etag,
            revision,
            generation: (previous?.generation ?? 0) + 1,
            entries: new Map<string, { markdown: string; uri: string }>(),
          };
    const { items } = pluginCommands.confirmLocalReferences.output.parse(
      await tabletRequest(
        "runtime",
        {
          name: pluginCommands.confirmLocalReferences.name,
          input: {
            viewId: serverViewId(view),
            documentUri: file.uri,
            sourceKey: file.source,
            etag,
            revision,
            generation: current.generation,
            targets: [{ uri: target.uri, embed: target.embed }],
          },
        },
        signal,
      ),
    );
    const item = items[0];
    if (
      items.length !== 1 ||
      !item ||
      item.folder ||
      item.resourceUri !== target.uri ||
      item.filePath !== target.path ||
      item.projectId !== file.identity.projectId
    )
      throw forbidden();
    await verify(view, file, "read", signal, undefined, c);
    if (target.embed)
      current.entries.set(item.referenceId, { markdown, uri: target.uri });
    view.declarations = current;
    return {
      uri: target.uri,
      name: target.path.split("/").at(-1),
      filePath: target.path,
      referenceId: item.referenceId,
      ...(linkOnly && { found: true, kind: "file" }),
    };
  });
}

// Child grants name a chain of server-signed handles. Re-read each parent
// inside the same project lock before exposing the child's bytes or ticket.
export async function checkParents(
  c: Checkout,
  view: View,
  file: FileBinding,
  checks: z.output<typeof pluginLocalReferenceCheck>[],
) {
  const last = checks.at(-1);
  if (
    view.parent &&
    (!last ||
      serverParent(last.parentViewId).id !== view.parent.viewId ||
      last.referenceId !== view.parent.referenceId ||
      last.targetUri !== file.uri)
  )
    throw forbidden();
  for (const check of checks) {
    const parent = serverParent(check.parentViewId);
    const file = parent.file;
    const observed = parent.declarations;
    const entry = observed?.entries.get(check.referenceId);
    if (
      check.folder ||
      !file ||
      file.uri !== check.documentUri ||
      file.identity.projectId !== c.repo.identity.projectId ||
      !entry ||
      !observed ||
      observed.generation !== check.generation ||
      entry.uri !== check.targetUri ||
      parent.etag !== check.etag ||
      parent.revision !== check.revision ||
      file.source !== check.sourceKey ||
      sourceOf(c, file.path, file.ref) !== file.source ||
      observed.etag !== check.etag ||
      observed.revision !== check.revision
    )
      throw forbidden();
    const result = await resolveDeclared(
      c,
      file,
      check.etag,
      entry.markdown,
      false,
    );
    active(parent, c.signal);
    if (!result?.embed || result.uri !== check.targetUri) throw conflict();
  }
}
