import { pickerWikiPath } from "@work-system/markdown/syntax";
import { accountCommands } from "@work-system/protocol/account";
import { pluginCommands } from "@work-system/protocol/plugins";
import { fileCommands } from "@work-system/protocol/projects";
import { z } from "zod";
import { retryableFailure } from "../../action-failure.ts";
import { CommandError, callCommand } from "../../api.ts";
import { LocalCommandError, localCommand } from "../local/client.ts";
import type { PluginView, viewGateway } from "./gateway.ts";
import type { PluginTarget } from "./location.ts";

// P-257: only repeat a failed read, never a refusal of the current scope.
export function canRetryPicker(error: unknown) {
  if (retryableFailure(error)) return true;
  if (error instanceof LocalCommandError)
    return error.code === "runtime_unavailable" || error.code === "timeout";
  return (
    error instanceof CommandError &&
    (error.code === "timeout" ||
      error.code === "plugin_timeout" ||
      (error.code === "http_error" &&
        (error.status === 408 || error.status >= 500)))
  );
}

export type PickerKind = "file" | "member" | "app";
export type PickerChoice = {
  id: string;
  label: string;
  email?: string;
  avatarSrc?: string;
  markdown: () => string;
};
const tree = z.object({
  paths: z.array(z.string()),
  changes: z
    .array(z.object({ path: z.string(), status: z.string() }))
    .optional(),
});
const label = (text: string) => text.replace(/[\\[\]]/gu, "\\$&");
export function documentPickerData(
  view: PluginView,
  target: PluginTarget,
  host: ReturnType<typeof viewGateway>,
) {
  const viewId = view.hostViewId ?? view.viewId;
  const file = view.hostContext.file;
  async function confirm(signal: AbortSignal) {
    const status = await callCommand(
      pluginCommands.viewStatus,
      { viewId },
      signal,
    );
    if (
      !file ||
      !("projectId" in file) ||
      !file.writable ||
      file.ref ||
      target.entrypoint !== "file" ||
      status.state !== "active" ||
      !status.writable
    )
      throw new CommandError(
        "forbidden",
        "Open an editable project file.",
        403,
      );
    signal.throwIfAborted();
    return file;
  }
  return {
    async list(kind: PickerKind, signal: AbortSignal): Promise<PickerChoice[]> {
      const parent = await confirm(signal);
      if (kind === "member") {
        const { members } = accountCommands.listMembers.output.parse(
          await host.command({
            name: accountCommands.listMembers.name,
            input: {},
          }),
        );
        return members
          .filter((m) => m.active)
          .map((m) => ({
            id: m.id,
            label: m.name,
            email: m.email,
            avatarSrc: m.avatar ?? undefined,
            markdown: () =>
              `[@${label(m.name)}](member://${encodeURIComponent(m.id)})`,
          }));
      }
      if (kind === "app") {
        const { plugins } = pluginCommands.list.output.parse(
          await host.command({ name: pluginCommands.list.name, input: {} }),
        );
        return plugins
          .filter((p) => p.status === "enabled")
          .map((p) => ({
            id: p.id,
            label: p.displayName,
            markdown: () =>
              `[$${label(p.displayName)}](app://${encodeURIComponent(p.name)})`,
          }));
      }
      let files: z.output<typeof tree>;
      if (target.fileSource === "local") {
        const source = await localCommand("local.plugin.sourceStatus", {
          viewId,
          uri: parent.resourceUri,
        });
        if (
          !z
            .object({
              sameSource: z.literal(true),
              state: z.literal("present"),
            })
            .safeParse(source).success
        )
          throw new CommandError("not_found", "File unavailable.", 404);
        files = tree.parse(
          await localCommand("local.files.listTree", {
            projectId: parent.projectId,
            expectedMemberId: view.hostContext.member.id,
            expectedWorkspaceId: view.hostContext.workspace.id,
          }),
        );
      } else {
        files = tree.parse(
          await callCommand(
            fileCommands.listTree,
            { projectId: parent.projectId },
            signal,
          ),
        );
      }
      signal.throwIfAborted();
      const deleted = new Set(
        files.changes
          ?.filter((row) => row.status === "deleted")
          .map((row) => row.path),
      );
      const paths = files.paths.filter(
        (path) => !path.endsWith("/") && !deleted.has(path),
      );
      return paths.map((path) => ({
        id: path,
        label: path,
        markdown: () => `[[${pickerWikiPath(path, paths)}]]`,
      }));
    },
    async select(kind: PickerKind, choice: PickerChoice, signal: AbortSignal) {
      const parent = await confirm(signal);
      if (kind === "file") {
        const uri = new URL(parent.resourceUri);
        uri.pathname = `/${choice.id.split("/").map(encodeURIComponent).join("/")}`;
        await callCommand(
          pluginCommands.selectFile,
          { viewId, uri: uri.href, fileSource: target.fileSource ?? "remote" },
          signal,
        );
      }
      signal.throwIfAborted();
      return choice.markdown();
    },
  };
}
