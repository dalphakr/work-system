import { useQuery } from "@tanstack/react-query";
import { FileEmbedChip } from "@work-system/ui/patterns/plugin/app-chip";
import {
  FileChangePreview,
  type FileChangePreviewSide,
} from "@work-system/ui/patterns/plugin/file-change-preview";
import { type ReactNode, useCallback, useRef, useState } from "react";
import type { Navigate, OpenTarget, Session } from "../../feature";
import { fileCompareLocation } from "../../file-route";
import { useFramePlacement } from "../../frame-header";
import { fileTreeQuery } from "../local/file-data";
import { fileLoc } from "../local/file-navigation";
import type { useFileTypes } from "../local/file-view-choice";
import { useLinkFolder } from "../local/link-folder-required";
import type { useCatalog } from "../plugins/catalog-data";
import { fileSurfaces, fileTargets } from "../plugins/entries";
import type { PluginTarget } from "../plugins/location";
import { PluginSurface, type PreviewReport } from "../plugins/view";

type FileType = NonNullable<
  ReturnType<typeof useFileTypes>["data"]
>["types"][number];

/** The installation whose Preview shows both versions of a changed file. */
export type ChangePreviewPlugin = {
  pluginId: string;
  source: PluginTarget["source"];
  name: string;
  displayName: string;
  /** False for a type without a Preview: file chips take its place (P-060). */
  preview: boolean;
};

/**
 * One version of a changed file, read only at a commit (07 CF-07). The
 * working copy of a linked folder leaves out `ref` and `refOrigin`.
 */
export type ChangeVersion = {
  path: string;
  ref?: string;
  refOrigin?: NonNullable<PluginTarget["refOrigin"]>;
};

/**
 * The viewer's default File for a changed file whose diff shows Before and
 * After (07 CF-16, CF-22). A custom file always compares, with file chips when
 * its type has no Preview. A plain file compares when its default File
 * declares a Preview and Git has no text diff for it, or when it is an SVG.
 */
export function changePreviewPlugin(
  rows: ReturnType<typeof useCatalog>["rows"],
  type: FileType | undefined,
  path: string,
  kind: "file" | "folder",
  binary: boolean,
): ChangePreviewPlugin | undefined {
  if (!type) return;
  const source = type.dev ? "dev" : "installed";
  const item = rows.find(
    (row) => row.source === source && row.item.id === type.pluginId,
  )?.item;
  if (item?.status !== "enabled") return;
  const surfaces = fileSurfaces(item, path, kind, source);
  if (!surfaces.file) return;
  if (
    kind === "file" &&
    !(surfaces.preview && (binary || /\.svg$/i.test(path)))
  )
    return;
  return {
    pluginId: item.id,
    source,
    name: item.name,
    displayName: item.displayName ?? item.name,
    preview: surfaces.preview,
  };
}

const loading: { state: "loading" } = { state: "loading" };

/**
 * 07 widget states: Review asks for this device's permission over the Diff.
 * A hidden Preview keeps that request. Its first loading reports are dropped so
 * the pair stays on Review until Allow starts it, then the pair reopens it.
 */
function PermissionPreview({
  render,
  setReport,
}: {
  render: (report: (report: PreviewReport) => void) => ReactNode;
  setReport: (report: PreviewReport) => void;
}) {
  const reported = useRef(false);
  const report = useCallback(
    (next: PreviewReport) => {
      if (next.state !== "loading") reported.current = true;
      if (reported.current) setReport(next);
    },
    [setReport],
  );
  return <div hidden>{render(report)}</div>;
}

/**
 * Before and After of a changed file in the default File's Preview, read only
 * (07 CF-16, CF-22). A device without the project's local folder gets the
 * CF-26 line in place of both.
 */
