import { firstLine } from "@work-system/markdown/first-line";
import type { PullRequest } from "@work-system/protocol/projects";
import { Button } from "@work-system/ui/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { ChevronRight, EllipsisVertical, Hash } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import type { ScreenProps } from "../../feature";
import { FrameHeader } from "../../frame-header";
export interface ReviewAction {
  label: string;
  icon: ReactNode;
  disabled?: boolean;
  run: () => void;
}

export function ReviewMenu({
  p,
  body,
  state,
  isPrivate,
  project,
  channel,
  actions,
  review,
}: {
  review?: ReactNode;
  p: ScreenProps;
  body?: string;
  state: PullRequest["state"];
  isPrivate: boolean;
  project?: { id: string; name: string };
  channel?: { id: string; name: string; folderPath: string };
  actions: ReviewAction[];
}) {
  const title =
    body === undefined ? undefined : firstLine(body) || "Pull request";
  const tabIcon =
    isPrivate || state === "draft"
      ? "git-pull-request-draft"
      : state === "merged"
        ? "git-merge"
        : state === "closed"
          ? "git-pull-request-closed"
          : "git-pull-request";
  const { setTitle } = p;
  useEffect(() => {
    if (title) setTitle(title, tabIcon);
  }, [title, setTitle, tabIcon]);
  return (
    <FrameHeader>
      <header
        data-slot="tab-header"
        className={
          p.placement === "drawer" || p.placement === "floating"
            ? "flex shrink-0 items-center justify-between gap-2 p-2"
            : "flex shrink-0 items-center justify-between gap-2 border-b p-2"
        }
      >
        <nav
          aria-label="Breadcrumb"
          className="flex min-w-0 items-center gap-1"
        >
          {project && (
            <>
              <Button
                className="min-w-0 shrink"
                variant="ghost"
                onClick={() =>
                  p.navigate({
                    kind: "project",
                    id: project.id,
                    title: project.name,
                  })
                }
              >
                <span className="truncate">{project.name}</span>
              </Button>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </>
          )}
          {channel?.folderPath && (
            <>
              <span className="truncate">{channel.folderPath}</span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </>
          )}
          {channel && (
            <Button
              className="min-w-0 shrink"
              variant="ghost"
              onClick={() =>
                p.navigate({
                  kind: "channel",
                  id: channel.id,
                  title: channel.name,
                })
              }
            >
              <Hash />
              <span className="truncate">{channel.name}</span>
            </Button>
          )}
        </nav>
        {review}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Pull request menu"
              />
            }
          >
            <EllipsisVertical />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {actions.map((a) => (
              <DropdownMenuItem
                key={a.label}
                disabled={a.disabled}
                onClick={a.run}
              >
                {a.icon}
                {a.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </header>
    </FrameHeader>
  );
}

export function ReviewPostMenu({
  actions,
  children,
}: {
  actions: ReviewAction[];
  children: ReactNode;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<div />}>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        {actions.map((a) => (
          <ContextMenuItem key={a.label} disabled={a.disabled} onClick={a.run}>
            {a.icon}
            {a.label}
          </ContextMenuItem>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  );
}
