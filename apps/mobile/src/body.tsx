import { useQuery } from "@tanstack/react-query";
import {
  type FileReference,
  type MarkdownAttachmentReference,
  MarkdownAttachmentsProvider,
  type MarkdownFileContext,
  MarkdownFileProvider,
  toggleTaskCheckbox,
} from "@work-system/markdown";
import { conversationCommands as c } from "@work-system/protocol/conversations";
import {
  fileCommands,
  issueCommands,
  projectCommands,
} from "@work-system/protocol/projects";
import {
  ChevronRightIcon,
  FileAudioIcon,
  FileCodeIcon,
  FileIcon,
  FileImageIcon,
  FileTextIcon,
  FileVideoIcon,
  LockKeyholeIcon,
  PaperclipIcon,
} from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { messageOf, type Thread } from "./api";
import { rememberAttachment, useAttachmentReturn } from "./attachment-return";
import { MessagePerson } from "./channels";
import { FileLabel } from "./composer-file-lines";
import { fileCardName } from "./file-card-name";
import { postedSource, type ReaderSource } from "./files/document-data";
import { inspect } from "./files/kinds";
import { ReaderMarkdown } from "./files/report";
import { internalLink, readerAddress } from "./links";
import { firstLine, nameOf, type Route } from "./navigation";
import { usePostedMentions } from "./posted-mentions";
import { keepDraftFocus } from "./press";
import { useOpenLink } from "./reader-navigation";
import { useLargeReaderText } from "./reader-text";
import {
  type AttachmentBytes,
  download,
  fileSize,
  fromBase64,
} from "./transfer";
import { useApp, useCommand, usePeople, useRead } from "./workspace";

export function useBlobUrl(
  bytes: Uint8Array<ArrayBuffer> | undefined,
  type?: string | null,
) {
  const [item, set] = useState<{ bytes: Uint8Array; url: string }>();
  useEffect(() => {
    if (!bytes || !type) {
      set(undefined);
      return;
    }
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    set({ bytes, url });
    return () => URL.revokeObjectURL(url);
  }, [bytes, type]);
  return item?.bytes === bytes ? item?.url : undefined;
}

export function postFileIcon(name: string) {
  const kind = inspect(name).kind;
  if (kind === "markdown" || kind === "pdf") return FileTextIcon;
  if (kind === "audio") return FileAudioIcon;
  if (kind === "video") return FileVideoIcon;
  if (kind === "image") return FileImageIcon;
  if (/\.(?:mdx|tsx?|jsx?|json|css|html|py|sh|ya?ml)$/i.test(name))
    return FileCodeIcon;
  return FileIcon;
}

// Only mounted file cards in this post participate. A label in the raw
// Markdown may refer to an unavailable file or differ from its real name.
function fileNames() {
  const cards = new Map<(prefix: number) => void, string>();
  let queued = false;
  function update() {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      // In sorted order the longest common prefix is with a neighbor.
      const unique = [...new Set(cards.values())].sort();
      const prefixes = new Map<string, number>();
      for (const [index, name] of unique.entries()) {
        const other = unique[index + 1];
        if (!other) break;
        let i = 0;
        while (i < name.length && name[i] === other[i]) i++;
        // Keep the entire distinguishing word and its extension together.
        while (i && !/[\s_-]/u.test(name.charAt(i - 1))) i--;
        prefixes.set(name, Math.max(i, prefixes.get(name) ?? 0));
        prefixes.set(other, i);
      }
      for (const [set, value] of cards) set(prefixes.get(value) ?? 0);
    });
  }
  return (name: string, split: (prefix: number) => void) => {
    cards.set(split, name);
    update();
    return () => {
      cards.delete(split);
      update();
    };
  };
}

type FileNames = ReturnType<typeof fileNames>;

function LargeCardName({ name, names }: { name: string; names: FileNames }) {
  const [prefix, split] = useState(0);
  useLayoutEffect(() => names(name, split), [name, names]);
  if (!prefix)
    return (
      <b dir="auto" className="m-file-full">
        <FileLabel name={name} />
      </b>
    );
  return (
    <b className="m-file-parts">
      <span>{name.slice(0, prefix)}</span>
      <span>{name.slice(prefix)}</span>
    </b>
  );
}

let fileMetrics: CanvasRenderingContext2D | null | undefined;

