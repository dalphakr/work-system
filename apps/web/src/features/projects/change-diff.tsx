import { useQuery } from "@tanstack/react-query";
import { LocalChangeDiff } from "@work-system/ui/screens/pr/local-change-diff";
import { TabHeader } from "@work-system/ui/shell/tab-header";
import { FileDiff } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import { z } from "zod";
import type { ScreenProps } from "../../feature";
import { FrameHeader } from "../../frame-header";
import { hasProjectRuntime } from "../local/client";
import { useFileTypes } from "../local/file-view-choice";
import { RunChangesScreen, runChangesLocation } from "../local/run-changes";
import { useCatalog } from "../plugins/catalog-data";
import {
  ChangePreviewPair,
  type ChangeVersion,
  changePreviewPlugin,
} from "./change-preview";
import {
  type FileChangeLocation,
  fileChangeLocation,
  resolveChangeProject,
} from "./change-selection";
import { projectKey } from "./data";
import { useProjectEvents } from "./live";
import { LocalDiffContent, readLocalChanges } from "./local-change-diff";

const location = z.union([runChangesLocation, fileChangeLocation]);

function parseLocation(id?: string) {
  try {
    return location.parse(JSON.parse(id ?? "null"));
  } catch {
    return null;
  }
}

export function ProjectChangeDiff(p: ScreenProps) {
  const ref = parseLocation(p.location.id);
  if (ref && "runId" in ref)
    return <RunChangesScreen key={ref.answerId} {...p} run={ref} />;
  return <FileChangeDiff p={p} selection={ref} />;
}

function FileChangeDiff({
  p,
  selection: ref,
}: {
  p: ScreenProps;
  selection: FileChangeLocation | null;
}) {
  useProjectEvents(p.session);
  const q = useQuery({
    queryKey: [...projectKey(p), "change-diff", ref],
    queryFn: async ({ signal }) => {
      if (!ref) throw new Error("Invalid local change.");
      const { project, branch } = await resolveChangeProject(
        p.command,
        ref,
        signal,
      );
      signal.throwIfAborted();
      const diff = await readLocalChanges(
        project.id,
        ref.path,
        branch
          ? {
              branch,
              expectedMemberId: p.session.member.id,
              expectedWorkspaceId: p.session.workspace.id,
              legacyPaths: "paths" in ref ? ref.paths : undefined,
            }
          : undefined,
        signal,
      );
      return { project, diff };
    },
    enabled: !!ref && hasProjectRuntime(),
    refetchOnMount: "always",
    refetchInterval: 15000,
    retry: false,
  });
  const result = q.isFetchedAfterMount && q.isSuccess ? q.data : undefined;
  const fileName = hasProjectRuntime()
    ? result?.diff?.change.path.split("/").at(-1)
    : undefined;
  const { setTitle } = p;
  useEffect(() => {
    if (fileName) setTitle(fileName, "file-diff");
  }, [fileName, setTitle]);
  const project = result?.project;

  if (!ref || !hasProjectRuntime())
    return (
      <p role="alert">Open this change on the device with its local folder.</p>
    );
  const path = result?.diff?.change.path ?? ref.path;
  const header = (
    <FrameHeader>
      <TabHeader
        layout={
          p.placement === "floating"
            ? "narrow"
            : p.placement === "drawer"
              ? "drawer"
              : "wide"
        }
        path={[
          ...(project
            ? [
                {
                  label: project.name,
                  onSelect: () =>
                    p.navigate({
                      kind: "project",
                      id: project.id,
                      title: project.name,
                    }),
                },
              ]
            : []),
          "Local changes",
        ]}
        current={{
          label: path?.split("/").at(-1) ?? "Local changes",
          icon: <FileDiff />,
        }}
      />
    </FrameHeader>
  );
  if (q.error)
    return (
      <LocalChangeDiff
        state="error"
        path={path}
        header={header}
        onRetry={() => void q.refetch()}
      />
    );
  if (!result)
    return <LocalChangeDiff state="loading" path={path} header={header} />;
  if (!result.diff)
    return <LocalChangeDiff state="empty" path={path} header={header} />;
  return (
    <LocalChangeContent
      p={p}
      header={header}
      projectId={result.project.id}
      data={result.diff}
    />
  );
}

/**
 * The diff with Before (HEAD of the linked folder) and After (the working
 * copy) in the default File's Preview when the type has one (07 CF-16,
 * CF-22). Without HEAD only an Added file keeps its pair.
 */
function LocalChangeContent({
  p,
  header,
  projectId,
  data,
}: {
  p: ScreenProps;
  header: ReactNode;
  projectId: string;
  data: NonNullable<Awaited<ReturnType<typeof readLocalChanges>>>;
}) {
  const catalog = useCatalog(p.session);
  const fileTypes = useFileTypes(p.session, projectId);
  const { change, files, headSha } = data;
  const file = files.find((f) => f.path === change.path);
  const kind = file ? "file" : "folder";
  const name = change.path.split("/").at(-1) ?? "";
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  // A custom file follows the grouping's choice: the default type first.
  const type = fileTypes.data?.types
    .filter(
      (row) =>
        row.kind === kind &&
        row.extension === extension &&
        (kind === "folder" || row.isDefault),
    )
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault))[0];
  const plugin = changePreviewPlugin(
    catalog.rows,
    type,
    change.path,
    kind,
    !!file?.binary,
  );
  const added = change.status === "added";
  const before: ChangeVersion | undefined =
    added || !headSha
      ? undefined
      : {
          path: change.originalPath ?? change.path,
          ref: headSha,
          refOrigin: { kind: "local-head" },
        };
  const after: ChangeVersion | undefined =
    change.status === "deleted" ? undefined : { path: change.path };
  const preview = plugin && (added || before) && (
    <ChangePreviewPair
      key={[plugin.pluginId, headSha].join(":")}
      session={p.session}
      navigate={p.navigate}
      projectId={projectId}
      kind={kind}
      plugin={plugin}
      before={before}
      after={after}
    />
  );
  return (
    <LocalDiffContent
      header={header}
      connection={p}
      data={data}
      preview={preview || undefined}
      replacesDiff={!!preview && kind === "file" && !/\.svg$/i.test(name)}
    />
  );
}
