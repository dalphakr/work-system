import { useQueries, useQueryClient } from "@tanstack/react-query";
import type {
  AttachmentUploadPlacement,
  MarkdownMedia,
} from "@work-system/editor";
import { attachmentId } from "@work-system/markdown/syntax";
import {
  conversationCommands as c,
  maxAttachmentBytes,
} from "@work-system/protocol/conversations";
import type { ComposerNotice } from "@work-system/ui/patterns/composer/composer";
import {
  ComposerUpload,
  ComposerUploadList,
} from "@work-system/ui/patterns/composer/composer-uploads";
import { fromMarkdown } from "mdast-util-from-markdown";
import { useEffect, useMemo, useReducer, useRef } from "react";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { isIPad } from "../../ipad/platform.ts";
import {
  readStorageJson,
  removeStorage,
  type StorageArea,
  writeStorage,
} from "../../storage";
import { createUuid } from "../../uuid";
import { LocalCommandError } from "../local/client";
import { privateOriginal } from "../local/private-original";
import { attachmentMeta } from "./attachment-meta";
import {
  type AttachmentSource,
  beginLocalUpload,
  uploadFile,
} from "./attachment-transfer";

interface Upload {
  id: string;
  local: boolean;
  started: number;
  file: File;
  received: number;
  controller: AbortController;
  placement?: AttachmentUploadPlacement;
  resolve: (result: MarkdownMedia | null) => void;
  state: "uploading" | "failed" | "ready";
}

export interface BodyUploadItem {
  id: string;
  name: string;
  size: number;
  state: "uploading" | "failed" | "expired";
  progress?: number;
  onRetry?: () => void;
  onRemove: () => void;
}

