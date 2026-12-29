import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@work-system/ui/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@work-system/ui/components/ui/tooltip";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import { RuntimeDisconnected } from "@work-system/ui/patterns/files/file-tree-menu";
import type { FilesClient } from "@work-system/ui/patterns/files/files-types";
import {
  OpenMenuItems,
  type OpenMenuTarget,
} from "@work-system/ui/shell/open-menu-items";
import {
  SidebarGroupLabel,
  SidebarItems,
  SidebarItemsSkeleton,
  SidebarMenuItem,
} from "@work-system/ui/shell/sidebar-menu";
import {
  CircleAlertIcon,
  CircleOffIcon,
  EllipsisVerticalIcon,
  FolderOpenIcon,
  InfoIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  PowerIcon,
  Trash2Icon,
} from "lucide-react";
import { createContext, type ReactNode, useContext } from "react";
import { PluginIcon } from "./plugin-icon";
import type { PluginIdentity } from "./plugin-types";

export type BuiltInPackageKey = "markdown" | "media" | "pdf" | "text-editor";

/** Server-verified provenance. A development plugin has its own local runtime ID. */
type CatalogSource =
  | { source: "included"; packageKey?: BuiltInPackageKey }
  | { source: "project" | "package" | "remote" | "dev"; packageKey?: never };

/** A plugin added to the workspace, as the Custom Apps menu shows it. */
export type CustomAppsPlugin = PluginIdentity &
  CatalogSource & {
    /** Stable ID of this installation. PluginIdentity.name is its assigned address. */
    id: string;
    /** Whether the active release has a Global entry point. */
    hasHome: boolean;
    /** Shown with the display name in the row's Tooltip. */
    description: string;
    status: "enabled" | "disabled" | "error";
    /** A newer release passed its checks and waits for Update (PA-06). */
    updateAvailable?: boolean;
    /** Loaded from a folder on this computer in development mode (PA-12). */
    dev?: boolean;
    /** Pinned to the viewer's app list (PE-06). */
    pinned: boolean;
    /** The viewer added the plugin or is an Owner or Admin (PA-09). */
    canManage?: boolean;
  };

/** The tablet shell exposes the included catalog without installation controls. */
export const BuiltInAppsOnly = createContext(false);

export type CustomAppsMenuProps = {
  state: "ready" | "loading" | "error";
  /** Workspace rows, including per-user pins and runtime errors of built-ins when available. */
  plugins: readonly CustomAppsPlugin[];
  /** The plugin the focused frame shows. */
  activePluginId?: string;
  /** Address of the focused plugin for consumers that have only a location. */
  activePluginName?: string;
  /** Load from folder needs the local runtime (PA-12). */
  client: FilesClient;
  onAddPlugin?: () => void;
  onLoadFromFolder?: () => void;
  onRetry?: () => void;
  /** Use the installation ID and its assigned address, including after a name collision (PA-16). */
  onSelect?: (
    name: string,
    destination: "global" | "details",
    id: string,
  ) => void;
  /** Double-click. With preview tabs it keeps the tab open (P-038). */
  onKeep?: (name: string, id: string) => void;
  onOpen?: (name: string, target: OpenMenuTarget, id: string) => void;
  onCopyLink?: (name: string, id: string) => void;
  onPinnedChange?: (name: string, pinned: boolean, id: string) => void;
  onOpenDetails?: (name: string, id: string) => void;
  onEnabledChange?: (name: string, enabled: boolean, id: string) => void;
  /** Opens the Remove Alert Dialog. */
  onRemove?: (name: string, id: string) => void;
};

const byDisplayName = (left: PluginIdentity, right: PluginIdentity) =>
  left.displayName.localeCompare(right.displayName);

export function getCustomAppsCatalog(plugins: readonly CustomAppsPlugin[]) {
  const sorted = [...plugins].sort(byDisplayName);
  return {
    added: sorted.filter((row) => row.source !== "included"),
    builtIn: sorted.filter((row) => row.source === "included"),
  };
}

