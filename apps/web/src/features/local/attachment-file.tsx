import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MarkdownView } from "@work-system/markdown";
import {
  attachmentChunkBytes,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import type { AttachmentOpening } from "@work-system/protocol/plugins";
import {
  FileTabBody,
  type FileTabContent,
  fileExtensionOf,
  fileFormatOf,
} from "@work-system/ui/patterns/files/index";
import { useId, useRef } from "react";
import { CommandError } from "../../api";
import type { Navigate, ScreenProps } from "../../feature";
import {
  FrameHeader,
  frameLayouts,
  useFramePlacement,
} from "../../frame-header";
import { attachmentMetaKey } from "../conversations/data";
import {
  AttachmentOriginalStatus,
  AttachmentTabActions,
} from "./attachment-tab-header";
import { useBuiltinMedia } from "./builtin-media";
import { fileLimit, fileMime } from "./file-data";
import { newFileLocation } from "./file-opening";
import { privateOriginal, privateOriginalPart } from "./private-original";

export async function openAttachmentFile(
  navigate: Navigate,
  id: string,
  name: string,
  {
    longPress = false,
    source = "remote",
    signal,
  }: {
    longPress?: boolean;
    source?: "local" | "remote";
    signal?: AbortSignal;
  } = {},
) {
  const fallback = {
    kind: "file",
    id: JSON.stringify({
      attachmentId: id,
      ...(source === "local" && {
        attachmentSource: source,
        fileViewer: "builtin",
      }),
    }),
    title: name,
  };
  // The existing File screen resolves the viewer and reads text once it opens.
  const location =
    source === "local" || fileExtensionOf(name) === "txt"
      ? fallback
      : await newFileLocation({ attachmentId: id, name }, fallback, signal);
  signal?.throwIfAborted();
  navigate(location, {
    element: "file",
    gesture: longPress ? "longPress" : undefined,
  });
}
export function AttachmentFile({
  id,
  local = false,
  opening,
  ...p
}: ScreenProps & { id: string; local?: boolean; opening?: AttachmentOpening }) {
  const client = useQueryClient();
  // Consume the authorized opening once per visit. Focus, retry and reconnect
  // use the normal authorized readers, including after a query reset.
  const visit = useId();
  const firstMeta = useRef(opening?.file);
  const firstText = useRef(opening?.text);
  const openingKey = opening ? [visit] : [];
  const size = frameLayouts(useFramePlacement()),
    meta = useQuery({
      queryKey: [
        "attachment-file",
        local,
        p.session.workspace.id,
        p.session.member.id,
        id,
        ...openingKey,
      ],
      ...(opening && { gcTime: 0 }),
      networkMode: local ? "always" : "online",
      queryFn: async ({ signal }) => {
        if (firstMeta.current) {
          const file = firstMeta.current;
          firstMeta.current = undefined;
          return file;
        }
        return local
          ? privateOriginal(p.session, id)
          : p.command(c.attachment, { id }, signal);
      },
    });
  const m = meta.data,
    format = fileFormatOf(m?.name ?? ""),
    limit = fileLimit(format);
  // A clicked post has already read the metadata. Its size lets the independently
  // authorized byte read start while the File checks its own metadata.
  const inline =
    !local && meta.isPending
      ? client.getQueryData<{
          source: string;
          file: ReturnType<typeof c.attachment.output.parse>;
        }>(attachmentMetaKey(p, id, false))
      : undefined;
  const file =
    m ??
    opening?.file ??
    (inline?.source === "remote" &&
    inline.file.id === id &&
    fileExtensionOf(inline.file.name) === "txt" &&
    inline.file.size <= attachmentChunkBytes
      ? inline.file
      : undefined);
  const data = useQuery({
    queryKey: [
      "attachment-file-content",
      local,
      p.session.workspace.id,
      p.session.member.id,
      id,
      file?.name,
      file?.size,
      ...openingKey,
    ],
    ...(opening && { gcTime: 0 }),
    enabled: !!file?.ready && file.size <= fileLimit(fileFormatOf(file.name)),
    networkMode: local ? "always" : "online",
    queryFn: async ({ signal }) => {
      if (!file) throw Error("Attachment unavailable.");
      if (firstText.current !== undefined) {
        const text = firstText.current;
        firstText.current = undefined;
        return { text };
      }
      const parts: Uint8Array<ArrayBuffer>[] = [];
      for (let offset = 0; offset < file.size; ) {
        signal.throwIfAborted();
        const { data } = local
          ? await privateOriginalPart(p.session, id, offset)
          : await p.command(c.download, { id, offset }, signal);
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        if (!bytes.length || offset + bytes.length > file.size)
          throw Error("Incomplete attachment.");
        parts.push(bytes);
        offset += bytes.length;
      }
      const blob = new Blob(parts, { type: fileMime(file.name) });
      const contentFormat = fileFormatOf(file.name);
      if (contentFormat === "other" || contentFormat === "markdown") {
        try {
          const text = new TextDecoder("utf-8", { fatal: true }).decode(
            await blob.arrayBuffer(),
          );
          if (!text.slice(0, 8192).includes("\0")) return { text };
        } catch {}
      }
      return { blob };
    },
  });
  const media = useBuiltinMedia(m?.name ?? "", data.data?.blob);
  let content: FileTabContent = { kind: "loading" };
  const error = meta.error ?? data.error;
  if (error)
    content = {
      kind:
        error instanceof CommandError && [403, 404].includes(error.status)
          ? "no-access"
          : "error",
    };
  else if (m && m.size > limit) content = { kind: "too-large", size: m.size };
  else if (m?.ready && data.data?.text !== undefined)
    content =
      format === "markdown"
        ? { kind: "markdown", editor: <MarkdownView source={data.data.text} /> }
        : { kind: "code", contents: data.data.text };
  else if (m?.ready && data.data?.blob) content = media;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <FrameHeader>
        {m?.ready ? (
          <AttachmentTabActions
            key={id}
            id={id}
            name={m.name}
            session={p.session}
            navigate={p.navigate}
            source={local ? "local" : "remote"}
            fromPostId={p.location.attachmentPostId}
          />
        ) : (
          <header className="border-b p-3">
            {p.location.title ?? "Attachment"}
          </header>
        )}
      </FrameHeader>
      {m?.ready &&
      (content.kind === "too-large" || content.kind === "no-preview") ? (
        <AttachmentOriginalStatus
          path={m.name}
          id={id}
          kind={content.kind}
          size={content.size}
          session={p.session}
          local={local}
        />
      ) : (
        <FileTabBody
          path={m?.name ?? p.location.title ?? ""}
          source={local ? "local" : "remote"}
          narrow={size.body === "narrow"}
          content={content}
          onRetry={() => {
            void meta.refetch();
            void data.refetch();
          }}
        />
      )}
    </div>
  );
}
