import {
  pathsWithFolders,
  projectCommands,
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
import { pluginLocation } from "../plugins/location";
import {
  connectProjectFolder,
  hasLocalRuntime,
  LocalCommandError,
  localCommand,
  localRuntimeUnavailable,
  msg,
  type Project,
  tree,
} from "./client";
import { customFileFolders } from "./custom-file-folders";
import { type FileTypeChoice, readFileTypes } from "./dev-file-types";

type Request = {
  session: Session;
  navigate: Navigate;
  extension: string;
  pluginId?: string;
  source?: "installed" | "dev";
  projectId?: string;
  folder?: string;
  signal?: AbortSignal;
};
type Connected = Project & { branch: string };
type Result = { uri: string } | null;
export function folderTypeChoices(types: readonly FileTypeChoice[]) {
  const choices = new Map<string, FileTypeChoice>();
  for (const t of types)
    if (t.kind === "folder" && (!choices.has(t.extension) || t.isDefault))
      choices.set(t.extension, t);
  return [...choices.values()];
}
async function connected(
  projects: Project[],
  memberId: string,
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
        expectedMemberId: memberId,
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
        readFileTypes(projectId, ctrl.signal, member),
        localCommand("local.files.listTree", {
          projectId,
          expectedMemberId: member,
        }).then((v) => tree.parse(v)),
      ]);
      const candidates = types.filter(
        (t) =>
          t.extension === request.extension &&
          t.kind === "folder" &&
          (!request.source ||
            (t.dev ? "dev" : "installed") === request.source) &&
          (!request.pluginId || t.pluginId === request.pluginId),
      );
      const type = candidates.find((t) => t.isDefault) ?? candidates[0];
      const branch =
        files.branch ||
        (
          await connected(
            projects.filter((p) => p.id === projectId),
            member,
          )
        )[0]?.branch;
      if (!type || !branch) throw Error("This file template is unavailable.");
      if (!ctrl.signal.aborted)
        setView({ type, paths: files.paths, branch, projectId, generation });
    }
    void load().catch((e) => {
      if (ctrl.signal.aborted) return;
      setCreateQueued(false);
      notifications.add({ type: "error", title: msg(e) });
    });
    return () => ctrl.abort();
  }, [projectId, member, request, notifications, projects, generation]);
  const folders = customFileFolders(active?.paths, folder);
  const leaf = `${name.trim()}.${request.extension}`,
    path = folder ? `${folder}/${leaf}` : leaf;
  const taken =
    collision === JSON.stringify([projectId, path]) ||
    pathsWithFolders(active?.paths ?? []).has(path);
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
      const { path: created } = z.object({ path: z.string() }).parse(
        await localCommand("local.customFile.create", {
          projectId,
          folder,
          name: name.trim(),
          extension: request.extension,
          pluginId: active.type.pluginId,
          releaseId: active.type.releaseId,
          source: active.type.dev ? "dev" : "installed",
          expectedBranch: active.branch,
          expectedMemberId: member,
        }),
      );
      if (request.signal?.aborted) return;
      request.navigate(
        pluginLocation(
          {
            source: active.type.dev ? "dev" : "installed",
            pluginId: active.type.pluginId,
            entrypoint: "file",
            projectId,
            fileSource: "local",
            filePath: created,
          },
          created.split("/").at(-1),
        ),
        { element: "file" },
      );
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
          name: active?.type.name ?? request.extension,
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
  if (!hasLocalRuntime()) throw Error(localRuntimeUnavailable);
  const authorized = (
    await callCommand(projectCommands.list, {}, request.signal)
  ).projects.filter((p) => p.role && !p.archived && p.access === "granted");
  let projects = await connected(authorized, request.session.member.id);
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
    projects = await connected(authorized, request.session.member.id);
  }
  const initial =
    projects.find((p) => p.id === request.projectId) ?? projects[0];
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
