import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { CheckIcon, LayoutGridIcon, RotateCwIcon } from "lucide-react";
import { PluginIcon } from "./plugin-icon";
import type { PluginIdentity } from "./plugin-types";

/** An eligible plugin File screen for this resource (CF-05). */
export type OpenWithView = {
  kind: "plugin";
  /** Workspace installation ID, including for built-in plugins. */
  id: string;
  plugin: PluginIdentity;
};

export type OpenWithOptions = {
  /** Eligible File registrations in installation order, after the host matches extension, kind and folder template. A File load error does not disqualify an installation. */
  views: readonly OpenWithView[];
  /** The saved view of this frame. Omit for a tree target outside the current frame. */
  currentViewId?: string;
  /** The designated view. Without an eligible designation the earliest eligible installation is the default. */
  defaultViewId?: string;
  /** Requests this installation for this frame. The host checks access and resolves pending edits before committing the switch (PE-11). */
  onOpenWith?: (viewId: string) => void;
};

export type OpenWithMenuProps = OpenWithOptions & {
  menu: "dropdown" | "context";
  /** Group the submenu above attachment actions only when it is visible. */
  separatorAfter?: boolean;
};

/** Initial choice for a new frame. An already-open frame keeps its own view (PE-11). */
export function defaultOpenWithView(
  views: readonly OpenWithView[],
  defaultViewId?: string,
) {
  return views.find((view) => view.id === defaultViewId) ?? views[0];
}

const menuParts = {
  dropdown: {
    Sub: DropdownMenuSub,
    SubTrigger: DropdownMenuSubTrigger,
    SubContent: DropdownMenuSubContent,
    Item: DropdownMenuItem,
    Separator: DropdownMenuSeparator,
  },
  context: {
    Sub: ContextMenuSub,
    SubTrigger: ContextMenuSubTrigger,
    SubContent: ContextMenuSubContent,
    Item: ContextMenuItem,
    Separator: ContextMenuSeparator,
  },
};

/**
 * The Open with submenu of a file (07 Open with 메뉴, CF-05). A file with a
 * single view has no submenu, so the menu renders nothing.
 */
export function OpenWithMenu({
  menu,
  views,
  currentViewId,
  defaultViewId,
  separatorAfter = false,
  onOpenWith,
}: OpenWithMenuProps) {
  const { Sub, SubTrigger, SubContent, Item, Separator } = menuParts[menu];
  const defaultView = defaultOpenWithView(views, defaultViewId);
  if (!defaultView || views.length < 2) return null;
  const remaining = views.filter((view) => view.id !== defaultView.id);
  remaining.sort((left, right) =>
    left.plugin.displayName.localeCompare(right.plugin.displayName),
  );

  return (
    <>
      <Sub>
        <SubTrigger>
          <LayoutGridIcon aria-hidden />
          Open with
        </SubTrigger>
        <SubContent className="w-56">
          {[defaultView, ...remaining].map((view) => (
            <Item key={view.id} onClick={() => onOpenWith?.(view.id)}>
              <PluginIcon icon={view.plugin.icon} />
              <span className="min-w-0 flex-1">
                <span className="block truncate">
                  {view.plugin.displayName}
                </span>
                {views.some(
                  (other) =>
                    other.id !== view.id &&
                    other.plugin.displayName === view.plugin.displayName,
                ) && (
                  <span
                    className="block truncate text-xs text-muted-foreground"
                    title={`app://${view.plugin.name}`}
                  >
                    app://{view.plugin.name}
                  </span>
                )}
              </span>
              {view.id === defaultView.id && (
                <span className="text-muted-foreground">Default</span>
              )}
              <span className="flex size-4 shrink-0 items-center justify-center">
                {view.id === currentViewId && (
                  <CheckIcon role="img" aria-label="Current" />
                )}
              </span>
            </Item>
          ))}
        </SubContent>
      </Sub>
      {separatorAfter && <Separator />}
    </>
  );
}

export type PluginFileMenuItemsProps = {
  /** The file's views. Leave it out when only the plugin opens the file. */
  openWith?: OpenWithOptions;
  /** Opens the plugin view again, also ⌘R. */
  onReload?: () => void;
};

/**
 * What a file tab with a plugin view adds above the file items of its more
 * menu (07 파일 탭의 플러그인 화면). Pass it as FileTabHeader's menuItems.
 */
export function PluginFileMenuItems({
  openWith,
  onReload,
}: PluginFileMenuItemsProps) {
  return (
    <>
      {openWith && <OpenWithMenu menu="dropdown" {...openWith} />}
      <DropdownMenuItem onClick={onReload}>
        <RotateCwIcon aria-hidden />
        Reload
        <DropdownMenuShortcut>⌘R</DropdownMenuShortcut>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  );
}