/** The menu of the Custom Apps app (07 Custom Apps 메뉴). */
export function CustomAppsMenu({
  state,
  plugins,
  activePluginId,
  activePluginName,
  client,
  onAddPlugin,
  onLoadFromFolder,
  onRetry,
  onSelect,
  onKeep,
  onOpen,
  onCopyLink,
  onPinnedChange,
  onOpenDetails,
  onEnabledChange,
  onRemove,
}: CustomAppsMenuProps) {
  const builtInOnly = useContext(BuiltInAppsOnly);
  const catalog = getCustomAppsCatalog(plugins);
  const hasBuiltIns = catalog.builtIn.length > 0;
  const disconnected = client === "runtime-disconnected";
  const loadFromFolder = onLoadFromFolder && (
    <DropdownMenuItem disabled={disconnected} onClick={onLoadFromFolder}>
      <FolderOpenIcon aria-hidden />
      Load from folder…
    </DropdownMenuItem>
  );
  const activeId =
    activePluginId ?? plugins.find((row) => row.name === activePluginName)?.id;

  function renderRow(plugin: CustomAppsPlugin) {
    const builtIn = plugin.source === "included";
    const opensGlobal =
      builtIn || (plugin.hasHome && plugin.status !== "disabled");
    return (
      <PluginRow
        key={plugin.id}
        plugin={plugin}
        active={plugin.id === activeId}
        badge={builtIn ? undefined : statusBadge(plugin)}
        onSelect={() =>
          onSelect?.(plugin.name, opensGlobal ? "global" : "details", plugin.id)
        }
        onKeep={() => onKeep?.(plugin.name, plugin.id)}
        menu={
          <>
            <OpenMenuItems
              frame="sidebar"
              onOpen={(target) => onOpen?.(plugin.name, target, plugin.id)}
              onCopyLink={() => onCopyLink?.(plugin.name, plugin.id)}
            />
            <ContextMenuSeparator />
            {opensGlobal && (
              <ContextMenuItem
                onClick={() =>
                  onPinnedChange?.(plugin.name, !plugin.pinned, plugin.id)
                }
              >
                {plugin.pinned ? (
                  <PinOffIcon aria-hidden />
                ) : (
                  <PinIcon aria-hidden />
                )}
                {plugin.pinned ? "Unpin from app list" : "Pin to app list"}
              </ContextMenuItem>
            )}
            <ContextMenuItem
              onClick={() => onOpenDetails?.(plugin.name, plugin.id)}
            >
              <InfoIcon aria-hidden />
              Plugin details
            </ContextMenuItem>
            {!builtIn && plugin.canManage && (
              <>
                <ContextMenuItem
                  onClick={() =>
                    onEnabledChange?.(
                      plugin.name,
                      plugin.status === "disabled",
                      plugin.id,
                    )
                  }
                >
                  {plugin.status === "disabled" ? (
                    <PowerIcon aria-hidden />
                  ) : (
                    <CircleOffIcon aria-hidden />
                  )}
                  {plugin.status === "disabled" ? "Enable" : "Disable"}
                </ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem
                  variant="destructive"
                  onClick={() => onRemove?.(plugin.name, plugin.id)}
                >
                  <Trash2Icon aria-hidden />
                  Remove…
                </ContextMenuItem>
              </>
            )}
          </>
        }
      />
    );
  }

  return (
    <>
      {(!builtInOnly || state === "error") && (
        <SidebarItems>
          {!builtInOnly && (
            <SidebarGroupLabel
              type="base"
              label="Apps"
              menu={{
                label: "Add to Apps",
                items: (
                  <>
                    <DropdownMenuItem
                      disabled={!onAddPlugin}
                      onClick={onAddPlugin}
                    >
                      <PlusIcon aria-hidden />
                      Add plugin…
                    </DropdownMenuItem>
                    {loadFromFolder && disconnected ? (
                      <RuntimeDisconnected>
                        {loadFromFolder}
                      </RuntimeDisconnected>
                    ) : (
                      loadFromFolder
                    )}
                  </>
                ),
              }}
            />
          )}
          {state === "loading" && (
            <div className="flex min-h-33.75 flex-col gap-0.5">
              <SidebarItemsSkeleton count={hasBuiltIns ? 4 : 1} />
            </div>
          )}
          {state === "error" && (
            <div className="min-h-33.75 px-2">
              <Alert variant="destructive">
                <CircleAlertIcon aria-hidden />
                <AlertTitle>Couldn't load plugins.</AlertTitle>
                {onRetry && (
                  <AlertDescription className="mt-2">
                    <RetryButton
                      className="text-foreground"
                      size="xs"
                      onClick={onRetry}
                    />
                  </AlertDescription>
                )}
              </Alert>
            </div>
          )}
          {state === "ready" && catalog.added.length === 0 && (
            <Empty className="min-h-33.75 gap-3 p-4">
              <EmptyHeader className="gap-1">
                <EmptyTitle>No plugins added yet</EmptyTitle>
                <EmptyDescription className="text-xs/relaxed">
                  Add a plugin from a project folder, a package, or an MCP
                  server.
                </EmptyDescription>
              </EmptyHeader>
              <Button
                data-add-plugin=""
                variant="outline"
                size="sm"
                disabled={!onAddPlugin}
                onClick={onAddPlugin}
              >
                <PlusIcon data-icon="inline-start" />
                Add plugin
              </Button>
            </Empty>
          )}
          {state === "ready" && catalog.added.map(renderRow)}
        </SidebarItems>
      )}
      {(hasBuiltIns ||
        state === "loading" ||
        (builtInOnly && state === "ready")) && (
        <SidebarItems>
          <SidebarGroupLabel type="base" label="Built-in" />
          {hasBuiltIns ? (
            catalog.builtIn.map(renderRow)
          ) : state === "ready" ? (
            <Empty>
              <EmptyTitle>No built-in apps available</EmptyTitle>
            </Empty>
          ) : (
            <SidebarItemsSkeleton count={3} />
          )}
        </SidebarItems>
      )}
    </>
  );
}

