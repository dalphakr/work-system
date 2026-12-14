import { randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  pluginCommands,
  pluginFileType,
  pluginItem,
} from "@work-system/protocol/plugins";
import { z } from "zod";
import { checkSession, git } from "./lifetime.ts";
import { absent } from "./plugins/file-transaction.ts";
import type { Projects } from "./projects.ts";

export const excludeStartMarker = "# work-system:sqlite-sidecars:start";
export const excludeEndMarker = "# work-system:sqlite-sidecars:end";

const validExtension = pluginFileType.shape.extension;
const sidecarSuffixes = ["-wal", "-shm", "-journal"] as const;
const pluginListResponse = z.object({
  plugins: z.array(
    z.object({
      status: pluginItem.shape.status,
      fileTypes: z.array(pluginFileType.pick({ extension: true, kind: true })),
    }),
  ),
});

const pathLocks = new Map<string, Promise<void>>();

function withPathLock<T>(key: string, action: () => Promise<T>): Promise<T> {
  const previous = pathLocks.get(key) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(action);
  const tail = next.then(
    () => undefined,
    () => undefined,
  );
  pathLocks.set(key, tail);
  void tail.finally(() => {
    if (pathLocks.get(key) === tail) pathLocks.delete(key);
  });
  return next;
}

function splitLines(text: string): string[] {
  if (!text) return [];
  const lines: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") {
      lines.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}

function caseInsensitiveExt(extension: string): string {
  return extension.replace(
    /[a-z]/g,
    (char) => `[${char}${char.toUpperCase()}]`,
  );
}

export function normalizeFolderExtensions(
  extensions: readonly string[],
): string[] {
  const unique = new Set<string>();
  for (const raw of extensions) {
    const parsed = validExtension.safeParse(raw.toLowerCase());
    if (parsed.success) unique.add(parsed.data);
  }
  return [...unique].sort();
}

export function sidecarPatterns(extensions: readonly string[]): string[] {
  const normalized = normalizeFolderExtensions(extensions);
  const patterns: string[] = [];
  for (const ext of normalized) {
    const glob = caseInsensitiveExt(ext);
    for (const suffix of sidecarSuffixes)
      patterns.push(`**/?*.${glob}/**/?*${suffix}`);
  }
  return patterns;
}

export function updateExcludeContent(
  existing: string,
  extensions: readonly string[],
): string {
  const eol = existing.includes("\r\n") ? "\r\n" : "\n";
  const patterns = sidecarPatterns(extensions);
  const blockLines = patterns.length
    ? [
        `${excludeStartMarker}${eol}`,
        ...patterns.map((pattern) => `${pattern}${eol}`),
        `${excludeEndMarker}${eol}`,
      ]
    : [];
  const lines = splitLines(existing);
  const blocks: { start: number; end: number }[] = [];
  let openStart = -1;
  for (let i = 0; i < lines.length; i++) {
    const stripped = lines[i]?.replace(/\r?\n$/, "");
    if (stripped === excludeStartMarker) openStart = i;
    else if (stripped === excludeEndMarker && openStart !== -1) {
      blocks.push({ start: openStart, end: i });
      openStart = -1;
    }
  }
  if (!blocks.length) {
    if (!blockLines.length) return existing;
    if (!lines.length) return blockLines.join("");
    const last = lines[lines.length - 1] ?? "";
    const prefix = last.endsWith("\n") ? existing : `${existing}${eol}`;
    return `${prefix}${blockLines.join("")}`;
  }
  const output: string[] = [];
  let cursor = 0;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (!block) continue;
    for (let j = cursor; j < block.start; j++) {
      const line = lines[j];
      if (line !== undefined) output.push(line);
    }
    if (i === 0 && blockLines.length) output.push(...blockLines);
    cursor = block.end + 1;
  }
  for (let j = cursor; j < lines.length; j++) {
    const line = lines[j];
    if (line !== undefined) output.push(line);
  }
  return output.join("");
}

export async function resolveExcludePath(root: string): Promise<string | null> {
  if ((await realpath(root).catch(() => null)) !== root) return null;
  const top = (
    await git(root, "rev-parse", "--show-toplevel").catch(() => "")
  ).trimEnd();
  if (top !== root) return null;
  const raw = (
    await git(root, "rev-parse", "--git-path", "info/exclude").catch(() => "")
  ).trimEnd();
  return raw ? resolve(root, raw) : null;
}

