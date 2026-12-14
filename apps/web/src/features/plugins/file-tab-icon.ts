import { pluginCommands } from "@work-system/protocol/plugins";
import { callCommand } from "../../api.ts";
import { localCommand } from "../local/client.ts";
import type { PluginItem, PluginView, Source } from "./gateway.ts";

type FileType = Pick<PluginItem["fileTypes"][number], "kind" | "extension">;

/** Capture the type of the release that opened this grant. */
export function openedFileType(
  view: PluginView,
  item: PluginItem | undefined,
): FileType | undefined {
  const file = view.hostContext.file;
  if (view.entrypoint !== "file" || !file) return;
  const extension = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase();
  if (!extension) return;
  const matches =
    item?.id === view.pluginId && item.activeReleaseId === view.releaseId
      ? item.fileTypes.filter((type) => type.extension === extension)
      : undefined;
  const kind =
    "attachmentId" in file
      ? "file"
      : "kind" in file && (file.kind === "file" || file.kind === "folder")
        ? file.kind
        : matches?.length === 1
          ? matches[0]?.kind
          : undefined;
  if (!kind) return;
  if (matches) {
    const type = matches.find((t) => t.kind === kind);
    if (!type || !(type.icon ?? item?.icon)?.toLowerCase().endsWith(".svg"))
      return;
  }
  return { kind, extension };
}

/** The one type this release declares for the path's extension, when that type has an SVG icon. */
export function declaredFileType(
  item: PluginItem,
  path: string | undefined,
): FileType | undefined {
  const extension = /\.([a-z0-9]+)$/i.exec(path ?? "")?.[1]?.toLowerCase();
  const matches = item.fileTypes.filter((type) => type.extension === extension);
  const type = matches.length === 1 ? matches[0] : undefined;
  if (!type || !(type.icon ?? item.icon)?.toLowerCase().endsWith(".svg"))
    return;
  return { kind: type.kind, extension: type.extension };
}

export async function readFileTabIcon(
  source: Source,
  input: ReturnType<typeof pluginCommands.fileTypeIcon.input.parse> & {
    expectedMemberId: string;
  },
  signal: AbortSignal,
) {
  const command = pluginCommands.fileTypeIcon;
  const image =
    source === "dev"
      ? command.output.parse(
          await localCommand("local.plugin.fileTypeIcon", input),
        )
      : await callCommand(command, input, signal);
  signal.throwIfAborted();
  return `data:${image.mimeType};base64,${image.data}`;
}
