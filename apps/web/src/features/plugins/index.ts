import { AppWindow, Info } from "lucide-react";
import type { Feature } from "../../feature";
import { pluginAppKind } from "./app-address";
import { CustomAppsMenu, PluginDetails } from "./catalog";
import { PendingAppScreen, PluginScreen, viewInstanceKey } from "./view";

export { DefaultPluginPreview } from "./default-preview";
export {
  type DefaultFileViews,
  resolveDefaultFileViews,
} from "./default-views";
export { DevAnswerWidgets } from "./dev-answer-widgets";
export { type FileResource, pluginFileViews } from "./entries";
export { InstalledAnswerWidget } from "./installed-answer-widget";
export { type PluginTarget, pluginLocation } from "./location";
export { PluginSurface } from "./view";
export const feature: Feature = {
  id: "plugins",
  screens: [
    {
      kind: "plugin",
      title: "Plugin",
      icon: AppWindow,
      component: PluginScreen,
      instanceKey: viewInstanceKey,
      keepMounted: true,
    },
    {
      kind: pluginAppKind,
      title: "Plugin",
      icon: AppWindow,
      component: PendingAppScreen,
    },
    {
      kind: "plugin-details",
      title: "Plugin details",
      icon: Info,
      component: PluginDetails,
    },
  ],
  sidebar: [
    {
      id: "custom-apps",
      title: "Custom Apps",
      app: "custom",
      ownHeading: true,
      component: CustomAppsMenu,
    },
  ],
};

export { fileSurfaces } from "./entries";
