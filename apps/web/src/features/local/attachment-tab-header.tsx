import { useQuery } from "@tanstack/react-query";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import {
  AttachmentTabHeader,
  AttachmentTabStatus,
} from "@work-system/ui/patterns/plugin/plugin-attachment-tab";
import { useEffect, useRef, useState } from "react";
import { CommandError, callCommand } from "../../api";
import { copyText } from "../../clipboard";
import type { Navigate, Session } from "../../feature";
import {
  FrameHeaderAction,
  frameLayouts,
  useFramePlacement,
} from "../../frame-header";
import { useFrameToastManager } from "../../frame-toast";
import { attachmentShareUrl, withAttachmentPost } from "../../location-url";
import { saveAttachment } from "../conversations/attachment-row";
import {
  type AttachmentSource,
  readOriginal,
} from "../conversations/attachment-transfer";
import { AttachmentProjectDialog } from "./attachment-project-dialog";
import { fileProjectQuery } from "./file-data";
import { AttachmentOpenWith } from "./file-view-choice";

export function AttachmentOriginalStatus({
  id,
  path,
  kind,
  size,
  local = false,
  session,
  assertAllowed,
}: {
  id: string;
  path: string;
  kind: "too-large" | "no-preview";
  size?: number;
  local?: boolean;
  session: Session;
  assertAllowed?: () => void;
}) {
  const notices = useFrameToastManager();
  const pending = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [id, local, session.workspace.id, session.member.id],
  );
  async function download() {
    if (pending.current) return;
    const request = new AbortController();
    pending.current = request;
    try {
      assertAllowed?.();
      const original = await readOriginal(
        callCommand,
        session,
        id,
        request.signal,
        local ? "local" : "remote",
      );
      request.signal.throwIfAborted();
      assertAllowed?.();
      saveAttachment(original.blob, original.file.name);
    } catch {
      if (!request.signal.aborted)
        notices?.add({ type: "error", title: "Couldn't download this file." });
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }

  return (
    <AttachmentTabStatus
      path={path}
      content={{ kind, size, onDownload: download }}
    />
  );
}

export function AttachmentTabActions({
  id,
  name,
  session,
  navigate,
  fromPostId,
  source = "remote",
  pluginId,
  assertAllowed,
  onDenied,
}: {
  id: string;
  name: string;
  session: Session;
  navigate: Navigate;
  fromPostId?: string;
  source?: AttachmentSource;
  pluginId?: string;
  assertAllowed?: () => void;
  onDenied?: () => void;
}) {
  const layout = frameLayouts(useFramePlacement()).header;
  const notices = useFrameToastManager();
  const origin = useQuery({
    queryKey: [
      "attachment-path",
      session.workspace.id,
      session.member.id,
      id,
      fromPostId,
      source,
    ],
    enabled: source === "remote",
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      assertAllowed?.();
      const { threadId } = await callCommand(
        c.attachmentOrigin,
        { id, fromPostId },
        signal,
      );
      const { thread } = await callCommand(c.getThread, { threadId }, signal);
      const channel = await callCommand(
        c.getChannel,
        { channelId: thread.channelId },
        signal,
      );
      assertAllowed?.();
      return channel;
    },
  });
  const channel = origin.isSuccess ? origin.data : undefined;
  const project = useQuery(fileProjectQuery(session, channel?.projectId ?? ""));
  const parent =
    project.isSuccess && channel?.projectId === project.data?.id
      ? project.data
      : undefined;
  const [copying, setCopying] = useState(false);
  const requests = useRef(new Map<string, AbortController>());
  useEffect(() => {
    const active = requests.current;
    return () => {
      for (const request of active.values()) request.abort();
      active.clear();
    };
  }, [id, session.workspace.id, session.member.id]);
  async function act(action: "thread" | "download" | "link") {
    if (requests.current.has(action)) return;
    const request = new AbortController();
    requests.current.set(action, request);
    try {
      assertAllowed?.();
      if (action === "thread") {
        const { threadId } = await callCommand(
          c.attachmentOrigin,
          { id, fromPostId },
          request.signal,
        );
        request.signal.throwIfAborted();
        assertAllowed?.();
        navigate({ kind: "thread", id: threadId }, { element: "thread" });
      } else if (action === "download") {
        const original = await readOriginal(
          callCommand,
          session,
          id,
          request.signal,
          source,
        );
        request.signal.throwIfAborted();
        assertAllowed?.();
        saveAttachment(original.blob, original.file.name);
      } else await copyText(attachmentShareUrl(id).href);
    } catch (error) {
      if (!request.signal.aborted) {
        const titles = {
          thread: "Couldn't open thread.",
          download: "Couldn't download this file.",
          link: "Couldn't copy link.",
        };
        notices?.add({ type: "error", title: titles[action] });
        if (
          error instanceof CommandError &&
          [401, 403, 404].includes(error.status)
        )
          onDenied?.();
      }
    } finally {
      if (requests.current.get(action) === request)
        requests.current.delete(action);
    }
  }
  return (
    <>
      <AttachmentTabHeader
        layout={layout}
        path={
          channel
            ? [
                ...(parent
                  ? [
                      {
                        label: parent.name,
                        onSelect: () =>
                          navigate({
                            kind: "project",
                            id: parent.id,
                            title: parent.name,
                          }),
                      },
                    ]
                  : []),
                ...(channel.folderPath ? [channel.folderPath] : []),
                {
                  label:
                    channel.type === "workspace" || channel.type === "project"
                      ? "# " + channel.name
                      : channel.name,
                  onSelect: () =>
                    navigate({
                      kind: "channel",
                      id: channel.id,
                      title: channel.name,
                    }),
                },
              ]
            : []
        }
        name={name}
        onOpenThread={
          source === "remote" ? () => void act("thread") : undefined
        }
        onCopyLink={source === "remote" ? () => void act("link") : undefined}
        onDownload={() => void act("download")}
        onAddToProject={() => setCopying(true)}
        compactMenu={(more) => <FrameHeaderAction>{more}</FrameHeaderAction>}
        menuItems={
          source === "remote" && (
            <AttachmentOpenWith
              menu="dropdown"
              attachmentId={id}
              name={name}
              currentViewId={pluginId}
              session={session}
              navigate={(location, options) =>
                navigate(withAttachmentPost(location, id, fromPostId), options)
              }
            />
          )
        }
      />
      {copying && (
        <AttachmentProjectDialog
          id={id}
          name={name}
          session={session}
          source={source}
          navigate={navigate}
          onClose={() => setCopying(false)}
          onCopied={(path) =>
            notices?.add({
              type: "success",
              title: `Added ${path} to project.`,
            })
          }
        />
      )}
    </>
  );
}
