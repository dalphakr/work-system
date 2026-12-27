import { companionSources } from "@work-system/protocol/plugin-companions";
import type { pluginCommands } from "@work-system/protocol/plugins";
import type { z } from "zod";
import { type CommandContext, isAgentActor } from "../../registry.ts";
import type { requireProject } from "../projects/access.ts";
import type { FileScope } from "./bridge.ts";
import { forbidden } from "./releases.ts";

// Return only the active declaration for the authenticated root. The server
// neither accepts a sibling path nor reads the device's working copy.
export function companionPolicy(
  ctx: CommandContext,
  scope: FileScope & { activeReleaseId?: string },
  request: z.output<typeof pluginCommands.verifyView.input>,
  project: Awaited<ReturnType<typeof requireProject>>,
) {
  const { input, t, fileTypes } = scope;
  const file = t.file;
  if (
    isAgentActor(ctx.actor) ||
    !project.role ||
    project.archived ||
    project.access !== "granted" ||
    "deviceSession" in input ||
    !input.instanceId ||
    !input.originSession ||
    input.releaseId !== scope.activeReleaseId ||
    input.entrypoint !== "file" ||
    input.fileSource !== "local" ||
    input.ref ||
    input.refOrigin ||
    input.referenceId ||
    input.remoteFileEmbed ||
    input.remoteFolderEmbed ||
    input.ancestors?.length ||
    input.threadId ||
    input.attachmentId ||
    !file ||
    file.folder ||
    file.path !== input.filePath ||
    file.projectId !== input.projectId ||
    file.projectId !== project.id ||
    request.uri !== file.resourceUri ||
    request.documentDevice ||
    request.save ||
    request.asset ||
    (request.operation !== "read" && request.operation !== "write")
  )
    throw forbidden();
  const sidecarFor = companionSources(fileTypes);
  const extension = file.name.toLowerCase().split(".").at(-1);
  if (
    !sidecarFor ||
    !extension ||
    (extension !== "xmp" && !sidecarFor.includes(extension))
  )
    throw forbidden();
  return { sidecarFor, repository: project.repository };
}
