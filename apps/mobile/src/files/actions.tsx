import { conversationCommands as c } from "@work-system/protocol/conversations";
import {
  AtSignIcon,
  CopyIcon,
  DownloadIcon,
  EllipsisVerticalIcon,
  GitCommitHorizontalIcon,
  type LucideIcon,
  MessageCircleIcon,
  MessageCircleMoreIcon,
  RefreshCwIcon,
  WrapTextIcon,
} from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { type MenuEntry, useAppleBar } from "../ios";
import { appleUI } from "../native";
import {
  firstLine,
  publicThreads,
  type Route,
  threadEntry,
} from "../navigation";
import { useReaderDiscussion } from "../reader-discussion";
import { fileSize } from "../transfer";
import { Group, Header, IconButton, Row, State } from "../ui";
import { useApp, useCopy, useRead } from "../workspace";

type Origin = Extract<Route, { kind: "file" | "attachment" }>;
type Item = MenuEntry & {
  icon: LucideIcon;
  subtitle?: string;
  run: () => void;
};

function Mentions({ projectId, path }: { projectId: string; path: string }) {
  const ui = useApp();
  const result = useRead(c.fileMentions, { projectId, path });
  const posts = publicThreads(result.isSuccess ? result.data.threads : []);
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
}: {
  title: string;
  context: string;
  comments: ReturnType<typeof useReaderDiscussion>;
  items: Item[][];
}) {
  const ui = useApp();
  useAppleBar({
    title,
    subtitle: context,
    back: ui.back,
    actions: [
      ...(comments
        ? [
            {
              title: comments.label,
              image: comments.count ? "ellipsis.bubble" : "bubble.left",
              run: comments.open,
            },
          ]
        : []),
      {
        title: "File menu",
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
  revision,
  wrap,
  toggle,
  save,
  pending,
  refresh,
}: {
  origin: Origin;
  title: string;
  context: string;
  bytes?: Uint8Array;
  revision?: string;
  wrap: boolean;
  toggle?: () => void;
  save: () => void;
  pending: boolean;
  refresh: () => void;
}) {
  const ui = useApp();
  const copy = useCopy();
  const file =
    origin.kind === "file" && !origin.ref && bytes
      ? { projectId: origin.projectId, path: origin.path }
      : undefined;
  const comments = useReaderDiscussion(
    file ? { kind: "file", file } : undefined,
  );
  const mentions = useRead(
    c.fileMentions,
    file ?? { projectId: "", path: "" },
    !!file,
  );
  const count =
    file && ui.api.scopedDiscussions && mentions.isSuccess
      ? publicThreads(mentions.data.threads).length
      : 0;
  const groups: Item[][] = [];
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
    const addresses: Item[] = [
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
        image: "point.3.connected.trianglepath.dotted",
        subtitle: revision.slice(0, 7),
        run: () => copy(revision),
      });
    groups.push(addresses);
  }
  if (file) {
    const talk: Item[] = [];
    if (comments)
      talk.push({
        title: "Comments",
        icon: MessageCircleIcon,
        image: "bubble.left",
        subtitle: comments.detail,
        run: comments.open,
      });
    talk.push({
      title: "Mentions",
      icon: AtSignIcon,
      image: "at",
      subtitle: count
        ? String(count) + (count === 1 ? " thread" : " threads")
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
  const menuOpen = useRef(false);
  const previous = useRef(bytes);
  useLayoutEffect(() => {
    if (menuOpen.current && previous.current !== bytes) {
      ui.close();
      menuOpen.current = false;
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
      />
    );
  return (
    <Header
      title={title}
      context={context}
      action={
        <>
          {comments && (
            <IconButton
              className="ab-btn"
              label={comments.label}
              icon={comments.count ? MessageCircleMoreIcon : MessageCircleIcon}
              onClick={comments.open}
            />
          )}
          <IconButton
            className="ab-btn"
            label="File menu"
            icon={EllipsisVerticalIcon}
            onClick={() => {
              menuOpen.current = true;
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
                            menuOpen.current = false;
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
