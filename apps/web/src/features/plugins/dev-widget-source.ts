import { pluginCommands } from "@work-system/protocol/plugins";
import { z } from "zod";
import { isIPad } from "../../ipad/platform.ts";
import { localCommand } from "../local/client.ts";

const id = z.string().min(1);
export const devWidget = z.object({
  id: z.uuid(),
  pluginId: z.uuid(),
  releaseId: z.uuid(),
  pluginName: id,
  toolName: id,
  resource: z.string().startsWith("ui://"),
});
const list = z.object({ widgets: z.array(devWidget) });
const payload = pluginCommands.widget.output.extend({
  pluginName: devWidget.shape.pluginName,
  toolName: devWidget.shape.toolName,
});
export type DevWidget = z.output<typeof devWidget>;
export type AnswerScope = {
  threadId: string;
  answerId: string;
  expectedMemberId: string;
};
export async function listDevWidgets(
  scope: AnswerScope,
  signal: AbortSignal,
  rpc = localCommand,
) {
  if (isIPad()) return [];
  const reply = await rpc("local.plugin.listDevWidgets", scope);
  signal.throwIfAborted();
  return list.parse(reply).widgets;
}
export async function openDevWidget(
  scope: AnswerScope,
  widget: DevWidget,
  signal: AbortSignal,
  rpc = localCommand,
) {
  signal.throwIfAborted();
  if (isIPad()) throw Error("This widget is unavailable on iPad.");
  const reply = await rpc("local.plugin.openDevWidget", {
    ...scope,
    id: widget.id,
  });
  signal.throwIfAborted();
  const opened = payload.parse(reply);
  if (
    opened.id !== widget.id ||
    opened.pluginId !== widget.pluginId ||
    opened.releaseId !== widget.releaseId ||
    opened.toolName !== widget.toolName ||
    opened.pluginName !== widget.pluginName ||
    opened.resource.uri !== widget.resource
  )
    throw Error("The device widget is no longer available.");
  return opened;
}
