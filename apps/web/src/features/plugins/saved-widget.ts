import { pluginCommands, widgetLookup } from "@work-system/protocol/plugins";
import { z } from "zod";
import { callCommand } from "../../api.ts";
import { isIPad } from "../../ipad/platform.ts";

export const savedWidgetReleaseChanged =
  "work-system:saved-widget-release-changed";
const attributes = /\s+([a-zA-Z]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gy;
const refSchema = widgetLookup.extend({
  result: z.uuid(),
  plugin: z.string().min(1),
  resource: z.string().startsWith("ui://"),
});
export function savedWidgetReference(markdown: string) {
  const body = /^\s*\{%\s*ws_widget\b([\s\S]*?)\s*\/?%\}\s*$/.exec(
    markdown,
  )?.[1];
  if (!body) return;
  const fields = new Map<string, string>();
  let end = 0;
  for (const match of body.matchAll(attributes)) {
    const [text, key, double, single] = match;
    if (!key || fields.has(key)) return;
    fields.set(key, double ?? single ?? "");
    end += text.length;
  }
  if (end !== body.length) return;
  const parsed = refSchema.safeParse(Object.fromEntries(fields));
  return parsed.success ? parsed.data : undefined;
}

export async function openSavedWidget(
  ref: z.output<typeof refSchema> & { parentViewId?: string },
  signal: AbortSignal,
  rpc = callCommand,
) {
  signal.throwIfAborted();
  if (isIPad()) throw Error("This widget is unavailable on iPad.");
  const view = await rpc(pluginCommands.widget, ref, signal);
  signal.throwIfAborted();
  if (view.id !== ref.result || view.resource.uri !== ref.resource)
    throw Error("The saved result does not match this widget.");
  return view;
}
