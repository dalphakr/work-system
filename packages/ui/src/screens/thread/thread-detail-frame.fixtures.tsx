import { Button } from "@work-system/ui/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  RootPost,
  type RootPostProps,
} from "@work-system/ui/patterns/thread/root-post";
import { ShareDialogExample } from "@work-system/ui/patterns/thread/share.fixtures";
import { jinsu } from "@work-system/ui/patterns/thread/thread.fixtures";
import {
  type ThreadMenuAction,
  ThreadMenuItems,
} from "@work-system/ui/patterns/thread/thread-menu-items";
import type { OpenMenuFrame } from "@work-system/ui/shell/open-menu-items";
import {
  DrawerTab,
  FloatingTabDialog,
  TabFrame,
} from "@work-system/ui/shell/tab-frame";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { EllipsisVerticalIcon, HashIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { ThreadScreen } from "./thread-screen";

export type ThreadDetailPlacement = Exclude<OpenMenuFrame, "sidebar">;

export interface ReferencePost extends RootPostProps {
  /** The opened post's Markdown for the Share dialog. Children may supply its rendered blocks. */
  body: string;
}

/** A thread keeps the same root, menu and share target in each shell frame (T-45, S-93). */
export function ThreadDetailFrame({
  frame = "main",
  post: { body, ...post },
  channel = "잡담",
  badges,
  parents,
  parentIsPrivate,
  canCreateIssue = true,
  canEditAndResend,
  onMenuAction,
  composer,
  children,
  className,
}: {
  frame?: ThreadDetailPlacement;
  post: ReferencePost;
  channel?: string;
  badges?: ReactNode;
  parents?: ReactNode;
  parentIsPrivate?: boolean;
  canCreateIssue?: boolean;
  /** The opened post is the owner's prompt, such as a side chat's root (04 4-13). */
  canEditAndResend?: boolean;
  onMenuAction?: (action: ThreadMenuAction) => void;
  composer: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const [sharing, setSharing] = useState(false);
  const isPrivate = post.status === "private";
  const menu = (
    <ThreadMenuItems
      frame={frame}
      canReply
      canReact
      canCreateIssue={canCreateIssue}
      isAuthor={post.author.name === jinsu.name}
      canEditAndResend={canEditAndResend}
      isPrivate={isPrivate}
      parentIsPrivate={parentIsPrivate}
      onAction={(action) => {
        if (action === "share" && !isPrivate) setSharing(true);
        onMenuAction?.(action);
      }}
    />
  );
  const inWindow = frame !== "main";
  const more = (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size={inWindow ? "icon-sm" : "icon-lg"}
            aria-label="More"
          />
        }
      >
        <EllipsisVerticalIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        {menu}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const header = (
    <TabHeader
      layout={
        frame === "main" ? "wide" : frame === "floating" ? "narrow" : "drawer"
      }
      path={["Project A"]}
      current={{ label: channel, icon: <HashIcon /> }}
      badges={badges}
      moreAction={inWindow ? undefined : more}
    />
  );
  const screen = (
    <ThreadScreen
      header={inWindow ? undefined : header}
      parents={parents}
      rootPost={
        <ContextMenu>
          <ContextMenuTrigger render={<div />} className="shrink-0 select-text">
            <RootPost {...post}>{post.children ?? <p>{body}</p>}</RootPost>
          </ContextMenuTrigger>
          <ContextMenuContent className="w-64">{menu}</ContextMenuContent>
        </ContextMenu>
      }
      composer={inWindow ? undefined : composer}
      className={className}
    >
      {children}
    </ThreadScreen>
  );
  const windowProps = {
    title: body.split("\n", 1)[0] || "Thread",
    header,
    moreAction: more,
    footer: composer,
    children: screen,
  };
  return (
    <>
      {frame === "floating" ? (
        <FloatingTabDialog {...windowProps} />
      ) : frame === "drawer" ? (
        <DrawerTab {...windowProps} />
      ) : (
        <TabFrame>{screen}</TabFrame>
      )}
      <ShareDialogExample
        open={sharing}
        onOpenChange={setSharing}
        original={{
          author: post.author,
          location: `Project A > # ${channel}`,
          timestamp: post.timestamp,
          body,
        }}
      />
    </>
  );
}
