import { readWikiAliases } from "@work-system/markdown/frontmatter";
import { roots } from "./modules/plugins/files.ts";
import { listActiveFileTypes } from "./modules/plugins/releases.ts";
import { readProjectFileAtCommit } from "./modules/projects/files.ts";
import { type CommandContext, CommandError } from "./registry.ts";

export function hiddenWikiTarget(error: unknown) {
  return (
    error instanceof CommandError &&
    (error.status === 404 || error.status === 403)
  );
}

// Cache only immutable metadata. Each reader checks the current installation's
// custom-folder boundaries against its authenticated commit tree before a hit.
const cache = new Map<string, { aliases: string[]; bytes: number }>();
let bytes = 0;
const budget = 2 * 1024 * 1024;
export async function wikiAliasReader(
  ctx: CommandContext,
  projectId: string,
  commitSha: string,
  paths: readonly string[],
) {
  const documents = new Set(paths.filter((p) => /\.(md|markdown)$/i.test(p)));
  const types = (await listActiveFileTypes(ctx)).filter(
    (t) => t.kind === "folder",
  );
  const custom = new Set(roots([...paths], types));
  return async (path: string) => {
    if (!documents.has(path)) return [];
    for (let i = path.indexOf("/"); i !== -1; i = path.indexOf("/", i + 1))
      if (custom.has(path.slice(0, i))) return [];
    const key = JSON.stringify([
      ctx.actor.workspaceId,
      projectId,
      commitSha,
      path,
    ]);
    const saved = cache.get(key);
    if (saved) return saved.aliases;
    try {
      const source = await readProjectFileAtCommit(
        ctx,
        { projectId, commitSha, path },
        true,
      );
      const aliases =
        source.encoding === "utf8" ? readWikiAliases(source.content) : [];
      const size =
        Buffer.byteLength(key) +
        Buffer.byteLength(JSON.stringify(aliases)) +
        64;
      if (size <= budget && !cache.has(key)) {
        while (bytes + size > budget || cache.size >= 4096) {
          const oldest = cache.entries().next().value;
          if (!oldest) break;
          cache.delete(oldest[0]);
          bytes -= oldest[1].bytes;
        }
        cache.set(key, { aliases, bytes: size });
        bytes += size;
      }
      return aliases;
    } catch (error) {
      if (
        hiddenWikiTarget(error) ||
        (error instanceof CommandError &&
          error.code === "local_folder_required")
      )
        return [];
      throw error;
    }
  };
}
