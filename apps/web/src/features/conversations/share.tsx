import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { MarkdownEditor } from "@work-system/editor";
import { pickerFiles } from "@work-system/markdown";
import {
  type ConversationChannel,
  type ConversationThread,
  conversationCommands as c,
} from "@work-system/protocol/conversations";
import type { DataChannelAddress } from "@work-system/protocol/data-channels";
import type { FileAddress } from "@work-system/protocol/file-comments";
import { projectCommands } from "@work-system/protocol/projects";
import {
  formatExactDateTime,
  formatPostDate,
} from "@work-system/ui/lib/date-time";
import { Composer } from "@work-system/ui/patterns/composer/composer";
import {
  ShareDialog,
  type ShareDialogVariant,
  type ShareTarget,
  type ShareTargetGroup,
} from "@work-system/ui/patterns/thread/share-dialog";
import { useMemo, useState } from "react";
import { failureText } from "../../action-failure";
import type { ScreenProps } from "../../feature";
import { createFileMentionContext } from "../../file-mentions/context";
import { useFrameToastManager } from "../../frame-toast";
import { workspaceOrigin } from "../../registered-workspaces";
import { createUuid } from "../../uuid";
import { projectKey } from "../projects/data";
import { useComposerError } from "./composer-error";
import { key, usePeople } from "./data";
import { dmView } from "./direct";
import {
  ConversationFileMentions,
  projectTreeQuery,
  recentFiles,
} from "./file-mentions";
import { postAuthor } from "./post-author";
import { useShareDataTargets } from "./share-data";
import { UploadCancelled, useUploads } from "./upload-queue";

