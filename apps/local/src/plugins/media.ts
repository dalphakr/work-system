import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname } from "node:path";
import { pipeline } from "node:stream/promises";
import { LocalError } from "../http.ts";
import {
  forbidden,
  missing,
  openRegular,
  type PluginFileScope,
  type ResourceRequest,
} from "./file-scope.ts";
import { openPinned } from "./pinned-view.ts";

export const mediaTypes = new Map(
  Object.entries({
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    svg: "image/svg+xml",
    avif: "image/avif",
    bmp: "image/bmp",
    ico: "image/x-icon",
    pdf: "application/pdf",
    mp4: "video/mp4",
    webm: "video/webm",
    mov: "video/quicktime",
    m4v: "video/mp4",
    mp3: "audio/mpeg",
    wav: "audio/wav",
    m4a: "audio/mp4",
    ogg: "audio/ogg",
    flac: "audio/flac",
  }),
);
const ttl = 10 * 60 * 1000;
type Ticket = {
  request: ResourceRequest;
  source: string;
  path: string;
  stamp: string;
  expires: number;
  timer: ReturnType<typeof setTimeout>;
  cancel: AbortController;
};

function range(header: string, size: number) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!m || (!m[1] && !m[2]) || !size) return;
  const left = Number(m[1]),
    right = Number(m[2]);
  if (!Number.isSafeInteger(left) || !Number.isSafeInteger(right)) return;
  const start = m[1] ? left : Math.max(0, size - right);
  const end = m[1] && m[2] ? Math.min(size - 1, right) : size - 1;
  if (start <= end && start < size) return { start, end };
}
async function mediaFile(scope: PluginFileScope, input: ResourceRequest) {
  const target = await scope.verify(input, "media");
  const type = mediaTypes.get(
    extname(target.grant.filePath).slice(1).toLowerCase(),
  );
  if (!type) throw missing();
  const opened = target.grant.ref
    ? await openPinned(scope, target)
    : await openRegular(target.path);
  const limit = type.startsWith("image/")
    ? 20 * 1024 ** 2
    : type === "application/pdf"
      ? 50 * 1024 ** 2
      : Infinity;
  if (opened.size > limit || !Number.isSafeInteger(opened.size)) {
    await opened.file.close();
    throw new LocalError(
      "too_large",
      "This file is too large to preview.",
      413,
    );
  }
  return {
    ...opened,
    type,
    source: target.source,
    path: target.grant.filePath,
    uri: target.grant.resourceUri,
  };
}
export class PluginMedia {
  private tickets = new Map<string, Ticket>();
  private scope: PluginFileScope;
  private origin: string;
  constructor(scope: PluginFileScope, gatewayOrigin: string) {
    this.scope = scope;
    this.origin = gatewayOrigin;
  }
  private async open(request: ResourceRequest) {
    try {
      return await mediaFile(this.scope, request);
    } catch (error) {
      if (
        error instanceof LocalError &&
        [401, 403, 404].includes(error.status)
      ) {
        for (const [id, ticket] of this.tickets) {
          if (
            error.status === 401 ||
            (ticket.request.viewId === request.viewId &&
              ticket.request.uri === request.uri)
          )
            this.revoke(id);
        }
      }
      throw error;
    }
  }
  async issue(request: ResourceRequest) {
    const opened = await this.open(request);
    await opened.file.close();
    this.scope.check(request.viewId);
    const id = randomBytes(32).toString("base64url");
    const expires = Date.now() + ttl;
    const timer = setTimeout(() => this.revoke(id), ttl);
    timer.unref();
    this.tickets.set(id, {
      request: { viewId: request.viewId, uri: opened.uri },
      source: opened.source,
      path: opened.path,
      stamp: opened.stamp,
      expires,
      timer,
      cancel: new AbortController(),
    });
    return {
      url: new URL(`/api/local-media/${id}`, this.origin).href,
      expiresAt: new Date(expires).toISOString(),
      byteSize: opened.size,
    };
  }
  private revoke(id: string) {
    const ticket = this.tickets.get(id);
    if (!ticket) return;
    clearTimeout(ticket.timer);
    this.tickets.delete(id);
    ticket.cancel.abort(forbidden());
  }
  close(viewId?: string) {
    if (viewId) this.scope.close(viewId);
    for (const [id, t] of this.tickets)
      if (!viewId || t.request.viewId === viewId) this.revoke(id);
  }
  async serve(id: string, req: IncomingMessage, res: ServerResponse) {
    const t = this.tickets.get(id);
    if (!t || t.expires <= Date.now()) throw forbidden();
    const opened = await this.open(t.request);
    try {
      this.scope.signal.throwIfAborted();
      if (
        t.cancel.signal.aborted ||
        t.expires <= Date.now() ||
        t.source !== opened.source ||
        t.path !== opened.path ||
        t.stamp !== opened.stamp
      ) {
        this.revoke(id);
        throw forbidden();
      }
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
      const slice =
        req.headers.range === undefined
          ? undefined
          : range(req.headers.range, opened.size);
      if (req.headers.range !== undefined && !slice) {
        res
          .writeHead(416, {
            "Content-Range": `bytes */${opened.size}`,
            "Content-Length": 0,
          })
          .end();
        return;
      }
      if (slice)
        res.setHeader(
          "Content-Range",
          `bytes ${slice.start}-${slice.end}/${opened.size}`,
        );
      res.writeHead(slice ? 206 : 200, {
        "Content-Type": opened.type,
        "Content-Length": slice ? slice.end - slice.start + 1 : opened.size,
      });
      if (req.method === "HEAD" || opened.size === 0) {
        res.end();
        return;
      }
      await pipeline(
        opened.file.createReadStream({
          ...slice,
          end: slice?.end ?? opened.size - 1,
        }),
        res,
        { signal: t.cancel.signal },
      );
    } finally {
      await opened.file.close();
    }
  }
}
