import {
  projectCommands,
  selectFileTemplate,
} from "@work-system/protocol/projects";
import {
  createToastManager,
  Toaster,
} from "@work-system/ui/components/ui/toast";
import { NewCustomFileDialog } from "@work-system/ui/patterns/plugin/plugin-dialogs";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import { callCommand } from "../../api";
import type { Navigate, Session } from "../../feature";
import {
  connectProjectFolder,
  hasProjectRuntime,
  LocalCommandError,
  localCommand,
  localRuntimeUnavailable,
  msg,
  type Project,
  tree,
} from "./client";
import { customFileFolders } from "./custom-file-folders";
import { type FileTypeChoice, readFileTypes } from "./dev-file-types";
import {
  createdLocation,
  createFromTemplate,
  pathTaken,
  templateViewer,
} from "./file-templates";

type Request = {
  session: Session;
  navigate: Navigate;
  extension: string;
  pluginId?: string;
  template?: FileTypeChoice;
  expectedBranch?: string;
  source?: "installed" | "dev";
  projectId?: string;
  folder?: string;
  signal?: AbortSignal;
};
type Connected = Project & { branch: string };
type Result = { uri: string } | null;
async function connected(
  projects: Project[],
  session: Session,
): Promise<Connected[]> {
  const { projects: mapped } = z
    .object({
      projects: z.array(
        z.object({ projectId: z.string(), branch: z.string() }),
      ),
    })
    .parse(
      await localCommand("local.customFile.locations", {
        projectIds: projects.map((p) => p.id),
        expectedMemberId: session.member.id,
        expectedWorkspaceId: session.workspace.id,
      }),
    );
  return projects.flatMap((p) => {
    const m = mapped.find((m) => m.projectId === p.id);
    return m ? [{ ...p, branch: m.branch }] : [];
  });
}
function Form({
  request,
  projects,
  initial,
  finish,
}: {
  request: Request;
  projects: Connected[];
  initial: Connected;
  finish: (r: Result) => void;
}) {
  const [projectId, setProject] = useState(initial.id),
    [folder, setFolder] = useState(request.folder ?? ""),
    [name, setName] = useState("");
  const [view, setView] = useState<{
    projectId: string;
    generation: number;
    type: FileTypeChoice;
    paths: string[];
    branch: string;
    head?: string | null;
    viewer: FileTypeChoice;
  }>();
  const [collision, setCollision] = useState<string>(),
    [saving, setSaving] = useState(false),
    [folderIgnored, setFolderIgnored] = useState(false),
    [createQueued, setCreateQueued] = useState(false);
  const [notifications] = useState(() => createToastManager());
  const busy = useRef(false);
  const [generation, reload] = useState(0);
  const member = request.session.member.id,
    workspace = request.session.workspace.id,
    project = projects.find((p) => p.id === projectId);
  const active =
    view?.projectId === projectId && view.generation === generation
      ? view
      : undefined;
  useEffect(() => {
    if (!folder) {
      setFolderIgnored(false);
      return;
    }
    let cancelled = false;
    setFolderIgnored(false);
    void localCommand("local.files.checkIgnored", {
      projectId,
      path: folder,
      expectedMemberId: member,
      expectedWorkspaceId: workspace,
    })
      .then((value) => {
        const { ignored } = z.object({ ignored: z.boolean() }).parse(value);
        if (!cancelled) setFolderIgnored(ignored);
      })
      .catch(() => {
        if (!cancelled) setFolderIgnored(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, folder, member, workspace, generation]);
  useEffect(() => {
    const ctrl = new AbortController();
    async function load() {
      const [{ types }, files] = await Promise.all([
        readFileTypes(projectId, ctrl.signal, member, true),
        localCommand(
          "local.files.listTree",
          {
            projectId,
            expectedMemberId: member,
            expectedWorkspaceId: workspace,
          },
          ctrl.signal,
        ).then((v) => tree.parse(v)),
      ]);
      const candidates = types.filter(
        (t) =>
          (!request.source ||
            (t.dev ? "dev" : "installed") === request.source) &&
          (!request.pluginId || t.pluginId === request.pluginId),
      );
      const type = selectFileTemplate(
        candidates,
        request.extension,
        request.template?.kind,
      );
      if (
        request.template &&
        (request.template.pluginId !== type?.pluginId ||
          request.template.releaseId !== type.releaseId)
      )
        throw Error("The active template has changed.");
      const branch =
        files.branch ||
        (
          await connected(
            projects.filter((p) => p.id === projectId),
            request.session,
          )
        )[0]?.branch;
      if (!type || !branch) throw Error("This file template is unavailable.");
      if (
        projectId === request.projectId &&
        request.expectedBranch &&
        request.expectedBranch !== branch
      )
        throw Error("The file or its source changed.");
      const viewer = templateViewer(types, type);
      if (!ctrl.signal.aborted)
        setView({
          type,
          viewer,
          paths: files.paths,
          branch,
          head: files.headSha,
          projectId,
          generation,
        });
    }
    void load().catch((e) => {
      if (ctrl.signal.aborted) return;
      setCreateQueued(false);
      notifications.add({ type: "error", title: msg(e) });
    });
    return () => ctrl.abort();
  }, [
    projectId,
    member,
    workspace,
    request,
    notifications,
    projects,
    generation,
  ]);
  const folders = customFileFolders(active?.paths, folder);
  const leaf = `${name.trim()}.${request.extension}`,
    path = folder ? `${folder}/${leaf}` : leaf;
  const taken =
    collision === JSON.stringify([projectId, path]) ||
    pathTaken(active?.paths ?? [], path);
  function cancel() {
    if (!busy.current) finish(null);
  }
  async function create() {
    if (!project || busy.current || taken) return;
    if (!active) {
      // A click while the file types are still loading creates the file once
      // they arrive instead of being dropped.
      setCreateQueued(true);
      reload((v) => v + 1);
      return;
    }
    busy.current = true;
    setSaving(true);
    try {
      if (name.includes("/") || name.includes("\\"))
        throw new LocalCommandError(
          "invalid_input",
          "Enter a file name without a path.",
        );
      const created = await createFromTemplate(request.session, active.type, {
        projectId,
        path,
        branch: active.branch,
        head: active.head,
        signal: request.signal,
        fromPlugin: !!request.pluginId,
      });
      if (request.signal?.aborted) return;
      request.navigate(createdLocation(active.viewer, projectId, created), {
        element: "file",
      });
      finish({
        uri: `ws-file://${project.identifier}/${created.split("/").map(encodeURIComponent).join("/")}`,
      });
    } catch (e) {
      if (e instanceof LocalCommandError && e.code === "already_exists")
        setCollision(JSON.stringify([projectId, path]));
      else {
        notifications.add({ type: "error", title: msg(e) });
        if (!(e instanceof LocalCommandError && e.code === "invalid_input"))
          reload((v) => v + 1);
      }
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }
  useEffect(() => {
    if (!createQueued || !active) return;
    setCreateQueued(false);
    void create();
  }, [createQueued, active, create]);
  return (
    <Toaster toastManager={notifications}>
      <NewCustomFileDialog
        open
        fileType={{
          extension: request.extension,
          name:
            active?.type.name ?? request.template?.name ?? request.extension,
        }}
        projects={projects.map((p) =>
          p.id === projectId && active ? { ...p, branch: active.branch } : p,
        )}
        projectId={projectId}
        folder={folder}
        folderIgnored={folderIgnored}
        name={name}
        folders={folders}
        taken={taken}
        creating={saving || createQueued}
        onProjectChange={(id) => {
          if (id) {
            setProject(id);
            setCreateQueued(false);
            setFolder("");
            setCollision(undefined);
          }
        }}
        onFolderChange={(p) => {
          setFolder(p);
          setCollision(undefined);
        }}
        onNameChange={(v) => {
          setName(v);
          setCollision(undefined);
        }}
        onCreate={() => void create()}
        onCancel={cancel}
        onOpenChange={(open) => {
          if (!open) cancel();
        }}
      />
    </Toaster>
  );
}
export async function showNewCustomFile(request: Request): Promise<Result> {
  if (!hasProjectRuntime()) throw Error(localRuntimeUnavailable);
  const authorized = (
    await callCommand(projectCommands.list, {}, request.signal)
  ).projects.filter((p) => p.role && !p.archived && p.access === "granted");
  let projects = await connected(authorized, request.session);
  const selected = authorized.find((p) => p.id === request.projectId);
  if (request.projectId && !selected)
    throw Error("You cannot create files in this project.");
  const missing =
    selected && !projects.some((p) => p.id === selected.id)
      ? selected
      : !projects.length
        ? authorized[0]
        : undefined;
  if (request.signal?.aborted) return null;
  if (missing) {
    if (!(await connectProjectFolder(missing))) return null;
    projects = await connected(authorized, request.session);
  }
  const initial = request.projectId
    ? projects.find((p) => p.id === request.projectId)
    : projects[0];
  if (!initial) throw Error("Connect a writable project folder.");
  if (request.signal?.aborted) return null;
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  return new Promise((resolve) => {
    let done = false;
    const lifetime = new AbortController();
    const signal = request.signal
      ? AbortSignal.any([request.signal, lifetime.signal])
      : lifetime.signal;
    function finish(r: Result) {
      if (done) return;
      done = true;
      signal.removeEventListener("abort", cancel);
      window.removeEventListener("work-system:unauthenticated", cancel);
      lifetime.abort();
      queueMicrotask(() => {
        root.unmount();
        element.remove();
        resolve(r);
      });
    }
    function cancel() {
      finish(null);
    }
    signal.addEventListener("abort", cancel, { once: true });
    window.addEventListener("work-system:unauthenticated", cancel, {
      once: true,
    });
    root.render(
      <Form
        request={{ ...request, signal }}
        projects={projects}
        initial={initial}
        finish={finish}
      />,
    );
  });
}
