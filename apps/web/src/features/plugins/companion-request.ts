import {
  companionAck,
  companionRequest,
  companionResult,
  companionWrite,
  isCompanionImage,
} from "@work-system/protocol/plugin-companions";
import { CommandError, parseCommandInput } from "../../api.ts";
import type { PluginView } from "./gateway.ts";
import type { PluginTarget } from "./location.ts";

const denied = () =>
  new CommandError("forbidden", "This file cannot use a sidecar.", 403);

export async function requestCompanion(
  view: PluginView,
  target: PluginTarget,
  write: boolean,
  params: unknown,
  send: (name: string, input: Record<string, unknown>) => Promise<unknown>,
) {
  const { file, member, workspace } = view.hostContext;
  const request = write
    ? parseCommandInput(companionWrite, params)
    : parseCommandInput(companionRequest, params);
  if (
    !file ||
    file.attachment ||
    file.kind === "folder" ||
    file.ref ||
    file.refOrigin ||
    view.entrypoint !== "file" ||
    target.entrypoint !== "file" ||
    target.source !== "installed" ||
    target.pluginId !== view.pluginId ||
    target.projectId !== file.projectId ||
    target.fileSource !== "local" ||
    target.filePath !== file.path ||
    target.ref ||
    target.refOrigin ||
    request.uri !== file.resourceUri ||
    (write && !file.writable)
  )
    throw denied();
  const stem = request.uri.slice(0, request.uri.lastIndexOf(".") + 1);
  const extension = (uri: string) =>
    uri.startsWith(stem) ? uri.slice(stem.length).toLowerCase() : "";
  const fromSidecar = extension(request.uri) === "xmp";
  if (!fromSidecar && !isCompanionImage(extension(request.uri))) throw denied();
  const result = await send(
    write ? "local.plugin.writeCompanion" : "local.plugin.companions",
    {
      ...request,
      viewId: view.hostViewId ?? view.viewId,
      expectedMemberId: member.id,
      expectedWorkspaceId: workspace.id,
    },
  );
  const data = write
    ? companionAck.parse(result)
    : companionResult.parse(result);
  const sidecar = "sidecar" in data ? data.sidecar : data;
  if (
    extension(sidecar.uri) !== "xmp" ||
    (fromSidecar && (sidecar.uri !== request.uri || !sidecar.etag))
  )
    throw denied();
  if ("primary" in data) {
    if (
      (data.primary && !isCompanionImage(extension(data.primary.uri))) ||
      (!fromSidecar && data.primary?.uri !== request.uri)
    )
      throw denied();
    return {
      ...data,
      writable: !!data.primary && file.writable && data.writable,
    };
  }
  return data;
}
