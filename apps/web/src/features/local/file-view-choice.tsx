import { useQuery } from "@tanstack/react-query";
import {
  type AttachmentOpening,
  pluginCommands,
} from "@work-system/protocol/plugins";
import { Button } from "@work-system/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { FileTabBody } from "@work-system/ui/patterns/files/index";
import { OpenWithMenu } from "@work-system/ui/patterns/plugin/open-with-menu";
import { MoreHorizontal } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { CommandError, callCommand } from "../../api";
import type { Navigate, ScreenProps, Session } from "../../feature";
import {
  type FileResource,
  PluginSurface,
  type PluginTarget,
  pluginFileViews,
  pluginLocation,
} from "../plugins";
import { catalogKey, useCatalog } from "../plugins/catalog-data";
import { resolveAttachmentOpening } from "../plugins/default-views";
import { projectTypesQuery } from "../plugins/file-handlers";
import { AppIcon, OpenWithIcon } from "../plugins/installed-app-icon";
import { type FileTypeChoice, mergeFileTypes } from "./dev-file-types";
import {
  chooseFile,
  eligibleViews,
  fileName,
  fileViewer,
} from "./file-opening";

export function useFileTypes(session: Session, projectId: string) {
  const { installed, development } = useCatalog(session);
  const result = useQuery({
    ...projectTypesQuery(session.workspace.id, session.member.id, projectId),
    enabled: !!projectId,
  });
  return {
    ...result,
    installed: installed.isSuccess ? installed.data : [],
    data: result.data && {
      types: mergeFileTypes(
        result.data.types,
        (development.data ?? []).filter(
          (p) => p.status === "enabled" && p.addedBy === session.member.id,
        ),
        new Set(
          (installed.data ?? []).filter((p) => p.builtIn).map((p) => p.id),
        ),
      ),
    },
  };
}
export function FileOpenWith({
  session,
  resource,
  types,
  paths,
  menu,
  navigate,
  confirmSwitch,
  currentViewId,
}: {
  session: Session;
  resource: Extract<FileResource, { projectId: string }>;
  types: readonly FileTypeChoice[];
  paths: readonly string[];
  menu: "context" | "dropdown";
  navigate: Navigate;
  confirmSwitch?: (open: () => void) => void;
  currentViewId?: string;
}) {
  const matches = eligibleViews(resource, types, paths);
  const views = matches.map((t) => ({
    kind: "plugin" as const,
    id: t.pluginId,
    plugin: {
      name: t.pluginName,
      icon: <OpenWithIcon session={session} type={t} />,
      displayName: t.dev
        ? [t.pluginDisplayName ?? t.pluginName, "(Dev)"].join(" ")
        : (t.pluginDisplayName ?? t.pluginName),
    },
  }));
  return (
    <OpenWithMenu
      views={views}
      defaultViewId={(matches.find((t) => t.isDefault) ?? matches[0])?.pluginId}
      currentViewId={currentViewId}
      menu={menu}
      onOpenWith={(pluginId) => {
        const { kind: _kind, ...address } = resource;
        const open = () =>
          navigate(
            pluginLocation(
              {
                ...address,
                pluginId,
                entrypoint: "file",
                source: matches.find((row) => row.pluginId === pluginId)?.dev
                  ? "dev"
                  : "installed",
              },
              fileName(resource),
            ),
            {
              element: "file",
              target: menu === "dropdown" ? "current" : undefined,
            },
          );
        if (confirmSwitch) confirmSwitch(open);
        else open();
      }}
    />
  );
}

type EntryProps = Pick<
  ScreenProps,
  "session" | "navigate" | "location" | "setTitle"
