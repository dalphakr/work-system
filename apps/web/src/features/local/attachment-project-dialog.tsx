import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@work-system/ui/components/ui/alert";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@work-system/ui/components/ui/dialog";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@work-system/ui/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@work-system/ui/components/ui/select";
import { Spinner } from "@work-system/ui/components/ui/spinner";
import { RetryButton } from "@work-system/ui/patterns/feedback/retry-button";
import { useId, useRef, useState } from "react";
import type { ScreenProps, Session } from "../../feature";
import { treeFolders } from "../conversations/channels";
import {
  canWriteProjectFiles,
  hasProjectRuntime,
  LocalCommandError,
  listProjects,
  localCommand,
  msg,
} from "./client";
import { fileTreeQuery, listKey } from "./file-data";
import { useLinkFolder } from "./link-folder-required";

export function AttachmentProjectDialog({
  id,
  name,
  session,
  source,
  onClose,
  onCopied,
  navigate,
}: {
  id: string;
  name: string;
  session: Session;
  source: "remote" | "local";
  onClose: () => void;
  onCopied: (path: string) => void;
  navigate: ScreenProps["navigate"];
}) {
  const client = useQueryClient();
  const projectSelect = useId(),
    folderSelect = useId();
  const projectErrorId = useId();
  const folderErrorId = useId();
  const linkErrorId = useId();
  const projects = useQuery({
    queryKey: [
      "attachment-destinations",
      session.workspace.id,
      session.member.id,
    ],
    queryFn: listProjects,
    select: (list) => list.filter(canWriteProjectFiles),
  });
  const [projectId, setProject] = useState("");
  const [folder, setFolder] = useState("/");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const files = useQuery(fileTreeQuery(session, projectId));
  const missingFolder =
    files.error instanceof LocalCommandError &&
    files.error.code === "folder_missing";
  const linked = useLinkFolder(session, projectId, () => void files.refetch());
  const folders = treeFolders(files.data?.paths ?? []);
  const selectedProject = projects.data?.find(
    (project) => project.id === projectId,
  );
  const canCopy =
    !projects.isError &&
    !files.isError &&
    selectedProject &&
    files.data?.local &&
    files.data.branch &&
    folders.includes(folder);
  async function copy() {
    if (submitting.current || !canCopy) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      await localCommand("local.files.copyAttachment", {
        expectedWorkspaceId: session.workspace.id,
        expectedMemberId: session.member.id,
        attachmentId: id,
        source,
        projectId,
        folder: folder === "/" ? "" : folder,
        branch: files.data?.branch,
      });
      await client.invalidateQueries({ queryKey: listKey(session, projectId) });
      onCopied(folder === "/" ? name : `${folder}/${name}`);
      onClose();
    } catch (e) {
      setError(msg(e));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submitting.current) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add to project</DialogTitle>
          <DialogDescription>
            Save a copy of {name} in a project folder.
          </DialogDescription>
        </DialogHeader>
        {projects.isSuccess && !projects.data.length ? (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No writable projects</EmptyTitle>
            </EmptyHeader>
            <EmptyContent>
              <Button
                variant="outline"
                onClick={() => {
                  onClose();
                  navigate({ kind: "projects", title: "Browse projects" });
                }}
              >
                Browse projects
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          <>
            <Field>
              <FieldLabel htmlFor={projectSelect}>Project</FieldLabel>
              <Select
                value={projectId || null}
                disabled={busy || projects.isPending || projects.isError}
                onValueChange={(value) => {
                  setProject(value ?? "");
                  setFolder("/");
                  setError("");
                }}
              >
                <SelectTrigger
                  id={projectSelect}
                  className="w-full min-w-0"
                  aria-describedby={
                    projects.isError ? projectErrorId : undefined
                  }
                >
                  <SelectValue
                    placeholder="Choose a project"
                    title={selectedProject?.name}
                  >
                    {selectedProject?.name}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {projects.data?.map((project) => (
                    <SelectItem
                      className="wrap-anywhere"
                      key={project.id}
                      value={project.id}
                    >
                      {project.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {projects.isError && (
                <Alert id={projectErrorId} variant="destructive">
                  <AlertTitle>Couldn't load projects.</AlertTitle>
                  <AlertDescription className="wrap-anywhere">
                    {msg(projects.error)}
                  </AlertDescription>
                  <AlertAction>
                    <RetryButton
                      size="sm"
                      pending={projects.isFetching}
                      onClick={() =>
                        void projects.refetch({ cancelRefetch: false })
                      }
                    />
                  </AlertAction>
                </Alert>
              )}
            </Field>
            <Field>
              <FieldLabel htmlFor={folderSelect}>Folder</FieldLabel>
              <Select
                disabled={
                  busy ||
                  !selectedProject ||
                  !files.data?.local ||
                  files.isError
                }
                value={selectedProject ? folder : null}
                onValueChange={(value) => setFolder(value ?? "/")}
              >
                <SelectTrigger
                  id={folderSelect}
                  className="w-full min-w-0"
                  aria-describedby={
                    [
                      files.isError && folderErrorId,
                      linked.error && linkErrorId,
                    ]
                      .filter(Boolean)
                      .join(" ") || undefined
                  }
                >
                  <SelectValue
                    placeholder="Choose a project first"
                    title={folder === "/" ? selectedProject?.name : folder}
                  >
                    {folder === "/" ? selectedProject?.name : folder}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {folders.map((path) => (
                    <SelectItem
                      className="font-mono text-xs break-all"
                      key={path}
                      value={path}
                    >
                      {path === "/" ? selectedProject?.name : path}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {projectId && files.isPending && (
                <FieldDescription role="status">
                  Loading folders…
                </FieldDescription>
              )}
              {files.isError && (
                <Alert id={folderErrorId} variant="destructive">
                  <AlertTitle>Couldn't load folders.</AlertTitle>
                  <AlertDescription className="wrap-anywhere">
                    {msg(files.error)}
                  </AlertDescription>
                  <AlertAction>
                    <RetryButton
                      size="sm"
                      pending={files.isFetching}
                      onClick={() =>
                        void files.refetch({ cancelRefetch: false })
                      }
                    />
                  </AlertAction>
                </Alert>
              )}
              {projectId &&
                (missingFolder || (files.isSuccess && !files.data.local)) &&
                (hasProjectRuntime() ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="self-start"
                    onClick={linked.link}
                  >
                    Link local folder
                  </Button>
                ) : (
                  <FieldDescription>
                    Open Work System on your desktop to link a local folder.
                  </FieldDescription>
                ))}
              {linked.error && (
                <p
                  id={linkErrorId}
                  role="alert"
                  className="text-sm text-destructive"
                >
                  {linked.error}
                </p>
              )}
            </Field>
          </>
        )}
        {canCopy && (
          <p className="min-w-0 text-sm wrap-anywhere">
            Copy to{" "}
            <span className="font-mono text-xs break-all">
              {selectedProject.name}/{folder === "/" ? "" : `${folder}/`}
              {name}
            </span>
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={busy || !canCopy}
            aria-busy={busy}
            onClick={() => void copy()}
          >
            {busy && <Spinner aria-hidden data-icon="inline-start" />}
            {busy ? "Adding…" : "Add to project"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
