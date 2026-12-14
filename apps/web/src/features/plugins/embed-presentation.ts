import type { OpenMenuFrame } from "@work-system/ui/shell/open-menu-items";
import { z } from "zod";

export interface EmbedPresentation {
  displayName?: string;
  name: string;
  header: boolean;
  icon?: string;
  size?: { width?: number; height?: number };
}

export const embedWidgetAction = z.strictObject({
  widgetAction: z.enum([
    "default",
    "new-tab",
    "split",
    "drawer",
    "floating",
    "copy",
    "reload",
    "download",
  ]),
});
export type WidgetAction = z.output<typeof embedWidgetAction>["widgetAction"];
export type WidgetStart = EmbedPresentation & {
  frame: OpenMenuFrame;
  dark: boolean;
};

export type SavedWidgetStart = Pick<WidgetStart, "name" | "frame" | "dark"> & {
  source: string;
};

/** A .canvas or .base file the host previews in the embed frame (P-315). */
export type ProjectDocumentStart = {
  path: string;
  view?: string;
  /** The paths the preview may read: the file and the project's Markdown documents. */
  files: readonly string[];
  dark: boolean;
};
export const projectTextRequest = z.strictObject({
  id: z.int().nonnegative(),
  path: z.string().min(1),
});

/** 07 widget allow state: trusted embed wrapper payload for a device plugin awaiting Allow. */
export type DeviceAllowWidget = {
  name: string;
  displayName: string;
  fileName: string;
  header: boolean;
  frame: OpenMenuFrame;
  dark: boolean;
};