function CardName({ name }: { name: string }) {
  const element = useRef<HTMLElement>(null);
  const [parts, setParts] = useState({ at: 0, wrap: false });
  useLayoutEffect(() => {
    const label = element.current;
    if (!label?.closest(".m-post")) return;
    fileMetrics ??= document.createElement("canvas").getContext("2d");
    const canvas = fileMetrics;
    if (!canvas) return;
    const measure = (text: string) => canvas.measureText(text).width;
    function fit() {
      if (!label?.isConnected || !canvas || !label.clientWidth) return;
      const style = getComputedStyle(label);
      canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const next = fileCardName(name, label.clientWidth - 0.5, measure);
      setParts((old) =>
        old.at === next.at && old.wrap === next.wrap ? old : next,
      );
    }
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(label);
    document.fonts.addEventListener("loadingdone", fit);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener("loadingdone", fit);
    };
  }, [name]);
  return (
    <b
      ref={element}
      dir="auto"
      className={
        parts.wrap ? "m-file-full" : parts.at ? "m-file-middle" : "m-ellipsis"
      }
    >
      {parts.at ? (
        <>
          <span className="m-ellipsis">{name.slice(0, parts.at)}</span>
          <span>{name.slice(parts.at)}</span>
        </>
      ) : (
        name
      )}
    </b>
  );
}

function Attachment({
  refData,
  status,
  posted,
  channelId,
  names,
}: {
  names?: FileNames;
  posted: boolean;
  channelId?: string;
  refData: MarkdownAttachmentReference;
  status?: "ready" | "deleted" | "unavailable";
}) {
  const ui = useApp();
  const { api } = ui;
  const { id, label, kind, page } = refData;
  const available = !status || status === "ready";
  const el = useRef<HTMLButtonElement>(null);
  const [near, show] = useState(false);
  useEffect(() => {
    if (!el.current || !available) return;
    const observer = new IntersectionObserver(
      (entries) => show(!!entries[0]?.isIntersecting),
      // The timeline clips descendants before a viewport observer applies
      // its margin. Keep the lookahead relative to the actual scrollport.
      {
        root: posted ? el.current.closest(".m-scroll") : null,
        rootMargin: "400px",
      },
    );
    observer.observe(el.current);
    return () => observer.disconnect();
  }, [available, posted]);
  const info = useRead(c.attachment, { id }, near && available, "files");
  const preview = useQuery({
    queryKey: ["files", "inline", id],
    queryFn: ({ signal, client, queryKey }) =>
      download(
        api,
        id,
        signal,
        undefined,
        client.getQueryData<AttachmentBytes>(queryKey),
      ),
    enabled:
      near &&
      available &&
      kind === "image" &&
      !!info.data?.preview &&
      info.data.size <= 5242880,
    gcTime: 15000,
    staleTime: 60000,
  });
  const url = useBlobUrl(
    near && available && info.isSuccess && preview.isSuccess
      ? preview.data.bytes
      : undefined,
    preview.data?.preview,
  );
  if (!available || info.isError) {
    const message =
      status === "deleted" ? "Attachment deleted" : "Attachment unavailable";
    // The post's capture and hold handlers exclude reader context. Keep
    // this text inert even when the rest of the message opens its thread.
    if (posted && ui.route.kind !== "context")
      return <span className="fr-context m-attachment-state">{message}</span>;
    return (
      <span className="dim">
        <PaperclipIcon size={14} /> {message}
      </span>
    );
  }
  const name = info.data?.name || label || "Attachment";
  const size = info.data && fileSize(info.data.size);
  const suffix = name.lastIndexOf(".");
  const extension = suffix > 0 ? name.slice(suffix + 1).toUpperCase() : "";
  const Icon = posted ? postFileIcon(name) : FileIcon;
  return (
    <button
      type="button"
      ref={el}
      className="m-attachment"
      data-post-file={
        posted && !url ? (page ? `${id}#page=${page}` : id) : undefined
      }
      aria-label={
        posted ? `Open ${name}${!url && size ? `, ${size}` : ""}` : undefined
      }
      onClick={(event) => {
        if (posted && !url) rememberAttachment(ui, event.currentTarget);
        ui.go({ kind: "attachment", id, name, page, channelId });
      }}
    >
      {url ? (
        <img src={url} alt={posted ? "" : name} />
      ) : posted ? (
        <>
          <span className="m-file-symbol">
            <Icon aria-hidden size={20} strokeWidth={1.75} />
          </span>
          <span className="m-file-description">
            {names ? (
              <LargeCardName name={name} names={names} />
            ) : (
              <CardName name={name} />
            )}
            <small className="m-ellipsis">
              {[extension, size].filter(Boolean).join(" · ")}
            </small>
          </span>
          <ChevronRightIcon aria-hidden size={18} strokeWidth={1.75} />
        </>
      ) : (
        <>
          <FileIcon size={16} />
          <span className="m-ellipsis">{name}</span>
          {info.data && <small>{fileSize(info.data.size)}</small>}
        </>
      )}
    </button>
  );
}

