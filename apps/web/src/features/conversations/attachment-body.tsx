import { useQuery } from "@tanstack/react-query";
import {
  type MarkdownAttachmentReference,
  MarkdownAttachmentsProvider,
} from "@work-system/markdown";
import {
  type ConversationThread,
  conversationCommands,
} from "@work-system/protocol/conversations";
import { Button } from "@work-system/ui/components/ui/button";
import {
  ComposerAttachmentLoading,
  ComposerUpload,
} from "@work-system/ui/patterns/composer/composer-uploads";
import {
  fileExtensionOf,
  fileFormatOf,
} from "@work-system/ui/patterns/files/file-format";
import { Lock, RotateCwIcon } from "lucide-react";
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { CommandError } from "../../api";
import type { ScreenProps } from "../../feature";
import { useFramePlacement } from "../../frame-header";
import { withAttachmentPost } from "../../location-url";
import { openAttachmentFile } from "../local/attachment-file";
import { hasLocalRuntime, LocalCommandError } from "../local/client";
import { fileLimit } from "../local/file-data";
import { useInstalledCatalog } from "../plugins/catalog-data";
import { DefaultPluginPreview } from "../plugins/default-preview";
import { resolveDefaultFileViews } from "../plugins/default-views";
import { fileSurfaces } from "../plugins/entries";
import { pluginLocation } from "../plugins/location";
import { attachmentMeta } from "./attachment-meta";
import { AttachmentRow, saveAttachment } from "./attachment-row";
import { type AttachmentSource, readOriginal } from "./attachment-transfer";
import { key } from "./data";
import type { BodyUploads } from "./upload-queue";

type Access = Pick<ScreenProps, "session" | "command" | "navigate"> & {
  preferLocalOriginal?: boolean;
  fromPostId?: string;
  attachmentStates?: ConversationThread["attachmentStates"];
  pendingPost?: boolean;
  uploads?: BodyUploads;
};
type AttachmentProps = Access & MarkdownAttachmentReference;

function useAttachmentMeta(p: AttachmentProps, localOnly: boolean) {
  const draft = p.editing && p.uploads?.checkingDraft;
  return useQuery({
    ...attachmentMeta(
      p,
      p.id,
      !!p.preferLocalOriginal,
      localOnly ? "local" : draft ? p.uploads?.source(p.id) : undefined,
    ),
    // The draft observer already checks on mount. Recreating the editor card
    // must not start a second request or retry a denied request.
    ...(draft && { refetchOnMount: false, retryOnMount: false }),
    ...(!p.editing && !!p.fromPostId && { refetchOnMount: "always" as const }),
  });
}

function Attachment(p: AttachmentProps) {
  const upload = p.editing ? p.uploads?.get(p.id) : undefined;
  if (upload)
    return (
      <ComposerUpload
        name={upload.name}
        size={upload.size}
        state={upload.state}
        progress={upload.progress}
        onRetry={upload.onRetry}
        onRemove={upload.onRemove}
        className="inline-flex max-w-full align-middle"
      />
    );
  if (p.editing && p.uploads?.isChecking(p.id))
    return <ComposerAttachmentLoading />;
  if (!p.editing && !p.pendingPost && p.fromPostId && p.attachmentStates) {
    const status = p.attachmentStates.find(
      (entry) => entry.id === p.id,
    )?.status;
    if (status === "deleted")
      return <DeletedAttachment {...p} fromPostId={p.fromPostId} />;
    if (status !== "ready") {
      // An author's device-only Agent original is absent on the server.
      if (p.preferLocalOriginal && hasLocalRuntime())
        return <ReadyAttachment {...p} localOnly />;
      return <UnavailableAttachment />;
    }
  }
  return <ReadyAttachment {...p} />;
}

function UnavailableAttachment() {
  return (
    <span className="inline-flex items-center gap-1 text-muted-foreground">
      <Lock className="size-3.5" />
      You don&apos;t have access to this file.
    </span>
  );
}

// A cached feed can outlive access to an entirely different post. Reconfirm
// only the exceptional deletion state, once per displayed body. Neither a
// metadata 404 nor a previously authorized response establishes deletion.
function DeletedAttachment(p: AttachmentProps & { fromPostId: string }) {
  const verified = useQuery({
    queryKey: [...key(p), "deleted-attachments", p.fromPostId],
    queryFn: async ({ signal }) => {
      const { thread } = await p.command(
        conversationCommands.getThread,
        { threadId: p.fromPostId },
        signal,
      );
      signal.throwIfAborted();
      if (thread.id !== p.fromPostId || thread.deletedAt) return [];
      return (
        thread.attachmentStates
          ?.filter((item) => item.status === "deleted")
          .map((item) => item.id) ?? []
      );
    },
    // Start closed so invalidations can cancel even the first in-flight read.
    initialData: (): string[] => [],
    refetchOnMount: "always",
    gcTime: 0,
    retry: false,
  });
  return verified.isSuccess &&
    verified.isFetchedAfterMount &&
    verified.fetchStatus === "idle" &&
    verified.data.includes(p.id) ? (
    <span className="text-muted-foreground">This file was deleted.</span>
  ) : (
    <UnavailableAttachment />
  );
}

