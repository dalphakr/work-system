import { useQuery } from "@tanstack/react-query";
import { pluginCommands } from "@work-system/protocol/plugins";
import { FileIcon } from "@work-system/ui/patterns/files/file-icon";
import { PluginIcon } from "@work-system/ui/patterns/plugin/plugin-icon";
import { Puzzle } from "lucide-react";
import type { ReactNode } from "react";
import { callCommand } from "../../api";
import type { ScreenLocation, Session } from "../../feature";
import { fileAddressOf } from "../../file-route";
import { isIPad } from "../../ipad/platform.ts";
import type { FileTypeChoice } from "../local/dev-file-types";
import { fileViewer } from "../local/file-opening";
import { catalogKey, useInstalledCatalog } from "./catalog-data";
import { projectTypesQuery } from "./file-handlers";
import {
  defaultFileIcons,
  fileIconPath,
  readFileTabIcon,
} from "./file-tab-icon";
import type { PluginItem, Source } from "./gateway";
import { iPadRequest } from "./ipad-gateway.ts";
import { decodePlugin } from "./location";
import { PluginImage } from "./plugin-image";

type IconProps = {
  session: Session;
  plugin: PluginItem;
  fallback?: ReactNode;
  tab?: boolean;
};

function InstallationImage({ session, plugin, fallback, tab }: IconProps) {
  const { id: pluginId, activeReleaseId: releaseId } = plugin;
  const image = useQuery({
    queryKey: [...catalogKey(session), "app-icon", pluginId, releaseId],
    queryFn: ({ signal }) => {
      const input = {
        pluginId,
        releaseId,
        expectedMemberId: session.member.id,
      };
      return isIPad()
        ? iPadRequest(pluginCommands.installationIcon, input, signal)
        : callCommand(pluginCommands.installationIcon, input, signal);
    },
    staleTime: Infinity,
  });
  return image.isSuccess && image.data ? (
    <PluginImage
      tab={tab}
      src={`data:${image.data.mimeType};base64,${image.data.data}`}
      fallback={fallback}
    />
  ) : (
    fallback
  );
}

export function AppIcon({ plugin, session }: IconProps) {
  if (plugin.status !== "disabled" && plugin.icon)
    return (
      <InstallationImage
        session={session}
        plugin={plugin}
        fallback={<Puzzle className="size-4 shrink-0" />}
      />
    );
  const first = plugin.fileTypes[0];
  return plugin.builtIn && first ? (
    <FileIcon path={`file.${first.extension}`} />
  ) : (
    <Puzzle className="size-4 shrink-0" />
  );
}

export function InstalledAppIcon({
  pluginId,
  session,
}: {
  pluginId: string;
  session: Session;
}) {
  const catalog = useInstalledCatalog(session);
  const plugin = catalog.isSuccess
    ? catalog.data.find((item) => item.id === pluginId)
    : undefined;
  return (
    <PluginIcon
      icon={plugin && <AppIcon plugin={plugin} session={session} />}
    />
  );
}

type Type = Pick<FileTypeChoice, "kind" | "extension">;
function TypeImage({
  session,
  plugin,
  source,
  type: { kind, extension },
  fallback,
  tab,
}: IconProps & { type: Type; source: Source }) {
  const { id: pluginId, activeReleaseId: releaseId } = plugin;
  const icon = useQuery({
    queryKey: [
      "file-type-icon",
      source,
      session.workspace.id,
      session.member.id,
      pluginId,
      releaseId,
      kind,
      extension,
    ],
    staleTime: Infinity,
    queryFn: ({ signal }) =>
      readFileTabIcon(
        source,
        {
          pluginId,
          releaseId,
          kind,
          extension,
          expectedMemberId: session.member.id,
        },
        signal,
      ),
  });
  return icon.isSuccess ? (
    <PluginImage src={icon.data} tab={tab} fallback={fallback} />
  ) : (
    fallback
  );
}

