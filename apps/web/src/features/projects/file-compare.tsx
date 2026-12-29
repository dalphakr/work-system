import { useQuery } from "@tanstack/react-query";
import { FileTabBody } from "@work-system/ui/patterns/files/file-tab-body";
import {
  FileTabHeader,
  type FileTabHeaderProps,
  fileTabWindowHeader,
} from "@work-system/ui/patterns/files/file-tab-header";
import {
  FileCompareBody,
  type FileCompareSide,
} from "@work-system/ui/patterns/plugin/file-compare";
import { PluginFileMenuItems } from "@work-system/ui/patterns/plugin/open-with-menu";
import { useContext, useEffect, useMemo, useState } from "react";
import { CommandError } from "../../api";
import { copyText } from "../../clipboard";
import type { ScreenProps } from "../../feature";
import {
  type FileCompareAddress,
  fileCompareAddressOf,
  fileCompareLocation,
  fileUrl,
} from "../../file-route";
import {
  FrameHeader,
  FrameHeaderAction,
  frameLayouts,
  useFramePlacement,
} from "../../frame-header";
import { useFrameToastManager } from "../../frame-toast";
import { FrameNavigation } from "../../location-link";
import { hasProjectRuntime } from "../local/client";
import { useFileActions } from "../local/file-actions";
import { useFileComments } from "../local/file-comment-state";
import { fileProjectQuery, fileTreeQuery } from "../local/file-data";
import { fileLoc, fileTargets as openTargets } from "../local/file-navigation";
import { useFileTypes } from "../local/file-view-choice";
import { useLinkFolder } from "../local/link-folder-required";
import { fileTargets } from "../plugins/entries";
import { OpenWithIcon } from "../plugins/installed-app-icon";
import { type PluginTarget, pluginLocation } from "../plugins/location";
import { PluginSurface } from "../plugins/view";

/** One side of a compare tab: a commit, or the working copy without a ref. */
type Version = {
  path: string;
  ref?: string;
  refOrigin?: PluginTarget["refOrigin"];
};

export function FileCompareScreen(p: ScreenProps) {
  const address = fileCompareAddressOf(p.location);
  if (!address)
    return (
      <p role="alert" className="p-4">
        This comparison isn't available.
      </p>
    );
  return <FileCompare key={p.location.id} p={p} address={address} />;
}

/**
 * The compare tab of a changed file (07 CF-21): the default File of both
 * versions side by side. Before is read only at `base`. After is the head
 * commit from a PR, or the working copy from a local change.
 */