function ReadyAttachment(p: AttachmentProps & { localOnly?: boolean }) {
  const meta = useAttachmentMeta(p, !!p.localOnly);
  const candidates = useInstalledCatalog(
    p.session,
    !!(
      !p.editing &&
      !p.pendingPost &&
      meta.isSuccess &&
      meta.data.source === "remote" &&
      meta.data.file.ready &&
      fileFormatOf(meta.data.file.name) === "other" &&
      (!p.fromPostId || meta.isFetchedAfterMount)
    ),
  );
  // Do not paint a previous grant (or begin a preview) on a fresh mount.
  if (!p.editing && p.fromPostId && !meta.isFetchedAfterMount && meta.isSuccess)
    return <ComposerAttachmentLoading />;
  const fallback = <AttachmentFallback {...p} meta={meta} />;
  if (
    p.editing ||
    p.pendingPost ||
    !meta.isSuccess ||
    !meta.data.file.ready ||
    meta.data.source !== "remote"
  )
    return fallback;

  const { file } = meta.data;
  const format = fileFormatOf(file.name);
  const pdfEmbed = format === "pdf" && p.kind === "image";
  const postedImage =
    !!p.fromPostId && ["png", "svg"].includes(fileExtensionOf(file.name));
  const documentPreview =
    (format === "markdown" || format === "pdf") &&
    file.size <= fileLimit(format);
  if (
    !(
      postedImage ||
      // An external File plugin owns its own preview limit. The 2 MB
      // fallback only applies when decoding unclaimed files as text.
      (format === "other" &&
        candidates.isSuccess &&
        candidates.data.some(
          (plugin) =>
            plugin.status === "enabled" &&
            fileSurfaces(plugin, file.name, "file").preview,
        )) ||
      documentPreview ||
      format === "audio" ||
      format === "video"
    )
  )
    return fallback;
  return (
    <DefaultPluginPreview
      resource={{
        attachmentId: p.id,
        name: file.name,
        page: pdfEmbed ? p.page : undefined,
      }}
      session={p.session}
      navigate={p.navigate}
      fromPostId={p.fromPostId}
      fallback={fallback}
    />
  );
}