// Reuse the installation image when several types declare the very same
// asset. Open views still read their own release through the view grant.
export function FileTypeIcon({
  session,
  plugin,
  type,
  source = "installed",
  path,
  tab,
}: {
  session: Session;
  plugin?: PluginItem;
  type: Type;
  source?: Source;
  path?: string;
  tab?: boolean;
}) {
  const fallback =
    type.kind === "file" ? (
      <FileIcon path={path ?? `file.${type.extension}`} />
    ) : (
      <Puzzle className="size-4 shrink-0" />
    );
  if (!plugin || plugin.status === "disabled") return fallback;
  const declaration = plugin.fileTypes.find(
    (t) => t.kind === type.kind && t.extension === type.extension,
  );
  const asset = declaration && fileIconPath(plugin, declaration);
  if (!asset) return fallback;
  if (source === "installed" && asset === plugin.icon)
    return (
      <InstallationImage
        session={session}
        plugin={plugin}
        tab={tab}
        fallback={fallback}
      />
    );
  return (
    <TypeImage
      session={session}
      plugin={plugin}
      source={source}
      type={type}
      tab={tab}
      fallback={fallback}
    />
  );
}

export function OpenWithIcon({
  session,
  type,
}: {
  session: Session;
  type: FileTypeChoice;
}) {
  const catalog = useInstalledCatalog(session, !type.dev);
  const plugin =
    type.dev ??
    (catalog.isSuccess &&
      catalog.data.find(
        (p) => p.id === type.pluginId && p.activeReleaseId === type.releaseId,
      ));
  if (!plugin) return <Puzzle className="size-4 shrink-0" />;
  if (!type.dev && (plugin.icon || plugin.builtIn))
    return <AppIcon session={session} plugin={plugin} />;
  return (
    <FileTypeIcon
      session={session}
      plugin={plugin}
      type={type}
      source={type.dev ? "dev" : "installed"}
    />
  );
}

// A restored background tab has no view grant yet. Never open the document
// for artwork or retain a previous grant's bytes after the view is gone.
export function RestoredFileTabIcon({
  location,
  session,
  installed,
}: {
  location: ScreenLocation;
  session: Session;
  installed: readonly PluginItem[];
}) {
  const target = decodePlugin(location);
  const address =
    location.kind === "file" && !fileViewer(location)
      ? fileAddressOf(location)
      : undefined;
  const path = target?.filePath ?? address?.path ?? location.title ?? "";
  const fallback = <FileIcon path={path} />;
  if (address)
    return (
      <DefaultTabIcon
        session={session}
        installed={installed}
        projectId={address.projectId}
        path={path}
      />
    );
  if (
    target?.source !== "installed" ||
    target.entrypoint !== "file" ||
    target.modal
  )
    return fallback;
  const plugin = installed.find((item) => item.id === target.pluginId);
  if (plugin?.status !== "enabled") return fallback;
  const extension = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
  const matches = plugin.fileTypes.filter(
    (t) =>
      t.extension === extension && (!target.attachmentId || t.kind === "file"),
  );
  const type = matches[0];
  // The saved location has no kind. A shared extension is unambiguous
  // only if both declarations show the same image.
  if (
    !type ||
    matches.some(
      (other) => fileIconPath(plugin, other) !== fileIconPath(plugin, type),
    )
  )
    return fallback;
  return (
    <FileTypeIcon
      session={session}
      plugin={plugin}
      type={type}
      path={path}
      tab
    />
  );
}

function DefaultTabIcon({
  session,
  installed,
  projectId,
  path,
}: {
  session: Session;
  installed: readonly PluginItem[];
  projectId: string;
  path: string;
}) {
  const types = useQuery(
    projectTypesQuery(session.workspace.id, session.member.id, projectId),
  );
  const type = types.isSuccess && defaultFileIcons(types.data.types)(path);
  const plugin =
    type &&
    installed.find(
      (item) =>
        item.status === "enabled" &&
        item.id === type.pluginId &&
        item.activeReleaseId === type.releaseId,
    );
  return type && plugin ? (
    <FileTypeIcon
      session={session}
      plugin={plugin}
      type={type}
      path={path}
      tab
    />
  ) : (
    <FileIcon path={path} />
  );
}
