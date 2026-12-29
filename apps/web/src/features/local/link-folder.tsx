import { accountCommands } from "@work-system/protocol/account";
import {
  createToastManager,
  Toaster,
  useToastManager,
} from "@work-system/ui/components/ui/toast";
import {
  LinkLocalFolderDialog,
  type LinkLocalFolderError,
  type LinkLocalFolderMethod,
} from "@work-system/ui/patterns/project/link-local-folder-dialog";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import { failureReason } from "../../action-failure";
import { callCommand } from "../../api";
import type { Session } from "../../feature";
import { isIPad } from "../../ipad/platform.ts";
import { account } from "../../ipad/repository/identity";
import { createUuid } from "../../uuid";
import { saveBeforeBranchSwitch } from "../projects/branch-save";
import {
  chooseLocalFolder,
  LocalCommandError,
  localCommand,
  msg,
  type Project,
} from "./client";

type Options = {
  existingOnly?: boolean;
  signal?: AbortSignal;
  session?: Session;
};

function errorFor(error: unknown, path: string): LinkLocalFolderError {
  if (error instanceof LocalCommandError) {
    if (["invalid_folder", "repository_mismatch"].includes(error.code))
      return { kind: "not-a-clone" };
    if (error.code === "folder_exists") return { kind: "folder-exists" };
    if (error.code === "folder_missing")
      return { kind: "folder-not-found", path };
  }
  return { kind: "git", message: msg(error) };
}
function defaultChoice(method: LinkLocalFolderMethod) {
  return isIPad() && method === "clone"
    ? { grantId: "ipad-documents", path: "On My iPad / Work System" }
    : null;
}
function Picker({
  project,
  initial,
  afterCreate,
  options,
  connected,
  finish,
  identity,
}: {
  identity?: ReturnType<typeof account>;
  project: Project;
  initial: LinkLocalFolderMethod;
  afterCreate: boolean;
  options?: Options;
  connected: <T>(run: () => Promise<T>) => Promise<T>;
  finish: (linkedPath: string | null) => void;
}) {
  function invoke(name: string, fields: object) {
    return localCommand(
      name,
      identity ? { ...fields, ...identity, projectId: project.id } : fields,
      identity && name !== "local.cancelClone" ? options?.signal : undefined,
    );
  }
  const [method, setMethod] = useState(initial),
    [choice, setChoice] = useState<{ grantId: string; path: string } | null>(
      defaultChoice(initial),
    ),
    [error, setError] = useState<LinkLocalFolderError>(),
    [percent, setPercent] = useState<number>(),
    [busy, setBusy] = useState(false);
  const current = useRef<string | null>(null),
    closed = useRef(false);
  const toast = useToastManager();
  useEffect(() => {
    const stop = () => {
      closed.current = true;
      if (current.current)
        void invoke("local.cancelClone", {
          taskId: current.current,
        }).catch(() => {});
      finish(null);
    };
    const signal = options?.signal;
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop);
    window.addEventListener("work-system:unauthenticated", stop);
    return () => {
      closed.current = true;
      signal?.removeEventListener("abort", stop);
      window.removeEventListener("work-system:unauthenticated", stop);
    };
  }, [finish, options?.signal]);
  async function choose() {
    if (busy) return;
    setError(undefined);
    try {
      const grant = await chooseLocalFolder(options?.signal);
      if (!grant || closed.current) return;
      const { path } = z
        .object({ path: z.string() })
        .parse(await invoke("local.folder.grantInfo", grant));
      if (!closed.current) setChoice({ ...grant, path });
    } catch (e) {
      if (!closed.current) setError(errorFor(e, ""));
    }
  }
  async function link() {
    if (!choice || busy) return;
    setBusy(true);
    setError(undefined);
    let timer: ReturnType<typeof setInterval> | undefined;
    const taskId = createUuid();
    if (method === "clone") {
      current.current = taskId;
      setPercent(0);
      timer = setInterval(() => {
        void invoke("local.cloneProgress", { taskId })
          .then((v) => {
            const n = z
              .object({ percent: z.number().optional() })
              .parse(v).percent;
            if (n !== undefined && !closed.current) setPercent(n);
          })
          .catch(() => {});
      }, 250);
    }
    try {
      if (identity) {
        await saveBeforeBranchSwitch({
          workspaceId: identity.expectedWorkspaceId,
          memberId: identity.expectedMemberId,
          projectId: project.id,
        });
        if (closed.current) return;
      }
      await connected(() =>
        invoke("local.connectFolder", {
          projectId: project.id,
          name: project.name,
          repository: project.repository,
          defaultBranch: project.defaultBranch,
          method,
          grantId: choice.grantId,
          taskId,
        }),
      );
      if (!closed.current)
        finish(
          method === "clone"
            ? `${choice.path}/${project.repository.split("/").at(-1)}`
            : choice.path,
        );
    } catch (e) {
      if (!closed.current) {
        // Stopping a clone from the Dialog returns to choosing a location (LF-09).
        const stopped =
          e instanceof LocalCommandError && e.code === "cancelled";
        setError(stopped ? undefined : errorFor(e, choice.path));
        setChoice(defaultChoice(method));
      }
    } finally {
      clearInterval(timer);
      current.current = null;
      if (!closed.current) {
        setBusy(false);
        setPercent(undefined);
      }
    }
  }
  function close() {
    if (closed.current) return;
    closed.current = true;
    if (current.current)
      void invoke("local.cancelClone", { taskId: current.current }).catch(
        () => {},
      );
    finish(null);
  }
  function cancel() {
    if (current.current) {
      const taskId = current.current;
      void invoke("local.cancelClone", { taskId }).then(
        () => {
          // Right after creating the project, Cancel during a clone stops only the clone (LF-09).
          if (!afterCreate) close();
        },
        (e: unknown) =>
          // 03 LF-04/LF-07 (#2013): keep the dialog and in-flight clone open on cancel failure.
          toast.add({
            type: "error",
            title: "Couldn't cancel the clone.",
            description: failureReason(e),
          }),
      );
      return;
    }
    close();
  }
  const name = project.repository.split("/").at(-1);
  return (
    <LinkLocalFolderDialog
      open
      device={isIPad() ? "iPad" : undefined}
      afterCreate={afterCreate}
      projectName={project.name}
      repository={project.repository}
      method={method}
      existingOnly={options?.existingOnly}
      clonePath={
        choice && method === "clone"
          ? `${choice.path}${isIPad() ? " / " : "/"}${name}`
          : undefined
      }
      existingPath={choice && method === "existing" ? choice.path : undefined}
      cloneProgress={percent}
      error={error}
      onMethodChange={(m) => {
        if (busy || (m === "clone" && options?.existingOnly)) return;
        setMethod(m);
        setChoice(defaultChoice(m));
        setError(undefined);
      }}
      onChooseFolder={() => void choose()}
      onChooseLocation={() => void choose()}
      onLink={() => void link()}
      onCancel={cancel}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    />
  );
}
export async function showLinkFolder(
  project: Project,
  method: LinkLocalFolderMethod,
  afterCreate = false,
  connected: <T>(run: () => Promise<T>) => Promise<T> = (run) => run(),
  options?: Options,
) {
  if (options?.signal?.aborted) return Promise.resolve(false);
  const identity = isIPad()
    ? account(
        options?.session ??
          (await callCommand(accountCommands.getSession, {}, options?.signal)),
      )
    : undefined;
  if (options?.signal?.aborted) return false;
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  // The Dialog lives outside any tab frame, so it brings its own notices.
  const notices = createToastManager();
  function remove() {
    root.unmount();
    element.remove();
  }
  return new Promise<boolean>((resolve) => {
    let done = false;
    function finish(linkedPath: string | null) {
      if (done) return;
      done = true;
      queueMicrotask(() => {
        resolve(linkedPath !== null);
        if (!afterCreate || linkedPath === null) return remove();
        root.render(<Toaster toastManager={notices} />);
        notices.add({
          title: `Linked ${project.name} to a local folder`,
          description: linkedPath,
          type: "success",
          onRemove: remove,
        });
      });
    }
    root.render(
      <Toaster toastManager={notices}>
        <Picker
          project={project}
          identity={identity}
          initial={method}
          afterCreate={afterCreate}
          options={options}
          connected={connected}
          finish={finish}
        />
      </Toaster>,
    );
  });
}
