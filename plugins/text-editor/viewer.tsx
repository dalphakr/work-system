import { pluginBridge } from "@work-system/protocol/plugins";
import { Button } from "@work-system/ui/components/ui/button";
import { Empty, EmptyTitle } from "@work-system/ui/components/ui/empty";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { FileBannerArea } from "@work-system/ui/patterns/files/file-banner";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import { connectHost, HostError } from "../markdown/bridge";
import { type FileComment, fileComments } from "../markdown/comments";
import type { FileState } from "../markdown/file-sync";
import { fileTransition } from "../markdown/file-transition";
import { type Anchor, lineIndex } from "./anchors";
import {
  access,
  appInfo,
  context,
  type LinkedFile,
  textSync,
  toolInput,
  type Workspace,
} from "./document";
import { appearance, mountEditor } from "./editor";
import manifest from "./plugin.json";
import { fileMenu } from "./preferences";
import "./style.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing Text Editor container.");
const preview = root.dataset.entry === "preview";
const status = document.createElement("div");
const node = document.createElement("div");
node.className = preview ? "te-preview" : "te";
node.dataset.slot = preview ? "text-preview" : "file-text";
root.append(status, node);
const notices = createRoot(status);
function loading() {
  node.hidden = true;
  status.className = "flex flex-1 flex-col";
  notices.render(<Skeleton className="m-3 h-16" aria-busy="true" />);
}
function failed(retry: () => void) {
  node.hidden = true;
  status.className = "flex flex-1 flex-col";
  notices.render(
    <Empty>
      <EmptyTitle role="alert">Couldn't load this file.</EmptyTitle>
      <Button size="sm" variant="outline" onClick={retry}>
        Try again
      </Button>
    </Empty>,
  );
}

const change = z.object({
  uri: z.string(),
  reason: z.enum(["changed", "deleted", "sourceChanged"]).default("changed"),
  etag: z.string().optional(),
});
const action = z.object({ id: z.string(), revision: z.int() });
const transition = fileTransition();
let current: ReturnType<typeof openFile> | undefined;
let closed = false;
let scope: Workspace = {};
let saveBanner = false;
let failedSave = false;
let shareContext = false;
let menuRevision = 0;

function saveFailure(failed: boolean) {
  if (failedSave === failed) return;
  failedSave = failed;
  if (saveBanner)
    host.notify("work-system/notifications/save-failure", { failed });
  else
    notices.render(
      failed ? (
        <FileBannerArea
          banners={[{ kind: "save-failed" }]}
          onAction={() => current?.sync.flush()}
        />
      ) : null,
    );
}

