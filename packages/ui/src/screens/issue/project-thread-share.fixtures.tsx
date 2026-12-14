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
  dashboardOriginal,
  ShareDialogExample,
  type ShareOriginal,
} from "@work-system/ui/patterns/thread/share.fixtures";
import { jinsu } from "@work-system/ui/patterns/thread/thread.fixtures";
import {
  type ThreadAction,
  ThreadActions,
  type ThreadActionsProps,
} from "@work-system/ui/patterns/thread/thread-actions";
import {
  type ThreadMenuAction,
  ThreadMenuItems,
  type ThreadMenuItemsProps,
} from "@work-system/ui/patterns/thread/thread-menu-items";
import {
  ThreadScreen,
  type ThreadScreenProps,
} from "@work-system/ui/screens/thread/thread-screen";
import type { OpenMenuFrame } from "@work-system/ui/shell/open-menu-items";
import {
  DrawerTab,
  FloatingTabDialog,
  TabFrame,
} from "@work-system/ui/shell/tab-frame";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { EllipsisVerticalIcon, HashIcon } from "lucide-react";
import { createContext, type ReactNode, useContext, useState } from "react";

export type ProjectThreadPlacement = Exclude<OpenMenuFrame, "sidebar">;
const FrameContext = createContext<ProjectThreadPlacement>("main");

export type StoryPost = ShareOriginal &
  Pick<
    ThreadMenuItemsProps,
    "isPrivate" | "parentIsPrivate" | "issue" | "pullRequest"
  > & { onMakePublic?: () => void };

export const issueOriginal = {
  ...dashboardOriginal,
  location: "Project A > # 잡담",
};

export const pullRequestOriginal = {
  ...issueOriginal,
  body: "Introduces a shared ExternalApiClient concern (backend/app/services/concerns/external_api_client.rb) that gives outbound payment calls consistent timeouts, bounded retries with exponential backoff, and structured logging with a per-request correlation id.",
  pullRequest: { state: "open", canChangeState: true, onGitHub: true },
} satisfies StoryPost;

function usePostShare(post: StoryPost, frame: ProjectThreadPlacement) {
  const [open, setOpen] = useState(false);
  function onAction(action: ThreadAction | ThreadMenuAction) {
    if (action === "share" && !post.isPrivate) setOpen(true);
    if (action === "make-public" && post.isPrivate) post.onMakePublic?.();
  }
  const menu = (
    <ThreadMenuItems
      frame={frame}
      canReply
      canReact
      isAuthor={post.author.name === jinsu.name}
      isPrivate={post.isPrivate}
      parentIsPrivate={post.parentIsPrivate}
      issue={post.issue}
      pullRequest={post.pullRequest}
      onAction={onAction}
    />
  );
  const dialog = open && (
    <ShareDialogExample open onOpenChange={setOpen} original={post} />
  );
  return { onAction, menu, dialog };
}

function PostContextMenu({
  menu,
  children,
}: {
  menu: ReactNode;
  children: ReactNode;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={<div />}
        className="shrink-0 select-text [[data-slot=reply-list]>&:not(:first-child)]:border-t [&+[data-slot=activity-row]]:border-t"
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent className="w-64">{menu}</ContextMenuContent>
    </ContextMenu>
  );
}

/** The header and right-click menu act on the opened post in every frame. */
export function ProjectThreadFrame({
  frame = "main",
  post,
  rootPost,
  composer,
  ...screen
}: Omit<ThreadScreenProps, "header"> & {
  post: StoryPost;
  frame?: ProjectThreadPlacement;
}) {
  const { menu, dialog } = usePostShare(post, frame);
  const more = (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size={frame === "main" ? "icon-lg" : "icon-sm"}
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
      current={{ label: "잡담", icon: <HashIcon /> }}
      moreAction={frame === "main" ? more : undefined}
    />
  );
  const content = (
    <ThreadScreen
      {...screen}
      header={frame === "main" ? header : undefined}
      composer={frame === "main" ? composer : undefined}
      rootPost={<PostContextMenu menu={menu}>{rootPost}</PostContextMenu>}
    />
  );
  const windowProps = {
    title: post.body.split("\n", 1)[0] || "Thread",
    header,
    moreAction: more,
    footer: composer,
    children: content,
  };
  return (
    <FrameContext.Provider value={frame}>
      {frame === "drawer" ? (
        <DrawerTab {...windowProps} />
      ) : frame === "floating" ? (
        <FloatingTabDialog {...windowProps} />
      ) : (
        <TabFrame>{content}</TabFrame>
      )}
      {dialog}
    </FrameContext.Provider>
  );
}

/** The count and the right-click menu share this reply's original card. */
export function ShareableReply({
  post,
  actions,
  children,
}: {
  post: StoryPost;
  actions?: Pick<ThreadActionsProps, "context" | "shares" | "replies">;
  children: (actions: ReactNode) => ReactNode;
}) {
  const frame = useContext(FrameContext);
  const { menu, dialog, onAction } = usePostShare(post, frame);
  return (
    <>
      <PostContextMenu menu={menu}>
        {children(
          <ThreadActions
            {...actions}
            isPrivate={post.isPrivate}
            onAction={onAction}
          />,
        )}
      </PostContextMenu>
      {dialog}
    </>
  );
}