/** One status Badge, the first that applies (07 Custom Apps 메뉴). */
function statusBadge(plugin: CustomAppsPlugin) {
  if (plugin.status === "error") {
    return <Badge variant="destructive">Error</Badge>;
  }
  if (plugin.canManage && plugin.status === "disabled") {
    return <Badge variant="secondary">Disabled</Badge>;
  }
  if (plugin.canManage && plugin.updateAvailable) {
    return <Badge variant="secondary">Update</Badge>;
  }
  if (plugin.source === "dev" || plugin.dev) {
    return <Badge variant="secondary">Dev</Badge>;
  }
  return undefined;
}

/** A plugin row with its Tooltip and right-click menu. */
function PluginRow({
  plugin,
  active,
  badge,
  onSelect,
  onKeep,
  menu,
}: {
  plugin: CustomAppsPlugin;
  active: boolean;
  badge?: ReactNode;
  onSelect: () => void;
  onKeep: () => void;
  /** ContextMenuItem rows. */
  menu: ReactNode;
}) {
  const tablet = useContext(BuiltInAppsOnly);
  const row = (
    <ContextMenu>
      <ContextMenuTrigger
        data-slot="custom-apps-item"
        className={tablet ? "min-w-0 flex-1" : "w-full"}
      >
        <Tooltip>
          <TooltipTrigger render={<div />}>
            <SidebarMenuItem
              label={plugin.displayName}
              icon={<PluginIcon icon={plugin.icon} />}
              active={active}
              badge={badge}
              dimmed={
                plugin.source !== "included" && plugin.status === "disabled"
              }
              onSelect={onSelect}
              onKeep={onKeep}
            />
          </TooltipTrigger>
          <TooltipContent side="right" className="flex-col items-start gap-0.5">
            <span className="font-medium">{plugin.displayName}</span>
            <span className="text-background/70">{plugin.description}</span>
          </TooltipContent>
        </Tooltip>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-56">{menu}</ContextMenuContent>
    </ContextMenu>
  );
  if (!tablet) return row;
  return (
    <div
      data-slot="built-in-app-row"
      className="mx-1 flex min-w-0 items-center rounded-lg"
    >
      {row}
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={`Actions for ${plugin.displayName}`}
          render={
            <Button
              variant="ghost"
              size="icon"
              className="size-11 text-muted-foreground"
            />
          }
        >
          <EllipsisVerticalIcon />
        </DropdownMenuTrigger>
        <ContextMenuContent className="w-56">{menu}</ContextMenuContent>
      </DropdownMenu>
    </div>
  );
}