function openFile(file: LinkedFile) {
  const uri = file.resourceUri;
  const rights = access(file, scope, preview);
  let view: ReturnType<typeof mountEditor> | undefined;
  let state: FileState | undefined;
  let retired = false;
  let pending: Anchor | undefined;
  let rows: readonly FileComment[] | null = null;
  let menuEditable: boolean | undefined;
  let contextTimer: ReturnType<typeof setTimeout> | undefined;
  let commentTimer: ReturnType<typeof setTimeout> | undefined;
  let lastContext = "";
  const comments = fileComments(host, (items) => {
    rows = items;
    updateAnchors();
  });
  const available = () =>
    !retired &&
    rights.project &&
    !!view &&
    state?.problem !== "source-changed" &&
    state?.problem !== "deleted";
  function updateAnchors() {
    if (!available() || !view) return;
    const relevant = rows?.filter(
      ({ anchor }) =>
        anchor && ("text" in anchor || anchor.plugin === manifest.name),
    );
    if (!pending && !relevant?.length) {
      if (rows) comments.report([]);
      return;
    }
    const locate = lineIndex(view.text());
    if (pending) {
      view.showLines(locate(pending) ?? undefined);
      // Monaco tracks the decoration across edits. Never move the caret
      // back to the thread when the host refreshes the comment list.
      pending = undefined;
    }
    if (relevant)
      comments.report(
        relevant
          .filter(({ anchor }) => anchor && !locate(anchor))
          .map(({ id }) => id),
      );
  }
  function contextLater() {
    if (!shareContext || !available()) return;
    clearTimeout(contextTimer);
    contextTimer = setTimeout(() => {
      if (!available()) return;
      const data = view?.context();
      if (!data) return;
      const key = JSON.stringify(data);
      if (key === lastContext) return;
      lastContext = key;
      void host.request("ui/update-model-context", data).catch(() => {
        lastContext = "";
      });
    }, 250);
  }
  function publishMenu() {
    if (
      !scope.fileMenu ||
      !rights.project ||
      !view ||
      menuEditable === view.editable
    )
      return;
    menuEditable = view.editable;
    const revision = ++menuRevision;
    const menu = fileMenu(revision, menuEditable);
    void host
      .request("work-system/files/menu", menu)
      .catch(async (error: unknown) => {
        if (retired || revision !== menuRevision) return;
        if (error instanceof HostError && error.code === "invalid_input") {
          // Older file menus have neither shortcut labels nor a Replace icon.
          try {
            await host.request(
              "work-system/files/menu",
              fileMenu(revision, menu.save, true),
            );
            return;
          } catch {
            /* Leave keyboard commands available. */
          }
        }
        if (revision === menuRevision) menuEditable = undefined;
      });
  }
  function clearContext() {
    clearTimeout(contextTimer);
    if (lastContext)
      void host
        .request("ui/update-model-context", {
          content: [],
          structuredContent: {},
        })
        .catch(() => {});
    lastContext = "";
  }
  function render(next: FileState) {
    if (retired) return;
    const before = state;
    state = next;
    if (
      next.problem === "load-failed" ||
      (next.problem === "save-failed" && !next.dirty)
    ) {
      // An external read can fail after a previously valid snapshot.
      // Do not expose that stale model as an editable fallback.
      view?.dispose();
      view = undefined;
      clearContext();
      comments.clear();
      failed(() => {
        loading();
        void sync.load();
      });
      return;
    }
    if (next.reopening || (next.problem === "deleted" && !next.dirty)) {
      view?.dispose();
      view = undefined;
      clearContext();
      comments.clear();
      loading();
      return;
    }
    if (!view) {
      status.className = "";
      notices.render(null);
      node.hidden = false;
      view = mountEditor(node, file, preview, next, scope.displayOptions, {
        edit: (text) => sync.edit(text),
        activity: contextLater,
        blur: () => {
          if (!retired && state?.dirty && !state.problem) void sync.flush();
        },
        readOnly: () => {
          void host.request("work-system/readOnlyNotice", {}).catch(() => {});
        },
      });
      if (available()) void comments.refresh();
      if (preview)
        host.notify("ui/notifications/size-changed", {
          height: Math.min(360, 24 + view.text().split("\n").length * 20),
        });
      updateAnchors();
      contextLater();
    } else view.apply(next);
    saveFailure(next.problem === "save-failed");
    publishMenu();
    if (!rights.project) return;
    if (!available()) {
      pending = undefined;
      comments.clear();
      view.showLines();
      clearContext();
    } else if (before?.text !== next.text) {
      clearTimeout(commentTimer);
      commentTimer = setTimeout(updateAnchors, 350);
      contextLater();
    }
  }
  const session = textSync(host, uri, rights.writable, render);
  const { sync } = session;
  return {
    get file() {
      return file;
    },
    rights,
    sync,
    async load() {
      loading();
      void host.request("resources/subscribe", { uri }).catch(() => {});
      await sync.load();
    },
    update(next: LinkedFile) {
      view?.setOptions(scope.displayOptions);
      if (
        next.lines?.start !== file.lines?.start ||
        next.lines?.end !== file.lines?.end
      ) {
        pending = undefined;
        view?.showLines(next.lines);
      }
      file = next;
      rights.canComment = access(next, scope, preview).canComment;
      publishMenu();
    },
    selection: () =>
      available() && rights.canComment ? (view?.selection() ?? null) : null,
    refresh() {
      if (available()) void comments.refresh();
    },
    reveal(anchor: Anchor) {
      if (
        rights.project &&
        !retired &&
        (!("plugin" in anchor) || anchor.plugin === manifest.name)
      ) {
        pending = anchor;
        updateAnchors();
      }
    },
    async invoke(id: string, revision: number) {
      if (
        !view ||
        revision !== menuRevision ||
        !scope.fileMenu ||
        !rights.project
      )
        return false;
      if (id === ":save") return view.editable && sync.flush();
      if (id === "find" || id === "replace") return view.find(id === "replace");
      return false;
    },
    overwrite: session.overwrite,
    dispose(revoke = false) {
      retired = true;
      clearTimeout(commentTimer);
      clearContext();
      comments.dispose();
      session.dispose(revoke);
      view?.dispose();
      view = undefined;
      saveFailure(false);
      void host.request("resources/unsubscribe", { uri }).catch(() => {});
    },
  };
}

