import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  TabHeader,
  type TabHeaderLayout,
} from "@work-system/ui/shell/tab-header";
import {
  EllipsisVerticalIcon,
  InfoIcon,
  LinkIcon,
  PinIcon,
  PinOffIcon,
  RotateCwIcon,
} from "lucide-react";
import { PluginIcon } from "./plugin-icon";
import type { PluginIdentity } from "./plugin-types";

export type PluginTabHeaderProps = {
  layout: TabHeaderLayout;
  plugin: PluginIdentity;
  /**
   * The first line of the thread a Thread screen belongs to (PE-08).
   * Without it the header is a Global screen's, under Custom Apps.
   */
  threadTitle?: string;
  /** Select Custom Apps or open the parent thread from the breadcrumb (PE-08). */
  onOpenParent?: () => void;
  /** The plugin was loaded from a folder on this computer (PA-12). Only its loader sees Dev. */
  dev?: boolean;
  /** The plugin is pinned to the viewer's app list (PE-06). */
  pinned: boolean;
  /** Opens the view again, also ⌘R. */
  onReload?: () => void;
  onOpenDetails?: () => void;
  onCopyLink?: () => void;
  /** Supply this when the viewer can pin the plugin to the app list (PE-09). */
  onPinnedChange?: (pinned: boolean) => void;
};

/** The tab header of a plugin's Global or Thread screen (07 플러그인 화면). */
export function PluginTabHeader({
  layout,
  plugin,
  threadTitle,
  onOpenParent,
  dev = false,
  pinned,
  onReload,
  onOpenDetails,
  onCopyLink,
  onPinnedChange,
}: PluginTabHeaderProps) {
  const more = (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size={layout === "wide" ? "icon-lg" : "icon-sm"}
            aria-label="More"
          />
        }
      >
        <EllipsisVerticalIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuItem onClick={onReload}>
          <RotateCwIcon aria-hidden />
          Reload
          <DropdownMenuShortcut>⌘R</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onOpenDetails}>
          <InfoIcon aria-hidden />
          Plugin details
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onCopyLink}>
          <LinkIcon aria-hidden />
          Copy link
        </DropdownMenuItem>
        {onPinnedChange && (
          <DropdownMenuItem onClick={() => onPinnedChange(!pinned)}>
            {pinned ? <PinOffIcon aria-hidden /> : <PinIcon aria-hidden />}
            {pinned ? "Unpin from app list" : "Pin to app list"}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  return (
    <TabHeader
      layout={layout}
      path={[{ label: threadTitle ?? "Custom Apps", onSelect: onOpenParent }]}
      current={{
        label: plugin.displayName,
        icon: (
          <PluginIcon
            icon={plugin.icon}
            className={layout === "narrow" ? "size-3" : undefined}
          />
        ),
      }}
      badges={
        (dev || layout !== "wide") && (
          <>
            {dev && <Badge variant="secondary">Dev</Badge>}
            {layout !== "wide" && more}
          </>
        )
      }
      actions={layout === "wide" ? more : undefined}
    />
  );
}
