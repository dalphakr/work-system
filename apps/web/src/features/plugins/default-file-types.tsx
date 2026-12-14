import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { pluginCommands } from "@work-system/protocol/plugins";
import {
  PluginDetailsEntryPoints,
  PluginDetailsFileTypes,
} from "@work-system/ui/screens/plugin/plugin-details-screen";
import { Puzzle } from "lucide-react";
import type { ScreenProps } from "../../feature";
import { catalogKey } from "./catalog-data";

type Props = Pick<ScreenProps, "session" | "command"> & {
  homeWarning?: string;
  plugin: ReturnType<typeof pluginCommands.get.output.parse>;
};
type FileType = Props["plugin"]["fileTypes"][number];

function InstalledTypeIcon({
  session,
  command,
  plugin,
  type,
}: Props & { type: FileType }) {
  const { kind, extension } = type;
  const { id: pluginId, activeReleaseId: releaseId } = plugin;
  const icon = useQuery({
    queryKey: [
      "file-type-icon",
      "installed",
      session.workspace.id,
      session.member.id,
      pluginId,
      releaseId,
      kind,
      extension,
    ],
    queryFn: ({ signal }) =>
      command(
        pluginCommands.fileTypeIcon,
        {
          pluginId,
          releaseId,
          kind,
          extension,
          expectedMemberId: session.member.id,
        },
        signal,
      ),
    staleTime: Infinity,
  });
  return icon.data ? (
    <img alt="" src={`data:image/svg+xml;base64,${icon.data.data}`} />
  ) : (
    <Puzzle />
  );
}

export function DefaultFileTypes(props: Props) {
  const { plugin, session, command } = props;
  const client = useQueryClient();
  const allowed =
    session.member.role === "owner" || session.member.role === "admin";
  const change = useMutation({
    mutationFn: (input: Pick<FileType, "extension" | "kind">) =>
      command(pluginCommands.defaultExtension, {
        pluginId: plugin.id,
        ...input,
      }),
    onSuccess: () =>
      client.invalidateQueries({ queryKey: catalogKey(session) }),
  });
  if (!plugin.fileTypes.length) return null;
  return (
    <section aria-label="Overview" className="grid gap-2">
      <h2 className="font-semibold">Overview</h2>
      <PluginDetailsEntryPoints
        entryPoints={plugin.entrypoints}
        homeWarning={props.homeWarning}
      />
      <PluginDetailsFileTypes
        fileTypes={plugin.fileTypes.map((type) => ({
          extension: type.extension,
          kind: type.kind,
          name: type.name,
          isDefault: type.isDefault,
          icon:
            plugin.status !== "disabled" &&
            (type.icon ?? plugin.icon)?.toLowerCase().endsWith(".svg") ? (
              <InstalledTypeIcon {...props} type={type} />
            ) : undefined,
        }))}
        entryPoints={plugin.entrypoints}
        enabled={plugin.status !== "disabled"}
        canSetDefault={allowed && !change.isPending}
        onSetDefault={(extension, kind) => {
          if (allowed && !change.isPending) change.mutate({ extension, kind });
        }}
      />
      {change.error && <p role="alert">{change.error.message}</p>}
    </section>
  );
}
