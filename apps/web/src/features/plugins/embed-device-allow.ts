import type { ScreenLocation } from "../../feature.ts";
import type { PreparedEmbed } from "./embed-lease.ts";
import {
  type DeviceAllowWidget,
  embedWidgetAction,
  type WidgetAction,
  type WidgetStart,
} from "./embed-presentation.ts";
import type { DeviceAllowEmbed } from "./file-embed.ts";
import { pluginLocation } from "./location.ts";

export interface DeviceAllowHost {
  widgetFrame: WidgetStart["frame"];
  dark: () => boolean;
  visible: () => boolean;
  subscribe: (listener: () => void) => () => void;
  sizeChanged: (height: number) => void;
  openWidgetFile: (
    location: ScreenLocation,
    action: Exclude<WidgetAction, "reload" | "download">,
  ) => void;
  reviewDevicePermission?: (
    input: {
      pluginId: string;
      displayName: string;
      memberId: string;
    },
    signal: AbortSignal,
  ) => Promise<boolean>;
}

/**
 * 07 widget allow state: mounts the trusted allow-state widget and runs the
 * host permission review dialog when Review is clicked, reloading on Allow.
 */
export function deviceAllowEmbed(
  allow: DeviceAllowEmbed,
  host: DeviceAllowHost,
): PreparedEmbed {
  const place = pluginLocation(allow.file, allow.fileName);
  const listen = new AbortController();
  let unwatch = () => {};
  let reviewAttempt: AbortController | undefined;
  return {
    mount(_, port, reload) {
      const update = () => {
        const shown = host.visible() && !listen.signal.aborted;
        if (!shown) reviewAttempt?.abort();
        port.postMessage({ hidden: !shown });
      };
      unwatch = host.subscribe(update);
      update();
      const payload: DeviceAllowWidget = {
        name: allow.pluginName,
        displayName: allow.displayName,
        fileName: allow.fileName,
        header: allow.header,
        frame: host.widgetFrame,
        dark: host.dark(),
      };
      port.postMessage({ deviceAllow: payload });
      port.addEventListener(
        "message",
        ({ data }) => {
          if (!host.visible() || listen.signal.aborted) return;
          if (Number.isFinite(data?.widgetHeight) && data.widgetHeight > 0) {
            host.sizeChanged(data.widgetHeight);
            return;
          }
          if (data?.reviewDevicePermission === true) {
            if (reviewAttempt || !host.reviewDevicePermission) return;
            const attempt = new AbortController();
            reviewAttempt = attempt;
            const reviewSignal = AbortSignal.any([
              listen.signal,
              attempt.signal,
            ]);
            void host
              .reviewDevicePermission(
                {
                  pluginId: allow.pluginId,
                  displayName: allow.displayName,
                  memberId: allow.memberId,
                },
                reviewSignal,
              )
              .then(
                (allowed) => {
                  if (
                    allowed &&
                    !reviewSignal.aborted &&
                    host.visible() &&
                    !listen.signal.aborted
                  )
                    reload();
                },
                () => {},
              )
              .finally(() => {
                if (reviewAttempt === attempt) reviewAttempt = undefined;
              });
            return;
          }
          const action = embedWidgetAction.safeParse(data);
          if (
            action.success &&
            action.data.widgetAction !== "download" &&
            action.data.widgetAction !== "reload"
          )
            host.openWidgetFile(place, action.data.widgetAction);
        },
        { signal: listen.signal },
      );
    },
    close() {
      reviewAttempt?.abort();
      listen.abort();
      unwatch();
    },
  };
}
