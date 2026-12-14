import type { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";
import { pluginBridge } from "@work-system/protocol/plugins";
import { z } from "zod";
import { sameRefOrigin } from "../../pinned-file.ts";
import type { PluginView } from "./gateway";
import type { PluginTarget } from "./location";

const method = "work-system/notifications/page-changed";
export function watchFilePage(
  bridge: Pick<AppBridge, "setNotificationHandler">,
  target: PluginTarget,
  view: PluginView,
  active: () => boolean,
  report: (page: number) => void,
) {
  const file = view.hostContext.file;
  if (
    !file ||
    target.entrypoint !== "file" ||
    view.entrypoint !== "file" ||
    target.pluginId !== view.pluginId
  )
    return;
  if (
    "projectId" in file
      ? file.projectId !== target.projectId ||
        file.path !== target.filePath ||
        file.ref !== target.ref ||
        (target.refOrigin?.kind === "pull" &&
          !sameRefOrigin(file.refOrigin, target.refOrigin))
      : file.attachmentId !== target.attachmentId
  )
    return;
  bridge.setNotificationHandler(
    z.object({ method: z.literal(method), params: pluginBridge[method] }),
    ({ params }) => {
      if (active()) report(params.page);
    },
  );
}