export function ShareThread(
  p: ScreenProps & {
    variant: ShareDialogVariant;
    channel: Pick<ConversationChannel, "name">;
    thread: ConversationThread;
    close: () => void;
  },
) {
  const { thread, channel } = p;
  const createIssue = p.variant === "create-issue-in-project";
  const toast = useFrameToastManager();
  const people = usePeople(p);
  const targets = useQuery({
    queryKey: [...key(p), "share-targets", thread.id],
    queryFn: () => p.command(c.shareTargets, { threadId: thread.id }),
  });
  const projects = useQuery({
    queryKey: [...key(p), "projects"],
    queryFn: () => p.command(projectCommands.list, {}),
  });
  const prefs = useQuery({
    queryKey: [...key(p), "send-key"],
    queryFn: () => p.command(c.getSendKey, {}),
  });
  const [target, setTarget] = useState("");
  // V-12: retries after a failed send reuse this ID so the share is made once.
  const [shareId] = useState(createUuid);
  const [query, setQuery] = useState("");
  const [body, setBody] = useState("");
  const uploads = useUploads(p, body);
  const [uploadMessage, setUploadMessage] = useState("");
  const uploadError = (e: unknown) => {
    if (!(e instanceof UploadCancelled))
      setUploadMessage(
        e instanceof Error ? e.message : "Couldn't insert the attachment.",
      );
  };

  const cache = useQueryClient();
  const saveKey = useMutation({
    mutationFn: (sendKey: "mod_enter" | "enter") =>
      p.command(c.setSendKey, { sendKey }),
    onSuccess: (next) => cache.setQueryData([...key(p), "send-key"], next),
  });
  const send = useMutation({
    mutationFn: async ({
      destination,
      file,
      dataChannel,
    }: {
      destination: ShareTarget;
      file?: FileAddress;
      dataChannel?: DataChannelAddress;
    }) => {
      const shared = await p.command(c.shareThread, {
        threadId: thread.id,
        shareId,
        channelId: destination.id.startsWith("c:")
          ? destination.id.slice(2)
          : undefined,
        memberId: destination.id.startsWith("m:")
          ? destination.id.slice(2)
          : undefined,
        issue: createIssue ? {} : undefined,
        file,
        data_channel: dataChannel,
        body,
      });
      if (createIssue && !shared.issue)
        throw new Error("Missing created issue.");
      return shared;
    },
    onSuccess: (shared, { destination }) => {
      void cache.invalidateQueries({ queryKey: key(p) });
      if (shared.issue || thread.type === "pr")
        void cache.invalidateQueries({ queryKey: projectKey(p) });
      p.close();
      toast?.add({
        title: shared.issue
          ? `Created ${shared.issue.identifier} in ${destination.name}`
          : `Shared to ${destination.name}`,
        type: "success",
        actionProps: {
          children: "View",
          onClick: () =>
            p.navigate(
              { kind: "thread", id: shared.id },
              { element: "thread" },
            ),
        },
      });
    },
  });
  const grouped = new Map<string, ShareTarget[]>();
  function add(label: string, option: ShareTarget) {
    const items = grouped.get(label);
    if (items) items.push(option);
    else grouped.set(label, [option]);
  }
  for (const row of targets.data?.channels ?? []) {
    if (
      createIssue &&
      (row.type !== "project" || !row.projectId || !row.canPost)
    )
      continue;
    const dm = ["dm", "group_dm", "self"].includes(row.type);
    const label = dm
      ? "Direct messages"
      : row.projectId
        ? (projects.data?.projects.find((pr) => pr.id === row.projectId)
            ?.name ?? "Project")
        : "Workspace";
    add(label, {
      id: `c:${row.id}`,
      kind:
        row.type === "group_dm"
          ? "group-dm"
          : row.type === "dm"
            ? "dm"
            : row.type === "self"
              ? "self"
              : "channel",
      name: createIssue ? `# ${row.name}` : row.name,
      person:
        row.type === "dm" || row.type === "self"
          ? dmView(row, p.session.member.id).person
          : undefined,
      hasViewersWithoutAccess:
        "has_viewers_without_access" in row &&
        row.has_viewers_without_access === true,
    });
  }
  const avatars = new Map(
    people.isSuccess
      ? people.data.members.map((member) => [
          member.id,
          member.avatar ?? undefined,
        ])
      : [],
  );
  for (const person of createIssue ? [] : (targets.data?.people ?? []))
    add("People", {
      id: `m:${person.id}`,
      kind: "person",
      name: person.name,
      person: { name: person.name, avatarSrc: avatars.get(person.id) },
    });
  // Files: recent files on this device, or the files of the viewer's projects
  // that match the search, as in the file menu (01 D-42, 06 FN-01, FN-04).
  const joined = createIssue ? [] : (projects.data?.projects ?? []);
  const trees = useQueries({
    queries: joined.map((project) => projectTreeQuery(p, project)),
  });
  const recents = useMemo(() => recentFiles(p.session), [p.session]);
  const fileContext = createFileMentionContext({
    origin: workspaceOrigin(),
    sources: joined.map((project, i) => ({
      projectId: project.id,
      identifier: project.identifier,
      name: project.name,
      paths: trees[i]?.data?.paths ?? [],
    })),
    recentFiles: recents,
    onFileAction: () => {},
  });
  const fileAddresses = new Map<string, FileAddress>();
  for (const file of createIssue ? [] : pickerFiles(fileContext, query)) {
    // Only project files have a comment channel to share into.
    if (!file.projectId) continue;
    const project = file.project ?? "";
    const id = `f:${JSON.stringify([file.projectId, file.path])}`;
    fileAddresses.set(id, { projectId: file.projectId, path: file.path });
    add("Files", {
      id,
      kind: "file",
      name: `${project} > ${file.path}`,
      file: { project, path: file.path },
    });
  }
  const data = useShareDataTargets(
    p,
    !createIssue && targets.isSuccess ? targets.data.rdbs : [],
    query,
  );
  for (const option of data.options) add("Data", option);
  const groups: ShareTargetGroup[] = [...grouped].map(([label, targets]) => ({
    label,
    targets,
  }));
  const filesFailed = trees.length > 0 && trees.every((tree) => tree.isError);
  const loadError = targets.isError || projects.isError || filesFailed;
  const destination = groups
    .flatMap((group) => group.targets)
    .find((option) => option.id === target);
  const submit = () => {
    if (!destination || uploads.busy || send.isPending || loadError) return;
    send.mutate({
      destination,
      file: fileAddresses.get(destination.id),
      dataChannel: data.addresses.get(destination.id),
    });
  };
  const error = useComposerError(
    saveKey.error?.message,
    uploadMessage,
    send.error
      ? failureText(
          createIssue
            ? "Couldn't create the issue."
            : "Couldn't share this thread.",
          send.error,
        )
      : undefined,
  );
  return (
    <ShareDialog
      variant={p.variant}
      open
      onOpenChange={(isOpen) => {
        if (!isOpen) p.close();
      }}
      groups={groups}
      loading={targets.isPending}
      loadError={loadError}
      onRetry={() => {
        if (targets.isError) void targets.refetch();
        if (projects.isError) void projects.refetch();
        for (const tree of trees) if (tree.isError) void tree.refetch();
      }}
      query={query}
      onQueryChange={setQuery}
      selectedTargetId={target}
      onSelectTarget={setTarget}
      error={error}
      composer={
        <Composer
          placeholder="Add a message (optional)"
          sendLabel={createIssue ? "Create issue" : undefined}
          sending={send.isPending}
          notice={data.notice}
          contextBar={{ context: "channel" }}
          showSendToChannel={false}
          privateDisabled
          sendKey={prefs.data?.sendKey === "mod_enter" ? "mod-enter" : "enter"}
          onSendKeyChange={(value) =>
            saveKey.mutate(value === "mod-enter" ? "mod_enter" : "enter")
          }
          sharedThread={{
            author: postAuthor(thread, people.data?.members, p.session.member),
            location: thread.subChannel?.name ?? channel.name,
            postedAt: formatPostDate(thread.publishedAt ?? thread.createdAt),
            postedAtTitle: formatExactDateTime(
              thread.publishedAt ?? thread.createdAt,
            ),
            body: thread.body,
          }}
          editor={
            <ConversationFileMentions
              {...p}
              projectId={
                target.startsWith("c:")
                  ? targets.data?.channels.find(
                      (room) => room.id === target.slice(2),
                    )?.projectId
                  : null
              }
              source={body}
              uploads={uploads.body}
            >
              <MarkdownEditor
                layout="message"
                onInsertFiles={uploads.insert}
                onInsertFilesError={uploadError}
                onRemoveUpload={uploads.removeById}
                value={body}
                onChange={setBody}
                onSend={submit}
                sendKey={prefs.data?.sendKey ?? "enter"}
                ariaLabel="Add a message"
                placeholder="Add a message (optional)"
              />
            </ConversationFileMentions>
          }
          uploads={uploads.status}
          onSend={submit}
          sendDisabled={
            !destination || loadError || uploads.busy || send.isPending
          }
          sendDisabledReason={uploads.sendDisabledReason}
        />
      }
    />
  );
}
