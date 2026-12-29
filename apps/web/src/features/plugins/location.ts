import { pluginOpenInput } from "@work-system/protocol/plugins";
import { relativeFilePath } from "@work-system/protocol/projects";
import { z } from "zod";
import type { ScreenLocation } from "../../feature";
import { isIPad } from "../../ipad/platform.ts";

const id = z.string().min(1).max(256);
export const pluginTarget = z
  .object({
    source: z.enum(["installed", "dev"]).default("installed"),
    pluginId: id,
    entrypoint: z.enum(["global", "thread", "file", "preview"]),
    path: z.string().startsWith("/").max(2048).optional(),
    threadId: id.optional(),
    attachmentId: z.uuid().optional(),
    projectId: id.optional(),
    fileSource: z.enum(["remote", "local"]).optional(),
    filePath: relativeFilePath.optional(),
    lines: pluginOpenInput.shape.lines,
    heading: pluginOpenInput.shape.heading,
    block: pluginOpenInput.shape.block,
    page: pluginOpenInput.shape.page,
    ref: pluginOpenInput.shape.ref,
    refOrigin: pluginOpenInput.shape.refOrigin,
    modal: pluginOpenInput.shape.modal,
  })
  .superRefine((target, ctx) => {
    if (target.refOrigin && !target.ref)
      ctx.addIssue({
        code: "custom",
        message: "A file origin requires a commit.",
      });
    if (
      target.attachmentId &&
      (!["file", "preview"].includes(target.entrypoint) ||
        target.filePath ||
        target.projectId ||
        target.fileSource ||
        target.threadId ||
        target.ref)
    )
      ctx.addIssue({
        code: "custom",
        message: "An attachment opens independently of a project file.",
      });
    if (target.entrypoint === "thread" && !target.threadId)
      ctx.addIssue({ code: "custom", message: "A thread is required." });
    if (
      ["file", "preview"].includes(target.entrypoint) &&
      !target.attachmentId &&
      (!target.filePath || !target.projectId)
    )
      ctx.addIssue({
        code: "custom",
        message: "A project and file are required.",
      });
  });
export type PluginTarget = z.output<typeof pluginTarget>;
const detailId = z.tuple([z.enum(["dev", "installed"]), z.string()]);

export function decodePluginDetails(location: ScreenLocation) {
  if (location.kind !== "plugin-details" || !location.id) return;
  try {
    const details = detailId.safeParse(JSON.parse(location.id)).data;
    if (isIPad() && details?.[0] !== "installed") return;
    return details;
  } catch {
    return;
  }
}

export function installedAppVisitId(location: ScreenLocation) {
  const details = decodePluginDetails(location);
  if (details?.[0] === "installed") return details[1];
  const target = decodePlugin(location);
  if (
    target?.source === "installed" &&
    (target.entrypoint === "global" || target.entrypoint === "thread")
  )
    return target.pluginId;
}

export function pluginLocation(
  target: z.input<typeof pluginTarget>,
  title?: string,
): ScreenLocation {
  return {
    kind: "plugin",
    id: JSON.stringify(pluginTarget.parse(target)),
    title,
  };
}
export function decodePlugin(
  location: ScreenLocation,
): PluginTarget | undefined {
  if (location.kind !== "plugin" || !location.id) return;
  try {
    const target = pluginTarget.safeParse(JSON.parse(location.id)).data;
    if (
      isIPad() &&
      (target?.source !== "installed" ||
        target.modal ||
        target.threadId ||
        target.entrypoint === "thread" ||
        (target.path && target.path !== "/"))
    )
      return;
    return target;
  } catch {
    return;
  }
}