export interface BodyUploads {
  checkingDraft: boolean;
  source: (id: string) => AttachmentSource | undefined;
  get: (id: string) => BodyUploadItem | undefined;
  isChecking: (id: string) => boolean;
}
interface AttachmentLink {
  inline: boolean;
  id: string;
  label: string;
  start: number;
  end: number;
}
/** Every link, image, and definition in the body that points at an uploaded attachment. */
function attachmentLinks(body: string) {
  const links: AttachmentLink[] = [];
  if (!/attachment:\/\//i.test(body)) return links;
  const tree = fromMarkdown(body);
  function visit(node: typeof tree | (typeof tree.children)[number]) {
    if (
      node.type === "link" ||
      node.type === "image" ||
      node.type === "definition"
    ) {
      const id = attachmentId(node.url);
      if (id && node.position)
        links.push({
          inline: node.type !== "definition",
          id,
          label:
            node.type === "image"
              ? (node.alt ?? "")
              : node.type === "definition"
                ? (node.label ?? "")
                : node.children
                    .map((child) => ("value" in child ? child.value : ""))
                    .join(""),
          start: node.position.start.offset ?? 0,
          end: node.position.end.offset ?? 0,
        });
    }
    if ("children" in node) node.children.forEach(visit);
  }
  visit(tree);
  return links;
}
function attachmentCount(body: string) {
  return new Set(attachmentLinks(body).map((link) => link.id)).size;
}
/** The body without the links to one attachment, for removing an expired upload (01 I-18). */
export function withoutAttachment(body: string, id: string) {
  return attachmentLinks(body)
    .filter((link) => link.id === id)
    .reverse()
    .reduce(
      (text, link) => text.slice(0, link.start) + text.slice(link.end),
      body,
    );
}
export class UploadCancelled extends Error {}
interface Draft {
  remove: (id: string) => void;
  key?: string;
  storage: StorageArea;
}

// Only uploads made by this composer can expire as unbound originals (01 T-64).
// The server deliberately hides revoked and unknown IDs behind the same 404.
type Origin = "device" | number;
function savedOrigins(draft?: Draft) {
  const origins = new Map<string, Origin>();
  if (!draft?.key) return origins;
  const saved = readStorageJson(draft.key, draft.storage);
  if (saved && typeof saved === "object") {
    for (const [id, value] of Object.entries(saved)) {
      if (value === "device" || typeof value === "number")
        origins.set(id, value);
    }
  }
  return origins;
}

export function useUploads(
  p: Pick<ScreenProps, "session" | "command">,
  body: string,
  local = false,
  draft?: Draft,
) {
  const client = useQueryClient();
  const jobs = useRef(new Map<string, Upload>());
  const [, refresh] = useReducer((v: number) => v + 1, 0);
  const origins = useRef<Map<string, Origin> | null>(null);
  if (!origins.current) origins.current = savedOrigins(draft);
  const known = origins.current;
  function source(id: string): AttachmentSource | undefined {
    const origin = known.get(id);
    if (origin === "device") return "local";
    if (typeof origin === "number") return "remote";
  }
  function saveOrigins(text: string) {
    if (!draft?.key || !known.size) return;
    const saved = attachmentLinks(text).filter((link) => known.has(link.id));
    if (saved.length) {
      writeStorage(
        draft.key,
        JSON.stringify(
          Object.fromEntries(saved.map(({ id }) => [id, known.get(id)])),
        ),
        draft.storage,
      );
    } else removeStorage(draft.key, draft.storage);
  }
  const checksDraft = !!draft;
  const links = useMemo(
    () => (checksDraft ? attachmentLinks(body) : []),
    [body, checksDraft],
  );
  const linked = [...new Map(links.map((link) => [link.id, link])).values()];
  const checks = useQueries({
    queries: linked.map(({ id }) => attachmentMeta(p, id, true, source(id))),
  });
  const expired: AttachmentLink[] = [];
  const checkingIds = new Set<string>();
  let notice: ComposerNotice | undefined;
  for (const [index, link] of linked.entries()) {
    const check = checks[index];
    const id = link.id;
    if (!check || check.isPending) {
      checkingIds.add(id);
      continue;
    }
    const origin = known.get(id);
    const error = check.error;
    if (
      error instanceof CommandError &&
      error.code === "not_found" &&
      typeof origin === "number" &&
      Date.now() - origin >= 7 * 86400000
    ) {
      expired.push(link);
      continue;
    }
    const remove = { label: "Remove", onClick: () => draft?.remove(id) };
    if (!error && check.data?.file.ready === false) {
      notice ??= {
        message: `${check.data.file.name}: This upload is incomplete.`,
        action: remove,
      };
    } else if (error || !check.data) {
      const denied =
        (error instanceof CommandError && [403, 404].includes(error.status)) ||
        (error instanceof LocalCommandError &&
          ["not_found", "forbidden"].includes(error.code));
      notice ??=
        denied || !error
          ? { message: "This attachment is unavailable.", action: remove }
          : {
              message: "Couldn't check this attachment.",
              action: {
                label: "Try again",
                onClick: () => void check.refetch(),
              },
            };
    } else if (!local && check.data.source === "local") {
      const label =
        linked.length > 1
          ? `Attachment ${index + 1} (${check.data.file.name})`
          : check.data.file.name;
      notice ??= {
        message: isIPad()
          ? `${label} is only on the original device. Remove it to post.`
          : `${label} is only on this device. Switch to Write with AI or remove it to post.`,
        action: remove,
      };
    }
  }
  useEffect(() => {
    const pending = jobs.current;
    return () => {
      for (const job of pending.values()) {
        job.controller.abort();
        job.resolve(null);
      }
      pending.clear();
    };
  }, []);
  async function run(job: Upload) {
    job.state = "uploading";
    job.received = 0;
    refresh();
    try {
      const id = job.local
        ? (await beginLocalUpload(p.session, job.id, job.file)).id
        : job.id;
      await uploadFile(
        p.command,
        p.session,
        id,
        job.file,
        (n) => {
          job.received = n;
          if (!job.controller.signal.aborted) refresh();
        },
        job.controller.signal,
        job.local ? "local" : "remote",
      );
      const meta = job.local
        ? await privateOriginal(p.session, id)
        : await p.command(c.attachment, { id }, job.controller.signal);
      if (job.controller.signal.aborted) return;
      if (draft) {
        known.set(id, job.local ? "device" : job.started);
        client.setQueryData(attachmentMeta(p, id, true, source(id)).queryKey, {
          file: meta,
          source: job.local ? "local" : "remote",
        });
      }
      const media: MarkdownMedia = {
        kind: meta.preview ? "image" : "link",
        uri: `attachment://${id}`,
        label: job.file.name,
      };
      job.state = "ready";
      if (job.placement) {
        jobs.current.delete(job.id);
        job.placement.resolve(job.id, media);
      }
      job.resolve(media);
      refresh();
    } catch (e) {
      if (!job.controller.signal.aborted) {
        // 01 I-18 shows Couldn't upload. in place; the reason stays in the console.
        console.error(e);
        job.state = "failed";
        refresh();
      }
    }
  }
  async function insert(
    files: readonly File[],
    _source: "paste" | "drop" | "picker",
    signal: AbortSignal,
    placement?: AttachmentUploadPlacement,
  ) {
    if (signal.aborted) throw new UploadCancelled();
    if (attachmentCount(body) + jobs.current.size + files.length > 10)
      throw Error("A post can contain up to 10 attachments.");
    const large = files.find((f) => f.size > maxAttachmentBytes);
    if (large) throw Error(`${large.name} is over 100 MB.`);
    const batch: Upload[] = [];
    const promises = files.map(
      (file) =>
        new Promise<MarkdownMedia | null>((resolve) => {
          const job: Upload = {
            local,
            started: Date.now(),
            id: createUuid(),
            file,
            received: 0,
            state: "uploading",
            controller: new AbortController(),
            placement,
            resolve,
          };
          batch.push(job);
          jobs.current.set(job.id, job);
        }),
    );
    if (placement) {
      const placed = placement.place(
        batch.map((job) => ({ id: job.id, label: job.file.name })),
      );
      if (!placed) {
        for (const job of batch) jobs.current.delete(job.id);
        throw Error("Couldn't insert the attachment.");
      }
    }
    const abort = () => {
      for (const job of batch) {
        job.controller.abort();
        job.resolve(null);
      }
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      for (const job of batch) void run(job);
      const media = (await Promise.all(promises)).filter(
        (item) => item !== null,
      );
      if (placement) return media;
      if (!media.length || signal.aborted) throw new UploadCancelled();
      return media;
    } finally {
      signal.removeEventListener("abort", abort);
      for (const job of batch) jobs.current.delete(job.id);
      if (!signal.aborted) refresh();
    }
  }
  function retry(job: Upload) {
    if (jobs.current.get(job.id) !== job || job.state !== "failed") return;
    void run(job);
  }
  function remove(job: Upload) {
    job.controller.abort();
    jobs.current.delete(job.id);
    job.placement?.remove(job.id);
    job.resolve(null);
    refresh();
  }
  function removeById(id: string) {
    const job = jobs.current.get(id);
    if (!job) return;
    job.controller.abort();
    jobs.current.delete(job.id);
    job.resolve(null);
    refresh();
  }
  const pending = [...jobs.current.values()];
  // A finished file waits for the rest of its batch only when inserted without placeholders.
  const shown = pending.filter(
    (job): job is Upload & { state: "uploading" | "failed" } =>
      job.state !== "ready",
  );
  const items: BodyUploadItem[] = [
    ...shown.map(
      (job): BodyUploadItem => ({
        id: job.id,
        name: job.file.name,
        size: job.file.size,
        state: job.state,
        progress: job.file.size ? job.received / job.file.size : undefined,
        onRetry: job.state === "failed" ? () => retry(job) : undefined,
        onRemove: () => remove(job),
      }),
    ),
    ...expired.map(
      (link): BodyUploadItem => ({
        id: link.id,
        name: link.label || "Attachment",
        size: 0,
        state: "expired",
        onRemove: () => draft?.remove(link.id),
      }),
    ),
  ];
  const byId = new Map(items.map((item) => [item.id, item]));
  // Only unplaced jobs and reference definitions without an editor node need a separate row.
  const inline = new Set(
    links.filter((link) => link.inline).map((link) => link.id),
  );
  for (const job of shown) if (job.placement) inline.add(job.id);
  const unplaced = items.filter((item) => !inline.has(item.id));
  const bodyUploads: BodyUploads = {
    checkingDraft: checksDraft,
    source,
    get: (id) => byId.get(id),
    isChecking: (id) => checkingIds.has(id),
  };
  const busy =
    pending.length > 0 ||
    expired.length > 0 ||
    !!notice ||
    checks.some((check) => check.isPending || check.isFetching);
  return {
    notice,
    inProgress: pending.length > 0,
    saveOrigins,
    insert,
    removeById,
    body: bodyUploads,
    /** Uploading, failed, or expired attachments keep the post from being sent (01 I-18). */
    busy,
    status: unplaced.length ? (
      <ComposerUploadList>
        {unplaced.map((item) => (
          <li key={item.id}>
            <ComposerUpload
              name={item.name}
              size={item.size}
              state={item.state}
              progress={item.progress}
              onRetry={item.onRetry}
              onRemove={item.onRemove}
            />
          </li>
        ))}
      </ComposerUploadList>
    ) : null,
    sendDisabledReason: busy
      ? (notice?.message ?? "Wait for uploads to finish")
      : undefined,
  };
}
