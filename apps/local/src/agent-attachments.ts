import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { mkdir, mkdtemp, open, realpath, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  conversationCommands as c,
  attachmentChunkBytes as chunk,
  maxAttachmentBytes as limit,
} from "@work-system/protocol/conversations";
import { fromMarkdown } from "mdast-util-from-markdown";
import { z } from "zod";
import type { Codex, Fields } from "./codex.ts";
import { LocalError } from "./http.ts";
import { checkSession } from "./lifetime.ts";
import { postId } from "./post-id.ts";
import { relativePath } from "./projects.ts";

type Post = (name: string, input: unknown) => Promise<unknown>;
const invalid = () =>
  new LocalError("invalid_attachment", "Invalid attachment.");
const unavailable = () =>
  new LocalError("not_found", "Attachment unavailable.", 404);
// The server hides an attachment whose post was deleted or whose channel the
// member can no longer read (01 T-63).
const revokedAttachment = (error: unknown) =>
  error instanceof LocalError && [403, 404].includes(error.status);
const conflict = () =>
  new LocalError(
    "conflict",
    "The attachment no longer matches the original.",
    409,
  );
export const attachmentName = c.upload.input.shape.name.refine(
  (s) => s !== "." && s !== ".." && !s.includes(":"),
);
const begin = z.object({
  requestId: z.uuid(),
  name: attachmentName,
  size: c.upload.input.shape.size,
});
function imageType(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")))
    return "image/png";
  if (bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex")))
    return "image/jpeg";
  if (["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6)))
    return "image/gif";
  if (
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  )
    return "image/webp";
  return null;
}
export function bodyAttachments(text: string) {
  if (!text.includes("attachment://")) return [];
  const parsed = fromMarkdown(text),
    found = new Set<string>();
  function walk(n: typeof parsed | (typeof parsed.children)[number]) {
    if (n.type === "link" || n.type === "image" || n.type === "definition") {
      const id = /^attachment:\/\/([0-9a-f-]{36})$/i
        .exec(n.url)?.[1]
        ?.toLowerCase();
      if (id && z.uuid().safeParse(id).success) found.add(id);
    }
    if ("children" in n) for (const child of n.children) walk(child);
  }
  walk(parsed);
  return [...found];
}
function imageBytes(item: Fields, cwd: string, nativeId: string) {
  if (typeof item.result === "string" && item.result) {
    const raw = item.result.replace(
      /^data:image\/(?:png|jpeg|gif|webp);base64,/,
      "",
    );
    if (raw.length > Math.ceil(limit / 3) * 4) throw invalid();
    const bytes = Buffer.from(raw, "base64");
    if (bytes.toString("base64") !== raw) throw invalid();
    return bytes;
  }
  // Only the output named by the current native item may be imported. Never look
  // up a fileId in the harness's private database or follow a link outside its root.
  if (typeof item.savedPath !== "string" || !isAbsolute(item.savedPath))
    throw new LocalError(
      "image_unavailable",
      "The harness did not provide the generated image bytes or a saved file.",
    );
  const allowed = [realpathSync(cwd)];
  if (z.uuid().safeParse(nativeId).success) {
    // savedPath is compared after realpath, so the harness folder must be too
    // (for example a symlinked CODEX_HOME or /tmp on macOS).
    const generated = join(
      process.env.CODEX_HOME || join(homedir(), ".codex"),
      "generated_images",
      nativeId,
    );
    if (existsSync(generated)) allowed.push(realpathSync(generated));
  }
  return readImageFile(realpathSync(item.savedPath), allowed);
}
function within(root: string, file: string) {
  const rel = relative(root, file);
  return (
    !!rel && rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel)
  );
}
function readImageFile(file: string, allowed: string[]) {
  if (!allowed.some((root) => within(root, file))) throw unavailable();
  const fd = openSync(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    const current = statSync(file);
    if (
      realpathSync(file) !== file ||
      current.dev !== stat.dev ||
      current.ino !== stat.ino
    )
      throw unavailable();
    if (!stat.isFile() || stat.size > limit || !stat.size) throw invalid();
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!n) throw invalid();
      offset += n;
    }
    return bytes;
  } finally {
    closeSync(fd);
  }
}
function viewedKey(runId: string, nativeId: string, itemId: string) {
  return JSON.stringify(["view", runId, nativeId, itemId]);
}
export class AgentAttachments {
  readonly db: DatabaseSync;
  readonly dir: string;
  private readonly downloads: string;
  private readonly turnImages = new Map<string, Set<string>>();
  private readonly saving = new Map<string, number>();
  constructor(db: DatabaseSync, dir: string) {
    this.db = db;
    this.dir = join(realpathSync(dir), "attachments");
    // 04 13-18: downloaded originals stay at turn-downloads/{attachment ID}/
    // so a later turn can read the same path again. The registration's
    // private directory already separates workspaces and members.
    this.downloads = join(realpathSync(dir), "turn-downloads");
    db.exec(`CREATE TABLE IF NOT EXISTS agent_attachments(id TEXT PRIMARY KEY,request TEXT UNIQUE NOT NULL,name TEXT NOT NULL,size INTEGER NOT NULL,received INTEGER DEFAULT 0 NOT NULL,ready INTEGER DEFAULT 0 NOT NULL,preview TEXT,sent INTEGER DEFAULT 0 NOT NULL,run_id TEXT);
  CREATE TABLE IF NOT EXISTS agent_attachment_parts(id TEXT NOT NULL,offset INTEGER NOT NULL,bytes BLOB NOT NULL,PRIMARY KEY(id,offset));`);
  }
  private begin(
    key: string,
    name: string,
    size: number,
    runId: string | null = null,
  ) {
    const old = this.db
      .prepare("SELECT id,name,size FROM agent_attachments WHERE request=?")
      .get(key);
    if (old) {
      if (old.name !== name || old.size !== size) throw conflict();
      return String(old.id);
    }
    const id = postId();
    this.db
      .prepare(
        "INSERT INTO agent_attachments(id,request,name,size,run_id) VALUES(?,?,?,?,?)",
      )
      .run(id, key, name, size, runId);
    return id;
  }
  private part(id: string, offset: number, bytes: Buffer) {
    const file = this.db
      .prepare("SELECT size,received,ready FROM agent_attachments WHERE id=?")
      .get(id);
    if (!file) throw unavailable();
    const size = Number(file.size),
      received = Number(file.received);
    if (
      offset % chunk ||
      offset > received ||
      offset > size ||
      (size && offset === size) ||
      bytes.length !== Math.min(chunk, size - offset)
    )
      throw invalid();
    if (file.ready || received > offset) {
      if (!this.bytes(id, offset).equals(bytes)) throw conflict();
      return { id, received, ready: !!file.ready };
    }
    const next = offset + bytes.length;
    this.db
      .prepare("INSERT INTO agent_attachment_parts VALUES(?,?,?)")
      .run(id, offset, bytes);
    this.db
      .prepare(
        "UPDATE agent_attachments SET received=?,ready=?,preview=CASE WHEN ?=0 THEN ? ELSE preview END WHERE id=?",
      )
      .run(
        next,
        Number(next === size),
        offset,
        offset === 0 ? imageType(bytes) : null,
        id,
      );
    return { id, received: next, ready: next === size };
  }
  private bytes(id: string, offset: number) {
    const raw = this.db
      .prepare(
        "SELECT bytes FROM agent_attachment_parts WHERE id=? AND offset=?",
      )
      .get(id, offset)?.bytes;
    if (!(raw instanceof Uint8Array)) throw unavailable();
    return Buffer.from(raw);
  }
  get(id: string) {
    const row = this.db
      .prepare(
        "SELECT id,name,size,preview,ready FROM agent_attachments WHERE id=?",
      )
      .get(id);
    if (!row) throw unavailable();
    return c.attachment.output.parse({ ...row, ready: !!row.ready });
  }
  // 04 9-11: attachment_upload reads a file on this device. A file inside the
  // run's work folder or this account's attachment folders goes without a card.
  readForUpload(path: string, cwd: string) {
    let file: string;
    try {
      file = realpathSync(path);
    } catch {
      throw new LocalError(
        "not_found",
        "There's no file at this path on this device.",
        404,
      );
    }
    const roots = [cwd, this.dir, this.downloads]
      .filter((root) => existsSync(root))
      .map((root) => realpathSync(root));
    const stat = statSync(file);
    if (!stat.isFile())
      throw new LocalError("invalid_input", "This path isn't a file.");
    if (!stat.size)
      throw new LocalError("invalid_input", "This file is empty.");
    if (stat.size > limit)
      throw new LocalError("invalid_input", "Attachments can be up to 100 MB.");
    return {
      file,
      inside: roots.some((root) => within(root, file)),
      bytes: readImageFile(file, [dirname(file)]),
    };
  }
  // Keeps a file the Agent uploads under a new attachment ID. The ID is the
  // address it puts in a post, before and after the upload (13-17).
  storeFile(key: string, name: string, bytes: Buffer) {
    const id = this.begin(key, name, bytes.length);
    for (let i = 0; i < bytes.length; i += chunk)
      this.part(id, i, bytes.subarray(i, i + chunk));
    return this.get(id);
  }
  command(name: string, raw: unknown) {
    if (name === "local.agent.attachment.begin") {
      const p = begin.parse(raw);
      return { id: this.begin(p.requestId, p.name, p.size) };
    }
    if (name === "local.agent.attachment.upload") {
      const p = c.upload.input.parse(raw),
        meta = this.get(p.id);
      const bytes = Buffer.from(p.data, "base64");
      if (
        bytes.toString("base64") !== p.data ||
        meta.name !== p.name ||
        meta.size !== p.size
      )
        throw conflict();
      return this.part(p.id, p.offset, bytes);
    }
    if (name === "local.agent.attachment.get")
      return this.get(c.attachment.input.parse(raw).id);
    if (name === "local.agent.attachment.read") {
      const p = c.download.input.parse(raw);
      if (!this.get(p.id).ready) throw unavailable();
      return { data: this.bytes(p.id, p.offset).toString("base64") };
    }
    throw unavailable();
  }
  forLogImage(runId: string, nativeThreadId: string, itemId: string) {
    const id =
      this.readyId(JSON.stringify([runId, nativeThreadId, itemId])) ??
      this.readyId(viewedKey(runId, nativeThreadId, itemId));
    return id ? this.get(id) : undefined;
  }
  generated(runId: string, nativeId: string, cwd: string, item: Fields) {
    const key = JSON.stringify([runId, nativeId, item.id]);
    if (this.readyId(key)) return;
    this.storeImage(
      key,
      imageBytes(item, cwd, nativeId),
      "Generated image",
      runId,
    );
  }
  private readyId(key: string) {
    const id = this.db
      .prepare("SELECT id FROM agent_attachments WHERE request=? AND ready=1")
      .get(key)?.id;
    return typeof id === "string" ? id : undefined;
  }
  viewed(
    runId: string,
    nativeId: string,
    cwd: string,
    item: Fields,
    canonicalCwd = cwd,
  ) {
    if (
      item.type !== "imageView" ||
      typeof item.id !== "string" ||
      typeof item.path !== "string"
    )
      return;
    const key = viewedKey(runId, nativeId, item.id);
    if (this.readyId(key)) return;
    const reported = resolve(cwd, item.path);
    const localPath = relativePath.safeParse(relative(cwd, reported));
    const file = localPath.success
      ? join(canonicalCwd, localPath.data)
      : reported;
    let root = canonicalCwd;
    if (!relativePath.safeParse(relative(canonicalCwd, file)).success) {
      // Input originals are materialized outside Git. Only this turn's actual
      // attachment may contribute a file from the registration's private cache.
      if (!this.turnImages.get(runId)?.has(file)) return;
      root = dirname(file);
    }
    let bytes: Buffer;
    try {
      if (realpathSync(file) !== file) return;
      bytes = readImageFile(file, [root]);
    } catch {
      return;
    }
    if (imageType(bytes)) this.storeImage(key, bytes, "Viewed image", null);
  }
  private storeImage(
    key: string,
    bytes: Buffer,
    label: string,
    runId: string | null,
  ) {
    const type = imageType(bytes);
    if (!type) throw invalid();
    const id = this.begin(
      key,
      `${label}.${type.slice(6)}`,
      bytes.length,
      runId,
    );
    for (let i = 0; i < bytes.length; i += chunk)
      this.part(id, i, bytes.subarray(i, i + chunk));
  }
  answer(runId: string, text: string) {
    const links = this.db
      .prepare(
        "SELECT id,name FROM agent_attachments WHERE run_id=? AND ready=1 ORDER BY rowid",
      )
      .all(runId)
      .filter((r) => !text.includes(`attachment://${r.id}`))
      .map((r) => `![${r.name}](attachment://${r.id})`);
    return [text, ...links].filter(Boolean).join("\n\n");
  }
  // The run's image allowance ends with the run. Its downloaded files stay
  // until pruneDownloads or clearDownloads removes them (13-18).
  releaseRun(runId: string) {
    this.turnImages.delete(runId);
  }
  // 04 13-18: when the session cache is corrected (13-12), remove downloaded
  // attachments the member can no longer read, because the post was deleted
  // or its channel became unreadable. attachment.get answers not_found or
  // forbidden for both. Folders still being written are skipped.
  async pruneDownloads(remote: Post) {
    if (!lstatSync(this.downloads, { throwIfNoEntry: false })?.isDirectory())
      return;
    for (const entry of readdirSync(this.downloads)) {
      if (this.saving.has(entry)) continue;
      const readable = await remote(c.attachment.name, { id: entry }).then(
        () => true,
        (error: unknown) => !revokedAttachment(error),
      );
      if (!readable && !this.saving.has(entry))
        rmSync(join(this.downloads, entry), { recursive: true, force: true });
    }
  }
  // 04 13-18: signing out removes every attachment this device downloaded.
  // Attachments of AI threads that were not uploaded yet stay in this.dir.
  clearDownloads() {
    this.turnImages.clear();
    this.saving.clear();
    rmSync(this.downloads, { force: true, recursive: true });
  }
  private async inputMetadata(id: string, local: boolean, post?: Post) {
    const file = local
      ? this.get(id)
      : c.attachment.output.parse(await post?.(c.attachment.name, { id }));
    if (file.id !== id || !file.ready) throw unavailable();
    attachmentName.parse(file.name);
    c.upload.input.shape.size.parse(file.size);
    return file;
  }
  private async inputChunk(
    id: string,
    size: number,
    offset: number,
    local: boolean,
    post?: Post,
  ) {
    const bytes = local
      ? this.bytes(id, offset)
      : Buffer.from(
          c.download.output.parse(await post?.(c.download.name, { id, offset }))
            .data,
          "base64",
        );
    if (bytes.length !== Math.min(chunk, size - offset)) throw invalid();
    return bytes;
  }
  // 04 13-18: the own harness keeps downloads at turn-downloads/{attachment ID}/
  // like save, so pruneDownloads and clearDownloads see the same layout.
  private async copyInput(
    f: z.infer<typeof c.attachment.output> & { local: boolean },
    remote: Post | undefined,
    check: () => void,
  ) {
    if (f.local)
      return this.copyInputTo(f, this.dir, join(this.dir, f.id), remote, check);
    this.saving.set(f.id, (this.saving.get(f.id) ?? 0) + 1);
    try {
      return await this.copyInputTo(
        f,
        this.downloads,
        join(this.downloads, f.id),
        remote,
        check,
      );
    } finally {
      const left = (this.saving.get(f.id) ?? 1) - 1;
      if (left > 0) this.saving.set(f.id, left);
      else this.saving.delete(f.id);
    }
  }
  private async copyInputTo(
    f: z.infer<typeof c.attachment.output> & { local: boolean },
    base: string,
    folder: string,
    remote: Post | undefined,
    check: () => void,
  ) {
    for (const directory of [base, folder]) {
      checkSession();
      check();
      await mkdir(directory, { mode: 0o700 }).catch((error) => {
        if (error.code !== "EEXIST") throw error;
      });
      if ((await realpath(directory)) !== directory) throw unavailable();
    }
    const tmp = await mkdtemp(join(folder, ".original-")),
      path = join(folder, f.name);
    try {
      const out = join(tmp, "original");
      // A new descriptor owns this copy until it is atomically published.
      const fd = await open(out, "wx", 0o600);
      try {
        for (let offset = 0; offset < f.size; offset += chunk) {
          checkSession();
          check();
          const bytes = await this.inputChunk(
            f.id,
            f.size,
            offset,
            f.local,
            remote,
          );
          await fd.writeFile(bytes);
        }
        await fd.chmod(0o400);
      } finally {
        await fd.close();
      }
      checkSession();
      check();
      if ((await realpath(folder)) !== folder) throw unavailable();
      await rename(out, path);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
    return path;
  }
  async piAttachment(
    id: string,
    allowDraft: boolean,
    post: Post,
    check: () => void,
    images: boolean,
    remaining: number,
  ) {
    const isDraft = () =>
      !!this.db
        .prepare(
          "SELECT 1 FROM agent_attachments WHERE id=? AND sent=0 AND run_id IS NULL AND ready=1 AND request NOT LIKE ?",
        )
        .get(id, '["view",%');
    const local = allowDraft && isDraft();
    const file = await this.inputMetadata(id, local, post);
    check();
    if (file.size > remaining) throw invalid();
    const path = await this.copyInput({ ...file, local }, post, check);
    // A concurrent publication switches the authority from this draft to the server.
    const latest = await this.inputMetadata(id, local && isDraft(), post);
    check();
    if (
      latest.name !== file.name ||
      latest.size !== file.size ||
      latest.preview !== file.preview
    )
      throw conflict();
    const bytes =
      images && file.preview
        ? readImageFile(path, [local ? this.dir : this.downloads])
        : undefined;
    if (
      bytes &&
      (bytes.length !== file.size || imageType(bytes) !== file.preview)
    )
      throw conflict();
    return {
      info: {
        uri: `attachment://${id}`,
        name: file.name,
        type: file.preview ?? "application/octet-stream",
        size: file.size,
        path,
      },
      image:
        bytes && file.preview
          ? {
              type: "image" as const,
              mimeType: file.preview,
              data: bytes.toString("base64"),
            }
          : undefined,
    };
  }
  /** The attachments a prompt names, checked before any is saved (04 8-15). */
  private async attachedFiles(body: string, remote: Post | undefined) {
    const ids = bodyAttachments(body);
    if (ids.length > 10) throw invalid();
    const files = [];
    for (const id of ids) {
      const local = !!this.db
        .prepare("SELECT 1 FROM agent_attachments WHERE id=?")
        .get(id);
      if (!local && !remote) throw unavailable();
      const meta = await this.inputMetadata(id, local, remote);
      files.push({ ...meta, local });
    }
    return files;
  }
  /**
   * Saves each attachment in this account's attachment folder and returns the
   * line the request ends with for each one and the paths of its images (04 8-15).
   */
  private async attachmentLines(
    files: Awaited<ReturnType<AgentAttachments["attachedFiles"]>>,
    runId: string,
    remote: Post | undefined,
    alive: () => boolean,
  ) {
    const lines: string[] = [];
    const imagePaths: string[] = [];
    for (const f of files) {
      const path = await this.save(f, remote, alive);
      lines.push(
        JSON.stringify({
          uri: `attachment://${f.id}`,
          name: f.name,
          type: f.preview ?? "application/octet-stream",
          size: f.size,
          path,
        }),
      );
      if (f.preview) {
        const originals = this.turnImages.get(runId) ?? new Set<string>();
        originals.add(path);
        this.turnImages.set(runId, originals);
        imagePaths.push(path);
      }
    }
    return {
      text: `\n\nWork System attachments:\n${lines.join("\n")}`,
      imagePaths,
    };
  }
  async inputs(
    body: string,
    text: string,
    rpc: Codex,
    model: string | undefined,
    runId: string,
    remote: Post | undefined,
    alive: () => boolean,
  ) {
    const input: Fields[] = [{ type: "text", text, text_elements: [] }];
    const files = await this.attachedFiles(body, remote);
    if (!files.length) return input;
    let images = false;
    if (files.some((f) => f.preview)) {
      let cursor: string | null = null;
      const seen = new Set<string>();
      do {
        const page = z
          .object({
            data: z.array(
              z.object({
                model: z.string(),
                id: z.string().optional(),
                isDefault: z.boolean().optional(),
                inputModalities: z.array(z.string()).default(["text", "image"]),
              }),
            ),
            nextCursor: z.string().nullish(),
          })
          .parse(await rpc.rpc("model/list", cursor ? { cursor } : {}));
        const match = page.data.find((m) =>
          model ? m.model === model || m.id === model : m.isDefault,
        );
        if (match) {
          images = match.inputModalities.includes("image");
          break;
        }
        cursor = page.nextCursor ?? null;
        if (cursor && seen.has(cursor)) throw invalid();
        if (cursor) seen.add(cursor);
      } while (cursor);
    }
    const attached = await this.attachmentLines(files, runId, remote, alive);
    if (images)
      for (const path of attached.imagePaths)
        input.push({ type: "localImage", path });
    input[0] = {
      type: "text",
      text: text + attached.text,
      text_elements: [],
    };
    return input;
  }
  /**
   * The text a Claude Code prompt ends with and its images as image input.
   * Every Claude model Claude Code lists takes images (04 8-15).
   */
  async claudeInputs(
    body: string,
    runId: string,
    remote: Post | undefined,
    alive: () => boolean,
  ) {
    const files = await this.attachedFiles(body, remote);
    if (!files.length) return { text: "", images: [] };
    const attached = await this.attachmentLines(files, runId, remote, alive);
    const images = [];
    for (const path of attached.imagePaths) {
      const bytes = readImageFile(path, [dirname(path)]);
      const mediaType = imageType(bytes);
      if (mediaType) images.push({ mediaType, data: bytes.toString("base64") });
    }
    return { text: attached.text, images };
  }
  /**
   * This account's attachment folders, which Claude Code reads without
   * asking (04 13-18). The registration's private directory already
   * separates workspaces and members.
   */
  async readableDirs() {
    for (const directory of [this.dir, this.downloads])
      await mkdir(directory, { mode: 0o700 }).catch((error) => {
        if (error.code !== "EEXIST") throw error;
      });
    return [this.dir, this.downloads];
  }
  // 04 8-16: attachment_get answers with where this device saved the file,
  // and images also as image content. The copy stays in the download folder
  // for later turns until 13-18 removes it.
  async opened(
    runId: string,
    meta: unknown,
    remote: Post,
    alive: () => boolean,
  ) {
    const f = c.attachment.output.parse(meta);
    if (!f.ready) return undefined;
    attachmentName.parse(f.name);
    c.upload.input.shape.size.parse(f.size);
    const path = await this.save({ ...f, local: false }, remote, alive);
    if (!f.preview) return { path };
    const originals = this.turnImages.get(runId) ?? new Set<string>();
    originals.add(path);
    this.turnImages.set(runId, originals);
    const bytes = readImageFile(path, [dirname(path)]);
    const mimeType = imageType(bytes);
    return mimeType
      ? { path, image: { data: bytes.toString("base64"), mimeType } }
      : { path };
  }
  private async save(
    f: { id: string; name: string; size: number; local: boolean },
    remote: Post | undefined,
    alive: () => boolean,
  ) {
    if (f.local)
      return this.write(f, this.dir, join(this.dir, f.id), remote, alive);
    this.saving.set(f.id, (this.saving.get(f.id) ?? 0) + 1);
    try {
      return await this.write(
        f,
        this.downloads,
        join(this.downloads, f.id),
        remote,
        alive,
      );
    } finally {
      const left = (this.saving.get(f.id) ?? 1) - 1;
      if (left > 0) this.saving.set(f.id, left);
      else this.saving.delete(f.id);
    }
  }
  private async write(
    f: { id: string; name: string; size: number; local: boolean },
    base: string,
    folder: string,
    remote: Post | undefined,
    alive: () => boolean,
  ) {
    const directories = [base, folder];
    for (const directory of directories) {
      checkSession();
      if (!alive()) throw unavailable();
      await mkdir(directory, { mode: 0o700 }).catch((error) => {
        if (error.code !== "EEXIST") throw error;
      });
      if ((await realpath(directory)) !== directory) throw unavailable();
    }
    const tmp = await mkdtemp(join(folder, ".original-")),
      path = join(folder, f.name);
    try {
      const out = join(tmp, "original");
      // A new descriptor owns this copy until it is atomically published.
      const fd = await open(out, "wx", 0o600);
      try {
        for (let offset = 0; offset < f.size; offset += chunk) {
          checkSession();
          if (!alive()) throw unavailable();
          const bytes = f.local
            ? this.bytes(f.id, offset)
            : Buffer.from(
                c.download.output.parse(
                  await remote?.(c.download.name, { id: f.id, offset }),
                ).data,
                "base64",
              );
          if (bytes.length !== Math.min(chunk, f.size - offset))
            throw invalid();
          await fd.writeFile(bytes);
        }
        await fd.chmod(0o400);
      } finally {
        await fd.close();
      }
      checkSession();
      if (!alive() || (await realpath(folder)) !== folder) throw unavailable();
      await rename(out, path);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
    return path;
  }
  async uploadBody(
    body: string,
    post: Post,
    owner: string,
    workspace: string | undefined,
    closed: () => boolean,
  ) {
    for (const id of bodyAttachments(body))
      await this.send(id, post, owner, workspace, closed);
  }
  // Sends the files attachment_upload kept offline that a post names. Other
  // attachments a post names already exist on the server (04 9-11).
  async uploadKept(
    body: string,
    post: Post,
    owner: string | undefined,
    closed: () => boolean,
  ) {
    for (const id of bodyAttachments(body)) {
      const row = this.db
        .prepare("SELECT request FROM agent_attachments WHERE id=? AND sent=0")
        .get(id);
      if (row && String(row.request).startsWith('["upload",'))
        await this.send(id, post, owner, undefined, closed);
    }
  }
  // Uploads a stored attachment under its own ID once. The server keeps one
  // attachment however often the same ID is sent (13-17).
  async send(
    id: string,
    post: Post,
    owner: string | undefined,
    workspace: string | undefined,
    closed: () => boolean,
  ) {
    const row = this.db
      .prepare("SELECT sent,request FROM agent_attachments WHERE id=?")
      .get(id);
    if (!row || row.sent) return;
    if (String(row.request).startsWith('["view",')) throw unavailable();
    const f = this.get(id);
    if (!f.ready) throw invalid();
    let offset = 0;
    do {
      if (closed()) throw unavailable();
      const bytes = this.bytes(id, offset);
      const ack = c.upload.output.parse(
        await post(c.upload.name, {
          id,
          name: f.name,
          size: f.size,
          offset,
          data: bytes.toString("base64"),
          expectedMemberId: owner,
          expectedWorkspaceId: workspace,
        }),
      );
      if (closed()) throw unavailable();
      if (
        ack.id !== id ||
        ack.received < offset + bytes.length ||
        ack.received > f.size ||
        ack.ready !== (ack.received === f.size)
      )
        throw conflict();
      offset = ack.received;
    } while (offset < f.size);
    this.db.prepare("UPDATE agent_attachments SET sent=1 WHERE id=?").run(id);
  }
}
