import { conversationCommands as c } from "@work-system/protocol/conversations";
import {
  AtSignIcon,
  CopyIcon,
  DownloadIcon,
  EllipsisVerticalIcon,
  GitCommitHorizontalIcon,
  type LucideIcon,
  MessageCircleIcon,
  RefreshCwIcon,
  WrapTextIcon,
} from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { type MenuEntry, useAppleBar } from "../ios";
import { appleUI } from "../native";
import { firstLine, type Route, threadEntry } from "../navigation";
import { visibleTo } from "../private-threads";
import { useReaderDiscussion } from "../reader-discussion";
import { fileSize } from "../transfer";
import { Group, Header, IconButton, Row, State } from "../ui";
import { useApp, useCopy, useRead } from "../workspace";

type Origin = Extract<Route, { kind: "file" | "attachment" }>;
export type FileAction = MenuEntry & {
  icon: LucideIcon;
  subtitle?: string;
  run: () => void;
};

function Mentions({ projectId, path }: { projectId: string; path: string }) {
  const ui = useApp();
  const result = useRead(c.fileMentions, { projectId, path });
  const posts = result.isSuccess
    ? result.data.threads.filter((row) => visibleTo(row, ui.me.member.id))
    : [];
  return (
    <State query={result} empty={!posts.length && "No mentions yet."}>
      <Group>
        {posts.map((post) => (
          <Row
            key={post.id}
            label={firstLine(post.body)}
            icon={MessageCircleIcon}
            onClick={() => ui.go(threadEntry(post.id, post.parentThreadId))}
          />
        ))}
      </Group>
    </State>
  );
}

function SystemHeader({
  title,
  context,
  comments,
  items,
  fixedHeader,
}: {
  title: string;
  context: string;
  comments: ReturnType<typeof useReaderDiscussion>;
  items: FileAction[][];
  fixedHeader: boolean;
}) {
  const ui = useApp();
  useAppleBar({
    title,
    subtitle: context,
    middleTitle: true,
    fixedHeader,
    back: ui.back,
    actions: [
      ...(comments
        ? [
            {
              title: comments.label,
              count: comments.count,
              image: "bubble.left",
              run: comments.open,
            },
          ]
        : []),
      {
        title: "File menu",
        menuTitle: title,
        aliases: ["More"],
        image: "ellipsis",
        menu: items,
        disabled: !items.length,
      },
    ],
  });
  return null;
}

export function FileHeader({
  origin,
  title,
  context,
  bytes,
  discussWhileOpening,
  revision,
  wrap,
  toggle,
  tools,
  save,
  pending,
  refresh,
}: {
  origin: Origin;
  title: string;
  context: string;
  bytes?: Uint8Array;
  discussWhileOpening?: boolean;
  revision?: string;
  wrap: boolean;
  toggle?: () => void;
  tools?: FileAction[];
  save: () => void;
  pending: boolean;
  refresh: () => void;
}) {
  const ui = useApp();
  const copy = useCopy();
  const file =
    origin.kind === "file" && !origin.ref && (bytes || discussWhileOpening)
      ? { projectId: origin.projectId, path: origin.path }
      : undefined;
  const comments = useReaderDiscussion(
    file ? { kind: "file", file } : undefined,
  );
  const mentions = useRead(
    c.fileMentions,
    file ?? { projectId: "", path: "" },
    !!(file && bytes),
  );
  const count =
    file && bytes && ui.api.scopedDiscussions && mentions.isSuccess
      ? mentions.data.threads.filter((row) => visibleTo(row, ui.me.member.id))
          .length
      : undefined;
  const groups: FileAction[][] = [];
  if (bytes) {
    groups.push([
      {
        title: "Save a copy",
        icon: DownloadIcon,
        image: "square.and.arrow.down",
        subtitle: fileSize(bytes.length),
        disabled: pending,
        run: save,
      },
    ]);
    if (tools?.length) groups.push(tools);
    if (toggle)
      groups.push([
        {
          title: "Wrap lines",
          icon: WrapTextIcon,
          image: "text.alignleft",
          selected: wrap,
          run: toggle,
        },
      ]);
  }
  if (origin.kind === "file") {
    const addresses: FileAction[] = [
      {
        title: "Copy file path",
        icon: CopyIcon,
        image: "doc.on.doc",
        run: () => copy(origin.path),
      },
    ];
    if (bytes && revision)
      addresses.push({
        title: "Copy revision",
        icon: GitCommitHorizontalIcon,
        image: "file-revision",
        subtitle: revision.slice(0, 7),
        run: () => copy(revision),
      });
    groups.push(addresses);
  }
  if (file && bytes) {
    const talk: FileAction[] = [];
    if (comments)
      talk.push({
        title: "Comments",
        icon: MessageCircleIcon,
        image: "bubble.left",
        subtitle:
          comments.count === 0 && comments.label !== "Comments"
            ? "No threads"
            : comments.detail,
        run: comments.open,
      });
    talk.push({
      title: "Mentions",
      icon: AtSignIcon,
      image: "at",
      subtitle: count
        ? String(count) + (count === 1 ? " thread" : " threads")
        : count === 0
          ? "No threads"
          : undefined,
      run: () => ui.show("File mentions", <Mentions {...file} />),
    });
    groups.push(talk);
  }
  groups.push([
    {
      title: "Refresh",
      icon: RefreshCwIcon,
      image: "arrow.clockwise",
      run: refresh,
    },
  ]);
  const previous = useRef(bytes);
  useLayoutEffect(() => {
    if (previous.current && previous.current !== bytes) {
      ui.close();
    }
    previous.current = bytes;
  }, [ui, bytes]);
  if (appleUI)
    return (
      <SystemHeader
        title={title}
        context={context}
        comments={comments}
        items={groups}
        fixedHeader={tools !== undefined}
      />
    );
  return (
    <Header
      middleTitle
      title={title}
      context={context}
      action={
        <>
          {comments && (
            <button
              className="ab-btn fr-comments"
              type="button"
              aria-label={comments.label}
              onClick={comments.open}
            >
              <MessageCircleIcon size={20} strokeWidth={1.75} aria-hidden />
              {!!comments.count && <span>{comments.count}</span>}
            </button>
          )}
          <IconButton
            className="ab-btn"
            label="File menu"
            icon={EllipsisVerticalIcon}
            onClick={() => {
              ui.show(
                title,
                <div className="fr-actions">
                  {groups.map((group) => (
                    <div key={group[0]?.title}>
                      {group.map((item) => (
                        <Row
                          key={item.title}
                          className="fr-row"
                          label={item.title}
                          icon={item.icon}
                          detail={item.subtitle}
                          disabled={item.disabled}
                          aria-pressed={item.selected}
                          selected={item.selected}
                          onClick={() => {
                            ui.close();
                            item.run();
                          }}
                        />
                      ))}
                    </div>
                  ))}
                </div>,
                { subtitle: context },
              );
            }}
          />
        </>
      }
    />
  );
}