function ConversationReference({
  route,
}: {
  route: Extract<Route, { kind: "thread" | "channel" }>;
}) {
  const ui = useApp();
  const thread = useRead(
    c.getThread,
    { threadId: route.id },
    route.kind === "thread",
  );
  const channel = useRead(
    c.getChannel,
    { channelId: route.id },
    route.kind === "channel",
  );
  const busy = route.kind === "thread" ? thread.isPending : channel.isPending;
  if (busy) return <span className="dim">Looking up link…</span>;
  const target = thread.data?.thread;
  const name =
    route.kind === "channel"
      ? channel.isSuccess && nameOf(channel.data, ui.me.member.id)
      : thread.isSuccess &&
        target &&
        !target.deletedAt &&
        !target.isPrivate &&
        firstLine(target.body);
  if (!name)
    return (
      <span className="dim">
        <LockKeyholeIcon size={13} /> Private conversation
      </span>
    );
  return (
    <button type="button" className="m-reference" onClick={() => ui.go(route)}>
      {route.kind === "channel" ? "# " : ""}
      {name}
    </button>
  );
}

function IssueLink({
  identifier,
  label,
}: {
  identifier: string;
  label: ReactNode;
}) {
  const ui = useApp(),
    task = useCommand();
  return (
    <button
      className="m-reference"
      type="button"
      disabled={task.pending}
      onClick={() =>
        task.run(async () => {
          try {
            const issue = await ui.api.call(issueCommands.get, { identifier });
            if (issue.isPrivate)
              ui.toast("This issue isn't available on mobile.");
            else ui.go({ kind: "thread", id: issue.threadId });
          } catch (error) {
            ui.toast(messageOf(error));
          }
        })
      }
    >
      {label}
    </button>
  );
}

function InlineImage({
  projectId,
  path,
  version,
  refOrigin,
}: {
  projectId: string;
  path: string;
  version?: string;
  refOrigin?: Extract<Route, { kind: "file" }>["refOrigin"];
}) {
  const ui = useApp();
  const file = useQuery({
    queryKey: ["files", "image", projectId, path, version, refOrigin],
    queryFn: async ({ signal }) => {
      const data = version
        ? await ui.api.call(
            fileCommands.readAtRef,
            { projectId, path, ref: version, refOrigin },
            signal,
          )
        : await ui.api.call(fileCommands.read, { projectId, path }, signal);
      return data.encoding === "base64"
        ? fromBase64(data.content)
        : new TextEncoder().encode(data.content);
    },
    gcTime: 10000,
  });
  const src = useBlobUrl(
    file.isSuccess ? file.data : undefined,
    inspect(path).mime,
  );
  return (
    <button
      type="button"
      className="m-attachment"
      onClick={() =>
        ui.go({ kind: "file", projectId, path, ref: version, refOrigin })
      }
    >
      {src ? (
        <img loading="lazy" src={src} alt={path} />
      ) : (
        <span className="m-ellipsis">{path}</span>
      )}
    </button>
  );
}

type DocumentProps = {
  binding?: ReaderSource;
  source: string;
  projectId?: string;
  path?: string;
  files?: string[];
  line?: number;
  thread?: Thread;
  editable?: boolean;
  readProjectText?: MarkdownFileContext["readProjectText"];
  resolveImage?: MarkdownFileContext["resolveImage"];
  version?: string;
  refOrigin?: Extract<Route, { kind: "file" }>["refOrigin"];
};

