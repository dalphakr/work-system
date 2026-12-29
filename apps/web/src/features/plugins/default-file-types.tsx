import { useMutation, useQueryClient } from "@tanstack/react-query";
import { pluginCommands } from "@work-system/protocol/plugins";
import {
  PluginDetailsEntryPoints,
  PluginDetailsFileTypes,
} from "@work-system/ui/screens/plugin/plugin-details-screen";
import type { ScreenProps } from "../../feature";
import { isIPad } from "../../ipad/platform.ts";
import { catalogKey } from "./catalog-data";
import { FileTypeIcon } from "./installed-app-icon";
import { iPadRequest } from "./ipad-gateway.ts";

type Props = Pick<ScreenProps, "session" | "command"> & {
  homeWarning?: string;
  plugin: ReturnType<typeof pluginCommands.get.output.parse>;
};

type FileType = Props["plugin"]["fileTypes"][number];

export function DefaultFileTypes(props: Props) {
  const { plugin, session, command } = props;
  const client = useQueryClient();
  const allowed =
    session.member.role === "owner" || session.member.role === "admin";
  const change = useMutation({
    mutationFn: (input: Pick<FileType, "extension" | "kind">) =>
      isIPad()
        ? iPadRequest(pluginCommands.defaultExtension, {
            pluginId: plugin.id,
            ...input,
          })
        : command(pluginCommands.defaultExtension, {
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
          icon: <FileTypeIcon session={session} plugin={plugin} type={type} />,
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
