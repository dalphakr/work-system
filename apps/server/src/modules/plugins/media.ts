import type { Database } from "@work-system/db";
import { members } from "@work-system/db/schema/account";
import { attachmentParts } from "@work-system/db/schema/conversations";
import { pluginMediaGrants } from "@work-system/db/schema/plugins";
import {
  serverPreviewFormat,
  serverPreviewLimits,
} from "@work-system/protocol/server-preview";
import { and, desc, eq, gt, lte } from "drizzle-orm";
import { z } from "zod";
import { context } from "../../context.ts";
import {
  type CommandContext,
  CommandError,
  type Registry,
} from "../../registry.ts";
import { currentRequest, requests } from "../account/request.ts";

import {
  localFolderRequiredError,
  resolveProjectMedia,
} from "../projects/files.ts";
import { GithubError } from "../projects/github.ts";
import { readableAttachment } from "./attachment-scope.ts";
import { verifiedView } from "./bridge.ts";
import { readableFile } from "./file-scope.ts";
import { mime } from "./files.ts";
import { forbidden, missing } from "./releases.ts";

type Range = { start: number; end: number };
export function rangeOf(
  value: string | null,
  size: number,
): Range | null | false {
  if (value === null) return null;
  const m = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (!m || (!m[1] && !m[2]) || size === 0) return false;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return !Number.isSafeInteger(start) || start > end || start >= size
    ? false
    : { start, end };
}
function mediaType(name: string, size: number, source: "git" | "attachment") {
  const type = mime(name);
  // FS-03: project files reach a device without a local folder only as images
  // up to 5 MB. Attachments keep the FV-01 limits.
  if (source === "git") {
    if (
      serverPreviewFormat(name) !== "image" ||
      size > serverPreviewLimits.image
    )
      throw localFolderRequiredError();
    return type;
  }
  const limit = type.startsWith("image/")
    ? 20
    : type === "application/pdf"
      ? 50
      : type.startsWith("video/") || type.startsWith("audio/")
        ? 100
        : 0;
  if (!limit) throw missing();
  if (size > limit * 1024 * 1024)
    throw new CommandError(
      "too_large",
      "This file is too large to preview.",
      413,
    );
  return type;
}
async function accessibleSource(
  registry: Registry,
  ctx: CommandContext,
  viewId: string,
  uri: string,
) {
  const { input, t, fileTypes } = await verifiedView(registry, ctx, viewId);
  if (!input.instanceId || !input.originSession) throw forbidden();
  if (t.attachment || uri.startsWith("attachment://")) {
    const attachment = await readableAttachment(registry, ctx, t, uri);
    return { instanceId: input.instanceId, attachment };
  }
  if (input.fileSource === "local") throw forbidden();
  const { project, path } = await readableFile(
    registry,
    ctx,
    { input, t, fileTypes },
    uri,
    "remote",
  );
  return { instanceId: input.instanceId, project, path, ref: input.ref };
}
async function resolve(
  registry: Registry,
  ctx: CommandContext,
  viewId: string,
  uri: string,
  projectMedia: typeof resolveProjectMedia,
) {
  const source = await accessibleSource(registry, ctx, viewId, uri);
  const { instanceId, attachment } = source;
  if (attachment) {
    return {
      instanceId,
      size: attachment.size,
      type: mediaType(attachment.name, attachment.size, "attachment"),
      revision: attachment.attachmentId,
      attachmentId: attachment.attachmentId,
    };
  }
  const { project: current, path, ref } = source;
  if (serverPreviewFormat(path) !== "image") throw localFolderRequiredError();
  const file = await projectMedia(ctx, {
    projectId: current.id,
    path,
    ref,
  });
  return {
    instanceId,
    size: file.size,
    type: mediaType(path, file.size, "git"),
    revision: JSON.stringify([
      current.repositoryId,
      ref ?? current.defaultBranch,
      file.sha,
    ]),
    file,
  };
}
export async function issueMediaUrl(
  registry: Registry,
  ctx: CommandContext,
  viewId: string,
  uri: string,
  provider = resolveProjectMedia,
) {
  const media = await resolve(registry, ctx, viewId, uri, provider);
  const expiresAt = new Date(Date.now() + 600_000);
  const [grant] = await ctx.db
    .insert(pluginMediaGrants)
    .values({
      viewId,
      uri,
      instanceId: media.instanceId,
      revision: media.revision,
      expiresAt,
    })
    .returning({ id: pluginMediaGrants.id });
  if (!grant) throw missing();
  return {
    url: new URL(`/api/plugin-media/${grant.id}`, currentRequest().origin).href,
    expiresAt: expiresAt.toISOString(),
    byteSize: media.size,
  };
}
// Chunk boundaries are chosen by the uploader. A seek can start in the middle of any part.
function attachmentStream(
  db: Database,
  id: string,
  start: number,
  end: number,
) {
  let position = start;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (position > end) {
        controller.close();
        return;
      }
      const [part] = await db
        .select({ offset: attachmentParts.offset, data: attachmentParts.data })
        .from(attachmentParts)
        .where(
          and(
            eq(attachmentParts.attachmentId, id),
            lte(attachmentParts.offset, position),
          ),
        )
        .orderBy(desc(attachmentParts.offset))
        .limit(1);
      if (!part) throw missing();
      const bytes = Buffer.from(part.data, "base64").subarray(
        position - part.offset,
        end + 1 - part.offset,
      );
      if (!bytes.length) throw missing();
      position += bytes.length;
      controller.enqueue(bytes);
      if (position > end) controller.close();
    },
  });
}
export function sliceStream(
  body: ReadableStream<Uint8Array>,
  skip: number,
  length: number,
  authorize: () => Promise<void>,
) {
  const reader = body.getReader();
  let buffered: Uint8Array | undefined;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          while (!buffered?.length) {
            const { value, done } = await reader.read();
            if (done) throw new Error("Incomplete media response.");
            const skipped = Math.min(value.length, skip);
            skip -= skipped;
            buffered = value.subarray(skipped);
            if (!buffered.length) await authorize();
          }
          const count = Math.min(buffered.length, length, 96 * 1024);
          const bytes = buffered.subarray(0, count);
          buffered = buffered.subarray(count);
          await authorize();
          length -= count;
          controller.enqueue(bytes);
          if (!length) {
            controller.close();
            await reader.cancel();
          }
        } catch (error) {
          controller.error(error);
          await reader.cancel(error);
        }
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
}
export async function mediaResponse(
  db: Database,
  registry: Registry,
  ctx: CommandContext,
  id: string,
  request: Request,
  provider = resolveProjectMedia,
) {
  if (!z.uuid().safeParse(id).success) throw forbidden();
  const [grant] = await ctx.db
    .select()
    .from(pluginMediaGrants)
    .where(
      and(
        eq(pluginMediaGrants.id, id),
        gt(pluginMediaGrants.expiresAt, new Date()),
      ),
    );
  if (!grant) throw forbidden();
  const media = await resolve(registry, ctx, grant.viewId, grant.uri, provider);
  if (
    grant.revision !== media.revision ||
    Date.now() >= grant.expiresAt.getTime()
  )
    throw forbidden();
  const range = rangeOf(request.headers.get("range"), media.size);
  const headers = new Headers({
    "cache-control": "private, no-store",
    "accept-ranges": "bytes",
    "content-type": media.type,
    "content-security-policy": "sandbox; default-src 'none'",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  });
  const unsatisfied = () => {
    headers.set("content-range", `bytes */${media.size}`);
    headers.set("content-length", "0");
    return new Response(null, { status: 416, headers });
  };
  if (range === false) return unsatisfied();
  const start = range?.start ?? 0,
    end = range?.end ?? media.size - 1,
    length = end - start + 1;
  if (range)
    headers.set("content-range", `bytes ${start}-${end}/${media.size}`);
  headers.set("content-length", String(length));
  const init = { status: range ? 206 : 200, headers };
  if (request.method === "HEAD" || !length) return new Response(null, init);
  const state = currentRequest();
  // The response outlives the request transaction. Recheck immediately before releasing each chunk.
  const authorize = () =>
    requests.run(state, () =>
      db.transaction(async (tx) => {
        if (grant.expiresAt.getTime() <= Date.now()) throw forbidden();
        const [actor] = await tx
          .select({ role: members.role })
          .from(members)
          .where(
            and(
              eq(members.id, ctx.actor.memberId),
              eq(members.workspaceId, ctx.actor.workspaceId),
              eq(members.active, true),
            ),
          );
        if (!actor) throw forbidden();
        const source = await accessibleSource(
          registry,
          context(tx, { ...ctx.actor, role: actor.role }),
          grant.viewId,
          grant.uri,
        );
        if (
          source.project &&
          media.file &&
          JSON.stringify([
            source.project.repositoryId,
            source.ref ?? source.project.defaultBranch,
            media.file.sha,
          ]) !== grant.revision
        )
          throw forbidden();
      }),
    );
  if (media.attachmentId)
    return new Response(
      sliceStream(
        attachmentStream(db, media.attachmentId, start, end),
        0,
        length,
        authorize,
      ),
      init,
    );
  if (!media.file) throw missing();
  let upstream: Response;
  try {
    upstream = await media.file.open(range, request.signal);
  } catch (error) {
    if (error instanceof GithubError && error.upstreamStatus === 416)
      return unsatisfied();
    throw error;
  }
  if (upstream.status === 416) {
    await upstream.body?.cancel();
    return unsatisfied();
  }
  if (!upstream.body) throw missing();
  return new Response(
    sliceStream(
      upstream.body,
      upstream.status === 200 ? start : 0,
      length,
      authorize,
    ),
    init,
  );
}
