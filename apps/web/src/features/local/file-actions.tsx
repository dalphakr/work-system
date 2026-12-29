import {
  useIsMutating,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import { Input } from "@work-system/ui/components/ui/input";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import {
  createToastManager,
  Toaster,
} from "@work-system/ui/components/ui/toast";
import type {
  FileTreeAction,
  FileTreeTarget,
} from "@work-system/ui/patterns/files/index";
import {
  DeleteFileDialog,
  DiscardChangesDialog,
  NewFileDialog,
} from "@work-system/ui/patterns/files/index";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import type { Navigate, Session } from "../../feature";
import { useFrameToastManager } from "../../frame-toast";
import { isIPad } from "../../ipad/platform.ts";
import { account } from "../../ipad/repository/identity.ts";
import { saveBeforeBranchSwitch } from "../projects/branch-save";
import { useGitHubConnected } from "../projects/github-gate";
import {
  canWriteProjectFiles,
  connectProjectFolder,
  hasProjectRuntime,
  LocalCommandError,
  localCommand,
  msg,
  type Project,
} from "./client";
import { readFileTypes } from "./dev-file-types";
import { fileLoc, listKey } from "./file-data";
import { type FilePosition, handleFileAction } from "./file-navigation";
import { newFileLocation, projectResource } from "./file-opening";
import {
  createdLocation,
  createFromTemplate,
  pathTaken,
  templateForPath,
  templateViewer,
} from "./file-templates";

const reviewResult = z.object({
  expectedBranch: z.string().min(1),
  expectedHeadSha: z.string().nullable(),
  revision: z.string().min(1),
  count: z.int().nonnegative(),
  status: z.enum(["added", "modified", "renamed"]).optional(),
  originalPath: z.string().optional(),
});
type Review = z.infer<typeof reviewResult>;
type Move = { from: string; to: string; review?: Review };
function needsReview(error: unknown) {
  return (
    isIPad() &&
    error instanceof LocalCommandError &&
    ["file_changed", "changes_changed", "wrong_branch"].includes(error.code)
  );
}
const reviewWarning = "The working copy changed. Refresh and try again.";
type Request = {
  review?: Review;
  action: FileTreeAction | "move";
  target: FileTreeTarget;
  destination?: string;
  itemCount?: number;
  status?: "added" | "modified" | "renamed";
  preflight?: "loading" | "error";
  targetMissing?: boolean;
};
const writable = new Set([
  "new-file",
  "new-folder",
  "delete",
  "rename",
  "move",
  "restore-file",
  "discard-changes",
]);
export function useFileActions(
  project: Project | undefined,
  local: boolean,
  branch: string,
  session: Session,
  navigate: Navigate,
  inlineTree = false,
  dismiss?: () => void,
) {
  const cache = useQueryClient(),
    [request, setRequest] = useState<Request | null>(null),
    [value, setValue] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [renaming, setRenaming] = useState(""),
    [renameError, setRenameError] = useState("");
  const frameToast = useFrameToastManager();
  const connected = useGitHubConnected();
  const [localToast] = useState(createToastManager);
  const inFlight = useRef(false);
  const checking = useRef<AbortController | null>(null);
  const scope = JSON.stringify([
    session.workspace.id,
    session.member.id,
    project?.id,
    branch,
  ]);
  const renameKey = ["project-file-rename", scope];
  const renameFilter = { mutationKey: renameKey, exact: true };
  const renamePending = useIsMutating(renameFilter) > 0;
  const [renameReview, setRenameReview] = useState<Review>();
  const rename = useMutation({
    ...(isIPad() && { networkMode: "always", retry: false }),
    mutationKey: renameKey,
    mutationFn: ({ from, to, review }: Move) => move(from, to, review),
  });
  const opening = useRef<{ scope: string; controller: AbortController } | null>(
    null,
  );
  useEffect(() => {
    const controller = new AbortController();
    opening.current = { scope, controller };
    setRequest(null);
    setError("");
    setRenaming("");
    setRenameError("");
    setRenameReview(undefined);
    return () => {
      controller.abort();
      checking.current?.abort();
      checking.current = null;
    };
  }, [scope]);
  const projectWritable = canWriteProjectFiles(project);
  const canWrite = projectWritable && local && hasProjectRuntime();
  const createRequested =
    request?.action === "new-file" || request?.action === "new-folder";
  async function refresh() {
    if (project)
      await cache.invalidateQueries({ queryKey: listKey(session, project.id) });
  }
  // A failed drag move or Restore file is reported in a toast (06 FL-16).
  function notify(e: unknown) {
    (frameToast ?? localToast).add({
      type: "error",
      title: needsReview(e) ? reviewWarning : msg(e),
    });
  }
  function actionTip() {
    if (!isIPad()) return {};
    if (
      !project ||
      !branch ||
      !data?.local ||
      data.branch !== branch ||
      data.headSha === undefined
    )
      throw new LocalCommandError("changes_changed", reviewWarning);
    return {
      expectedBranch: branch,
      expectedHeadSha: data.headSha,
      repository: project.repository,
      defaultBranch: project.defaultBranch,
    };
  }
  async function flushEditors() {
    if (!isIPad() || !project) return;
    await saveBeforeBranchSwitch({
      workspaceId: session.workspace.id,
      memberId: session.member.id,
      projectId: project.id,
    });
  }
  async function reviewAction(
    action: "delete" | "discard-changes" | "move" | "rename",
    path: string,
    signal: AbortSignal,
  ) {
    if (!project) throw new LocalCommandError("changes_changed", reviewWarning);
    const tip = actionTip();
    await flushEditors();
    signal.throwIfAborted();
    return reviewResult.parse(
      await localCommand(
        "local.files.review",
        {
          projectId: project.id,
          ...account(session),
          ...tip,
          path,
          action,
        },
        signal,
      ),
    );
  }
  async function prepare(
    action: "delete" | "discard-changes",
    target: FileTreeTarget,
  ) {
    if (
      !project ||
      target.kind === "root" ||
      checking.current ||
      inFlight.current
    )
      return;
    const controller = new AbortController();
    checking.current = controller;
    const next = { action, target };
    setRequest({ ...next, preflight: "loading" });
    setError("");
    try {
      if (isIPad()) {
        const review = await reviewAction(
          action,
          target.path,
          controller.signal,
        );
        if (!controller.signal.aborted)
          setRequest({
            ...next,
            review,
            itemCount: review.count,
            status: review.status,
          });
      } else if (action === "delete") {
        const { count } = z.object({ count: z.number() }).parse(
          await localCommand(
            "local.files.itemCount",
            {
              projectId: project.id,
              path: target.path,
              expectedMemberId: session.member.id,
              expectedWorkspaceId: session.workspace.id,
            },
            controller.signal,
          ),
        );
        if (!controller.signal.aborted)
          setRequest({ ...next, itemCount: count });
      } else {
        const result = z
          .object({
            changes: z.array(
              z.object({
                path: z.string(),
                status: z.enum(["added", "modified", "renamed", "deleted"]),
              }),
            ),
          })
          .parse(
            await localCommand(
              "local.getStatus",
              { projectId: project.id },
              controller.signal,
            ),
          );
        const change = result.changes.find((row) => row.path === target.path);
        if (!change || change.status === "deleted")
          throw Error("The file changes have changed. Refresh and try again.");
        if (!controller.signal.aborted)
          setRequest({ ...next, status: change.status });
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setRequest({ ...next, preflight: "error" });
        setError(needsReview(error) ? reviewWarning : msg(error));
      }
    } finally {
      if (checking.current === controller) checking.current = null;
    }
  }
  async function act(
    action: FileTreeAction,
    target: FileTreeTarget,
    position?: FilePosition,
  ) {
    if (!project) return;
    const path = target.kind === "root" ? "" : target.path;
    setError("");
    try {
      if (writable.has(action) && !canWrite)
        throw Error("Connect a writable local project folder.");
      const ref = {
        projectId: project.id,
        path,
        expectedMemberId: session.member.id,
        expectedWorkspaceId: session.workspace.id,
      };
      if (
        await handleFileAction(
          navigate,
          project.identifier,
          { ...ref, ...position },
          action,
          local && !position?.ref,
        )
      )
        return;
      if (action === "open-on-github") {
        const url = new URL(
          `https://github.com/${project.repository}/${target.kind === "file" ? "blob" : "tree"}/${encodeURIComponent(branch || project.defaultBranch)}/${path.split("/").map(encodeURIComponent).join("/")}`,
        );
        window.open(url.href, "_blank", "noopener,noreferrer");
        return;
      }
      if (action === "refresh") {
        await refresh();
        return;
      }
      if (action === "view-changes") {
        navigate(
          {
            kind: "project-change-diff",
            id: JSON.stringify(ref),
            title: path.split("/").at(-1),
          },
          { element: "file" },
        );
        return;
      }
      if (action === "reveal-in-finder" || action === "open-in-default-app") {
        await localCommand(
          action === "reveal-in-finder"
            ? "local.files.reveal"
            : "local.files.open",
          ref,
        );
        return;
      }
      if (action === "restore-file") {
        // Success or failure, the tree reads the real paths and Git state again.
        await localCommand("local.files.restore", {
          ...ref,
          ...actionTip(),
        }).catch(notify);
        await refresh();
        return;
      }
      if (action === "rename") {
        if (cache.isMutating(renameFilter)) return;
        if (isIPad()) {
          const visit = opening.current;
          if (!visit || visit.scope !== scope || checking.current) return;
          const check = new AbortController();
          checking.current = check;
          try {
            const review = await reviewAction(action, path, check.signal);
            if (visit.controller.signal.aborted || check.signal.aborted) return;
            setRenameReview(review);
          } finally {
            if (checking.current === check) checking.current = null;
          }
        }
        setRenameError("");
        setRenaming(path);
        setValue(path.split("/").at(-1) ?? "");
        return;
      }
      if (action === "delete" && (target.kind === "folder" || isIPad())) {
        void prepare(action, target);
        return;
      }
      if (action === "discard-changes") {
        void prepare(action, target);
        return;
      }
      setRequest({ action, target });
    } catch (e) {
      setError(needsReview(e) ? reviewWarning : msg(e));
    }
  }
  async function move(from: string, to: string, review?: Review) {
    if (!project || !canWrite) {
      if (isIPad()) throw Error("Write access to this project is unavailable.");
      return;
    }
    if (isIPad() && !review)
      throw new LocalCommandError("changes_changed", reviewWarning);
    if (isIPad()) await flushEditors();
    await localCommand("local.files.move", {
      projectId: project.id,
      expectedMemberId: session.member.id,
      expectedWorkspaceId: session.workspace.id,
      path: from,
      to,
      ...review,
    });
    window.dispatchEvent(
      new CustomEvent("work-system:file-moved", {
        detail: { projectId: project.id, from, to },
      }),
    );
    await refresh();
  }
  async function submit(destination?: string) {
    if (
      !request ||
      request.targetMissing ||
      request.preflight ||
      inFlight.current
    )
      return;
    if (!project || !canWrite) {
      if (createRequested)
        setError(
          projectWritable
            ? "Connect a writable local project folder."
            : "Write access to this project is unavailable.",
        );
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError("");
    const path = request.target.kind === "root" ? "" : request.target.path;
    try {
      if (createRequested) {
        const visit = opening.current;
        if (!destination) throw Error("Enter a project path.");
        if (!visit || visit.scope !== scope || visit.controller.signal.aborted)
          return;
        const signal = visit.controller.signal;
        // A newly installed or activated handler may have appeared while
        // the dialog was open. Never retry a failed template as empty text.
        const types =
          request.action === "new-file" && /[^/]\.[a-z0-9]+$/i.test(destination)
            ? (await readFileTypes(project.id, signal, session.member.id, true))
                .types
            : [];
        const template = templateForPath(types, destination);
        signal.throwIfAborted();
        const result = template
          ? {
              path: await createFromTemplate(session, template, {
                projectId: project.id,
                path: destination,
                branch,
                head: data?.headSha,
                typed: true,
                signal,
              }),
            }
          : z.object({ path: z.string() }).parse(
              await localCommand(
                request.action === "new-file"
                  ? "local.files.create"
                  : "local.files.mkdir",
                {
                  projectId: project.id,
                  path: destination,
                  content: "",
                  expectedMemberId: session.member.id,
                  expectedWorkspaceId: session.workspace.id,
                },
                signal,
              ),
            );
        if (request.action === "new-file" && !signal.aborted) {
          // A created template is available before its entry appears in the tree.
          const location = template
            ? createdLocation(
                templateViewer(types, template),
                project.id,
                result.path,
              )
            : await newFileLocation(
                projectResource(project.id, result.path, true),
                fileLoc(project.id, result.path),
                visit.controller.signal,
                [result.path],
                session.member.id,
              ).catch((error: unknown) => {
                if (!visit.controller.signal.aborted) throw error;
              });
          if (location && !visit.controller.signal.aborted)
            navigate(location, { element: "file" });
        }
      } else if (
        request.action === "delete" ||
        request.action === "discard-changes"
      ) {
        if (isIPad()) await flushEditors();
        await localCommand(
          request.action === "delete"
            ? "local.files.trash"
            : "local.files.discard",
          {
            projectId: project.id,
            path,
            expectedMemberId: session.member.id,
            expectedWorkspaceId: session.workspace.id,
            ...request.review,
          },
        );
      } else if (request.action === "move" && request.destination)
        await move(path, request.destination, request.review);
      await refresh();
      setRequest(null);
      dismiss?.();
    } catch (e) {
      // The Dialog keeps its input. A drag move has no Dialog to keep (06 FL-16).
      if (request.action === "move") {
        setRequest(null);
        notify(e);
      } else {
        setError(needsReview(e) ? reviewWarning : msg(e));
        if (
          (request.action === "delete" ||
            request.action === "discard-changes") &&
          e instanceof LocalCommandError &&
          (e.code === "not_found" || needsReview(e))
        ) {
          // Reopen from the refreshed tree to confirm a current target.
          setRequest({ ...request, targetMissing: true });
        }
      }
      void refresh();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  async function renameFile(from: string, to: string) {
    const visit = opening.current;
    if (
      !canWrite ||
      !visit ||
      visit.scope !== scope ||
      cache.isMutating(renameFilter)
    )
      return;
    setRenameError("");
    try {
      if (from !== to)
        await rename.mutateAsync({ from, to, review: renameReview });
      if (!visit.controller.signal.aborted) setRenaming("");
    } catch (e) {
      if (!visit.controller.signal.aborted) {
        // Keep the draft unless another app moved the item.
        if (e instanceof LocalCommandError && e.code === "not_found") {
          setRenaming("");
          notify(e);
        } else setRenameError(needsReview(e) ? reviewWarning : msg(e));
      }
      void refresh();
    }
  }
  function cancelRename() {
    if (cache.isMutating(renameFilter)) return;
    setRenaming("");
    setRenameError("");
  }
  function close() {
    if (!inFlight.current) {
      checking.current?.abort();
      checking.current = null;
      setRequest(null);
      setError("");
      dismiss?.();
    }
  }
  async function prepareMove(path: string, folder: string) {
    if (!canWrite || inFlight.current || checking.current) return;
    const visit = opening.current;
    if (!visit || visit.scope !== scope) return;
    const check = new AbortController();
    checking.current = check;
    try {
      const review = isIPad()
        ? await reviewAction("move", path, check.signal)
        : undefined;
      if (!visit.controller.signal.aborted && !check.signal.aborted) {
        setError("");
        setRequest({
          action: "move",
          target: { kind: "file", path },
          destination: [folder, path.split("/").at(-1)]
            .filter(Boolean)
            .join("/"),
          review,
        });
      }
    } catch (error) {
      if (!check.signal.aborted) notify(error);
    } finally {
      if (checking.current === check) checking.current = null;
    }
  }
  const target = request?.target,
    path = target && target.kind !== "root" ? target.path : "",
    name = path.split("/").at(-1) ?? path,
    parentPath = path.split("/").slice(0, -1).join("/") || project?.name;
  const data = project
    ? cache.getQueryData<
        Awaited<ReturnType<typeof import("./file-data").listing>>
      >(listKey(session, project.id))
    : undefined;
  const paths = data?.paths ?? [];
  const isTaken = (v: string) => {
    const candidate =
      request?.action === "new-file" &&
      !v
        .split("/")
        .at(-1)
        ?.match(/.+\..+/)
        ? `${v}.md`
        : v;
    return pathTaken(paths, candidate);
  };
  let prompt: import("react").ReactNode;
  if (createRequested)
    prompt = (
      <NewFileDialog
        open
        kind={request.action === "new-file" ? "file" : "folder"}
        folder={path}
        branch={branch}
        isTaken={isTaken}
        creating={busy}
        error={error}
        onCreate={(p) => void submit(p)}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      />
    );
  if (request?.action === "delete" && target && target.kind !== "root")
    prompt = (
      <DeleteFileDialog
        parentPath={parentPath}
        open
        name={name}
        kind={target.kind}
        itemCount={request.itemCount}
        error={error || undefined}
        preparing={target.kind === "folder" && request.preflight === "loading"}
        onRetry={
          target.kind === "folder" && request.preflight === "error"
            ? () => void prepare("delete", target)
            : undefined
        }
        submitting={busy}
        confirmDisabled={busy || !!request.preflight || request.targetMissing}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        onDelete={() => void submit()}
      />
    );
  if (request?.action === "discard-changes")
    prompt = (
      <DiscardChangesDialog
        parentPath={parentPath}
        open
        fileName={name}
        status={request.status}
        error={error || undefined}
        preparing={request.preflight === "loading"}
        onRetry={
          request.preflight === "error"
            ? () => void prepare("discard-changes", request.target)
            : undefined
        }
        submitting={busy}
        confirmDisabled={busy || !!request.preflight || request.targetMissing}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        onDiscard={() => void submit()}
      />
    );
  const dialogs = (
    <>
      {!frameToast && <Toaster toastManager={localToast} />}
      {prompt}
      {renaming && !inlineTree && (
        <form
          className="flex gap-2 p-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (value && !value.includes("/") && !value.includes("\\"))
              void renameFile(
                renaming,
                [...renaming.split("/").slice(0, -1), value].join("/"),
              );
          }}
        >
          <Input
            aria-label="Rename file"
            aria-busy={renamePending || undefined}
            readOnly={renamePending}
            value={value}
            autoFocus
            onFocus={(e) => e.target.select()}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") cancelRename();
            }}
          />
          <Button type="submit" disabled={renamePending}>
            {renamePending && <Spinner aria-hidden />}
            {renamePending ? "Renaming…" : "Rename"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={renamePending}
            onClick={cancelRename}
          >
            Cancel
          </Button>
          {renameError && (
            <p role="alert" className="text-sm text-destructive">
              {renameError}
            </p>
          )}
        </form>
      )}
      <Dialog
        open={(!prompt && !!error) || request?.action === "move"}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {error ? "File operation failed" : "Move item?"}
            </DialogTitle>
          </DialogHeader>
          {error ? (
            <p role="alert">{error}</p>
          ) : (
            <p>
              {path} → {request?.destination}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button disabled={busy} variant="outline" onClick={close}>
              {request?.action === "move" && !error ? "Cancel" : "Close"}
            </Button>
            {request?.action === "move" && !error && (
              <Button
                disabled={busy}
                aria-busy={busy}
                onClick={() => void submit()}
              >
                {busy && <Spinner aria-hidden />}
                {busy ? "Moving…" : "Move"}
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
  return {
    dialogs,
    canWrite,
    renaming,
    renamePending,
    renameError,
    onRename: (from: string, to: string) => void renameFile(from, to),
    onRenameCancel: cancelRename,
    act: (a: FileTreeAction, t: FileTreeTarget, position?: FilePosition) =>
      void act(a, t, position),
    onMove: (path: string, folder: string) => void prepareMove(path, folder),
    link: async () => {
      try {
        if (
          project &&
          (await connectProjectFolder(project, "existing", false, connected))
        )
          await refresh();
      } catch (e) {
        setError(msg(e));
      }
    },
    refresh,
  };
}
