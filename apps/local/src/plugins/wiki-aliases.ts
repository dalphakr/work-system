import { isUtf8 } from "node:buffer";
import type { FileHandle } from "node:fs/promises";
import { readWikiAliases } from "@work-system/markdown/frontmatter";
import { safePath } from "../projects.ts";
import { fileStamp, openRegular } from "./file-scope.ts";
import { conflict } from "./file-transaction.ts";

// Keep at most the existing local Markdown reference limit for an unterminated
// header. Stop at the closing line even if the same chunk contains body bytes.
export async function frontmatterAliases(chunks: AsyncIterable<Buffer>) {
  const lines: string[] = [];
  const limit = 2 * 1024 * 1024;
  let pending = "",
    size = 0;
  const parse = () => {
    const header = Buffer.from([...lines, "---"].join("\n"), "latin1");
    return isUtf8(header) ? readWikiAliases(header.toString("utf8")) : [];
  };
  for await (const chunk of chunks) {
    const parts = (pending + chunk.toString("latin1")).split("\n");
    pending = parts.pop() ?? "";
    for (const line of parts) {
      if (lines.length && /^---[ \t]*\r?$/.test(line)) return parse();
      if (!lines.length && !/^(?:\xEF\xBB\xBF)?---[ \t]*\r?$/.test(line))
        return [];
      size += line.length + 1;
      if (size > limit) return [];
      lines.push(line);
    }
    if (size + pending.length > limit) return [];
    // A long first line of ordinary Markdown may have no newline at all.
    if (
      !lines.length &&
      pending.length >= 6 &&
      !/^(?:\xEF\xBB\xBF)?---[ \t]*\r?$/.test(pending)
    )
      return [];
  }
  return lines.length && /^---[ \t]*\r?$/.test(pending) ? parse() : [];
}

async function* fileChunks(file: FileHandle) {
  for (;;) {
    const chunk = Buffer.allocUnsafe(4096);
    const { bytesRead } = await file.read(chunk);
    if (!bytesRead) return;
    yield chunk.subarray(0, bytesRead);
  }
}

// Each PluginFileScope lives only for the current device registration. Remember
// parsed names, never file bodies. Every lookup still enumerates the current
// tree and checks that the working file can actually be opened.
export class WikiAliases {
  private readonly versions = new Map<string, string[]>();

  async forVersion(version: string, read: () => Promise<string[]>) {
    const known = this.versions.get(version);
    if (known) return known;
    const aliases = await read();
    if (this.versions.size >= 2048) {
      const oldest = this.versions.keys().next();
      if (!oldest.done) this.versions.delete(oldest.value);
    }
    this.versions.set(version, aliases);
    return aliases;
  }

  async working(root: string, path: string) {
    const opened = await openRegular(safePath(root, path)).catch(() => null);
    if (!opened) return [];
    const { file, stamp } = opened;
    try {
      return await this.forVersion(stamp, async () => {
        const aliases = await frontmatterAliases(fileChunks(file));
        if (fileStamp(await file.stat({ bigint: true })) !== stamp)
          throw conflict();
        return aliases;
      });
    } finally {
      await file.close();
    }
  }
}