async function show(file: LinkedFile) {
  if (closed) return;
  const previous = current;
  const same = previous && previous.file.resourceUri === file.resourceUri;
  if (same) {
    if (!transition.stayCurrent()) return;
    const next = access(file, scope, preview);
    if (
      previous.rights.writable === next.writable &&
      previous.rights.project === next.project &&
      previous.file.ref === file.ref
    ) {
      previous.update(file);
      return;
    }
    // Recreate the model on a grant change so undo cannot recover revoked
    // edits and renewed write access waits for a fresh conditional read.
    previous.dispose(true);
    current = openFile(file);
    await current.load();
    return;
  }
  await transition.switchFile(
    () => previous?.sync.flush() ?? Promise.resolve(true),
    async () => {
      previous?.dispose();
      current = openFile(file);
      await current.load();
    },
  );
}
function teardown() {
  if (closed) return;
  closed = true;
  transition.close();
  current?.dispose();
  current = undefined;
  notices.unmount();
}
const host = connectHost(async (method, params) => {
  if (closed) return {};
  switch (method) {
    case "ping":
      return {};
    case "ui/resource-teardown":
      teardown();
      return {};
    case "ui/notifications/tool-input": {
      const input = toolInput.safeParse(params);
      if (input.success) await show(input.data.arguments.file);
      return {};
    }
    case "ui/notifications/host-context-changed": {
      const update = context.parse(params);
      appearance(update.theme);
      const next = update["work-system/context"];
      if (next) {
        scope = next.file ? next : { ...scope, ...next };
        const file = next.file ?? current?.file;
        if (file) await show(file);
      }
      return {};
    }
    case "notifications/resources/updated": {
      const event = change.parse(params);
      if (current?.file.resourceUri === event.uri)
        await current.sync.changed(event.reason, event.etag);
      return {};
    }
    case "work-system/save":
      return { saved: (await current?.sync.flush()) ?? false };
    case "work-system/resolveConflict": {
      const input = pluginBridge[method].parse(params);
      return {
        saved:
          input.choice === "overwrite"
            ? ((await current?.overwrite(input.etag)) ?? false)
            : ((await current?.sync.resolve(input.choice)) ?? false),
      };
    }
    case "work-system/files/action": {
      const { id, revision } = action.parse(params);
      return { accepted: (await current?.invoke(id, revision)) ?? false };
    }
    case "work-system/comments.selection":
      return { selection: current?.selection() ?? null };
    case "work-system/notifications/comments-changed":
      current?.refresh();
      return {};
    case "work-system/notifications/anchor-selected":
      current?.reveal(pluginBridge[method].parse(params).anchor);
      return {};
  }
});
let initializing = false;
let initialized = false;
async function initialize() {
  if (closed || initializing || initialized) return;
  initializing = true;
  loading();
  try {
    const request = await host.request("ui/initialize", {
      protocolVersion: "2026-01-26",
      appInfo,
      appCapabilities: preview
        ? {}
        : { experimental: { "work-system/fileSync": {} } },
    });
    if (closed) return;
    const result = z
      .object({
        hostContext: context,
        hostCapabilities: z
          .object({ updateModelContext: z.unknown().optional() })
          .optional(),
      })
      .parse(request);
    const init = result.hostContext;
    appearance(init.theme ?? "light");
    scope = init["work-system/context"] ?? {};
    if (scope.readerLayout === "ipad" && !preview) node.dataset.reader = "ipad";
    saveBanner = init["work-system/saveBanner"] === true;
    shareContext = !preview && !!result.hostCapabilities?.updateModelContext;
    initialized = true;
    host.notify("ui/notifications/initialized");
    if (scope.file) await show(scope.file);
  } catch {
    if (!closed)
      failed(
        initialized
          ? () => {
              if (scope.file) void show(scope.file);
            }
          : initialize,
      );
  } finally {
    initializing = false;
  }
}
window.addEventListener(
  "pagehide",
  () => {
    teardown();
    host.dispose();
  },
  { once: true },
);
void initialize();