function FileCompare({
  p,
  address,
}: {
  p: ScreenProps;
  address: FileCompareAddress;
}) {
  const { session, navigate, setTitle } = p;
  const { projectId, path } = address;
  const working = address.head === "working";
  const name = path.split("/").at(-1) ?? path;
  useEffect(() => {
    setTitle(name, "file-diff");
  }, [name, setTitle]);
  const layout = frameLayouts(useFramePlacement());
  const projectQuery = useQuery(fileProjectQuery(session, projectId));
  const project = projectQuery.data;
  // 06 FS-03: a linked folder serves both commits from its own Git.
  const tree = useQuery(fileTreeQuery(session, projectId));
  const linked = !!tree.data?.local;
  const types = useFileTypes(session, projectId);
  const [activeSide, setActiveSide] = useState<FileCompareSide>("after");
  const [folderRequired, setFolderRequired] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const folder = useLinkFolder(session, projectId, () => {
    setFolderRequired(false);
    setAttempt((n) => n + 1);
  });
  const versions: Record<FileCompareSide, Version> = {
    before: {
      path: address.basePath ?? path,
      ref: address.base,
      refOrigin: { kind: working ? "local-head" : "project" },
    },
    after: working
      ? { path }
      : {
          path,
          ref: address.head,
          refOrigin: address.pullId
            ? { kind: "pull", pullId: address.pullId }
            : { kind: "project" },
        },
  };
  const active = versions[activeSide];
  const comments = useFileComments(
    session,
    { projectId, path: active.path },
    !active.ref,
  );
  const actions = useFileActions(
    project,
    false,
    active.ref ?? project?.defaultBranch ?? "",
    session,
    navigate,
  );
  // Both File screens stay inside this tab: neither binds the frame to its file or page.
  const frameNavigation = useContext(FrameNavigation);
  const toast = useFrameToastManager();
  const sideNavigation = useMemo(
    () =>
      frameNavigation && {
        ...frameNavigation,
        bindFile: undefined,
        setFilePage: undefined,
        publishFileIcon: undefined,
      },
    [frameNavigation],
  );
  // Open with offers the Files of the default type's kind and extension. The
  // frame keeps the chosen one for both sides (CF-21).
  const matches = (types.data?.types ?? []).filter((row) =>
    name.toLowerCase().endsWith(`.${row.extension}`),
  );
  const defaultType = matches.find((row) => row.isDefault);
  const candidates = matches.filter((row) => row.kind === defaultType?.kind);
  const sourceOf = (row: { dev?: unknown }) =>
    row.dev ? ("dev" as const) : ("installed" as const);
  const type =
    candidates.find(
      (row) =>
        row.pluginId === address.view?.pluginId &&
        sourceOf(row) === address.view.source,
    ) ?? defaultType;

  if (working && !hasProjectRuntime())
    return (
      <p role="alert">Open this change on the device with its local folder.</p>
    );
  const prerequisites = working
    ? [projectQuery, types, tree]
    : [projectQuery, types];
  const failed = prerequisites.filter((query) => !query.data && query.isError);
  const denied = [projectQuery.error, types.error].some(
    (error) =>
      error instanceof CommandError && [401, 403, 404].includes(error.status),
  );
  if (
    !project ||
    !types.data ||
    tree.isPending ||
    (working && !tree.data) ||
    denied
  )
    return (
      <FileTabBody
        path={path}
        source="remote"
        narrow={layout.body === "narrow"}
        content={{
          kind: denied ? "no-access" : failed.length ? "error" : "loading",
        }}
        onRetry={() => {
          for (const query of failed) void query.refetch();
        }}
      />
    );
  if (!type)
    return (
      <p role="alert" className="p-4">
        No app opens this file type.
      </p>
    );

  const target = (version: Version) =>
    fileTargets(
      type.pluginId,
      {
        projectId,
        filePath: version.path,
        fileSource: !working && version.ref && !linked ? "remote" : "local",
        kind: type.kind,
        ref: version.ref,
        refOrigin: version.refOrigin,
      },
      false,
      sourceOf(type),
    ).file;
  const displayName = type.pluginDisplayName ?? type.pluginName;
  const header: FileTabHeaderProps = {
    layout: layout.header,
    projectName: project.name,
    path,
    source: working ? "local" : "remote",
    client: "desktop",
    branch: project.defaultBranch,
    hasCurrentIssue: true,
    commentCount: comments.data?.threadCount ?? 0,
    menuItems: (
      <PluginFileMenuItems
        openWith={{
          views: candidates.map((row) => ({
            kind: "plugin",
            id: row.pluginId,
            plugin: {
              name: row.pluginName,
              icon: <OpenWithIcon session={session} type={row} />,
              displayName: row.dev
                ? [row.pluginDisplayName ?? row.pluginName, "(Dev)"].join(" ")
                : (row.pluginDisplayName ?? row.pluginName),
            },
          })),
          defaultViewId: defaultType?.pluginId,
          currentViewId: type.pluginId,
          onOpenWith: (pluginId) => {
            const chosen = candidates.find((row) => row.pluginId === pluginId);
            if (chosen)
              navigate(
                fileCompareLocation({
                  ...address,
                  view: { pluginId, source: sourceOf(chosen) },
                }),
                { element: "file", target: "current" },
              );
          },
        }}
        onReload={() => setAttempt((n) => n + 1)}
      />
    ),
    compare: {
      base: address.base,
      head: address.head,
      // CF-21: a local change opens the file tab, a PR the head commit's File.
      open: working
        ? {
            label: "Open file",
            onSelect: () =>
              navigate(fileLoc(projectId, path), { element: "button" }),
          }
        : {
            label: `Open in ${displayName}`,
            onSelect: () =>
              navigate(pluginLocation(target(versions.after), name), {
                element: "button",
              }),
          },
    },
    onOpenFolder: (folderPath) =>
      navigate(
        {
          kind: "project-files",
          id: JSON.stringify({ projectId, folder: folderPath }),
          title: project.name,
        },
        { element: "file" },
      ),
    onAction: (action) => {
      if (action === "copy-link") {
        const url = fileUrl(p.location, project.identifier);
        if (url)
          void copyText(url.href).catch(() =>
            toast?.add({ type: "error", title: "Couldn't copy link." }),
          );
      } else if (action !== "open" && openTargets.has(action)) {
        navigate(p.location, {
          element: "file",
          target: openTargets.get(action),
        });
      } else {
        // Comments and the file items apply to the side with focus.
        actions.act(
          action,
          { kind: type.kind, path: active.path },
          { ref: active.ref, refOrigin: active.refOrigin },
        );
      }
    },
  };
  const slots =
    layout.header === "wide"
      ? undefined
      : fileTabWindowHeader({ ...header, layout: layout.header });
  const side = (which: FileCompareSide) => (
    <FrameNavigation.Provider value={sideNavigation}>
      <PluginSurface
        key={`${which}:${attempt}:${linked}`}
        target={target(versions[which])}
        session={session}
        navigate={navigate}
        widget={false}
        frameHasHeader
        onFolderRequired={() => setFolderRequired(true)}
      />
    </FrameNavigation.Provider>
  );

  return (
    <>
      <FrameHeader>
        {slots ? slots.header : <FileTabHeader {...header} />}
      </FrameHeader>
      {slots && <FrameHeaderAction>{slots.moreAction}</FrameHeaderAction>}
      {actions.dialogs}
      {folderRequired || (working && !linked) ? (
        <>
          {folder.error && (
            <p role="alert" className="px-3 pt-3 text-sm text-destructive">
              {folder.error}
            </p>
          )}
          <FileTabBody
            path={path}
            source="remote"
            narrow={layout.body === "narrow"}
            content={{ kind: "link-folder" }}
            onLinkFolder={folder.link}
          />
        </>
      ) : (
        <FileCompareBody
          activeSide={activeSide}
          onActiveSideChange={setActiveSide}
          afterWritable={working}
          before={side("before")}
          after={side("after")}
        />
      )}
    </>
  );
}