export function DocumentBody({
  binding,
  source,
  thread,
  projectId,
  path,
  files,
  line,
  editable,
  readProjectText,
  resolveImage,
  version,
  refOrigin,
}: DocumentProps) {
  const ui = useApp(),
    task = useCommand(),
    { people } = usePeople();
  const origin = ui.api.origin;
  const body = useAttachmentReturn(ui, thread?.id);
  const mention = usePostedMentions(
    body,
    people,
    !!thread && source.includes("member://"),
  );
  const largeFiles = useLargeReaderText(
    !!thread && ui.route.kind !== "context" && /attachment:\/\//i.test(source),
  );
  const names = useMemo(
    () => (largeFiles ? fileNames() : undefined),
    [largeFiles],
  );
  const openLink = useOpenLink();
  const directory = useRead(
    projectCommands.list,
    {},
    !!thread && source.includes("/projects/"),
    "files",
  );
  type Origin = Extract<Route, { kind: "file" }>["refOrigin"];
  const provenance = (
    file: FileReference & { refOrigin?: Origin },
    id: string,
  ) =>
    file.refOrigin ??
    (id === projectId && (!file.ref || file.ref === version)
      ? refOrigin
      : undefined);
  const context: MarkdownFileContext = {
    origin,
    currentProjectId: projectId,
    documentPath: path,
    files,
    readProjectText,
    resolveImage,
    allowDrawer: false,
    resolveFileLink(href) {
      const address = readerAddress(href, origin);
      if (address?.kind !== "file" || !directory.isSuccess) return;
      const project = directory.data.projects.find(
        (p) => p.identifier === address.identifier,
      );
      if (project) return { ...address.file, projectId: project.id };
    },
    resolveCustomFile(file) {
      const id = file.projectId ?? projectId;
      if (!id || inspect(file.path).kind !== "image") return;
      return {
        preview: (
          <InlineImage
            projectId={id}
            path={file.path}
            refOrigin={provenance(file, id)}
            version={file.ref ?? (id === projectId ? version : undefined)}
          />
        ),
      };
    },
    renderIsolatedFrame: () => (
      <span className="dim">Interactive content is available on desktop.</span>
    ),
    resolveMemberMention(id) {
      const user = people.get(id);
      return user
        ? { name: user.name, isSelf: ui.me.member.id === id }
        : undefined;
    },
    onOpenFile(file) {
      const id = file.projectId ?? projectId;
      if (!id) {
        ui.toast("File unavailable.");
        return;
      }
      ui.go({
        kind: "file",
        projectId: id,
        path: file.path,
        line: file.line,
        endLine: file.endLine,
        refOrigin: provenance(file, id),
        ref: file.ref ?? (id === projectId ? version : undefined),
        page: file.page,
      });
    },
    onOpenUrl: openLink,
    renderReference(ref) {
      if (ref.kind !== "link" || !readerAddress(ref.target, origin)) return;
      const link = (
        <button
          className="m-reference"
          type="button"
          onClick={() => openLink(ref.target)}
        >
          {ref.label ?? ref.target}
        </button>
      );
      return ref.directive ? ref.directive.card(link) : link;
    },
    renderConversationLink(target, link) {
      if (readerAddress(target, origin))
        return (
          <button
            type="button"
            className="m-reference"
            onClick={() => openLink(target)}
          >
            {target}
          </button>
        );
      const route = internalLink(target, origin);
      if (route?.kind === "thread" || route?.kind === "channel")
        return <ConversationReference route={route} />;
      const member = /^member:\/\/([\w-]+)$/.exec(target)?.[1];
      const person = member && people.get(member);
      if (person)
        return (
          <button
            type="button"
            className="m-reference"
            onClick={() =>
              ui.show(person.name, <MessagePerson id={person.id} />)
            }
          >
            @{person.name}
          </button>
        );
      return link;
    },
    renderProjectIssueReference: (identifier, label) => (
      <IssueLink identifier={identifier} label={label} />
    ),
  };
  return (
    <div
      ref={body}
      className="m-markdown"
      onPointerDownCapture={thread ? keepDraftFocus : undefined}
      onMouseDownCapture={thread ? keepDraftFocus : undefined}
      data-posted-mentions={mention ? "" : undefined}
      onClickCapture={mention}
      data-large-files={largeFiles || undefined}
    >
      <MarkdownFileProvider value={context}>
        <MarkdownAttachmentsProvider
          render={(file) => (
            <Attachment
              key={`${file.id}:${file.page ?? ""}`}
              names={names}
              posted={!!thread}
              channelId={thread?.channelId}
              refData={file}
              status={
                thread?.attachmentStates?.find((v) => v.id === file.id)?.status
              }
            />
          )}
        >
          <ReaderMarkdown
            binding={
              thread
                ? thread.body === source
                  ? postedSource(thread)
                  : undefined
                : binding
            }
            source={source}
            fileMentions={thread?.file_mentions}
            requireSelectedFiles={!path}
            teamMentions={thread?.teamMentions}
            revealLine={line}
            taskCheckboxesDisabled={!editable || task.pending}
            onToggleTaskCheckbox={
              editable && thread
                ? (toggle) => {
                    const body = toggleTaskCheckbox(
                      source,
                      toggle,
                      toggle.checked,
                    );
                    if (body && body !== thread.body)
                      task.send(
                        c.editThread,
                        {
                          threadId: thread.id,
                          body,
                          file_mentions: thread.file_mentions,
                        },
                        () => {},
                      );
                  }
                : undefined
            }
          />
        </MarkdownAttachmentsProvider>
      </MarkdownFileProvider>
      {task.error && (
        <p className="m-inline-error" role="alert">
          {messageOf(task.error)}
        </p>
      )}
    </div>
  );
}
