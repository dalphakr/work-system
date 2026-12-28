import { z } from "zod";
import { mime } from "./plugin-file-mime.ts";
import { fileCommands } from "./projects.ts";
import { serverPreviewFormat } from "./server-preview.ts";

// Host HTTP only. A revision is the resolved blob ID, never a Git selector.
export const projectMediaPath = "/api/project-media";
export const projectMediaRevisionHeader = "X-Work-System-Revision";

export const projectMediaInput = fileCommands.readAtRef.input
  .partial({ ref: true })
  .extend({
    knownRevision: z
      .string()
      .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
      .optional(),
  })
  .refine(
    ({ ref, refOrigin }) =>
      !refOrigin || (!!ref && refOrigin.kind !== "local-head"),
    {
      path: ["refOrigin"],
      message: "Use a remote origin with a commit.",
    },
  )
  .refine(({ path }) => !/^(?:[a-z][a-z0-9+.-]*:|~\/)/i.test(path), {
    path: ["path"],
    message: "Use a project-relative file path.",
  });
export type ProjectMediaInput = z.infer<typeof projectMediaInput>;

export function projectMediaFormat(path: string) {
  if (serverPreviewFormat(path) !== null) return null;
  const type = mime(path);
  if (type === "application/pdf") return { type, limit: 50 * 1024 ** 2 };
  if (type.startsWith("audio/") || type.startsWith("video/"))
    return { type, limit: 100 * 1024 ** 2 };
  return null;
}