export function ChangePreviewPair({
  session,
  navigate,
  projectId,
  kind,
  plugin,
  before,
  after,
}: {
  session: Session;
  navigate: Navigate;
  projectId: string;
  kind: "file" | "folder";
  plugin: ChangePreviewPlugin;
  /** Left out for Added. */
  before?: ChangeVersion;
  /** Left out for Deleted. */
  after?: ChangeVersion;
}) {
  const placement = useFramePlacement();
  const frame = placement === "split" ? "main" : placement;
  const [beforeReport, reportBefore] = useState<PreviewReport>(loading);
  const [afterReport, reportAfter] = useState<PreviewReport>(loading);
  const [attempt, setAttempt] = useState(0);
  function reload() {
    reportBefore(loading);
    reportAfter(loading);
    setAttempt((n) => n + 1);
  }
  const folder = useLinkFolder(session, projectId, reload);
  // 06 FS-03: a linked folder serves both commits from its own Git.
  const tree = useQuery(fileTreeQuery(session, projectId));
  const linked = !!tree.data?.local;
  // A Preview pair opens its compare tab. Added and Deleted open their only version (CF-21).
  const only = after ? (before ? undefined : after) : before;
  const location = only
    ? fileLoc(projectId, only.path, {
        ref: only.ref,
        refOrigin: only.refOrigin,
      })
    : before?.ref &&
      after &&
      fileCompareLocation({
        projectId,
        path: after.path,
        base: before.ref,
        head: after.ref ?? "working",
        basePath: before.path === after.path ? undefined : before.path,
        pullId:
          after.refOrigin?.kind === "pull" ? after.refOrigin.pullId : undefined,
      });
  const element = only ? "file" : "link";
  const open = (target?: OpenTarget) =>
    location && navigate(location, { element, target });
  const longPress = () =>
    location && navigate(location, { element, gesture: "longPress" });

  function surface(
    version: ChangeVersion,
    setReport: (report: PreviewReport) => void,
  ) {
    const target = fileTargets(
      plugin.pluginId,
      {
        projectId,
        filePath: version.path,
        fileSource:
          linked || !version.ref || version.refOrigin?.kind === "local-head"
            ? "local"
            : "remote",
        ref: version.ref,
        refOrigin: version.refOrigin,
        kind,
      },
      true,
      plugin.source,
    ).preview;
    return (
      target && (
        <PluginSurface
          key={`${attempt}:${linked}`}
          widget
          target={target}
          session={session}
          navigate={navigate}
          reportPreview={setReport}
        />
      )
    );
  }

  function permission(
    version: ChangeVersion | undefined,
    report: PreviewReport,
    setReport: (report: PreviewReport) => void,
  ) {
    if (!version || !plugin.preview || report.state !== "allow") return;
    return (
      <PermissionPreview
        render={(onReport) => surface(version, onReport)}
        setReport={setReport}
      />
    );
  }

  function side(
    version: ChangeVersion | undefined,
    report: PreviewReport,
    setReport: (report: PreviewReport) => void,
  ): FileChangePreviewSide | undefined {
    if (!version) return;
    if (!plugin.preview)
      return {
        content: {
          state: "chip",
          chip: (
            <FileEmbedChip
              resource="project"
              frame={frame}
              path={version.path}
              onOpen={(target) =>
                open(target === "default" ? undefined : target)
              }
              onLongPress={longPress}
            />
          ),
        },
      };
    if (tree.isPending) return { content: loading };
    const live = report.state === "loading" || report.state === "ready";
    return {
      content:
        report.state === "error"
          ? { state: "error", onRetry: reload }
          : report.state === "link-folder"
            ? loading
            : report,
      view: live ? surface(version, setReport) : undefined,
    };
  }

  return (
    <>
      <FileChangePreview
        plugin={{ name: plugin.name, displayName: plugin.displayName }}
        frame={frame}
        before={side(before, beforeReport, reportBefore)}
        after={side(after, afterReport, reportAfter)}
        needsLocalFolder={
          (before?.refOrigin?.kind === "local-head" &&
            tree.data?.local === false) ||
          [beforeReport, afterReport].some(
            (report) => report.state === "link-folder",
          )
        }
        onLinkFolder={folder.link}
        onOpen={(target) => open(target === "default" ? undefined : target)}
        onLongPress={longPress}
      />
      {permission(before, beforeReport, reportBefore)}
      {permission(after, afterReport, reportAfter)}
      {folder.error && (
        <p role="alert" className="px-3 pb-3 text-sm text-destructive">
          {folder.error}
        </p>
      )}
    </>
  );
}