> & {
  resource: FileResource;
  paths?: readonly string[];
  children: ReactNode;
  renderOpening?: (opening: AttachmentOpening) => ReactNode;
};
export function DefaultFileEntry(p: EntryProps) {
  const recordedBuiltin = fileViewer(p.location) === "builtin";
  const restorePdf =
    recordedBuiltin &&
    "projectId" in p.resource &&
    p.resource.kind === "file" &&
    p.resource.filePath.toLowerCase().endsWith(".pdf");
  if (recordedBuiltin && !restorePdf) return p.children;
  return (
    <ResolveEntry
      key={JSON.stringify([
        p.session.workspace.id,
        p.session.member.id,
        p.resource,
        restorePdf,
      ])}
      {...p}
      restorePdf={restorePdf}
    />
  );
}
// Direct links own one selection as well. Rendering the chosen File here avoids inserting a second history entry.
function ResolveEntry({
  resource,
  location,
  session,
  navigate,
  setTitle,
  children,
  paths,
  renderOpening,
  restorePdf,
}: EntryProps & { restorePdf: boolean }) {
  const [opening] = useState({ resource, paths });
  const [attempt, retry] = useState(fileViewer(location) === "retry" ? -1 : 0);
  const openText =
    !!renderOpening &&
    "attachmentId" in resource &&
    /\.txt$/i.test(resource.name);
  const [result, setResult] = useState<
    | { view: PluginTarget | null; opening?: AttachmentOpening }
    | { error: "denied" | "unavailable" }
  >();
  useEffect(() => {
    if (attempt < 0) return;
    const controller = new AbortController();
    setResult(undefined);
    async function resolve() {
      if (openText && "attachmentId" in opening.resource)
        return resolveAttachmentOpening(opening.resource, controller.signal);
      const choice = await chooseFile(
        opening.resource,
        controller.signal,
        opening.paths,
        session.member.id,
      );
      if (!restorePdf || !choice) return { view: choice };
      const { plugins } = await callCommand(
        pluginCommands.list,
        {},
        controller.signal,
      );
      // A bundled installation can have a different name after a name collision.
      for (const plugin of plugins) {
        if (!plugin.builtIn) continue;
        const candidate = pluginFileViews(plugin, opening.resource);
        if (candidate) return { view: candidate.file };
      }
      return { view: choice };
    }
    resolve().then(
      (resolved) => {
        if (!controller.signal.aborted) setResult(resolved);
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setResult({
            error:
              (openText || restorePdf) &&
              error instanceof CommandError &&
              [401, 403, 404].includes(error.status)
                ? "denied"
                : "unavailable",
          });
      },
    );
    return () => controller.abort();
  }, [opening, attempt, session.member.id, restorePdf, openText]);
  if (result && "error" in result && result.error === "denied")
    return (
      <FileTabBody path="" source="remote" content={{ kind: "no-access" }} />
    );
  if (attempt < 0 || (result && "error" in result))
    return (
      <FileTabBody
        path={fileName(resource)}
        source="remote"
        content={{ kind: "error" }}
        onRetry={() => retry((a) => a + 1)}
      />
    );
  if (!result)
    return (
      <FileTabBody
        path={fileName(resource)}
        source="remote"
        content={{ kind: "loading" }}
      />
    );
  if (result.opening && renderOpening) return renderOpening(result.opening);
  return result.view ? (
    <PluginSurface
      target={result.view}
      title={fileName(resource)}
      widget={false}
      session={session}
      navigate={navigate}
      setTitle={setTitle}
    />
  ) : (
    children
  );
}

// The caller supplies the name from authorized attachment metadata.
export function AttachmentOpenWith({
  attachmentId,
  name,
  session,
  navigate,
  menu,
  currentViewId,
}: {
  attachmentId: string;
  name: string;
  session: Session;
  navigate: Navigate;
  menu: "context" | "dropdown" | "standalone";
  currentViewId?: string;
}) {
  const query = useQuery({
    queryKey: [
      ...catalogKey(session),
      "attachment-view-options",
      attachmentId,
      name,
    ],
    queryFn: async ({ signal }) => {
      const resource = { attachmentId, name };
      const { viewer } = await callCommand(
        pluginCommands.resolveAttachment,
        { attachmentId },
        signal,
      );
      if (!viewer) return null;
      const { plugins } = await callCommand(pluginCommands.list, {}, signal);
      const eligible = plugins.flatMap((p) => {
        const view = pluginFileViews(p, resource);
        return view ? [{ item: p, target: view.file }] : [];
      });
      return { defaultViewId: viewer.pluginId, eligible };
    },
  });
  const q = query.data;
  if (!q || q.eligible.length < 2) return null;
  const options = (
    <OpenWithMenu
      menu={menu === "context" ? "context" : "dropdown"}
      currentViewId={currentViewId}
      defaultViewId={q.defaultViewId}
      views={q.eligible.map(({ item }) => ({
        kind: "plugin",
        id: item.id,
        plugin: {
          name: item.name,
          displayName: item.displayName,
          icon: <AppIcon session={session} plugin={item} />,
        },
      }))}
      onOpenWith={(id) => {
        const choice = q.eligible.find((row) => row.item.id === id);
        if (choice)
          navigate(pluginLocation(choice.target, name), {
            element: "file",
            target: menu === "context" ? undefined : "current",
          });
      }}
    />
  );
  if (menu !== "standalone") return options;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="icon" aria-label="File options" />
        }
      >
        <MoreHorizontal />
      </DropdownMenuTrigger>
      <DropdownMenuContent>{options}</DropdownMenuContent>
    </DropdownMenu>
  );
}
