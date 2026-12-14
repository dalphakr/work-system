import { MarkdownEditor } from "@work-system/editor";
import {
  CloseWithoutSavingDialog,
  fileNameOf,
} from "@work-system/ui/patterns/files/index";
import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { z } from "zod";
import { registerBranchSave } from "../projects/branch-save";
import { LocalCommandError, localCommand } from "./client";
import { DocumentSave, type FileSnapshot } from "./document-save";

async function imageData(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      if (typeof reader.result !== "string")
        reject(new Error("Couldn't read the image."));
      else resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    };
    reader.readAsDataURL(file);
  });
}

export type EditorStatus = {
  dirty: boolean;
  error: "save-failed" | "changed-on-disk" | null;
};
export type EditorActions = {
  save: () => Promise<void>;
  reload: () => Promise<void>;
  keep: () => Promise<void>;
  discard: () => void;
};
export function LocalDocument({
  file,
  projectId,
  path,
  memberId,
  workspaceId,
  maySave,
  onSaved,
  onEdit,
  onStatus,
  actions,
}: {
  file: FileSnapshot;
  projectId: string;
  path: string;
  memberId: string;
  workspaceId: string;
  maySave: () => boolean;
  onSaved: () => void;
  onEdit: () => void;
  onStatus: (s: EditorStatus) => void;
  actions: RefObject<EditorActions | null>;
}) {
  const section = useRef<HTMLElement>(null);
  const closing = useRef<{ close: () => void; cancel?: () => void } | null>(
    null,
  );
  const [pendingClose, setPendingClose] = useState(false);
  const finishClose = useCallback((allow: boolean) => {
    const request = closing.current;
    closing.current = null;
    setPendingClose(false);
    if (allow) request?.close();
    else request?.cancel?.();
  }, []);
  const ref = {
    projectId,
    path,
    expectedMemberId: memberId,
    expectedWorkspaceId: workspaceId,
  };
  const [save] = useState(
    () =>
      new DocumentSave(file, async (content, revision, source) => {
        if (!maySave())
          throw new Error("Write access to this project is unavailable.");
        return z.object({ revision: z.string() }).parse(
          await localCommand("local.files.write", {
            ...ref,
            content,
            revision,
            source,
          }),
        ).revision;
      }),
  );
  const [value, setValue] = useState(file.content),
    timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
    alive = useRef(true),
    blocked = useRef<EditorStatus["error"]>(null);
  const latest = useRef({ onSaved, onStatus, ref });
  useEffect(() => {
    latest.current = { onSaved, onStatus, ref };
  });
  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    if (
      blocked.current ||
      (!save.running && save.current === save.saved.content)
    )
      return;
    try {
      await save.flush();
      if (alive.current) latest.current.onSaved();
    } catch (e) {
      blocked.current =
        e instanceof LocalCommandError && e.code === "file_changed"
          ? "changed-on-disk"
          : "save-failed";
    }
    if (alive.current)
      latest.current.onStatus({
        dirty: save.current !== save.saved.content,
        error: blocked.current,
      });
  }, [save]);
  useEffect(
    () =>
      registerBranchSave({ workspaceId, memberId, projectId }, async () => {
        await flush();
        return (
          alive.current &&
          !blocked.current &&
          !save.running &&
          save.current === save.saved.content
        );
      }),
    [workspaceId, memberId, projectId, flush, save],
  );
  useEffect(() => {
    alive.current = true;
    async function reload() {
      clearTimeout(timer.current);
      await save.running?.catch(() => {});
      const disk = z
        .object({
          content: z.string(),
          revision: z.string(),
          source: z.string().optional(),
        })
        .parse(await localCommand("local.files.read", latest.current.ref));
      save.current = disk.content;
      save.saved = disk;
      blocked.current = null;
      setValue(disk.content);
      latest.current.onStatus({ dirty: false, error: null });
      latest.current.onSaved();
    }
    async function keep() {
      clearTimeout(timer.current);
      await save.running?.catch(() => {});
      try {
        save.saved = z
          .object({
            content: z.string(),
            revision: z.string(),
            source: z.string().optional(),
          })
          .parse(await localCommand("local.files.read", latest.current.ref));
      } catch (e) {
        const info = await localCommand(
          "local.files.info",
          latest.current.ref,
        ).catch((err) => {
          if (err instanceof LocalCommandError && err.code === "not_found")
            return null;
          throw err;
        });
        if (info !== null) throw e;
        const content = save.current;
        const r = z.object({ revision: z.string() }).parse(
          await localCommand("local.files.create", {
            ...latest.current.ref,
            content,
          }),
        );
        save.saved = { revision: r.revision, content };
      }
      blocked.current = null;
      await flush();
      latest.current.onStatus({
        dirty: save.current !== save.saved.content,
        error: blocked.current,
      });
      latest.current.onSaved();
    }
    actions.current = {
      save: async () => {
        if (blocked.current === "save-failed") blocked.current = null;
        await flush();
      },
      reload,
      keep,
      discard: () => {
        clearTimeout(timer.current);
        save.current = save.saved.content;
        blocked.current = null;
        setValue(save.saved.content);
        latest.current.onStatus({ dirty: false, error: null });
      },
    };
    async function guard(e: Event) {
      if (
        !(e instanceof CustomEvent) ||
        e.defaultPrevented ||
        (save.current === save.saved.content && !save.running)
      )
        return;
      const frame = section.current?.closest("[data-frame]");
      if (
        !frame ||
        frame.getAttribute("data-frame") !== e.detail?.frameId ||
        typeof e.detail.close !== "function"
      )
        return;
      e.preventDefault();
      if (closing.current) {
        e.detail.cancel?.();
        return;
      }
      const request = { close: e.detail.close, cancel: e.detail.cancel };
      closing.current = request;
      if (blocked.current === "save-failed") blocked.current = null;
      await flush();
      if (!alive.current || closing.current !== request) return;
      if (save.current === save.saved.content) finishClose(true);
      else setPendingClose(true);
    }
    document.addEventListener("work-system:before-close-frame", guard);
    const hide = () => void flush();
    const unload = (e: BeforeUnloadEvent) => {
      if (save.current !== save.saved.content) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("pagehide", hide);
    window.addEventListener("beforeunload", unload);
    return () => {
      document.removeEventListener("work-system:before-close-frame", guard);
      actions.current = null;
      alive.current = false;
      const request = closing.current;
      closing.current = null;
      request?.cancel?.();
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("beforeunload", unload);
      void flush();
    };
  }, [actions, finishClose, flush, save]);
  useEffect(() => {
    if (save.accept(file)) {
      blocked.current = null;
      setValue(save.current);
      latest.current.onStatus({ dirty: false, error: null });
    } else if (
      !save.running &&
      save.current !== save.saved.content &&
      save.saved.revision !== file.revision
    ) {
      blocked.current = "changed-on-disk";
      latest.current.onStatus({ dirty: true, error: blocked.current });
    }
  }, [file, save]);
  return (
    <section
      ref={section}
      aria-label="Markdown document"
      onBlurCapture={(e) => {
        if (
          !(e.relatedTarget instanceof Node) ||
          !e.currentTarget.contains(e.relatedTarget)
        )
          void flush();
      }}
      onKeyDownCapture={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          void flush();
        }
      }}
    >
      <MarkdownEditor
        ariaLabel="Edit Markdown"
        onInsertFiles={async (files, origin, signal) => {
          const source = save.saved.source;
          if (!source)
            throw new Error("Reload this document before inserting an image.");
          const media = [];
          for (const file of files) {
            signal.throwIfAborted();
            const data = await imageData(file);
            signal.throwIfAborted();
            const { relativePath } = z
              .object({ relativePath: z.string() })
              .parse(
                await localCommand("local.saveImage", {
                  ...ref,
                  source,
                  mimeType: file.type,
                  data,
                  ...(origin === "paste" ? {} : { originalName: file.name }),
                }),
              );
            media.push({
              kind: "image" as const,
              uri: relativePath,
              label: "",
            });
            if (!signal.aborted) latest.current.onSaved();
          }
          return media;
        }}
        value={value}
        onChange={(s) => {
          onEdit();
          if (blocked.current === "save-failed") blocked.current = null;
          save.current = s;
          setValue(s);
          latest.current.onStatus({
            dirty: s !== save.saved.content,
            error: blocked.current,
          });
          clearTimeout(timer.current);
          timer.current = setTimeout(() => void flush(), 1000);
        }}
      />
      <CloseWithoutSavingDialog
        open={pendingClose}
        fileName={fileNameOf(path)}
        onOpenChange={(open) => {
          if (!open) finishClose(false);
        }}
        onClose={() => {
          if (!closing.current) return;
          clearTimeout(timer.current);
          save.current = save.saved.content;
          blocked.current = null;
          setValue(save.saved.content);
          latest.current.onStatus({ dirty: false, error: null });
          finishClose(true);
        }}
      />
    </section>
  );
}
