import { folderAssetPath, pluginCommands } from "@work-system/protocol/plugins";
import {
  fileCommands,
  groupProjectChanges,
  projectCommands,
} from "@work-system/protocol/projects";
import { FileSelectDialog } from "@work-system/ui/patterns/files/file-select-dialog";
import { splitFilePath } from "@work-system/ui/patterns/pr/pr-types";
import { Puzzle } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import { CommandError, callCommand } from "../../api.ts";
import {
  hasProjectRuntime,
  LocalCommandError,
  localCommand,
} from "../local/client.ts";
import { readFileTypes } from "../local/dev-file-types.ts";
import { readFileTabIcon } from "./file-tab-icon.ts";
import {
  confirmFolderAssets,
  eligibleFolderAssets,
  localFolderDocument,
} from "./folder-assets.ts";
import type { PluginView } from "./gateway.ts";
import type { PluginTarget } from "./location.ts";
import { canRetryPicker } from "./picker-data.ts";
import { PluginImage } from "./plugin-image.tsx";

export type PickerContext = Pick<
  PluginView["hostContext"],
  "file" | "workspace" | "member"
>;
export type ProjectFile = {
  projectId: string;
  bundle: boolean;
  icon?: ReactNode;
  uri: string;
  path: string;
  /** Shown before the folder when the files come from several projects. */
  project?: string;
};
const localTree = z.object({
  paths: z.array(z.string()),
  changes: z
    .array(z.object({ path: z.string(), status: z.string() }))
    .optional(),
});

/**
 * The project files the member can read: the attached file's project, or
 * every project the member joined (06 FN-01, FN-04).
 */
async function projectFiles(
  context: PickerContext,
  fileSource: PluginTarget["fileSource"],
  signal: AbortSignal,
): Promise<ProjectFile[]> {
  const attached = context.file;
  const bound = attached && "projectId" in attached ? attached : undefined;
  const projects = bound
    ? [
        await callCommand(
          projectCommands.get,
          { projectId: bound.projectId },
          signal,
        ),
      ]
    : (await callCommand(projectCommands.list, {}, signal)).projects;
  const lists = await Promise.all(
    projects.map(async (project) => {
      let paths: string[];
      if (bound && fileSource === "local") {
        const tree = localTree.parse(
          await localCommand("local.files.listTree", {
            projectId: project.id,
            expectedMemberId: context.member.id,
            expectedWorkspaceId: context.workspace.id,
          }),
        );
        const deleted = new Set(
          tree.changes
            ?.filter((row) => row.status === "deleted")
            .map((row) => row.path),
        );
        paths = tree.paths.filter((path) => !deleted.has(path));
      } else {
        paths = (
          await callCommand(
            fileCommands.listTree,
            { projectId: project.id },
            signal,
          )
        ).paths;
      }
      const { types } = await readFileTypes(
        project.id,
        signal,
        context.member.id,
      );
      const groups = groupProjectChanges(
        paths.filter((path) => !path.endsWith("/")).map((path) => ({ path })),
        types,
        [],
        paths,
      );
      const folders = types
        .filter((t) => t.kind === "folder")
        .map((t) => t.extension);
      const assets =
        bound?.kind === "folder" && fileSource === "local"
          ? groups.filter(
              ({ path, type }) =>
                !type &&
                path !== bound.path &&
                !path.startsWith(`${bound.path}/`) &&
                folderAssetPath(path, folders),
            )
          : groups;
      const icons = new Map<string, Promise<string | undefined>>();
      return Promise.all(
        assets.map(async ({ path, type }) => {
          let icon: ReactNode;
          if (type) {
            const source = types.find(
              (t) =>
                t.pluginId === type.pluginId && t.extension === type.extension,
            )?.dev
              ? "dev"
              : "installed";
            const key = JSON.stringify([source, type.pluginId, type.extension]);
            let image = icons.get(key);
            if (!image) {
              image = readFileTabIcon(
                source,
                {
                  pluginId: type.pluginId,
                  releaseId: type.releaseId,
                  kind: type.kind,
                  extension: type.extension,
                  expectedMemberId: context.member.id,
                },
                signal,
              ).catch(() => undefined);
              icons.set(key, image);
            }
            const url = await image;
            icon = url ? (
              <PluginImage src={url} fallback={<Puzzle />} />
            ) : (
              <Puzzle />
            );
          }
          return {
            uri: `ws-file://${project.identifier}/${path.split("/").map(encodeURIComponent).join("/")}`,
            path,
            projectId: project.id,
            bundle: !!type,
            icon,
            project: projects.length > 1 ? project.name : undefined,
          };
        }),
      );
    }),
  );
  return lists.flat();
}

