import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Badge } from "@work-system/ui/components/ui/badge";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@work-system/ui/components/ui/item";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { Switch } from "@work-system/ui/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@work-system/ui/components/ui/table";
import {
  Tabs,
  TabsList,
  TabsTrigger,
} from "@work-system/ui/components/ui/tabs";
import { cn } from "@work-system/ui/lib/utils";
import {
  type PluginRunOn,
  RunOnField,
} from "@work-system/ui/patterns/plugin/plugin-dialogs";
import { PluginIcon } from "@work-system/ui/patterns/plugin/plugin-icon";
import {
  getPluginConnectionStatus,
  type PluginConnection,
  type PluginIdentity,
} from "@work-system/ui/patterns/plugin/plugin-types";
import {
  description,
  row,
} from "@work-system/ui/screens/notifications/settings-row";
import {
  TabHeader,
  type TabHeaderLayout,
} from "@work-system/ui/shell/tab-header";
import {
  CircleAlertIcon,
  CircleArrowUpIcon,
  CircleCheckIcon,
  CircleOffIcon,
  EllipsisVerticalIcon,
  RotateCwIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { type ReactNode, useId, useState } from "react";

/** Where the workspace obtains the plugin (PA-02, PA-16). */
export type PluginDetailsSource =
  | { kind: "included" }
  | { kind: "project"; projectName: string; folderPath: string }
  | { kind: "package"; fileName: string }
  | { kind: "remote"; url: string };

/** The banner plugin admins see. One at a time. */
export type PluginDetailsBanner =
  | { kind: "stopped" }
  | { kind: "update"; version: string }
  | { kind: "update-failed"; reason: string };

/** An entry point (PE-01). File and Preview list their extensions. */
export type PluginEntryPoint =
  | { type: "global" | "thread" }
  | { type: "file" | "preview"; extensions: string[] };

export type PluginDetailsFileType = {
  extension: string;
  kind: "file" | "folder";
  name: string;
  icon?: ReactNode;
  /** Effective workspace default for this extension and kind (CF-05). */
  isDefault: boolean;
};

export type PluginDetailsOverview = {
  entryPoints: PluginEntryPoint[];
  /** PA-04 message supplied for a file type with a confirmed missing Global. */
  homeWarning?: string;
  fileTypes: PluginDetailsFileType[];
  tools: {
    title: string;
    name: string;
    description: string;
    readOnly: boolean;
  }[];
  skills: { name: string; description: string }[];
  /** Domains of connectDomains, resourceDomains, and frameDomains. */
  domains: string[];
  /** The viewer's connection to a remote MCP server that requires OAuth (PX-06). */
  connection?: PluginConnection;
};

export type PluginRelease = {
  id: string;
  version: string;
  source: { kind: "commit"; sha: string } | { kind: "package"; hash: string };
  createdBy: string;
  /** Formatted date, such as Nov 27, 2026. */
  createdAt: string;
  active: boolean;
};

/** A remote server's record of its tool list (PA-08). */
export type PluginRemoteRelease = {
  id: string;
  createdAt: string;
  toolCount: number;
  active: boolean;
};

export type PluginDetailsSettings = {
  /** Plugins with a server. Packages with screens only have none (PK-08). */
  runOn?: PluginRunOn;
  /** Keys of a server plugin's environment variables (PA-05), for plugin admins. */
  secretKeys: string[];
  /** Keys of the viewer's own values of a device plugin (PX-16). */
  memberSecretKeys: string[];
};

type PluginDetailsBase = PluginIdentity & {
  description: string;
  version: string;
  pinned: boolean;
  overview: PluginDetailsOverview;
};

export type BuiltInPluginDetails = PluginDetailsBase & {
  source: { kind: "included" };
  hasHome: true;
  status: "enabled" | "error";
};

export type AddedPluginDetails = PluginDetailsBase & {
  source: Exclude<PluginDetailsSource, { kind: "included" }>;
  addedBy: string;
  addedAt: string;
  hasHome: boolean;
  status: "enabled" | "disabled" | "error";
  releases:
    | { kind: "local"; items: PluginRelease[] }
    | { kind: "remote"; items: PluginRemoteRelease[] };
  settings: PluginDetailsSettings;
  banner?: PluginDetailsBanner;
};

export type PluginDetails = BuiltInPluginDetails | AddedPluginDetails;

function isAddedPlugin(plugin: PluginDetails): plugin is AddedPluginDetails {
  return plugin.source.kind !== "included";
}

export type PluginDetailsSection = "overview" | "releases" | "settings";

export type PluginDetailsContent =
  | { state: "loading" }
  | { state: "error"; onRetry?: () => void }
  /** The plugin doesn't exist or was removed (02 P-09). */
  | { state: "no-access" }
  | { state: "ready"; plugin: PluginDetails };

export type PluginDetailsScreenProps = {
  /** Personal settings for installations that declare display options. */
  displaySettings?: ReactNode;
  packageNotice?: ReactNode;
  devicePermission?: ReactNode;
  sectionNotice?: ReactNode;
  /** wide: main and split tabs. narrow: floating and Drawer tabs. */
  layout?: "wide" | "narrow";
  /** PluginDetailsTabHeader. Left out with no-access. */
  header?: ReactNode;
  content: PluginDetailsContent;
  section: PluginDetailsSection;
  onSectionChange?: (section: PluginDetailsSection) => void;
  /** The viewer added the plugin or is an Owner or Admin (PA-09). */
  canManage?: boolean;
  /** Owners and Admins pick the default plugin of an extension (CF-05). */
  canSetDefault?: boolean;
  onOpen?: () => void;
  onPinnedChange?: (pinned: boolean) => void;
  onOpenSource?: () => void;
  onRestart?: () => void;
  onUpdate?: () => void;
  onSetDefault?: (
    extension: string,
    kind: PluginDetailsFileType["kind"],
  ) => void;
  onConnect?: () => void;
  onDisconnect?: () => void;
  onRestore?: (releaseId: string) => void;
  onUploadNewVersion?: () => void;
  /** Opens the Run on Alert Dialog (PX-12). */
  onRunOnChange?: (runOn: PluginRunOn) => void;
  /** serverPlugins.reason when this server can't run plugin servers (PX-19). */
  serverUnavailableReason?: string;
  /** Opens a field for one environment variable. member: the viewer's own value. */
  onChangeSecret?: (key: string, scope: "plugin" | "member") => void;
  onEnabledChange?: (enabled: boolean) => void;
  enabledPending?: boolean;
  /** Opens the Remove Alert Dialog. */
  onRemove?: () => void;
};

/** The plugin details tab (07 플러그인 상세). */
export function PluginDetailsScreen({
  layout = "wide",
  header,
  content,
  ...props
}: PluginDetailsScreenProps) {
  if (content.state === "no-access") {
    return (
      <div
        data-slot="plugin-details-screen"
        className="flex size-full min-h-0 flex-col"
      >
        <Empty className="min-h-0 flex-1 p-8">
          <EmptyHeader className="max-w-none">
            <EmptyTitle>
              This page doesn't exist or you don't have access.
            </EmptyTitle>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  return (
    <div
      data-slot="plugin-details-screen"
      className="flex size-full min-h-0 flex-col"
    >
      {header}
      <div data-slot="tab-body" className="min-h-0 flex-1 overflow-y-auto">
        <div
          className={cn(
            "mx-auto flex w-full max-w-200 flex-col gap-6 py-6",
            layout === "wide" ? "px-6" : "px-4",
          )}
        >
          {content.state === "loading" && <DetailsSkeleton />}
          {content.state === "error" && (
            <Empty className="p-8">
              <EmptyHeader className="max-w-none">
                <EmptyTitle>Couldn't load plugin details</EmptyTitle>
              </EmptyHeader>
              <EmptyContent>
                <Button variant="outline" onClick={content.onRetry}>
                  <RotateCwIcon data-icon="inline-start" />
                  Try again
                </Button>
              </EmptyContent>
            </Empty>
          )}
          {content.state === "ready" && (
            <ReadyDetails plugin={content.plugin} layout={layout} {...props} />
          )}
        </div>
      </div>
    </div>
  );
}

function ReadyDetails({
  plugin,
  layout,
  section,
  onSectionChange,
  canManage = false,
  canSetDefault = false,
  ...props
}: Omit<PluginDetailsScreenProps, "header" | "content"> & {
  plugin: PluginDetails;
}) {
  const added = isAddedPlugin(plugin) ? plugin : undefined;
  const showsInstallationSettings =
    added && (canManage || added.settings.runOn === "device");
  const sections: { value: PluginDetailsSection; label: string }[] = [
    { value: "overview", label: "Overview" },
  ];
  if (added) sections.push({ value: "releases", label: "Releases" });
  if (props.displaySettings || showsInstallationSettings)
    sections.push({ value: "settings", label: "Settings" });
  const current = sections.some((tab) => tab.value === section)
    ? section
    : "overview";

  return (
    <>
      <DetailsHead plugin={plugin} {...props} />
      {canManage &&
        added?.banner &&
        (added.banner.kind !== "stopped" || added.settings.runOn) && (
          <DetailsBanner plugin={added} banner={added.banner} {...props} />
        )}
      <Tabs
        value={current}
        onValueChange={(value: PluginDetailsSection) =>
          onSectionChange?.(value)
        }
      >
        <TabsList variant="line">
          {sections.map((tab) => (
            <TabsTrigger key={tab.value} value={tab.value}>
              {tab.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {current === "overview" && (
        <OverviewSection
          overview={plugin.overview}
          remote={plugin.source.kind === "remote"}
          enabled={plugin.status !== "disabled"}
          canSetDefault={canSetDefault}
          {...props}
        />
      )}
      {current === "overview" && props.devicePermission}
      {current === "releases" && added && (
        <ReleasesSection plugin={added} canManage={canManage} {...props} />
      )}
      {current === "settings" && props.displaySettings}
      {current === "settings" && added && showsInstallationSettings && (
        <SettingsSection plugin={added} canManage={canManage} {...props} />
      )}
      {props.sectionNotice}
    </>
  );
}

function DetailsHead({
  plugin,
  onOpen,
  onPinnedChange,
  onOpenSource,
}: Pick<
  PluginDetailsScreenProps,
  "onOpen" | "onPinnedChange" | "onOpenSource"
> & { plugin: PluginDetails }) {
  const added = isAddedPlugin(plugin) ? plugin : undefined;
  return (
    <PluginDetailsHeading
      icon={plugin.icon}
      displayName={plugin.displayName}
      description={plugin.description}
      badge={added ? undefined : "Built-in"}
      actions={
        added?.hasHome &&
        added.status !== "disabled" && (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button onClick={onOpen}>Open</Button>
            <Button
              variant="outline"
              onClick={() => onPinnedChange?.(!plugin.pinned)}
            >
              {plugin.pinned ? "Unpin from app list" : "Pin to app list"}
            </Button>
          </div>
        )
      }
    >
      {added ? (
        <>
          <p className="text-sm text-muted-foreground">
            v{added.version} · Added by {added.addedBy} · {added.addedAt}
          </p>
          <SourceLabel source={added.source} onOpenSource={onOpenSource} />
        </>
      ) : (
        <p className="text-sm text-muted-foreground">Built into Work System</p>
      )}
    </PluginDetailsHeading>
  );
}
export function PluginDetailsHeading({
  icon,
  displayName,
  description,
  badge,
  actions,
  children,
}: {
  icon?: ReactNode;
  displayName: string;
  description: string;
  badge?: "Built-in" | "Dev";
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    // The tab width decides the layout: the buttons move below the title under 512px,
    // and the icon moves above the title under 320px, such as a split tab next to an open sidebar.
    <div data-slot="plugin-details-head" className="@container/plugin-head">
      <div className="flex flex-col gap-4 @lg/plugin-head:flex-row @lg/plugin-head:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-4 @xs/plugin-head:flex-row">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
            <PluginIcon icon={icon} className="size-5" />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex items-center gap-2">
              <h1
                title={displayName}
                className="truncate text-heading-3 font-medium"
              >
                {displayName}
              </h1>
              {badge && <Badge variant="secondary">{badge}</Badge>}
            </div>
            <p className="text-sm text-muted-foreground">{description}</p>
            {children}
          </div>
        </div>
        {actions}
      </div>
    </div>
  );
}

/** A project folder links to the folder in Project Files. */
function SourceLabel({
  source,
  onOpenSource,
}: {
  source: AddedPluginDetails["source"];
  onOpenSource?: () => void;
}) {
  if (source.kind === "project") {
    return (
      <Button
        variant="link"
        className="h-auto self-start p-0 font-mono text-xs"
        onClick={onOpenSource}
      >
        {source.projectName} / {source.folderPath}
      </Button>
    );
  }
  return (
    <p className="truncate font-mono text-xs text-muted-foreground">
      {source.kind === "package" ? source.fileName : source.url}
    </p>
  );
}

function DetailsBanner({
  plugin,
  banner,
  onRestart,
  onUpdate,
}: Pick<PluginDetailsScreenProps, "onRestart" | "onUpdate"> & {
  plugin: PluginDetails;
  banner: PluginDetailsBanner;
}) {
  if (banner.kind === "update-failed") {
    return (
      <Alert>
        <TriangleAlertIcon />
        <AlertTitle>
          Couldn't prepare the latest version: {banner.reason}
        </AlertTitle>
      </Alert>
    );
  }
  const stopped = banner.kind === "stopped";
  return (
    <Alert variant={stopped ? "destructive" : "default"}>
      {stopped ? <CircleAlertIcon /> : <CircleArrowUpIcon />}
      <AlertTitle>
        {stopped
          ? `${plugin.displayName} stopped working.`
          : `Version ${banner.version} is available.`}
      </AlertTitle>
      <AlertDescription className="flex gap-2 pt-1">
        <Button
          variant="outline"
          size="xs"
          className="text-foreground"
          onClick={stopped ? onRestart : onUpdate}
        >
          {stopped ? "Restart" : "Update"}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/** A titled group of the details, like a Sidebar Group Label (Base). */
function DetailsGroup({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section data-slot="plugin-details-group" className="flex flex-col gap-1">
      <h2 className="p-2 text-xs font-medium">{title}</h2>
      {children}
    </section>
  );
}

/** Shows the first eight rows, then Show all {n} (07 플러그인 상세, 넘치는 내용). */
function LimitedItems({ rows }: { rows: ReactNode[] }) {
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? rows : rows.slice(0, 8);
  return (
    <ItemGroup className="gap-2">
      {visible}
      {!expanded && rows.length > 8 && (
        <Button
          variant="ghost"
          size="sm"
          className="self-start"
          onClick={() => setExpanded(true)}
        >
          Show all {rows.length}
        </Button>
      )}
    </ItemGroup>
  );
}

const entryPointLabels: Record<PluginEntryPoint["type"], string> = {
  global: "Home",
  thread: "Thread",
  file: "File",
  preview: "Preview",
};

export type PluginDetailsEntryPointsProps = Pick<
  PluginDetailsOverview,
  "homeWarning"
> & {
  entryPoints: readonly PluginEntryPoint[];
};

export function PluginDetailsEntryPoints({
  entryPoints,
  homeWarning,
}: PluginDetailsEntryPointsProps) {
  return (
    <DetailsGroup title="Entry points">
      <ItemGroup className="gap-2">
        {entryPoints.map((entryPoint) => {
          const extensions =
            entryPoint.type === "file" || entryPoint.type === "preview"
              ? entryPoint.extensions
                  .map((extension) => `.${extension}`)
                  .join(", ")
              : "";
          return (
            <Item
              key={`${entryPoint.type}:${extensions}`}
              variant="outline"
              size="sm"
              layout="horizontal"
            >
              <ItemContent>
                <ItemTitle>{entryPointLabels[entryPoint.type]}</ItemTitle>
                {extensions && <ItemDescription>{extensions}</ItemDescription>}
              </ItemContent>
            </Item>
          );
        })}
      </ItemGroup>
      {homeWarning && (
        <p className="px-2 text-sm text-muted-foreground">{homeWarning}</p>
      )}
    </DetailsGroup>
  );
}

export type PluginDetailsFileTypesProps = Pick<
  PluginDetailsScreenProps,
  "onSetDefault"
> & {
  fileTypes: readonly PluginDetailsFileType[];
  entryPoints: readonly PluginEntryPoint[];
  enabled: boolean;
  /** Workspace Owner or Admin, including on built-in installations (CF-05). */
  canSetDefault: boolean;
};

export function PluginDetailsFileTypes({
  fileTypes,
  entryPoints,
  enabled,
  canSetDefault,
  onSetDefault,
}: PluginDetailsFileTypesProps) {
  if (fileTypes.length === 0) return null;
  const fileExtensions = new Set(
    enabled
      ? entryPoints.flatMap((entry) =>
          entry.type === "file" ? entry.extensions : [],
        )
      : [],
  );
  return (
    <DetailsGroup title="File types">
      <ItemGroup className="gap-2">
        {fileTypes.map((type) => (
          <Item
            key={`${type.extension}:${type.kind}`}
            variant="outline"
            size="sm"
          >
            <ItemMedia variant="icon">
              <PluginIcon icon={type.icon} />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>.{type.extension}</ItemTitle>
              <ItemDescription>
                {type.name} · {type.kind === "file" ? "File" : "Folder"}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              {fileExtensions.has(type.extension) &&
                (type.isDefault ? (
                  <Badge variant="secondary">Default</Badge>
                ) : (
                  canSetDefault && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onSetDefault?.(type.extension, type.kind)}
                    >
                      Set as default
                    </Button>
                  )
                ))}
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>
    </DetailsGroup>
  );
}

function OverviewSection({
  overview,
  enabled,
  remote,
  canSetDefault,
  onSetDefault,
  onConnect,
  onDisconnect,
}: Pick<
  PluginDetailsScreenProps,
  "onSetDefault" | "onConnect" | "onDisconnect"
> & {
  overview: PluginDetailsOverview;
  remote: boolean;
  enabled: boolean;
  canSetDefault: boolean;
}) {
  const connection = getPluginConnectionStatus(overview.connection);
  return (
    <div className="flex flex-col gap-4">
      <PluginDetailsEntryPoints
        entryPoints={overview.entryPoints}
        homeWarning={overview.homeWarning}
      />
      <PluginDetailsFileTypes
        fileTypes={overview.fileTypes}
        entryPoints={overview.entryPoints}
        enabled={enabled}
        canSetDefault={canSetDefault}
        onSetDefault={onSetDefault}
      />
      {overview.tools.length > 0 && (
        <DetailsGroup title="Tools">
          <LimitedItems
            rows={overview.tools.map((tool) => (
              <Item key={tool.name} variant="outline" size="sm">
                <ItemContent>
                  <ItemTitle>
                    {tool.title}
                    <span className="font-mono text-xs font-normal text-muted-foreground">
                      {tool.name}
                    </span>
                  </ItemTitle>
                  <ItemDescription>{tool.description}</ItemDescription>
                </ItemContent>
                {tool.readOnly && (
                  <ItemActions>
                    <Badge variant="secondary">Read-only</Badge>
                  </ItemActions>
                )}
              </Item>
            ))}
          />
        </DetailsGroup>
      )}
      {overview.skills.length > 0 && (
        <DetailsGroup title="Skills">
          <ItemGroup className="gap-2">
            {overview.skills.map((skill) => (
              <Item key={skill.name} variant="outline" size="sm">
                <ItemContent>
                  <ItemTitle>{skill.name}</ItemTitle>
                  <ItemDescription>{skill.description}</ItemDescription>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
        </DetailsGroup>
      )}
      {overview.domains.length > 0 && (
        <DetailsGroup title="Network access">
          <LimitedItems
            rows={overview.domains.map((domain) => (
              <Item key={domain} variant="outline" size="sm">
                <ItemContent>
                  <ItemTitle className="font-mono text-xs">{domain}</ItemTitle>
                </ItemContent>
              </Item>
            ))}
          />
        </DetailsGroup>
      )}
      {remote && connection && (
        <DetailsGroup title="Connection">
          <Item variant="outline" size="sm">
            <ItemContent>
              <ItemTitle>{connection.label}</ItemTitle>
            </ItemContent>
            <ItemActions>
              {connection.connected ? (
                <Button variant="ghost" size="sm" onClick={onDisconnect}>
                  Disconnect
                </Button>
              ) : (
                <Button variant="outline" size="sm" onClick={onConnect}>
                  Connect
                </Button>
              )}
            </ItemActions>
          </Item>
        </DetailsGroup>
      )}
    </div>
  );
}

export type PluginRemoteReleasesProps = {
  url: string;
  items: PluginRemoteRelease[];
};

export function PluginRemoteReleases({
  url,
  items,
}: PluginRemoteReleasesProps) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        This plugin is hosted at {url}. The service manages its versions.
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Date</TableHead>
            <TableHead>Tools</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((release) => (
            <TableRow key={release.id}>
              <TableCell>{release.createdAt}</TableCell>
              <TableCell>{release.toolCount}</TableCell>
              <TableCell className="text-right">
                {release.active && <Badge variant="green">Active</Badge>}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function ReleasesSection({
  plugin,
  canManage,
  onRestore,
  onUploadNewVersion,
  packageNotice,
}: Pick<
  PluginDetailsScreenProps,
  "onRestore" | "onUploadNewVersion" | "packageNotice"
> & {
  plugin: AddedPluginDetails;
  canManage: boolean;
}) {
  if (plugin.releases.kind === "remote") {
    const url = plugin.source?.kind === "remote" ? plugin.source.url : "";
    return <PluginRemoteReleases url={url} items={plugin.releases.items} />;
  }

  return (
    <div className="flex flex-col gap-3">
      {plugin.source?.kind === "package" && canManage && (
        <Button
          variant="outline"
          className="self-start"
          onClick={onUploadNewVersion}
        >
          Upload new version
        </Button>
      )}
      {packageNotice}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Version</TableHead>
            <TableHead>Source</TableHead>
            <TableHead>Created by</TableHead>
            <TableHead>Date</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {plugin.releases.items.map((release) => (
            <TableRow key={release.id}>
              <TableCell className="font-medium">v{release.version}</TableCell>
              <TableCell className="font-mono text-xs">
                {formatReleaseSource(release.source)}
              </TableCell>
              <TableCell>{release.createdBy}</TableCell>
              <TableCell>{release.createdAt}</TableCell>
              <TableCell className="text-right">
                {release.active ? (
                  <Badge variant="green">Active</Badge>
                ) : (
                  canManage && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onRestore?.(release.id)}
                    >
                      Restore
                    </Button>
                  )
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function formatReleaseSource(source: PluginRelease["source"]) {
  switch (source.kind) {
    case "commit":
      return source.sha.slice(0, 7);
    case "package":
      return source.hash.slice(0, 12);
  }
}

export type PluginDisplaySettingsProps = {
  options: readonly {
    key: string;
    label: string;
    description: string;
    default: boolean;
  }[];
  values: Readonly<Record<string, boolean>>;
  onChange: (key: string, value: boolean) => void;
};

export function PluginDisplaySettings({
  options,
  values,
  onChange,
}: PluginDisplaySettingsProps) {
  const id = useId();
  return (
    <DetailsGroup title="Your settings">
      <p className={`-mt-2 px-2 pb-1 ${description}`}>
        Applies to your files on this device.
      </p>
      <div className="divide-y overflow-hidden rounded-lg border bg-card text-sm">
        {options.map((option) => (
          <div className={row} key={option.key}>
            <div className="min-w-0 flex-1">
              <p id={`${id}-${option.key}`} className="wrap-anywhere">
                {option.label}
              </p>
              <p id={`${id}-${option.key}-hint`} className={description}>
                {option.description}
              </p>
            </div>
            <Switch
              aria-labelledby={`${id}-${option.key}`}
              aria-describedby={`${id}-${option.key}-hint`}
              checked={values[option.key] ?? option.default}
              onCheckedChange={(value) => onChange(option.key, value)}
            />
          </div>
        ))}
      </div>
    </DetailsGroup>
  );
}

function SettingsSection({
  plugin,
  canManage,
  onRunOnChange,
  serverUnavailableReason,
  onChangeSecret,
  onEnabledChange,
  enabledPending = false,
  onRemove,
}: Pick<
  PluginDetailsScreenProps,
  | "onRunOnChange"
  | "serverUnavailableReason"
  | "onChangeSecret"
  | "onEnabledChange"
  | "enabledPending"
  | "onRemove"
> & {
  plugin: AddedPluginDetails;
  canManage: boolean;
}) {
  const { runOn, secretKeys, memberSecretKeys } = plugin.settings;
  return (
    <div className="flex flex-col gap-6">
      {canManage && runOn && (
        <RunOnField
          value={runOn}
          serverUnavailableReason={serverUnavailableReason}
          onValueChange={(value) => onRunOnChange?.(value)}
        />
      )}
      {canManage && runOn === "server" && secretKeys.length > 0 && (
        <DetailsGroup title="Environment variables">
          <SecretTable
            keys={secretKeys}
            onChange={(key) => onChangeSecret?.(key, "plugin")}
          />
        </DetailsGroup>
      )}
      {runOn === "device" && memberSecretKeys.length > 0 && (
        <DetailsGroup title="Your values">
          <SecretTable
            keys={memberSecretKeys}
            onChange={(key) => onChangeSecret?.(key, "member")}
          />
        </DetailsGroup>
      )}
      {canManage && (
        <div className="flex gap-2 border-t border-border pt-6">
          <Button
            variant="outline"
            disabled={enabledPending}
            aria-busy={enabledPending}
            onClick={() => onEnabledChange?.(plugin.status === "disabled")}
          >
            {enabledPending && <Spinner aria-hidden />}
            {enabledPending
              ? plugin.status === "disabled"
                ? "Enabling…"
                : "Disabling…"
              : plugin.status === "disabled"
                ? "Enable"
                : "Disable"}
          </Button>
          <Button variant="destructive" onClick={onRemove}>
            Remove plugin
          </Button>
        </div>
      )}
    </div>
  );
}

function SecretTable({
  keys,
  onChange,
}: {
  keys: string[];
  onChange: (key: string) => void;
}) {
  return (
    <Table>
      <TableBody>
        {keys.map((key) => (
          <TableRow key={key}>
            <TableCell className="font-mono text-xs">{key}</TableCell>
            <TableCell className="text-muted-foreground">••••••••</TableCell>
            <TableCell className="text-right">
              <Button variant="ghost" size="sm" onClick={() => onChange(key)}>
                Change
              </Button>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function DetailsSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <div className="flex gap-4">
        <Skeleton className="size-10 rounded-lg" />
        <div className="flex flex-1 flex-col gap-2">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-4 w-72 max-w-full" />
          <Skeleton className="h-4 w-56 max-w-full" />
        </div>
      </div>
      <Skeleton className="h-8 w-64" />
      <div className="flex flex-col gap-2">
        {["first", "second", "third"].map((key) => (
          <Skeleton key={key} className="h-14 w-full rounded-lg" />
        ))}
      </div>
    </div>
  );
}

export type PluginDetailsTabHeaderProps = {
  layout: TabHeaderLayout;
  plugin: PluginIdentity;
  /** Built-in packages follow the server release and have no management menu (PA-16). */
  source: PluginDetailsSource["kind"];
  /** True for servers managed by the workspace. */
  hasServer: boolean;
  /** Plugin admins get the more menu. */
  canManage?: boolean;
  status: "enabled" | "disabled" | "error";
  actionPending?: boolean;
  onCheckForUpdates?: () => void;
  onRestart?: () => void;
  onEnabledChange?: (enabled: boolean) => void;
  onRemove?: () => void;
};

/** The tab header of the plugin details, under Custom Apps. */
export function PluginDetailsTabHeader({
  layout,
  plugin,
  source,
  hasServer,
  canManage = false,
  status,
  actionPending = false,
  onCheckForUpdates,
  onRestart,
  onEnabledChange,
  onRemove,
}: PluginDetailsTabHeaderProps) {
  return (
    <TabHeader
      layout={layout}
      path={["Custom Apps"]}
      current={{
        label: plugin.displayName,
        icon: (
          <PluginIcon
            icon={plugin.icon}
            className={layout === "narrow" ? "size-3" : undefined}
          />
        ),
      }}
      actions={
        canManage &&
        source !== "included" && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-lg"
                  aria-label="More"
                  aria-busy={actionPending}
                  disabled={actionPending}
                />
              }
            >
              {actionPending ? (
                <Spinner aria-hidden />
              ) : (
                <EllipsisVerticalIcon />
              )}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem onClick={onCheckForUpdates}>
                <CircleArrowUpIcon aria-hidden />
                Check for updates
              </DropdownMenuItem>
              {hasServer && (
                <DropdownMenuItem onClick={onRestart}>
                  <RotateCwIcon aria-hidden />
                  Restart
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                onClick={() => onEnabledChange?.(status === "disabled")}
              >
                {status === "disabled" ? (
                  <CircleCheckIcon aria-hidden />
                ) : (
                  <CircleOffIcon aria-hidden />
                )}
                {status === "disabled" ? "Enable" : "Disable"}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={onRemove}>
                <Trash2Icon aria-hidden />
                Remove…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )
      }
    />
  );
}