export async function syncRepoSqliteExcludes(
  root: string,
  extensions: readonly string[],
): Promise<boolean> {
  const excludePath = await resolveExcludePath(root);
  if (!excludePath) return false;
  return withPathLock(excludePath, async () => {
    let existing: string | null = null;
    let mode: number | undefined;
    try {
      const info = await stat(excludePath);
      mode = info.mode & 0o777;
      existing = await readFile(excludePath, "utf8");
    } catch (error) {
      if (!absent(error)) throw error;
    }
    const current = existing ?? "";
    const next = updateExcludeContent(current, extensions);
    if (next === current) return false;
    if (existing === null && !next) return false;
    await mkdir(dirname(excludePath), { recursive: true });
    const temp = join(dirname(excludePath), `.exclude.${randomUUID()}.tmp`);
    try {
      await writeFile(temp, next, {
        flag: "wx",
        ...(mode !== undefined ? { mode } : {}),
      });
      if (mode !== undefined) await chmod(temp, mode).catch(() => {});
      checkSession();
      await rename(temp, excludePath);
    } finally {
      await rm(temp, { force: true }).catch(() => {});
    }
    return true;
  });
}

export function extractFolderExtensions(
  fileTypes: readonly { extension: string; kind: "file" | "folder" }[],
): string[] {
  return fileTypes
    .filter((type) => type.kind === "folder")
    .map((type) => type.extension);
}

export type InstalledPluginFetcher = (
  name: string,
  input: unknown,
  signal: AbortSignal,
) => Promise<unknown>;

const firstRetryMs = 5_000;
const maxRetryMs = 5 * 60_000;

export class SqliteSidecarExcludes {
  private readonly projects: Projects;
  private readonly post: InstalledPluginFetcher;
  private readonly devExtensions: () => readonly string[];
  private readonly signal: AbortSignal;
  private readonly retryAfterMs: number;
  private current?: Promise<{ synced: boolean }>;
  private next?: Promise<{ synced: boolean }>;
  private retry?: NodeJS.Timeout;
  private retryDelay: number;

  constructor(options: {
    projects: Projects;
    post: InstalledPluginFetcher;
    devExtensions: () => readonly string[];
    signal: AbortSignal;
    retryAfterMs?: number;
  }) {
    this.projects = options.projects;
    this.post = options.post;
    this.devExtensions = options.devExtensions;
    this.signal = options.signal;
    this.retryAfterMs = options.retryAfterMs ?? firstRetryMs;
    this.retryDelay = this.retryAfterMs;
    this.signal.addEventListener("abort", () => clearTimeout(this.retry), {
      once: true,
    });
  }

  sync(): Promise<{ synced: boolean }> {
    if (this.signal.aborted) return Promise.resolve({ synced: false });
    if (!this.current) {
      const task = this.runOnce().finally(() => {
        if (this.current === task) this.current = undefined;
      });
      this.current = task;
      return task;
    }
    if (!this.next) {
      const wait = this.current;
      const queued = wait
        .catch(() => ({ synced: false }))
        .then(() => {
          if (this.next === queued) this.next = undefined;
          return this.sync();
        });
      this.next = queued;
    }
    return this.next;
  }

  async drain() {
    while (this.current || this.next) {
      await (this.next ?? this.current)?.catch(() => {});
    }
  }

  private async runOnce(): Promise<{ synced: boolean }> {
    if (this.signal.aborted) return { synced: false };
    const mappings = await this.projects.listMappings().catch(() => []);
    const roots = [...new Set(mappings.map((mapping) => mapping.root))];
    if (!roots.length) return { synced: true };

    let installed: string[];
    try {
      const requestSignal = AbortSignal.any([
        this.signal,
        AbortSignal.timeout(5000),
      ]);
      const response = pluginListResponse.parse(
        await this.post(pluginCommands.list.name, {}, requestSignal),
      );
      installed = response.plugins
        .filter((plugin) => plugin.status !== "disabled")
        .flatMap((plugin) => extractFolderExtensions(plugin.fileTypes));
    } catch {
      // Preserve existing exclude blocks when the server cannot be reached and
      // try again later, since no event may arrive while the socket stays open.
      this.scheduleRetry();
      return { synced: false };
    }
    clearTimeout(this.retry);
    this.retry = undefined;
    this.retryDelay = this.retryAfterMs;
    if (this.signal.aborted) return { synced: false };

    const extensions = normalizeFolderExtensions([
      ...installed,
      ...this.devExtensions(),
    ]);
    for (const root of roots) {
      if (this.signal.aborted) return { synced: false };
      try {
        await syncRepoSqliteExcludes(root, extensions);
      } catch {
        // Skip broken or missing folders so remaining repositories still sync.
      }
    }
    return { synced: true };
  }

  private scheduleRetry() {
    if (this.signal.aborted || this.retry) return;
    const delay = this.retryDelay;
    this.retryDelay = Math.min(delay * 2, maxRetryMs);
    this.retry = setTimeout(() => {
      this.retry = undefined;
      void this.sync().catch(() => {});
    }, delay);
    this.retry.unref();
  }
}