function PluginFileSelect({
  load,
  onDone,
}: {
  load: () => Promise<ProjectFile[]>;
  onDone: (files: ProjectFile[]) => void;
}) {
  const [state, setState] = useState<"loading" | "ready" | "error" | "refused">(
    "loading",
  );
  const [files, setFiles] = useState<ProjectFile[]>([]);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  useEffect(() => {
    if (state !== "loading") return;
    let active = true;
    load().then(
      (list) => {
        if (!active) return;
        setFiles(list);
        setState("ready");
      },
      (error) => {
        if (active) setState(canRetryPicker(error) ? "error" : "refused");
      },
    );
    return () => {
      active = false;
    };
  }, [load, state]);
  const term = query.toLocaleLowerCase();
  const rows = files
    .filter((file) => file.path.toLocaleLowerCase().includes(term))
    .slice(0, 100)
    .map((file) => ({ ...file, id: file.uri }));
  return (
    <FileSelectDialog
      open
      onCancel={() => onDone([])}
      onRetry={state === "error" ? () => setState("loading") : undefined}
      state={state === "refused" ? "error" : state}
      files={rows}
      query={query}
      onQueryChange={setQuery}
      selectedIds={chosen}
      onSelectedIdsChange={setChosen}
      onSelect={() => onDone(files.filter((file) => chosen.includes(file.uri)))}
    />
  );
}

/**
 * 07 PB-08: window.openai.selectFiles. The member picks project files in a
 * Command Dialog. Each chosen file joins the view's readable files (PB-05).
 * Cancelling returns an empty list.
 */
export async function chooseProjectFiles(
  context: PickerContext,
  fileSource: PluginTarget["fileSource"],
  signal: AbortSignal,
  folderView?: PluginView,
) {
  signal.throwIfAborted();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const lifetime = new AbortController();
  const chosen = await new Promise<ProjectFile[]>((resolve) => {
    const finish = (files: ProjectFile[]) => {
      lifetime.abort();
      resolve(files);
    };
    signal.addEventListener("abort", () => finish([]), {
      once: true,
      signal: lifetime.signal,
    });
    root.render(
      <PluginFileSelect
        load={async () => {
          const rows = await projectFiles(context, fileSource, lifetime.signal);
          if (!folderView) return rows;
          const visible = await eligibleFolderAssets(
            folderView,
            rows.map((item) => item.uri),
            lifetime.signal,
          );
          return rows.filter((item) => visible.has(item.uri));
        }}
        onDone={finish}
      />,
    );
  }).finally(() => {
    root.unmount();
    container.remove();
  });
  signal.throwIfAborted();
  return chosen;
}

export async function readSelectedBundle(
  file: ProjectFile,
  context: PickerContext,
  signal: AbortSignal,
) {
  const unavailable = () =>
    new CommandError(
      "local_folder_required",
      "Link a local folder to download this bundle.",
      409,
    );
  if (!hasProjectRuntime()) throw unavailable();
  signal.throwIfAborted();
  const raw = await localCommand("local.files.readBundle", {
    projectId: file.projectId,
    path: file.path,
    expectedMemberId: context.member.id,
    expectedWorkspaceId: context.workspace.id,
  }).catch((error) => {
    if (
      error instanceof LocalCommandError &&
      ["not_connected", "folder_missing"].includes(error.code)
    )
      throw unavailable();
    throw error;
  });
  signal.throwIfAborted();
  return {
    contents: [
      {
        uri: file.uri,
        mimeType: "application/zip",
        blob: z.object({ blob: z.string() }).parse(raw).blob,
      },
    ],
  };
}

export async function selectProjectFiles(
  view: PluginView,
  target: PluginTarget,
  signal: AbortSignal,
  bundles: Map<string, ProjectFile>,
) {
  const fileSource = target.fileSource ?? "remote";
  const folder = localFolderDocument(view, target);
  const chosen = await chooseProjectFiles(
    view.hostContext,
    fileSource,
    signal,
    folder ? view : undefined,
  );
  if (folder)
    await confirmFolderAssets(
      view,
      chosen.map((file) => file.uri),
      signal,
    );
  return Promise.all(
    chosen.map(async (file) => {
      const { mimeType } = await callCommand(
        pluginCommands.selectFile,
        { viewId: view.hostViewId ?? view.viewId, uri: file.uri, fileSource },
        signal,
      );
      if (file.bundle) bundles.set(file.uri, file);
      return {
        fileId: file.uri,
        fileName: splitFilePath(file.path).name,
        mimeType: file.bundle ? "application/zip" : mimeType,
      };
    }),
  );
}