function AttachmentFallback({
  meta,
  ...p
}: AttachmentProps & { meta: ReturnType<typeof useAttachmentMeta> }) {
  const file = meta.data?.file;
  const source: AttachmentSource = meta.data?.source ?? "remote";
  const image = useQuery({
    queryKey: [...key(p), "attachment-image", p.id, source],
    enabled: meta.isSuccess && !!(file?.ready && file.preview),
    networkMode: source === "local" ? "always" : "online",
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) =>
      readOriginal(p.command, p.session, p.id, signal, source),
  });
  const [url, setUrl] = useState("");
  const blob = file?.preview && image.isSuccess ? image.data.blob : null;
  useEffect(() => {
    if (!blob) {
      setUrl("");
      return;
    }
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  const placement = useFramePlacement(),
    press = useRef({ x: 0, y: 0, held: false, timer: 0 });
  const transfer = useRef<AbortController | null>(null);
  const [error, setError] = useState("");
  const [opening, setOpening] = useState(false);
  useEffect(() => {
    const pointer = press.current;
    return () => {
      window.clearTimeout(pointer.timer);
      transfer.current?.abort();
    };
  }, []);
  async function activate(downloadOnly: boolean, longPress = false) {
    if (!file || transfer.current) return;
    const controller = new AbortController();
    transfer.current = controller;
    if (!downloadOnly) setOpening(true);
    setError("");
    const format = fileFormatOf(file.name);
    const openFile = () =>
      openAttachmentFile(
        (location, options) =>
          p.navigate(withAttachmentPost(location, p.id, p.fromPostId), {
            ...options,
            threadAttachment: !!p.fromPostId,
          }),
        p.id,
        file.name,
        { longPress, source, signal: controller.signal },
      );
    try {
      if (
        !downloadOnly &&
        (format !== "other" || fileExtensionOf(file.name) === "txt")
      ) {
        await openFile();
        return;
      }
      if (!downloadOnly && source === "remote" && fileExtensionOf(file.name)) {
        const views = await resolveDefaultFileViews(
          { attachmentId: p.id, name: file.name },
          controller.signal,
        );
        controller.signal.throwIfAborted();
        if (views) {
          p.navigate(
            withAttachmentPost(
              pluginLocation(views.file, file.name),
              p.id,
              p.fromPostId,
            ),
            {
              element: "file",
              gesture: longPress ? "longPress" : undefined,
              threadAttachment: !!p.fromPostId,
            },
          );
          return;
        }
      }
      const original = await readOriginal(
        p.command,
        p.session,
        p.id,
        controller.signal,
        source,
      );
      if (!downloadOnly && file.size <= fileLimit(format)) {
        const bytes = await original.blob.arrayBuffer();
        if (controller.signal.aborted) return;
        let text: string | undefined;
        try {
          text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        } catch {
          // Binary files have no built-in text preview.
        }
        if (text !== undefined && !text.includes("\0")) {
          await openFile();
          return;
        }
      }
      controller.signal.throwIfAborted();
      saveAttachment(original.blob, original.file.name);
    } catch (e) {
      if (!controller.signal.aborted)
        setError(
          e instanceof Error
            ? e.message
            : downloadOnly
              ? "Couldn't download this file."
              : "Couldn't open this file.",
        );
    } finally {
      transfer.current = null;
      if (!downloadOnly && !controller.signal.aborted) setOpening(false);
    }
  }
  if (meta.isPending) return <ComposerAttachmentLoading />;
  const failure = meta.error ?? image.error;
  if (
    failure &&
    !(failure instanceof CommandError && [403, 404].includes(failure.status)) &&
    !(
      failure instanceof LocalCommandError &&
      ["not_found", "forbidden"].includes(failure.code)
    )
  )
    return (
      <span role="alert">
        Couldn't load attachment.{" "}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void (meta.isError ? meta.refetch() : image.refetch())}
        >
          <RotateCwIcon data-icon="inline-start" />
          Try again
        </Button>
      </span>
    );
  // Only a successful metadata result can establish an incomplete upload.
  // A refusal may still have older, readable data in the query cache.
  if (!failure && meta.isSuccess && file?.ready === false)
    return (
      <AttachmentRow name={file.name} size={file.size} editing={p.editing}>
        {!p.uploads?.checkingDraft && (
          <span className="text-xs text-muted-foreground">
            This upload is incomplete.
          </span>
        )}
      </AttachmentRow>
    );
  if (!file?.ready || failure) return <UnavailableAttachment />;
  const open: ComponentProps<"button"> = {
    onPointerDown: (e) => {
      if (e.button !== 0) return;
      const point = press.current;
      window.clearTimeout(point.timer);
      point.x = e.clientX;
      point.y = e.clientY;
      point.held = false;
      point.timer = window.setTimeout(() => {
        point.held = true;
        if (placement !== "drawer") void activate(false, true);
      }, 500);
    },
    onPointerMove: (e) => {
      if (
        Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > 8
      )
        window.clearTimeout(press.current.timer);
    },
    onPointerLeave: () => window.clearTimeout(press.current.timer),
    onPointerUp: () => window.clearTimeout(press.current.timer),
    onPointerCancel: () => window.clearTimeout(press.current.timer),
    onClick: (e) => {
      e.stopPropagation();
      if (!press.current.held || e.detail === 0) void activate(false);
      press.current.held = false;
    },
  };
  const feedback = error ? (
    <span role="alert">{error}</span>
  ) : opening ? (
    <span role="status">Opening file…</span>
  ) : null;
  if (file.preview && blob && url) {
    const image = (
      <img
        className="block h-auto max-w-full object-contain"
        src={url}
        alt={file.name}
      />
    );
    return p.editing ? (
      <span contentEditable={false}>{image}</span>
    ) : (
      <span className="inline-flex max-w-full flex-col items-start">
        <button
          type="button"
          aria-label={`Open ${file.name}`}
          aria-busy={opening || undefined}
          {...open}
          disabled={p.pendingPost}
        >
          {image}
        </button>
        {feedback}
      </span>
    );
  }
  return (
    <AttachmentRow
      name={file.name}
      size={file.size}
      editing={p.editing}
      open={p.editing ? undefined : open}
      disabled={p.pendingPost}
      download={() => void activate(true)}
    >
      {feedback}
    </AttachmentRow>
  );
}
export function ConversationAttachments(p: Access & { children: ReactNode }) {
  return (
    <MarkdownAttachmentsProvider
      render={(ref) => <Attachment key={ref.id} {...p} {...ref} />}
    >
      {p.children}
    </MarkdownAttachmentsProvider>
  );
}
