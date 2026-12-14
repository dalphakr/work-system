import { useQueries } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import type { WorkLogImageItem } from "@work-system/ui/patterns/agent/index";
import type { ScreenProps } from "../../feature";
import { openAttachmentFile } from "../local/attachment-file";
import { localCommand } from "../local/client";
import type { RunRecord } from "./agent-run-data";
import { localAttachmentMissing } from "./attachment-transfer";
import { key } from "./data";

type Access = Pick<ScreenProps, "session" | "command" | "navigate">;
export type RunImageView = Pick<WorkLogImageItem, "src" | "name" | "onOpen">;

export function useRunImages(
  p: Access,
  runId: string,
  rows: readonly RunRecord[],
  local: boolean,
) {
  const images = rows.flatMap(({ entry }) =>
    entry.kind === "image" ? [entry] : [],
  );
  const queries = useQueries({
    queries: images.map(({ seq, itemId, nativeThreadId, detail }) => ({
      queryKey: [
        ...key(p),
        "run-image",
        runId,
        seq,
        local,
        nativeThreadId,
        itemId,
        detail.attachmentId,
      ],
      enabled: !!((local && nativeThreadId && itemId) || detail.attachmentId),
      networkMode: local ? ("always" as const) : ("online" as const),
      retry: false,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        if (local && nativeThreadId && itemId) {
          try {
            const file = c.attachment.output.parse(
              await localCommand("local.agent.attachment.forLogImage", {
                runId,
                nativeThreadId,
                itemId,
                expectedMemberId: p.session.member.id,
                expectedWorkspaceId: p.session.workspace.id,
              }),
            );
            if (file.ready && file.preview)
              return { file, source: "local" as const };
          } catch (error) {
            if (!localAttachmentMissing(error)) throw error;
          }
        }
        if (!detail.attachmentId) return null;
        const file = await p.command(
          c.attachment,
          { id: detail.attachmentId },
          signal,
        );
        return file.id === detail.attachmentId && file.ready && file.preview
          ? { file, source: "remote" as const }
          : null;
      },
    })),
  });
  const views = new Map<number, RunImageView>();
  images.forEach((entry, index) => {
    const result = queries[index];
    if (!result?.isSuccess || !result.data) return;
    const { file, source } = result.data;
    const thumbnail =
      file.id === entry.detail.attachmentId
        ? entry.detail.thumbnail
        : undefined;
    views.set(entry.seq, {
      name: file.name,
      src: thumbnail && `data:${thumbnail.mimeType};base64,${thumbnail.data}`,
      onOpen: () =>
        void openAttachmentFile(p.navigate, file.id, file.name, { source }),
    });
  });
  return views;
}
