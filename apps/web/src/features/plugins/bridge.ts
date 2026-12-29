import {
  AppBridge,
  type McpUiHostContext,
  McpUiHostContextSchema,
  PostMessageTransport,
} from "@modelcontextprotocol/ext-apps/app-bridge";
import type { Protocol } from "@modelcontextprotocol/sdk/shared/protocol.js";
import {
  ErrorCode,
  McpError,
  type Notification,
  type Request,
  type Result,
} from "@modelcontextprotocol/sdk/types.js";
import { conversationCommands } from "@work-system/protocol/conversations";
import type { FileAnchor } from "@work-system/protocol/file-comments";
import {
  deferInlineData,
  inlineDataChunk,
  inlineDataRequest,
} from "@work-system/protocol/plugin-inline-data";
import {
  type PluginModelContext,
  pluginModelContext,
} from "@work-system/protocol/plugin-screen-context";
import {
  pluginBridge,
  pluginBridgeResults,
  pluginCommands,
  pluginOpenInput,
} from "@work-system/protocol/plugins";
import { fileFormatOf } from "@work-system/ui/patterns/files/file-format";
import pluginTokens from "@work-system/ui/styles/tokens.css?raw";
import { z } from "zod";
import { failureText } from "../../action-failure";
import { CommandError, callCommand, parseCommandInput } from "../../api";
import { copyText } from "../../clipboard";
import type { ScreenLocation } from "../../feature";
import {
  historyAccessChanged,
  historyIssueChanged,
} from "../../history-access";
import { isIPad } from "../../ipad/platform.ts";
import { noticeRefresh } from "../../notification-delivery";
import {
  type DraftFrameKind,
  linkedDraftFrame,
  pluginMessageRequests,
} from "../../plugin-draft-frames";
import { createUuid } from "../../uuid";
import type {
  PluginDraft,
  PluginDraftReceiver,
} from "../conversations/plugin-composer";
import {
  readPostedQuery,
  readUpdatedPostedQuery,
} from "../conversations/posted-query-queue";
import { LocalCommandError, localCommand } from "../local/client";
import { localDataChange, localDataChanged } from "../local/data-events";
import { isLocalFolderRequired } from "../local/folder-required";
import {
  localFileSourceChange,
  localFileSourceChanged,
} from "../local/project-events";
import { createAppPicker } from "./app-picker";
import { blockWrite, fileBlockInput } from "./block-input";
import { requestCompanion } from "./companion-request";
import { customFileRequest, type ShowCustomFile } from "./custom-file-request";
import { diskConflict, resolveConflict } from "./disk-conflict";
import { displayOptions } from "./display-options";
import { showDocumentPicker } from "./document-picker";
import { documentQueryBinding } from "./document-query-binding";
import { parentDocument } from "./document-reference";
import { deviceAllowEmbed } from "./embed-device-allow";
import { documentEmbed, readDocumentEmbed } from "./embed-document";
import { type EmbeddedPeer, embedLeases, embedTransport } from "./embed-lease";
import {
  embedWidgetAction,
  type WidgetAction,
  type WidgetStart,
} from "./embed-presentation";
import { embedReference } from "./embed-reference";
import { prepareFileEmbed } from "./file-embed";
import {
  fileViewerStatus,
  previousFileViewer,
  trackFileViewer,
} from "./file-embed-installation";
import { type DocumentMenu, fileMenuSchema } from "./file-menu";
import type { ExportRequest } from "./file-output";
import { fileQueryEditors } from "./file-query-editors.ts";
import { openFileRow, rowInput } from "./file-row";
import {
  type ProjectFile,
  readSelectedBundle,
  selectProjectFiles,
} from "./file-select";
import { fileWorkspace } from "./file-workspace";
import { framePageScript } from "./frame-page-script";
import { desktopFramePages, observeFramePages } from "./frame-pages";
import {
  type PluginView,
  viewGateway,
  type WorkingCopyComments,
} from "./gateway";
import captureInput from "./guest-input.js?raw";
import { assertIPadView } from "./ipad-gateway.ts";
import { isIssueReference, readFileIssue } from "./issue-reference";
import { type JobBinding, jobBinding, jobFile } from "./job-access.ts";
import { jobSession } from "./job-session";
import {
  classify,
  fileMetadataTarget,
  localLinkMetadata,
  resolveLinkMetadata,
} from "./link-metadata";
import { type PluginTarget, pluginLocation } from "./location";
import { mediaUrl } from "./media";
import { mediaSurface } from "./media-surface";
import { observedPaste } from "./observed-paste";
import { openaiCompatScript } from "./openai-compat-script";
import { withOpenaiFallback } from "./openai-compat-transport";
import { watchFilePage } from "./page-position";
import { documentPickerData } from "./picker-data";
import {
  documentLinkAddress,
  documentLinkDestination,
  MissingWikiName,
  referenceDestination,
  referenceLocation,
} from "./reference-target";
import { remoteFileUpdates } from "./remote-file-updates";
import { loadSandboxProxy, resourceDocument } from "./sandbox";
import proxy from "./sandbox-proxy.html?raw";
import { openSavedWidget, savedWidgetReference } from "./saved-widget";
import { savedWidgetEmbed } from "./saved-widget-embed";
import { sendScreenInput } from "./screen-input";
import { sourceObserver } from "./source-observer";
import { announceSqliteChange, onSqliteChange } from "./sqlite-changes";
import { filePermissions, type viewAccess } from "./view-access";
import { parseWidgetState, type WidgetStateStore } from "./widget-state";

export interface HostEvents {
  builtinQueryFile?: boolean;
  saveFailure?: (failed: boolean) => void;
  /** 07 PB-08: where this frame's window.openai.widgetState is kept on this device. */
  widgetState?: WidgetStateStore;
  /** 07 PB-08: window.openai.requestModal opens the view in a Drawer tab beside this one. */
  requestModal?: (modal: NonNullable<PluginTarget["modal"]>) => void;
  /** 07 PB-08: window.openai.uploadFile stores the file as an unposted attachment and returns its id. */
  uploadFile?: (file: File, signal: AbortSignal) => Promise<string>;
  workingCopyComments?: WorkingCopyComments;
  releaseChanged?: (viewId: string) => void;
  oversizedFile?: (failure?: { byteSize?: number }) => void;
  /** 07 CF-26: this device needs a linked local folder to read the attached project file. */
  localFolderRequired?: () => void;
  /** 06 FM-10, 07 CF-26: whether this device has linked the project's local folder. */
  hasLocalFolder?: (projectId: string, signal: AbortSignal) => Promise<boolean>;
  /** 07 widget allow state: opens AllowPluginDialog in the host and returns true on Allow. */
  reviewEmbedDevicePermission?: (
    input: {
      pluginId: string;
      displayName: string;
      memberId: string;
    },
    signal: AbortSignal,
  ) => Promise<boolean>;
  nativeMedia?: boolean;
  fileMenu?: (menu: DocumentMenu | undefined) => void;
  /** The guest may frame https pages (06 FM-02, bundled Markdown plugin only). */
  framePages?: boolean;
  postedImageOrigin?: string;
  savedWidgetName(name: string): string;
  widgetFrame: WidgetStart["frame"];
  openWidgetFile: (
    location: ScreenLocation,
    action: Exclude<WidgetAction, "reload" | "download">,
  ) => void;
  pageChanged?: (page: number, lifetime: AbortSignal) => void;
  createCustomFile?: ShowCustomFile;
  openComments?: (viewId: string) => void;
  /** P-257: a user action in the frame failed; the host shows the sentence as a notice. */
  downloadAttachment?: (id: string, signal: AbortSignal) => Promise<Blob>;
  saveDownload?: (blob: Blob, name: string) => void;
  actionFailed?: (title: string) => void;
  /** 02 S-81: ⌘S in a file frame. The view saves only a writable, pending fileSync edit. */
  saveShortcut?: () => void | Promise<void>;
  composeComment?: (
    viewId: string,
    anchor: FileAnchor,
    signal: AbortSignal,
  ) => Promise<void>;
  commentMenu: (menu: {
    x: number;
    y: number;
    threads: ScreenLocation[];
    select: (id: string) => Promise<void>;
  }) => void;
  missingWikiName: (name: string) => void;
  referenceMenu: (menu: {
    x: number;
    y: number;
    external: boolean;
    resolve: () => Promise<ScreenLocation | URL>;
  }) => void;
  openQueryEditor?: (target: {
    sql: string;
    rdb: string;
    branch: string;
  }) => void;
  openLocation: (
    location: ScreenLocation,
    gesture:
      | "click"
      | "longPress"
      | "modifierClick"
      | "middleClick"
      | "keyboard",
    element: "file" | "link" | "thread",
  ) => void;
  initialized: () => void;
  readOnlyNotice: () => void;
  navigate: (path: string) => void;
  link: (url: URL) => void;
  context?: (context: PluginModelContext) => void;
  initialModelContext?: PluginModelContext;
  message: (
    viewId: string,
    threadId: string | undefined,
    text: string,
    send: boolean,
    delivery: {
      kind?: DraftFrameKind;
      target: "active" | "new";
      signal: AbortSignal;
      pluginMessage?: PluginDraft["pluginMessage"];
    },
  ) => ReturnType<PluginDraftReceiver>;
  editing: (dirty: boolean) => Promise<void>;
  resize: (height: number) => void;
  expand: () => void;
  error: (error: Error) => void;
  diskChanged: (banner: ReturnType<typeof diskConflict> | undefined) => void;
  /** A built-in reader reopens a changed checkout without asking to keep edits. */
  refreshReader?: (viewId: string) => boolean;
  sourceChanged: (
    banner:
      | {
          original?: { folderPath: string; branch: string };
          resolve: (choice: "keepEditing" | "reload") => Promise<boolean>;
        }
      | undefined,
  ) => void;
  deleted: (
    banner:
      | { resolve: (choice: "recreate" | "discard") => Promise<boolean> }
      | undefined,
  ) => void;
  dirty: () => boolean;
}
const object = z.record(z.string(), z.unknown());
function result(value: unknown) {
  if (!value || typeof value !== "object") return { value };
  if (Array.isArray(value)) return { items: value };
  return object.parse(value);
}
const emptyModelContext: PluginModelContext = {
  content: [],
  structuredContent: {},
};
const appearanceSchema = McpUiHostContextSchema.pick({
  theme: true,
  styles: true,
});
function hostAppearance() {
  const root = document.documentElement;
  const computed = getComputedStyle(root);
  const token = (name: string) => computed.getPropertyValue(name).trim();
  return appearanceSchema.parse({
    theme: root.classList.contains("dark") ? "dark" : "light",
    styles: {
      variables: {
        "--color-background-primary": token("--background"),
        "--color-background-secondary": token("--muted"),
        "--color-text-primary": token("--foreground"),
        "--color-text-secondary": token("--muted-foreground"),
        "--color-border-primary": token("--border"),
        "--font-sans": computed.fontFamily,
        "--border-radius-md": token("--radius"),
      },
    },
  });
}
export function mountBridge(
  frame: HTMLIFrameElement,
  target: PluginTarget,
  view: PluginView,
  events: HostEvents,
  mediaOrigins: readonly string[],
  access: ReturnType<typeof viewAccess>,
  embedded?: EmbeddedPeer,
) {
  if (isIPad()) assertIPadView(target, view);
  const peer = embedded?.window ?? frame.contentWindow;
  if (!peer) throw new Error("Plugin frame is unavailable.");
  const depth = embedded?.depth ?? 2;
  const controller = new AbortController();
  const attached = view.hostContext.file;
  const workspaceFiles = embedded ? undefined : fileWorkspace(view, target);
  // A folder custom file's root and the files inside it belong to the attached file.
  const withinAttached = (uri: string) =>
    !!attached &&
    (uri === attached.resourceUri ||
      uri.startsWith(`${attached.resourceUri.replace(/\/$/, "")}/`));
  const postedImage =
    !embedded &&
    events.nativeMedia &&
    events.postedImageOrigin &&
    target.entrypoint === "preview" &&
    view.header === false &&
    target.pluginId === view.pluginId &&
    attached?.attachment &&
    target.attachmentId === attached.attachmentId &&
    attached.resourceUri === `attachment://${attached.attachmentId}` &&
    fileFormatOf(attached.name) === "image"
      ? { file: attached, postId: events.postedImageOrigin }
      : undefined;
  const blockFile =
    !embedded &&
    target.entrypoint === "file" &&
    attached &&
    "path" in attached &&
    /\.(md|markdown)$/iu.test(attached.path)
      ? attached
      : undefined;
  const token = createUuid();
  const guestWindow = () => (peer.length > 0 ? peer[0] : undefined);
  const inputs = rowInput(() => performance.now());
  const creation = customFileRequest(() => performance.now());
  let composeInput: { quote: string; at: number } | undefined;
  // Real clicks and key presses from the last 1.5 seconds, oldest first.
  let inputTimes: number[] = [];
  const recentInputs = () =>
    inputTimes.filter((at) => performance.now() - at <= 1500);
  // The input evidence comes straight from the guest, while the request may
  // come through the proxy or an embed port, so a request can arrive first.
  const inputWaiters = new Set<() => void>();
  window.addEventListener(
    "message",
    (event) => {
      if (
        event.origin !== "null" ||
        event.source !== guestWindow() ||
        event.data?.documentBinding !== token ||
        event.data.action !== "compose"
      )
        return;
      const quote = event.data.quote;
      composeInput =
        typeof quote === "string" && quote.length <= 2000
          ? { quote, at: performance.now() }
          : undefined;
    },
    { signal: controller.signal },
  );
  function observeInput(message: MessageEvent) {
    if (
      message.origin !== "null" ||
      (message.data?.assetDismiss !== token &&
        message.data?.customFileActivation !== token &&
        message.data?.rowBinding !== token &&
        message.data?.inputActivation !== token) ||
      message.source !== guestWindow()
    )
      return;
    if (message.data?.assetDismiss === token) host.assets?.click(undefined);
    if (message.data?.customFileActivation === token) {
      const choice = message.data.assetChoice;
      host.assets?.click(choice?.uri, choice?.label);
      if (!choice) creation.observeClick();
    }
    if (message.data?.inputActivation === token) {
      inputTimes = [...recentInputs(), performance.now()];
      for (const wake of inputWaiters) wake();
    }
    if (
      message.data?.rowBinding === token &&
      typeof message.data.gesture === "string"
    )
      inputs.observe(
        message.data.gesture,
        message.data.location,
        message.data.reference,
        message.data.x,
        message.data.y,
        message.data.commentIds,
      );
  }
  window.addEventListener("message", observeInput, {
    signal: controller.signal,
  });
  // Each real click or key press in the frame authorizes one copy or link.
  async function takeInput() {
    if (recentInputs().length === 0)
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          inputWaiters.delete(wake);
          resolve();
        };
        const timer = setTimeout(wake, 200);
        inputWaiters.add(wake);
      });
    inputTimes = recentInputs();
    return inputTimes.shift() !== undefined;
  }
  const host = viewGateway(
    target,
    view,
    controller.signal,
    embedded ? undefined : events.workingCopyComments,
    events.builtinQueryFile,
  );
  const viewId = view.hostViewId ?? view.viewId;
  const messageReference = pluginMessageRequests(viewId);
  const localQueryFile =
    target.source === "installed" && target.fileSource === "local"
      ? blockFile
      : undefined;
  const localQuery =
    localQueryFile && (view.hostViewId || events.builtinQueryFile)
      ? documentQueryBinding(
          viewId,
          localQueryFile.resourceUri,
          localCommand,
          (edit) => {
            controller.signal.throwIfAborted();
            access.assertAllowed(edit && "work-system/editing", edit);
          },
          () => observer?.get()?.state !== "sourceChanged",
          async () => {
            await observer?.check();
          },
        )
      : undefined;
  const supportsDocumentMetric =
    !!localQuery ||
    (target.source === "installed" &&
      target.fileSource === "remote" &&
      !!blockFile);
  const localProject =
    attached &&
    "projectId" in attached &&
    target.entrypoint === "file" &&
    target.fileSource === "local"
      ? attached
      : undefined;
  const initialPermissions =
    localProject && filePermissions(localProject, access.get());
  const options =
    target.source === "installed" && view.displayOptions?.length
      ? displayOptions(
          view.hostContext.workspace.id,
          view.hostContext.member.id,
          view.pluginId,
          view.displayOptions,
        )
      : undefined;
  let fileHostContext = {
    ...view.hostContext,
    ...(options && { displayOptions: options.read() }),
    ...(localProject &&
      initialPermissions && {
        ...initialPermissions,
        file: { ...localProject, ...initialPermissions },
      }),
    ...(supportsDocumentMetric && { documentMetric: true }),
    ...(workspaceFiles && {
      fileWorkspace: true,
      printPdf: true,
      fileMenu: !!events.fileMenu,
      backgroundJobs:
        !view.hostViewId &&
        target.source === "installed" &&
        (initialPermissions?.writable ?? !!attached?.writable),
    }),
  };
  const queryEditors = fileQueryEditors();
  let documentQueryRequested = false;
  let documentQueryAccess = new AbortController();
  let documentQueryInvalidated = false;
  let localReads = 0;
  const localQueryDatabases = new Set<string>();
  if (
    target.source === "installed" &&
    target.entrypoint === "file" &&
    attached
  ) {
    const invalidate = () => {
      queryEditors.clear();
      localQuery?.invalidate();
      documentQueryAccess.abort(
        new CommandError(
          "conflict",
          "The document changed. Run the query again.",
          409,
        ),
      );
      documentQueryAccess = new AbortController();
      if (documentQueryRequested) documentQueryInvalidated = true;
      if (documentQueryRequested && initialized)
        void extensions
          .notification({
            method: "work-system/notifications/query-invalidated",
            params: {},
          })
          .catch(() => {});
    };
    const stop = access.subscribe(invalidate);
    window.addEventListener(historyAccessChanged, invalidate, {
      signal: controller.signal,
    });
    if (localQuery && !target.ref) {
      window.addEventListener(
        localDataChanged,
        (event) => {
          if (!(event instanceof CustomEvent)) return;
          const change = localDataChange.safeParse(event.detail).data;
          if (
            change?.expectedWorkspaceId === view.hostContext.workspace.id &&
            change.expectedMemberId === view.hostContext.member.id &&
            (change.rdb === view.hostContext.workspace.id ||
              localQueryDatabases.has(change.rdb) ||
              localReads > 0)
          )
            invalidate();
        },
        { signal: controller.signal },
      );
    }
    controller.signal.addEventListener("abort", stop, { once: true });
  }
  const paste = observedPaste({
    version: () => {
      const current = access.get();
      return current.state === "active" &&
        current.writable &&
        target.entrypoint === "file" &&
        target.fileSource === "local" &&
        !target.ref &&
        host.sourceUri() === attached?.resourceUri
        ? host.fileVersion()
        : undefined;
    },
    prepare: ({ operationId, uri, ifMatch, revision, kind, images }) => {
      access.assertAllowed("work-system/assets.paste", {});
      return localCommand("local.plugin.prepareAssets", {
        viewId,
        uri,
        ifMatch,
        revision,
        operationId,
        kind,
        images,
      });
    },
    cancel: (operationId, uri) =>
      localCommand("local.plugin.cancelAssets", { viewId, uri, operationId }),
  });
  const stopPasteAccess = access.subscribe(() => {
    const status = access.get();
    if (status.state !== "active" || !status.writable) void paste.invalidate();
  });
  let context = McpUiHostContextSchema.parse({
    ...hostAppearance(),
    displayMode: target.entrypoint === "preview" ? "inline" : "fullscreen",
    availableDisplayModes: ["inline", "fullscreen"],
    locale: navigator.language,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(events.initialModelContext &&
      !embedded && {
        "openai/modelContext": events.initialModelContext,
      }),
    ...{
      "openai/deepLink": view.hostContext.path,
      "work-system/context": fileHostContext,
      ...(!embedded &&
        events.saveFailure && { "work-system/saveBanner": true }),
    },
  });
  const bridge = new AppBridge(
    null,
    { name: "Work System", version: "0.1" },
    {
      ...(view.toolName === null ? {} : { serverTools: {} }),
      serverResources: {},
      openLinks: {},
      ...(!embedded && events.context && { updateModelContext: { text: {} } }),
      message: { text: {} },
      experimental: { "work-system": {} },
    },
    { hostContext: context },
  );
  // The guest may publish its first menu immediately after its initialized
  // notification. The SDK delivers notifications and requests asynchronously.
  let menusInitialized: () => void;
  const menuReady = new Promise<void>((resolve) => {
    menusInitialized = resolve;
    controller.signal.addEventListener("abort", () => resolve(), {
      once: true,
    });
  });
  let initialized = false,
    loaded = false;
  function updateHostContext(change: Partial<McpUiHostContext>) {
    context = { ...context, ...change };
    if (initialized) bridge.setHostContext(context);
  }
  if (options) {
    const unsubscribe = options.subscribe(() => {
      fileHostContext = { ...fileHostContext, displayOptions: options.read() };
      updateHostContext({ "work-system/context": fileHostContext });
    });
    controller.signal.addEventListener("abort", unsubscribe, { once: true });
  }
  if (localProject) {
    const applyPermissions = () => {
      const permissions = filePermissions(localProject, access.get());
      if (
        !permissions ||
        (permissions.writable === fileHostContext.file?.writable &&
          permissions.canComment === fileHostContext.file.canComment)
      )
        return;
      fileHostContext = {
        ...fileHostContext,
        ...permissions,
        file: { ...localProject, ...permissions },
        ...(workspaceFiles && {
          backgroundJobs: !view.hostViewId && permissions.writable,
        }),
      };
      updateHostContext({ "work-system/context": fileHostContext });
    };
    controller.signal.addEventListener(
      "abort",
      access.subscribe(applyPermissions),
      { once: true },
    );
  }
  const timeout = window.setTimeout(
    () => events.error(new Error("The plugin took too long to respond.")),
    30000,
  );
  const report = (cause: unknown) => {
    if (!controller.signal.aborted)
      events.error(
        cause instanceof Error ? cause : new Error("Couldn't load the plugin."),
      );
  };
  const fileUpdates = remoteFileUpdates(
    target,
    view.hostContext,
    access,
    window,
    controller.signal,
    (uri) => {
      if (deferPages) originalDocument.record(undefined, undefined);
      void extensions
        .notification({
          method: "notifications/resources/updated",
          params: { uri, reason: "changed" },
        })
        .catch(report);
    },
  );
  // Kept for this mount when the frame has no device storage, such as an embed.
  let widgetState = events.widgetState?.read() ?? null;
  const deferPages =
    !embedded &&
    events.framePages &&
    target.entrypoint === "file" &&
    desktopFramePages();
  const deferred =
    target.entrypoint === "preview"
      ? deferInlineData(view.resource.text)
      : undefined;
  const screenHtml = deferred?.html ?? view.resource.text;
  bridge.onsandboxready = () => {
    if (loaded || controller.signal.aborted) return;
    loaded = true;
    void bridge
      .sendSandboxResourceReady({
        html: resourceDocument(
          `<script data-asset-picker="${!!host.assets}" data-blocks="${!!blockFile}" data-binding="${token}" data-depth="${depth}" data-posted-image="${!!postedImage}" data-comments="${!embedded && target.entrypoint === "file" && !!view.hostContext.file && "projectId" in view.hostContext.file}">${captureInput}</script>` +
            (deferPages
              ? `<meta name="work-system-deferred-frame-pages">${framePageScript}`
              : "") +
            openaiCompatScript(widgetState) +
            (screenHtml.includes("<!--work-system-ui-tokens-->")
              ? screenHtml.replace(
                  "<!--work-system-ui-tokens-->",
                  "<style>" +
                    pluginTokens.replace("@theme inline", ":root") +
                    "</style>",
                )
              : screenHtml),
          {
            ...view.csp,
            fileEngine:
              !!attached &&
              (target.entrypoint === "file" || target.entrypoint === "preview"),
          },
          mediaOrigins,
          window.location.origin,
          !embedded &&
            !!events.framePages &&
            !(
              deferPages &&
              window.workSystemFramePages?.presentation === "native"
            ),
        ),
      })
      .catch(report);
  };
  bridge.oninitialized = () => {
    if (initialized || controller.signal.aborted) return;
    initialized = true;
    menusInitialized();
    bridge.setHostContext(context);
    events.initialized();
    window.clearTimeout(timeout);
    const file = view.input.file;
    const input =
      target.entrypoint === "file" &&
      target.page !== undefined &&
      file &&
      typeof file === "object" &&
      !Array.isArray(file)
        ? { ...view.input, file: { ...file, page: target.page } }
        : view.input;
    void sendScreenInput(bridge, input, view.result, controller.signal)
      .then(() => fileUpdates?.start())
      .catch(report);
  };
  window.addEventListener(
    "message",
    (message: MessageEvent) => {
      const data = message.data;
      if (
        message.origin !== "null" ||
        data?.pasteBinding !== token ||
        !initialized ||
        message.source !== guestWindow() ||
        !document.hasFocus() ||
        document.activeElement !== frame ||
        !(data.image instanceof Blob) ||
        !z.uuid().safeParse(data.inputId).success
      )
        return;
      const { inputId, image } = data;
      void paste
        .observe(inputId, image)
        .then(async (params) => {
          controller.signal.throwIfAborted();
          await extensions.notification({
            method: "work-system/notifications/assets-paste-ready",
            params:
              pluginBridge[
                "work-system/notifications/assets-paste-ready"
              ].parse(params),
          });
        })
        .catch((cause) => {
          if (!controller.signal.aborted)
            void extensions
              .notification({
                method: "work-system/notifications/assets-paste-failed",
                params: {
                  inputId,
                  error: {
                    code:
                      cause instanceof CommandError
                        ? cause.code
                        : "invalid_input",
                    message:
                      cause instanceof Error ? cause.message : "Paste failed.",
                  },
                },
              })
              .catch(report);
        });
    },
    { signal: controller.signal },
  );
  window.addEventListener(
    "message",
    (message: MessageEvent) => {
      const data = message.data;
      if (
        message.origin !== "null" ||
        !initialized ||
        !peer ||
        data?.jsonrpc !== undefined
      )
        return;
      const proxyDrop = message.source === peer && data?.hostFileDrop === true;
      const guestCapture =
        data?.dropBinding === token && message.source === guestWindow();
      if (
        (!proxyDrop && !guestCapture) ||
        !(data.files instanceof FileList) ||
        !Number.isFinite(data.x) ||
        !Number.isFinite(data.y)
      )
        return;
      void paste
        .drop(
          Array.from(data.files),
          { x: data.x, y: data.y },
          async (params) =>
            (
              await extensions.request(
                {
                  method: "work-system/assets.dropStart",
                  params:
                    pluginBridge["work-system/assets.dropStart"].parse(params),
                },
                pluginBridgeResults["work-system/assets.dropStart"],
                { signal: controller.signal, timeout: 5000 },
              )
            ).accepted,
          (params) =>
            extensions.notification({
              method: "work-system/notifications/assets-dropped",
              params:
                pluginBridge["work-system/notifications/assets-dropped"].parse(
                  params,
                ),
            }),
        )
        .catch(report);
    },
    { signal: controller.signal },
  );
  const ready = (method?: string, params?: unknown) => {
    access.assertAllowed(method, params);
    controller.signal.throwIfAborted();
    if (!initialized)
      throw new McpError(
        ErrorCode.InvalidRequest,
        "Initialize the view first.",
      );
  };
  // Display only. This signal cannot change dirty state, advance a revision or write a file.
  if (!embedded && events.saveFailure)
    bridge.setNotificationHandler(
      z.object({
        method: z.literal("work-system/notifications/save-failure"),
        params: z.object({ failed: z.boolean() }),
      }),
      ({ params }) => {
        if (
          initialized &&
          !controller.signal.aborted &&
          access.get().state === "active"
        )
          events.saveFailure?.(params.failed);
      },
    );
  if (!embedded && events.pageChanged) {
    const report = events.pageChanged;
    watchFilePage(
      bridge,
      target,
      view,
      () =>
        initialized &&
        !controller.signal.aborted &&
        access.get().state === "active",
      (page) => report(page, controller.signal),
    );
  }
  bridge.oncalltool = async (params) => {
    ready();
    if (view.toolName === null)
      throw new McpError(
        ErrorCode.MethodNotFound,
        "This package has no tools.",
      );
    try {
      const result = await host.tool(params.name, params.arguments);
      ready();
      // 07 CF-24, CF-25: a device plugin server may have committed to a
      // SQLite file of this custom file. Every frame of it, this one included,
      // reloads.
      if (bound && sqliteStamp) {
        announceSqliteChange(bound, null);
        watchSqlite();
      }
      return result;
    } catch (error) {
      if (
        (error instanceof CommandError || error instanceof LocalCommandError) &&
        error.code === "release_changed"
      ) {
        ready();
        events.releaseChanged?.(view.viewId);
        throw new McpError(ErrorCode.InvalidRequest, error.message, {
          code: error.code,
        });
      }
      throw error;
    }
  };
  const bound =
    target.entrypoint === "file" && target.fileSource === "local" && !target.ref
      ? view.hostContext.file?.resourceUri
      : undefined;
  const getSourceLabel = () =>
    bound && target.projectId
      ? localCommand("local.getStatus", {
          projectId: target.projectId,
          expectedMemberId: view.hostContext.member.id,
          expectedWorkspaceId: view.hostContext.workspace.id,
          checkoutOnly: true,
        })
          .then(
            (value) =>
              z
                .object({ folderPath: z.string(), branch: z.string() })
                .safeParse(value).data,
          )
          .catch(() => undefined)
      : undefined;
  const sourceLabel = getSourceLabel();
  // CF-11 keeps notifications on the outer URI. Poll and acknowledge only
  // the member whose version supplied the editor's save base.
  const observing = (uri: string) => !!bound && host.sourceUri() === uri;
  const observer = bound
    ? sourceObserver(
        async () => {
          ready();
          try {
            const value = await localCommand(
              "local.plugin.sourceStatus",
              {
                viewId: view.hostViewId ?? view.viewId,
                uri: host.sourceUri(),
              },
              controller.signal,
            );
            ready();
            const current = access.get();
            // A repository can remain readable after a write grant is revoked.
            // Ask the server to refresh this view even if its bytes did not change.
            if (
              current.state === "active" &&
              value &&
              typeof value === "object" &&
              "writable" in value &&
              typeof value.writable === "boolean" &&
              current.writable !== value.writable
            ) {
              await access.refresh();
              ready();
            }
            return value;
          } catch (error) {
            if (
              error instanceof LocalCommandError &&
              ["not_found", "forbidden"].includes(error.code) &&
              !controller.signal.aborted
            )
              access.revoke();
            throw error;
          }
        },
        async (next, previous) => {
          ready();
          queryEditors.clear();
          if (deferPages) originalDocument.record(undefined, undefined);
          localQuery?.invalidate();
          const reason =
            next.state === "sourceChanged" || previous.state === "sourceChanged"
              ? "sourceChanged"
              : next.state === "deleted"
                ? "deleted"
                : "changed";
          if (next.state !== "present" && events.refreshReader?.(view.viewId))
            return;
          await extensions.notification({
            method: "notifications/resources/updated",
            params: {
              uri: bound,
              reason,
              ...(next.state === "present" && { etag: next.etag }),
            },
          });
          ready();
          events.diskChanged(undefined);
          events.deleted(undefined);
          if (next.state === "sourceChanged") {
            const original = await sourceLabel;
            ready();
            events.sourceChanged({
              original,
              resolve: async (choice) => {
                const saved = await resolveConflict(
                  extensions,
                  { choice },
                  controller.signal,
                );
                if (
                  saved &&
                  choice === "keepEditing" &&
                  observer?.get()?.sameSource
                ) {
                  await extensions.notification({
                    method: "notifications/resources/updated",
                    params: { uri: bound, reason: "sourceChanged" },
                  });
                }
                return saved;
              },
            });
          } else {
            if (next.state === "deleted")
              events.deleted({
                resolve: (choice) =>
                  resolveConflict(extensions, { choice }, controller.signal),
              });
            else if (previous.state !== "sourceChanged" && events.dirty())
              events.diskChanged(
                diskConflict(extensions, next.etag, controller.signal),
              );
          }
        },
        controller.signal,
      )
    : undefined;
  // Only checked after a versioned read. The local authority never returns a path to the guest.
  // 07 CF-25: a transaction committed outside this frame is announced as
  // `changed` without an etag. The device stamp of the folder's SQLite files
  // catches one from outside the app. It starts with the frame's first SQLite
  // request, so other file views don't poll it.
  const sqliteChanged = () => {
    if (!bound || controller.signal.aborted) return;
    void extensions
      .notification({
        method: "notifications/resources/updated",
        params: { uri: bound, reason: "changed" },
      })
      .catch(report);
  };
  if (bound) onSqliteChange(bound, viewId, sqliteChanged, controller.signal);
  let sqliteStamp: Promise<string | null> | undefined;
  function watchSqlite() {
    if (bound) sqliteStamp = host.sqliteStamp().catch(() => null);
  }
  async function checkSqlite() {
    const previous = await sqliteStamp;
    if (previous === undefined) return;
    const next = host.sqliteStamp().catch(() => previous);
    sqliteStamp = next;
    if ((await next) !== previous) sqliteChanged();
  }
  // Streaming local media does not read the whole file and therefore has no
  // file revision for sourceObserver. Check only the checkout, without opening
  // another stream or reading its bytes on every focus change.
  let checkingStream = false;
  async function observeStream() {
    if (
      !events.nativeMedia ||
      !sourceLabel ||
      checkingStream ||
      observer?.get() ||
      !frame.getClientRects().length
    )
      return;
    checkingStream = true;
    try {
      const previous = await sourceLabel;
      if (!previous || controller.signal.aborted) return;
      const next = await getSourceLabel();
      if (
        next &&
        !controller.signal.aborted &&
        access.get().state === "active" &&
        (next.branch !== previous.branch ||
          next.folderPath !== previous.folderPath)
      )
        events.refreshReader?.(view.viewId);
    } finally {
      checkingStream = false;
    }
  }
  const observe = () => {
    if (access.get().state === "active" && !document.hidden) {
      void observeStream();
      void observer?.check().catch(() => {});
      void checkSqlite();
    }
  };
  const interval = observer
    ? window.setInterval(
        observe,
        attached && "kind" in attached && attached.kind === "folder"
          ? 1500
          : 5000,
      )
    : undefined;
  if (observer) {
    window.addEventListener("focus", observe);
    window.addEventListener(
      localFileSourceChanged,
      (event) => {
        if (!(event instanceof CustomEvent) || !target.projectId) return;
        const change = localFileSourceChange.safeParse(event.detail).data;
        if (
          change?.workspaceId === view.hostContext.workspace.id &&
          change.memberId === view.hostContext.member.id &&
          (change.reset || change.projectIds.has(target.projectId))
        )
          observe();
      },
      { signal: controller.signal },
    );
  }
  const documentUri = view.hostContext.file?.resourceUri;
  const originalDocument = parentDocument(documentUri, viewId);
  const pages =
    deferPages && documentUri
      ? observeFramePages(
          guestWindow,
          (url) =>
            frame.isConnected &&
            access.get().state === "active" &&
            originalDocument.hasFramePage(url),
          frame,
        )
      : undefined;
  if (pages) {
    const unwatch = originalDocument.onRevision(pages.refresh);
    const unlisten = access.subscribe(pages.refresh);
    controller.signal.addEventListener(
      "abort",
      () => {
        unwatch();
        unlisten();
        pages.dispose();
      },
      { once: true },
    );
  }
  const localDocument =
    !!view.hostContext.file &&
    "projectId" in view.hostContext.file &&
    target.fileSource === "local";
  function localFileReference(raw: string) {
    return (
      localDocument &&
      !classify(raw, window.location.origin) &&
      !raw.startsWith("#")
    );
  }
  async function ensureDocument(signal: AbortSignal) {
    if (originalDocument.loaded || !documentUri) return;
    const revision = fileUpdates?.signalFor(documentUri);
    const lifetime = revision ? AbortSignal.any([signal, revision]) : signal;
    const result = await host.resource(documentUri, lifetime);
    lifetime.throwIfAborted();
    signal.throwIfAborted();
    ready();
    if (originalDocument.loaded) return;
    const original = result.contents.find((item) => item.uri === documentUri);
    originalDocument.record(
      original && "text" in original ? original.text : undefined,
      original?._meta,
    );
  }
  async function readDocumentLink(raw: string) {
    const file = view.hostContext.file;
    if (
      !file ||
      !("path" in file) ||
      !/\.(md|markdown)$/iu.test(file.path) ||
      classify(raw, window.location.origin) ||
      raw.startsWith("#")
    )
      return;
    const address = documentLinkAddress(raw);
    if (!address) return;
    await ensureDocument(controller.signal);
    const link = await originalDocument.resolveLink(
      raw,
      localDocument,
      controller.signal,
    );
    ready();
    return { address, link, file };
  }
  const selectedBundles = new Map<string, ProjectFile>();
  async function readResource(uri: string, withDraft = false) {
    ready();
    const picked =
      !!workspaceFiles &&
      !withinAttached(uri) &&
      !!host.assets?.take(uri) &&
      focused() &&
      !document.hidden &&
      !!frame.getClientRects().length;
    if (workspaceFiles && uri !== documentUri) {
      await workspaceFiles.restore(uri, controller.signal, picked);
      ready();
    }
    if (
      (bound === uri || observing(uri)) &&
      (await observer?.check())?.state === "sourceChanged"
    )
      throw new McpError(
        ErrorCode.InvalidRequest,
        "The working source changed.",
        { code: "conflict" },
      );
    const readSignal = fileUpdates?.signalFor(uri) ?? controller.signal;
    const { sourceVerified, recovery, ...result } = await host
      .resource(uri, readSignal, withDraft)
      .catch((cause: unknown) => {
        readSignal.throwIfAborted();
        ready();
        if (uri === attached?.resourceUri)
          events.oversizedFile?.(
            cause instanceof CommandError &&
              cause.code === "too_large" &&
              cause.status === 413
              ? { byteSize: cause.byteSize }
              : undefined,
          );
        if (isLocalFolderRequired(cause) && withinAttached(uri))
          events.localFolderRequired?.();
        throw cause;
      });
    ready();
    if (uri === attached?.resourceUri) events.oversizedFile?.();
    if (observing(uri) && observer) {
      const meta = result.contents.find((item) => item.uri === uri)?._meta;
      if (typeof meta?.etag === "string" && typeof meta.revision === "number") {
        const initial = !observer.get();
        if (initial) observer.record(meta.etag);
        // A current runtime already checked this snapshot after the final
        // grant. Keep independent notifications and later reads observable.
        const current =
          initial && sourceVerified ? observer.get() : await observer.check();
        if (current?.state !== "present" || current.etag !== meta.etag)
          throw new McpError(
            ErrorCode.InvalidRequest,
            "The file or its source changed while reading.",
            { code: "conflict" },
          );
      }
    }
    if (uri === documentUri) {
      readSignal.throwIfAborted();
      const original = result.contents.find((item) => item.uri === uri);
      originalDocument.record(
        original && "text" in original ? original.text : undefined,
        original?._meta,
      );
    }
    if (result.contents.some((item) => item.uri === uri)) {
      access.recordRead(uri);
      try {
        workspaceFiles?.readSelected(uri, picked);
      } catch {
        events.actionFailed?.("Choose the file again after reopening.");
      }
    }
    return withDraft ? { ...result, ...recovery } : result;
  }
  function readDocument(uri: string, withDraft = false) {
    if (localQuery && uri === documentUri)
      return localQuery.fileIO("read", async (record) => {
        const read = await readResource(uri, withDraft);
        record(read.contents.find((item) => item.uri === uri)?._meta);
        return read;
      });
    return readResource(uri, withDraft);
  }
  bridge.onreadresource = async ({ uri }) => {
    try {
      if (localQuery && uri === documentUri) return await readDocument(uri);
      const bundle = selectedBundles.get(uri);
      if (bundle) {
        ready();
        const status = await callCommand(
          pluginCommands.viewStatus,
          { viewId: view.hostViewId ?? view.viewId },
          controller.signal,
        );
        if (status.state !== "active")
          throw new CommandError("forbidden", "View is unavailable.", 403);
        const result = await readSelectedBundle(
          bundle,
          view.hostContext,
          controller.signal,
        );
        ready();
        return result;
      }
      return await readResource(uri);
    } catch (cause) {
      if (cause instanceof CommandError || cause instanceof LocalCommandError) {
        throw new McpError(ErrorCode.InvalidRequest, cause.message, {
          code: cause.code,
          ...(cause instanceof CommandError &&
            cause.byteSize !== undefined && { byteSize: cause.byteSize }),
        });
      }
      throw cause;
    }
  };
  bridge.onopenlink = async ({ url }) => {
    ready();
    const link = new URL(url, window.location.origin);
    if (
      !["https:", "http:", "mailto:"].includes(link.protocol) ||
      link.username ||
      link.password
    )
      throw new McpError(ErrorCode.InvalidParams, "Unsupported link.");
    // PB-11: links share the frame's open budget and need a real input.
    const forbidden = (message: string) =>
      new McpError(ErrorCode.InvalidRequest, message, { code: "forbidden" });
    if (!(await takeInput()) || !focused())
      throw forbidden("Open links with a click or key press in this view.");
    ready();
    try {
      inputs.recordOpen();
    } catch (cause) {
      if (cause instanceof CommandError) throw forbidden(cause.message);
      throw cause;
    }
    events.link(link);
    return {};
  };
  bridge.onupdatemodelcontext = async (value) => {
    ready();
    if (!embedded && events.context) {
      const context = pluginModelContext.parse({
        content: value.content?.filter((block) => block.type === "text"),
        structuredContent: value.structuredContent,
      });
      events.context(context);
    }
    return {};
  };
  bridge.onsizechange = (params) => {
    if (
      initialized &&
      typeof params.height === "number" &&
      Number.isFinite(params.height)
    )
      events.resize(
        embedded
          ? Math.max(0, params.height)
          : Math.min(1200, Math.max(80, params.height)),
      );
  };
  bridge.onrequestdisplaymode = async ({ mode }) => {
    ready();
    if (mode === "fullscreen") events.expand();
    return { mode: mode === "fullscreen" ? "fullscreen" : "inline" };
  };
  const handle = (
    method: string,
    run: (
      params: unknown,
      signal: AbortSignal,
      rpcId: string | number,
    ) => unknown | Promise<unknown>,
  ) => {
    bridge.setRequestHandler(
      z.object({ method: z.literal(method), params: z.unknown() }),
      async (request, extra) => {
        try {
          if (method === "work-system/files/menu" && !initialized) {
            await menuReady;
            extra.signal.throwIfAborted();
          }
          ready(method, request.params);
          const value = await run(
            request.params,
            extra.signal,
            extra.requestId,
          );
          if (
            method === "openai/resources/write" ||
            method === "work-system/resources/writeBatch" ||
            method === "work-system/files/writeCompanion" ||
            method === "work-system/sqlite.exec"
          ) {
            await access.confirmWriteReply(method, request.params);
            controller.signal.throwIfAborted();
          } else ready(method, request.params);
          return result(value);
        } catch (error) {
          if (
            error instanceof CommandError ||
            error instanceof LocalCommandError
          )
            throw new McpError(
              error.code === "method_not_found"
                ? ErrorCode.MethodNotFound
                : ErrorCode.InvalidRequest,
              error.message,
              {
                code: error.code,
              },
            );
          throw error;
        }
      },
    );
  };
  // The standard SDK message params omit the Work System target and send fields.
  handle("ui/message", async (params, signal, rpcId) => {
    if (embedded || target.entrypoint === "preview")
      throw new CommandError(
        "forbidden",
        "This view cannot draft messages.",
        403,
      );
    const request = parseCommandInput(
      z.object({
        role: z.literal("user"),
        content: z.array(
          z.object({ type: z.literal("text"), text: z.string() }),
        ),
        target: z.enum(["active", "new"]).default("active"),
        send: z.boolean().default(false),
      }),
      params,
    );
    const text = request.content.map((part) => part.text).join("\n");
    // 07 AG-06: only a Thread app's `active` message goes to its connected
    // thread. Other views draft beside the app or in the self chat.
    const linked =
      target.entrypoint === "thread" && request.target === "active";
    const threadId = linked ? view.hostContext.threadId : undefined;
    if (
      !text.trim() ||
      target.source !== "installed" ||
      (linked && (!threadId || threadId !== target.threadId)) ||
      view.pluginId !== target.pluginId
    )
      return { status: "unavailable" };
    const lifetime = AbortSignal.any([controller.signal, signal]);
    const status = await callCommand(
      pluginCommands.viewStatus,
      { viewId },
      lifetime,
    );
    if (status.state !== "active") return { status: "unavailable" };
    let kind: DraftFrameKind | undefined;
    if (threadId) {
      const { thread } = await callCommand(
        conversationCommands.getThread,
        { threadId },
        lifetime,
      );
      lifetime.throwIfAborted();
      kind = linkedDraftFrame(thread, threadId, view.hostContext.member.id);
      if (!kind) return { status: "unavailable" };
    }
    lifetime.throwIfAborted();
    ready();
    const permission = new AbortController();
    const unsubscribe = access.subscribe(() => {
      if (access.get().state !== "active") permission.abort();
    });
    try {
      return await events.message(viewId, threadId, text, request.send, {
        kind,
        target: request.target,
        pluginMessage: kind && messageReference(kind, request.send, rpcId),
        signal: AbortSignal.any([lifetime, permission.signal]),
      });
    } finally {
      unsubscribe();
    }
  });
  handle("work-system/widgetState", (params) => {
    widgetState = parseWidgetState(params);
    events.widgetState?.save(widgetState);
    return {};
  });
  handle("work-system/requestModal", (params) => {
    const modal = parseCommandInput(
      pluginOpenInput.shape.modal.unwrap(),
      params,
    );
    if (embedded || !events.requestModal)
      throw new CommandError(
        "forbidden",
        "This view cannot open a modal.",
        403,
      );
    events.requestModal(modal);
    return {};
  });
  handle("work-system/files/upload", async (params, signal) => {
    const { file } = parseCommandInput(
      z.object({ file: z.instanceof(File) }).strict(),
      params,
    );
    // PB-06: Preview, embeds and the frames inside them do not upload.
    if (embedded || target.entrypoint === "preview" || !events.uploadFile)
      throw new CommandError(
        "forbidden",
        "This view cannot upload files.",
        403,
      );
    const id = await events.uploadFile(
      file,
      AbortSignal.any([controller.signal, signal]),
    );
    return { fileId: `attachment://${id}` };
  });
  const assets = new Map<string, Promise<string>>();
  handle("work-system/resources/inlineData", async (params) => {
    const { name, offset } = parseCommandInput(inlineDataRequest, params);
    if (deferred && view.resource.deferred?.includes(name)) {
      let resource = assets.get(name);
      if (!resource) {
        const uri = `ws-inline-data://${name}`;
        resource = callCommand(
          pluginCommands.readResource,
          { viewId, uri },
          controller.signal,
        )
          .then(
            (reply) =>
              z
                .object({
                  contents: z.tuple([
                    z.object({ uri: z.literal(uri), text: z.string() }),
                  ]),
                })
                .parse(reply).contents[0].text,
          )
          .catch((error) => {
            assets.delete(name);
            throw error;
          });
        assets.set(name, resource);
      }
      const chunk = inlineDataChunk(await resource, offset);
      if (chunk) {
        if (offset + chunk.part.length === chunk.length) assets.delete(name);
        return chunk;
      }
    }
    const result = deferred?.read(params);
    if (!result)
      throw new CommandError(
        "not_found",
        "This preview resource is unavailable.",
        404,
      );
    return result;
  });
  function fileOperations() {
    if (!workspaceFiles)
      throw new CommandError("forbidden", "Open a project file first.", 403);
    return workspaceFiles;
  }
  for (const action of ["companions", "writeCompanion"] as const) {
    handle(`work-system/files/${action}`, async (params, signal) => {
      fileOperations();
      const active = AbortSignal.any([signal, controller.signal]);
      if (observer?.get()?.state === "sourceChanged")
        throw new CommandError("conflict", "The project changed.", 409);
      const reply = await requestCompanion(
        view,
        target,
        action === "writeCompanion",
        params,
        (name, input) => localCommand(name, input, active),
      );
      active.throwIfAborted();
      if ("etag" in reply && observing(reply.uri)) observer?.record(reply.etag);
      return reply;
    });
  }
  handle("work-system/storage/read", (params) => fileOperations().read(params));
  handle("work-system/storage/write", (params) =>
    fileOperations().write(params),
  );
  let presenting = false;
  const present = async (signal: AbortSignal, output: ExportRequest) => {
    fileOperations();
    const project = target.fileSource === "local" && !!attached?.writable;
    if (
      presenting ||
      !frame.isConnected ||
      !frame.getClientRects().length ||
      document.hidden
    )
      throw new CommandError(
        "forbidden",
        "Bring the file tab to the front and try again.",
        403,
      );
    presenting = true;
    const active = AbortSignal.any([signal, controller.signal]);
    const check = () => {
      active.throwIfAborted();
      ready();
      const status = access.get();
      if (
        !frame.isConnected ||
        !frame.getClientRects().length ||
        document.hidden ||
        status.state !== "active" ||
        (project && !status.writable)
      )
        throw new CommandError(
          "forbidden",
          "The file is no longer available.",
          403,
        );
    };
    try {
      const { presentOutput } = await import("./file-output");
      return await presentOutput({
        ...output,
        view,
        signal: active,
        // local.files.export requires a single-file write root. A folder
        // editor can still export a standalone copy through Download.
        project: project && localProject?.kind !== "folder",
        check,
        download: events.saveDownload,
        verify: async (operation) => {
          if (observer && (await observer.check())?.state === "sourceChanged")
            throw new CommandError(
              "conflict",
              "The project changed. Reopen the file first.",
              409,
            );
          // Refreshing the view in place would unmount a clean editor. Check the
          // grant again without changing the mounted view's lifecycle.
          const latest = await callCommand(
            pluginCommands.viewStatus,
            { viewId },
            active,
          );
          if (
            latest.state !== "active" ||
            (operation === "save" && !latest.writable)
          )
            throw new CommandError(
              "forbidden",
              "The file is no longer writable.",
              403,
            );
        },
      });
    } finally {
      presenting = false;
    }
  };
  handle("work-system/files/export", async (params, signal) => {
    const { exportRequest } = await import("./file-output");
    return present(signal, parseCommandInput(exportRequest, params));
  });
  const activeFile = () => {
    fileOperations();
    ready();
    if (
      document.hidden ||
      !frame.isConnected ||
      !frame.getClientRects().length ||
      access.get().state !== "active"
    )
      throw new CommandError(
        "forbidden",
        "Bring the file tab to the front.",
        403,
      );
  };
  async function verifyFile(signal: AbortSignal, purpose?: "menu") {
    activeFile();
    const writable = fileHostContext.file?.writable;
    const status = await callCommand(
      pluginCommands.viewStatus,
      { viewId },
      signal,
    );
    if (status.state !== "active")
      throw new CommandError("forbidden", "The file is unavailable.", 403);
    signal.throwIfAborted();
    activeFile();
    // A file can remain readable after its write grant is revoked. The guest
    // decides which commands are safe when it receives the reduced context.
    if (purpose === "menu" && writable) {
      const mounted = access.get();
      if (mounted.state !== "active" || !mounted.writable || !status.writable) {
        if (mounted.state === "active" && mounted.writable)
          await access.refresh();
        throw new CommandError("read_only", "This file is read-only.", 403);
      }
    }
    return status;
  }
  let menuRevision = 0;
  let requestedPrint = false;
  handle("work-system/files/menu", (params) => {
    fileOperations();
    if (!events.fileMenu || view.hostViewId)
      throw new CommandError("forbidden", "No menu for this file.", 403);
    const data = parseCommandInput(fileMenuSchema, params);
    if (data.revision <= menuRevision) return {};
    menuRevision = data.revision;
    const menuWritable = fileHostContext.file?.writable;
    const invoke = async (id: string, value?: number) => {
      const activeFile = await verifyFile(controller.signal, "menu");
      if (!events.fileMenu) return;
      if (menuRevision !== data.revision) {
        events.actionFailed?.("The document changed. Open its menu again.");
        return;
      }
      if (id === ":save" && (!data.save || !activeFile.writable)) return;
      if (id === ":print" && (!data.print || data.printing || requestedPrint))
        return;
      if (id === ":copy" && !data.copy) return;
      const item = data.items.find((item) => item.id === id);
      if (!id.startsWith(":") && (!item || item.disabled)) return;
      // A menu counter describes the current selection. Only standalone
      // numeric inputs accept a value from the host.
      if (item?.counter && !item.menu) {
        if (
          value === undefined ||
          !Number.isSafeInteger(value) ||
          value < 1 ||
          value > item.counter.total
        )
          return;
      } else if (value !== undefined) return;
      if (id === ":print") requestedPrint = true;
      try {
        const reply = await extensions.request(
          {
            method: "work-system/files/action",
            params: {
              id,
              revision: data.revision,
              ...(value !== undefined && { value }),
            },
          },
          z.object({ accepted: z.boolean() }),
          { signal: controller.signal, timeout: 120000 },
        );
        if (!reply.accepted)
          events.actionFailed?.("The document changed. Open its menu again.");
      } finally {
        if (id === ":print") requestedPrint = false;
      }
    };
    events.fileMenu({
      viewId: view.viewId,
      data,
      invoke: (id, value) => {
        // The old menu can remain visible until the guest republishes.
        if (menuWritable && !fileHostContext.file?.writable) {
          events.actionFailed?.("The document changed. Open its menu again.");
          return;
        }
        if (id === ":save" && !menuWritable) return;
        void invoke(id, value).catch(() => {
          if (!controller.signal.aborted)
            events.actionFailed?.("Couldn’t complete the file action.");
        });
      },
    });
    return {};
  });
  handle("work-system/files/print", async (params, signal) => {
    const { file } = parseCommandInput(
      z.strictObject({ file: z.instanceof(File) }),
      params,
    );
    activeFile();
    const active = AbortSignal.any([controller.signal, signal]);
    if (presenting)
      throw new CommandError(
        "conflict",
        "Finish the current file action first.",
        409,
      );
    presenting = true;
    try {
      const gesture = requestedPrint || (await takeInput());
      requestedPrint = false;
      const { printDocument } = await import("./print-document");
      return {
        accepted: await printDocument(
          file,
          attached?.name ?? file.name,
          gesture,
          active,
          async () => {
            await verifyFile(active);
          },
        ),
      };
    } finally {
      presenting = false;
    }
  });
  let watchingJobs = false;
  const jobContext = () => {
    activeFile();
    const status = access.get();
    if (
      embedded ||
      status.state !== "active" ||
      !status.writable ||
      observer?.get()?.state === "sourceChanged"
    )
      throw new CommandError(
        "forbidden",
        "Open the active writable file.",
        403,
      );
    jobFile(view, target);
  };
  const jobSignal = (signal: AbortSignal) =>
    AbortSignal.any([
      signal,
      controller.signal,
      jobSession(view.hostContext.workspace.id, view.hostContext.member.id),
    ]);
  async function currentJobFile(active: AbortSignal) {
    jobContext();
    const uri = host.sourceUri();
    const binding = await jobBinding(view, target, active, localCommand, {
      documentUri: uri,
    });
    if (uri !== host.sourceUri())
      throw new CommandError("conflict", "The open document changed.", 409);
    jobContext();
    return binding;
  }
  async function verifyJobs(active: AbortSignal, binding: JobBinding) {
    const status = await verifyFile(active);
    if (
      !status.writable ||
      (await currentJobFile(active)).scope !== binding.scope
    )
      throw new CommandError(
        "forbidden",
        "The active checkout or file permissions changed.",
        403,
      );
  }
  handle("work-system/jobs/list", async (params, signal) => {
    parseCommandInput(z.strictObject({}), params);
    const active = jobSignal(signal);
    const binding = await currentJobFile(active);
    const { listQueue, observeQueue } = await import("./background-jobs");
    const rows = await listQueue(
      binding.scope,
      () => verifyJobs(active, binding),
      active,
    );
    jobContext();
    if (!watchingJobs) {
      watchingJobs = true;
      const life = jobSignal(controller.signal);
      observeQueue(
        binding.scope,
        () => {
          jobContext();
          void extensions
            .notification({
              method: "work-system/notifications/jobs-changed",
              params: {},
            })
            .catch(() => {});
        },
        () => verifyJobs(life, binding),
        life,
        rows,
      );
    }
    return { jobs: rows };
  });
  handle("work-system/jobs/action", async (params, signal) => {
    const command = parseCommandInput(
      z.strictObject({
        action: z.enum(["open", "save", "cancel"]),
        id: z.uuid(),
      }),
      params,
    );
    jobContext();
    const active = jobSignal(signal);
    if (presenting)
      throw new CommandError(
        "forbidden",
        "Finish the current operation first.",
        403,
      );
    presenting = true;
    try {
      const binding = await currentJobFile(active);
      const { commandQueue } = await import("./background-jobs");
      await commandQueue(
        binding.scope,
        command,
        active,
        async () => (await takeInput()) && focused(),
        async () => {
          if (observer && (await observer.check())?.state === "sourceChanged")
            throw new CommandError(
              "conflict",
              "The project changed. Reopen the file first.",
              409,
            );
          await verifyJobs(active, binding);
        },
        () => {
          jobContext();
          if (!focused())
            throw new CommandError(
              "forbidden",
              "Click the job in the active file.",
              403,
            );
        },
      );
      return { accepted: true };
    } finally {
      presenting = false;
    }
  });
  handle("work-system/jobs/start", async (params, signal) => {
    const job = parseCommandInput(
      z.strictObject({
        // The operation belongs to the initiating plugin, not the host.
        task: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/),
        label: z
          .string()
          .trim()
          .min(1)
          .max(80)
          .regex(/^[^\p{Cc}\p{Cf}]+$/u)
          .optional(),
        name: z.string().min(1).max(255),
        payload: z.record(z.string(), z.unknown()),
      }),
      params,
    );
    jobContext();
    const active = jobSignal(signal);
    if (presenting)
      throw new CommandError(
        "forbidden",
        "Finish the current operation first.",
        403,
      );
    presenting = true;
    try {
      const binding = await currentJobFile(active);
      const { schedule } = await import("./background-jobs");
      return {
        accepted: await schedule(job, view, target, active, binding, () =>
          verifyJobs(active, binding),
        ),
      };
    } finally {
      presenting = false;
    }
  });
  let selectingFiles = false;
  handle("work-system/files/select", async (params, signal) => {
    parseCommandInput(z.object({}).strict(), params);
    if (selectingFiles)
      throw new CommandError("forbidden", "Files are being selected.", 403);
    selectingFiles = true;
    try {
      const files = await selectProjectFiles(
        view,
        target,
        AbortSignal.any([controller.signal, signal]),
        selectedBundles,
      );
      ready();
      try {
        const choices = files
          .filter((file) => !selectedBundles.has(file.fileId))
          .map((file) => file.fileId);
        workspaceFiles?.selected(choices);
      } catch {
        events.actionFailed?.(
          "The files are available this time. Choose them again after reopening.",
        );
      }
      return { files };
    } finally {
      selectingFiles = false;
    }
  });
  handle("work-system/readOnlyNotice", (params) => {
    parseCommandInput(z.object({}).strict(), params);
    if (target.entrypoint === "file") events.readOnlyNotice();
    return {};
  });
  const fileIssueView =
    target.source === "installed" && target.entrypoint === "file" && !!attached;
  let issueReferencesRequested = false;
  let issueEpoch = 0;
  const issueCurrent = (epoch: number) =>
    epoch === issueEpoch && access.get().state === "active";
  function invalidateIssueReferences() {
    ++issueEpoch;
    if (!issueReferencesRequested || !initialized || controller.signal.aborted)
      return;
    void extensions
      .notification({
        method: "work-system/notifications/query-invalidated",
        params: {},
      })
      .catch(() => {});
  }
  if (fileIssueView) {
    for (const event of [historyAccessChanged, historyIssueChanged])
      window.addEventListener(event, invalidateIssueReferences, {
        signal: controller.signal,
      });
    let state = access.get().state;
    const stop = access.subscribe(() => {
      const next = access.get().state;
      if (next === state) return;
      state = next;
      invalidateIssueReferences();
    });
    controller.signal.addEventListener("abort", stop, { once: true });
  }
  handle("work-system/links.resolve", async (params, signal) => {
    const linked = view.hostContext.file;
    const epoch = issueEpoch;
    const lifetime = AbortSignal.any([controller.signal, signal]);
    const resolved = await resolveLinkMetadata(
      params,
      viewId,
      window.location.origin,
      lifetime,
      async (raw) => {
        if (isIssueReference(raw)) {
          if (!fileIssueView) return { found: false };
          issueReferencesRequested = true;
          const issue = await readFileIssue(raw, viewId, lifetime, () =>
            issueCurrent(epoch),
          );
          return issue
            ? {
                found: true,
                kind: "thread",
                name: issue.identifier,
                icon: "list-todo",
              }
            : { found: false };
        }
        const project = linked && "path" in linked ? linked : undefined;
        try {
          const confirmed = await readDocumentLink(raw);
          if (confirmed)
            return confirmed.link.found
              ? {
                  found: true,
                  kind: "file",
                  name: confirmed.link.name,
                  icon: "file-text",
                }
              : { found: false };
          if (localDocument) {
            await ensureDocument(controller.signal);
            const declared = await originalDocument.resolve(
              raw,
              false,
              controller.signal,
            );
            if (declared) {
              ready();
              return {
                found: true,
                kind: "file",
                name: declared.name,
                icon: "file-text",
              };
            }
          }
        } catch (cause) {
          if (
            (cause instanceof CommandError ||
              cause instanceof LocalCommandError) &&
            ["not_found", "forbidden", "conflict", "source_changed"].includes(
              cause.code,
            )
          )
            return { found: false };
          throw cause;
        }
        const item = fileMetadataTarget(raw, project, false);
        if (
          project &&
          target.fileSource === "local" &&
          !target.ref &&
          "id" in item &&
          item.kind === "file"
        )
          return localLinkMetadata(
            viewId,
            item.id,
            project.projectId,
            controller.signal,
          );
        return item;
      },
    );
    if (epoch === issueEpoch) return resolved;
    // Other links in this batch may have finished after Issue access changed.
    const { targets } = pluginBridge["work-system/links.resolve"].parse(params);
    return {
      items: resolved.items.map((item, index) =>
        isIssueReference(targets[index] ?? "") ? { found: false } : item,
      ),
    };
  });
  const embeds = embedLeases(
    guestWindow,
    window.location.origin,
    depth + 1,
    () => access.get().state === "active" && !controller.signal.aborted,
  );
  window.addEventListener("message", embeds.receive, {
    signal: controller.signal,
  });
  const stopEmbeds = access.subscribe(() => {
    const state = access.get().state;
    if (state !== "active" && state !== "checking") embeds.clear();
  });
  handle("work-system/embed.create", async (params, signal) => {
    const { markdown } = parseCommandInput(
      pluginBridge["work-system/embed.create"],
      params,
    );
    const lifetime = AbortSignal.any([controller.signal, signal]);
    if (!documentUri)
      throw new CommandError(
        "forbidden",
        "A linked document is required.",
        403,
      );
    let id: string | undefined;
    function sizeChanged(height: number) {
      if (id && access.get().state === "active" && !controller.signal.aborted)
        void extensions
          .notification({
            method: "work-system/notifications/embed-size-changed",
            params: { id, height },
          })
          .catch(() => {});
    }
    function requireDeclaration() {
      ready();
      if (!originalDocument.hasEmbed(markdown))
        throw new CommandError("not_found", "Preview unavailable.", 404);
    }
    async function prepare() {
      await ensureDocument(lifetime);
      requireDeclaration();
      const reference = savedWidgetReference(markdown);
      if (isIPad() && reference)
        throw new CommandError("not_found", "Preview unavailable.", 404);
      if (
        reference &&
        (target.entrypoint === "file" || target.entrypoint === "preview")
      )
        return savedWidgetEmbed(
          {
            name: events.savedWidgetName(reference.plugin),
            source: markdown,
            frame: events.widgetFrame,
            dark: document.documentElement.classList.contains("dark"),
          },
          async (signal) => {
            requireDeclaration();
            const opened = await openSavedWidget(
              { ...reference, parentViewId: viewId },
              signal,
            );
            requireDeclaration();
            return opened;
          },
          access,
          (listener) => originalDocument.watchEmbed(markdown, listener),
          sizeChanged,
        );

      const previous = previousFileViewer(view, markdown);
      if (previous) {
        const row = await fileViewerStatus(
          previous.pluginId,
          lifetime,
          previous.displayName,
        );
        requireDeclaration();
        if (row.status === "disabled") {
          return trackFileViewer(
            view,
            markdown,
            previous,
            {
              mount(_, port) {
                port.postMessage({
                  unavailableFile: {
                    name: row.displayName,
                    source: markdown,
                    frame: events.widgetFrame,
                    dark: document.documentElement.classList.contains("dark"),
                  },
                });
              },
              close() {},
            },
            access,
            originalDocument,
            true,
            sizeChanged,
          );
        }
      }
      const declared = localFileReference(embedReference(markdown).target)
        ? await originalDocument.resolve(markdown, true, lifetime)
        : undefined;
      ready();
      const prepared = await prepareFileEmbed(
        markdown,
        view,
        target,
        embedded?.ancestors ?? [],
        lifetime,
        (window, port, preview, child, childAccess, ancestors, widget) => {
          const fileLocation = pluginLocation(
            { ...preview, entrypoint: "file" },
            widget.name,
          );
          const listen = new AbortController();
          port.addEventListener(
            "message",
            (message) => {
              if (
                message.data?.jsonrpc ||
                !originalDocument.hasEmbed(markdown) ||
                childAccess.get().state !== "active" ||
                access.get().state !== "active"
              )
                return;
              if (
                id &&
                Number.isFinite(message.data?.widgetHeight) &&
                message.data.widgetHeight > 0
              ) {
                sizeChanged(message.data.widgetHeight);
                return;
              }
              const action = embedWidgetAction.safeParse(message.data);
              if (!action.success) return;
              if (action.data.widgetAction === "download") {
                void childBridge?.download(
                  () =>
                    !listen.signal.aborted &&
                    originalDocument.hasEmbed(markdown) &&
                    access.get().state === "active",
                );
              } else if (action.data.widgetAction !== "reload")
                events.openWidgetFile(fileLocation, action.data.widgetAction);
            },
            { signal: listen.signal },
          );
          let childBridge: ReturnType<typeof mountBridge> | undefined;
          const watchChild = () => {
            const allowed =
              originalDocument.hasEmbed(markdown) &&
              childAccess.get().state === "active" &&
              access.get().state === "active";
            port.postMessage({ hidden: !allowed });
            if (!allowed || childBridge) return;
            childBridge = mountBridge(
              frame,
              preview,
              child,
              {
                ...events,
                releaseChanged: undefined,
                oversizedFile: undefined,
                // 06 FM-10, 07 CF-26: a Preview that can't read its file without the
                // project's local folder becomes the file chip.
                localFolderRequired: () =>
                  port.postMessage({
                    fileChip: widget.name,
                    dark: document.documentElement.classList.contains("dark"),
                  }),
                createCustomFile: undefined,
                widgetState: undefined,
                initialized: () =>
                  port.postMessage({ widgetInitialized: true }),
                error: () => port.postMessage({ label: "Preview unavailable" }),
                resize: (height) => port.postMessage({ contentHeight: height }),
                expand: () => events.openWidgetFile(fileLocation, "split"),
                dirty: () => false,
              },
              mediaOrigins,
              childAccess,
              {
                window,
                port,
                depth: depth + 2,
                ancestors,
                widget: {
                  ...widget,
                  frame: events.widgetFrame,
                  dark: document.documentElement.classList.contains("dark"),
                },
              },
            );
          };
          const unsubscribe = childAccess.subscribe(watchChild);
          const unparent = access.subscribe(watchChild);
          const undeclare = originalDocument.watchEmbed(markdown, watchChild);
          const unwatch = childAccess.watch(globalThis.window);
          return () => {
            listen.abort();
            undeclare();
            unwatch();
            unsubscribe();
            unparent();
            childBridge?.dispose();
          };
        },
        (file, name) => {
          const place = pluginLocation(file, name);
          const listen = new AbortController();
          let unwatch = () => {};
          return {
            mount(_, port) {
              const visible = () =>
                access.get().state === "active" &&
                originalDocument.hasEmbed(markdown) &&
                !controller.signal.aborted;
              const update = () => port.postMessage({ hidden: !visible() });
              const unparent = access.subscribe(update);
              const undeclare = originalDocument.watchEmbed(markdown, update);
              unwatch = () => {
                unparent();
                undeclare();
              };
              update();
              port.postMessage({
                fileChip: name,
                dark: document.documentElement.classList.contains("dark"),
              });
              port.addEventListener(
                "message",
                ({ data }) => {
                  if (!visible()) return;
                  if (
                    Number.isFinite(data?.widgetHeight) &&
                    data.widgetHeight > 0
                  )
                    sizeChanged(data.widgetHeight);
                  else if (
                    embedWidgetAction.safeParse(data).data?.widgetAction ===
                    "default"
                  )
                    events.openWidgetFile(place, "default");
                },
                { signal: listen.signal },
              );
            },
            close() {
              listen.abort();
              unwatch();
            },
          };
        },
        declared,
        {
          hasLocalFolder: events.hasLocalFolder,
          documentPreview: async (preview, previewSignal) =>
            documentEmbed(await readDocumentEmbed(preview, previewSignal), {
              dark: () => document.documentElement.classList.contains("dark"),
              visible: () =>
                access.get().state === "active" &&
                originalDocument.hasEmbed(markdown) &&
                !controller.signal.aborted,
              subscribe: (listener) => {
                const unparent = access.subscribe(listener);
                const undeclare = originalDocument.watchEmbed(
                  markdown,
                  listener,
                );
                return () => {
                  unparent();
                  undeclare();
                };
              },
              sizeChanged,
            }),
          deviceAllow: (allow) =>
            deviceAllowEmbed(allow, {
              widgetFrame: events.widgetFrame,
              dark: () => document.documentElement.classList.contains("dark"),
              visible: () =>
                access.get().state === "active" &&
                originalDocument.hasEmbed(markdown) &&
                !controller.signal.aborted,
              subscribe: (listener) => {
                const unparent = access.subscribe(listener);
                const undeclare = originalDocument.watchEmbed(
                  markdown,
                  listener,
                );
                return () => {
                  unparent();
                  undeclare();
                };
              },
              sizeChanged,
              openWidgetFile: events.openWidgetFile,
              reviewDevicePermission: events.reviewEmbedDevicePermission,
            }),
        },
      );
      if (!prepared.viewer) return prepared;
      return trackFileViewer(
        view,
        markdown,
        prepared.viewer,
        prepared,
        access,
        originalDocument,
        false,
        sizeChanged,
      );
    }
    const prepared = await prepare();
    try {
      lifetime.throwIfAborted();
      ready();
      const ticket = embeds.issue(prepared, prepare);
      id = ticket.id;
      return ticket;
    } catch (error) {
      prepared.close();
      throw error;
    }
  });
  const surface =
    !embedded && events.nativeMedia && view.hostContext.file
      ? mediaSurface(
          frame,
          view.hostContext.file,
          (params) => {
            void extensions
              .notification({
                method: "work-system/notifications/media-state",
                params,
              })
              .catch(() => {});
          },
          target.entrypoint === "file" ? events.widgetState : undefined,
        )
      : undefined;
  let mediaRequest = 0;
  const tabletMedia =
    isIPad() &&
    !embedded &&
    target.entrypoint === "file" &&
    target.fileSource === "local" &&
    !target.ref &&
    view.resource.uri === "ui://media/viewer.html" &&
    attached;
  if (tabletMedia)
    window.addEventListener("offline", () => void access.refresh(), {
      signal: controller.signal,
    });
  const stopMedia = access.subscribe(() => {
    if (access.get().state !== "active") surface?.invalidate();
    else if (tabletMedia && mediaRequest && !controller.signal.aborted) {
      // A stream issued while disconnected stops working as soon as the
      // workspace responds. Renew it only after a successful access check.
      void extensions
        .notification({
          method: "notifications/resources/updated",
          params: { uri: tabletMedia.resourceUri, reason: "changed" },
        })
        .catch(report);
    }
  });
  async function confirmImagePost(
    image: NonNullable<typeof postedImage>,
    signal: AbortSignal,
    intent: "ticket" | "open",
  ) {
    try {
      // Issuing a media ticket already checked the view. A later open needs a fresh check.
      if (intent === "open") {
        const status = await callCommand(
          pluginCommands.viewStatus,
          { viewId },
          signal,
        );
        if (status.state !== "active" || !status.attachment)
          throw new CommandError(
            "forbidden",
            "This attachment is unavailable.",
            403,
          );
      }
      const origin = await callCommand(
        conversationCommands.attachmentOrigin,
        {
          id: image.file.attachmentId,
          fromPostId: image.postId,
        },
        signal,
      );
      if (origin.threadId !== image.postId)
        throw new CommandError("not_found", "This post is unavailable.", 404);
    } catch (error) {
      if (
        !signal.aborted &&
        error instanceof CommandError &&
        [401, 403, 404].includes(error.status)
      )
        access.revoke();
      throw error;
    }
    signal.throwIfAborted();
    ready();
  }
  handle("work-system/resources/mediaUrl", async (params) => {
    const { uri } = parseCommandInput(z.object({ uri: z.string() }), params);
    const current = ++mediaRequest;
    const lifetime = fileUpdates?.signalFor(uri) ?? controller.signal;
    const ticket = await mediaUrl(view, params, lifetime, host.media).catch(
      (cause: unknown) => {
        if (isLocalFolderRequired(cause) && withinAttached(uri))
          events.localFolderRequired?.();
        // 07 CF-22: a diff's Preview shows the over-limit side as too large.
        if (
          uri === attached?.resourceUri &&
          (cause instanceof CommandError ||
            cause instanceof LocalCommandError) &&
          cause.code === "too_large"
        )
          events.oversizedFile?.({
            byteSize:
              cause instanceof CommandError ? cause.byteSize : undefined,
          });
        throw cause;
      },
    );
    if (postedImage && uri === postedImage.file.resourceUri) {
      await confirmImagePost(postedImage, lifetime, "ticket");
      return { ...ticket, openPostedImage: true };
    }
    if (
      surface &&
      current === mediaRequest &&
      access.get().state === "active" &&
      surface.ticket(uri, ticket, lifetime)
    )
      return { ...ticket, nativeSurface: true };
    return ticket;
  });
  handle("work-system/resources/mediaSurface", (params) => {
    if (!surface)
      throw new CommandError("forbidden", "No native media surface.", 403);
    return surface.show(params);
  });
  handle("work-system/customFile.create", async (params, signal) => {
    const permission = new AbortController();
    const stop = access.subscribe(() => {
      if (access.get().state !== "active") permission.abort();
    });
    try {
      return await creation.open(
        params,
        document.hasFocus() && document.activeElement === frame,
        target.entrypoint === "preview" ? undefined : events.createCustomFile,
        AbortSignal.any([controller.signal, signal, permission.signal]),
      );
    } finally {
      stop();
    }
  });
  const focused = () => document.hasFocus() && document.activeElement === frame;
  function assertFocused() {
    ready();
    if (!focused())
      throw new CommandError("forbidden", "This frame lost focus.", 403);
  }
  async function readReference(
    raw: string,
    image: boolean,
    signal = controller.signal,
  ): Promise<URL | ScreenLocation> {
    ready();
    if (target.entrypoint !== "file" && target.entrypoint !== "preview")
      throw new CommandError(
        "forbidden",
        "A file or preview is required.",
        403,
      );
    if (isIssueReference(raw)) {
      const epoch = issueEpoch;
      const issue =
        fileIssueView && !image
          ? await readFileIssue(raw, viewId, signal, () => issueCurrent(epoch))
          : undefined;
      signal.throwIfAborted();
      if (!issue || !issueCurrent(epoch)) {
        if (fileIssueView && epoch === issueEpoch) invalidateIssueReferences();
        throw new CommandError("not_found", "Issue unavailable.", 404);
      }
      return { kind: "issue", id: issue.threadId, title: issue.title };
    }
    const confirmed = image ? undefined : await readDocumentLink(raw);
    if (confirmed) {
      const destination = documentLinkDestination(
        confirmed.address,
        confirmed.link,
        confirmed.file,
        localDocument,
      );
      const place = await referenceLocation(destination, controller.signal);
      controller.signal.throwIfAborted();
      ready();
      return place;
    }
    if (localFileReference(raw)) await ensureDocument(controller.signal);
    const declared = localFileReference(raw)
      ? await originalDocument.resolve(raw, false, controller.signal)
      : undefined;
    const destination = await referenceDestination(
      raw,
      view.hostContext.file,
      target.fileSource === "local",
      viewId,
      window.location.origin,
      controller.signal,
      callCommand,
      declared,
    );
    const place =
      "external" in destination
        ? destination.external
        : await referenceLocation(destination, controller.signal);
    controller.signal.throwIfAborted();
    ready();
    return place;
  }
  handle("work-system/open", async (params, signal) => {
    const method = "work-system/open";
    const parsed = parseCommandInput(pluginBridge[method], params);
    if (target.entrypoint === "global" && parsed.element === "fileRow") {
      const input = inputs.consume(parsed, focused());
      const place = await openFileRow(
        input.target,
        host.command,
        controller.signal,
      );
      assertFocused();
      events.openLocation(place, input.gesture, "file");
      return {};
    }
    const input = inputs.consumeReference(method, parsed, focused());
    if (postedImage && parsed.element === "image") {
      if (input.target !== postedImage.file.resourceUri)
        throw new CommandError(
          "forbidden",
          "Select the image in this preview.",
          403,
        );
      if (parsed.gesture === "longPress" && events.widgetFrame === "drawer")
        return {};
      await confirmImagePost(
        postedImage,
        AbortSignal.any([controller.signal, signal]),
        "open",
      );
      assertFocused();
      events.openLocation(
        pluginLocation(
          { ...target, entrypoint: "file" },
          postedImage.file.name,
        ),
        parsed.gesture,
        "file",
      );
      return {};
    }
    let place: URL | ScreenLocation;
    try {
      place = await readReference(
        input.target,
        parsed.element === "image",
        AbortSignal.any([controller.signal, signal]),
      );
    } catch (cause) {
      if (!(cause instanceof MissingWikiName)) throw cause;
      assertFocused();
      events.missingWikiName(cause.fileName);
      return {};
    }
    assertFocused();
    if (place instanceof URL) events.link(place);
    else events.openLocation(place, parsed.gesture, "link");
    return {};
  });
  handle("work-system/contextMenu", async (params, signal) => {
    const parsed = parseCommandInput(
      pluginBridge["work-system/contextMenu"],
      params,
    );
    if (target.entrypoint === "global" && parsed.element === "fileRow") {
      const input = inputs.consumeFileRowMenu(parsed, focused());
      await openFileRow(
        input.target,
        host.command,
        AbortSignal.any([controller.signal, signal]),
      );
      assertFocused();
      const rect = frame.getBoundingClientRect();
      if (
        input.point.x < 0 ||
        input.point.y < 0 ||
        input.point.x > rect.width ||
        input.point.y > rect.height
      )
        throw new CommandError(
          "forbidden",
          "Select the target in this frame.",
          403,
        );
      events.referenceMenu({
        x: rect.left + input.point.x,
        y: rect.top + input.point.y,
        external: false,
        resolve: () =>
          openFileRow(input.target, host.command, controller.signal),
      });
      return {};
    }
    const input = inputs.consumeReference(
      "work-system/contextMenu",
      parsed,
      focused(),
    );
    const place = await readReference(
      input.target,
      parsed.element === "image",
      AbortSignal.any([controller.signal, signal]),
    );
    assertFocused();
    const rect = frame.getBoundingClientRect();
    if (
      !input.point ||
      input.point.x < 0 ||
      input.point.y < 0 ||
      input.point.x > rect.width ||
      input.point.y > rect.height
    )
      throw new CommandError(
        "forbidden",
        "Select the target in this frame.",
        403,
      );
    events.referenceMenu({
      x: rect.left + input.point.x,
      y: rect.top + input.point.y,
      external: place instanceof URL,
      resolve: () => readReference(input.target, parsed.element === "image"),
    });
    return {};
  });
  handle("work-system/command", (params, signal) => {
    const input = parseCommandInput(
      pluginBridge["work-system/command"],
      params,
    );
    const documentMetric = input.name === "docQuery.runMetric";
    if (
      !documentMetric &&
      input.name !== "docQuery.run" &&
      input.name !== "docQuery.listDropdownOptions"
    )
      return host.command(params);

    if (documentMetric && !supportsDocumentMetric)
      throw new CommandError(
        "forbidden",
        "This view cannot query a document metric.",
        403,
      );
    documentQueryRequested = true;
    const readDocumentQuery = documentQueryInvalidated
      ? readUpdatedPostedQuery
      : readPostedQuery;
    const lifetime = AbortSignal.any([
      controller.signal,
      signal,
      documentQueryAccess.signal,
      ...(fileUpdates && attached
        ? [fileUpdates.signalFor(attached.resourceUri)]
        : []),
    ]);
    return readDocumentQuery(lifetime, async () => {
      function check() {
        lifetime.throwIfAborted();
        access.assertAllowed();
      }
      check();
      let result: unknown;
      if (localQuery) {
        if (documentMetric) return localQuery.metric(input.input, lifetime);
        if (input.name !== "docQuery.run")
          return localQuery.dropdown(input.input, lifetime);
        localReads++;
        try {
          result = await localQuery.run(input.input, lifetime);
          if (
            typeof result === "object" &&
            result &&
            "rdbId" in result &&
            typeof result.rdbId === "string"
          )
            localQueryDatabases.add(result.rdbId);
        } finally {
          localReads--;
        }
      } else {
        if (localQueryFile || Object.hasOwn(input.input, "documentText"))
          throw new CommandError(
            "forbidden",
            "This view cannot query a local document.",
            403,
          );
        result = await host.command(params);
      }
      check();
      if (
        blockFile &&
        events.openQueryEditor &&
        input.name === "docQuery.run" &&
        typeof input.input.query_id === "string"
      ) {
        const editorToken = queryEditors.record(input.input.query_id, result);
        if (editorToken) return { ...object.parse(result), editorToken };
      }
      return result;
    });
  });
  handle("work-system/resources/writeBatch", (params) => host.write(params));
  handle("work-system/sqlite.query", async (params) => {
    const result = await host.sqlite(
      "work-system/sqlite.query",
      params,
      !!embedded,
    );
    if (!sqliteStamp) watchSqlite();
    return result;
  });
  handle("work-system/sqlite.exec", async (params) => {
    const result = await host.sqlite(
      "work-system/sqlite.exec",
      params,
      !!embedded,
    );
    if (bound) {
      announceSqliteChange(bound, viewId);
      watchSqlite();
      await sqliteStamp;
    }
    return result;
  });
  handle("openai/resources/write", async (params) => {
    try {
      const committed = paste.write(params);
      const write = z
        .object({ uri: z.string(), text: z.string() })
        .safeParse(params);
      const ack =
        localQuery && write.success && write.data.uri === documentUri
          ? await localQuery.fileIO("write", async (record) => {
              const saved = await host.writeFile(params);
              record(saved);
              return saved;
            })
          : await host.writeFile(params);
      if (write.success && write.data.uri === documentUri)
        originalDocument.record(write.data.text, ack);
      committed();
      const { uri } = z.object({ uri: z.string() }).parse(params);
      if (observing(uri)) observer?.record(ack.etag);
      return ack;
    } catch (cause) {
      const uri = host.sourceUri();
      if (
        uri &&
        target.entrypoint === "file" &&
        target.fileSource === "local" &&
        z.object({ uri: z.literal(uri) }).safeParse(params).success &&
        (cause instanceof CommandError || cause instanceof LocalCommandError) &&
        ["conflict", "file_changed"].includes(cause.code) &&
        access.get().state === "active"
      ) {
        await observer?.check();
      }
      throw cause;
    }
  });
  for (const operation of ["keepDraft", "readDraft", "discardDraft"] as const) {
    handle("work-system/resources/" + operation, (params) =>
      host.draft(operation, params),
    );
  }
  handle("work-system/resources/readWithDraft", (params) => {
    const { uri } = z.strictObject({ uri: z.string() }).parse(params);
    host.assertDocument(uri);
    return readDocument(uri, true);
  });
  function pasteRequest(params: unknown) {
    if (!document.hasFocus() || document.activeElement !== frame)
      throw new CommandError(
        "forbidden",
        "Paste in the focused document.",
        403,
      );
    return paste.paste(params);
  }
  handle("work-system/assets.selection", (params) => {
    paste.selection(
      parseCommandInput(pluginBridge["work-system/assets.selection"], params),
    );
    return {};
  });
  handle("work-system/assets.paste", pasteRequest);
  handle("work-system/assets.cancel", (params) =>
    paste.cancel(
      parseCommandInput(z.object({ operationId: z.uuid() }).strict(), params)
        .operationId,
    ),
  );
  handle("work-system/resources/saveImage", pasteRequest);
  handle("work-system/resources/delete", (params) =>
    host.write({
      operations: [{ ...parseCommandInput(object, params), type: "delete" }],
    }),
  );
  // 07 CF-11: the view's file (or, for a custom file, its root) is the only
  // resource whose changes this frame announces. A custom file announces its
  // root even when a file inside it is subscribed.
  for (const method of [
    "resources/subscribe",
    "resources/unsubscribe",
  ] as const) {
    handle(method, (params) => {
      const { uri } = parseCommandInput(z.object({ uri: z.string() }), params);
      const fileUri = view.hostContext.file?.resourceUri;
      if (
        !fileUri ||
        (uri !== fileUri && !uri.startsWith(`${fileUri.replace(/\/$/, "")}/`))
      )
        throw new CommandError(
          "invalid_input",
          "This view can only follow changes to its own file.",
          400,
        );
      return {};
    });
  }
  let outdated = new Set<string>();
  const outdatedListeners = new Set<(ids: ReadonlySet<string>) => void>();
  handle("work-system/comments.setOutdated", (params) => {
    if (
      embedded ||
      target.entrypoint !== "file" ||
      !view.hostContext.file ||
      !("projectId" in view.hostContext.file)
    )
      throw new CommandError("forbidden", "A project file is required.", 403);
    outdated = new Set(
      parseCommandInput(
        pluginBridge["work-system/comments.setOutdated"],
        params,
      ).threadIds,
    );
    for (const listener of outdatedListeners) listener(outdated);
    return {};
  });
  const pickerData = documentPickerData(view, target, host);
  let picker:
    | { id: string; menu: ReturnType<typeof showDocumentPicker> }
    | undefined;
  let trigger: { kind: string; at: number; x: number; y: number } | undefined;
  let pickerKey: { id: string; key: string; at: number } | undefined;
  const usedPickerIds = new Set<string>();
  function closePicker() {
    const old = picker;
    picker = undefined;
    pickerKey = undefined;
    trigger = undefined;
    old?.menu.close();
  }
  const stopPickerAccess = access.subscribe(() => {
    if (access.get().state !== "active") {
      composeInput = undefined;
      closePicker();
    }
  });
  controller.signal.addEventListener(
    "abort",
    () => {
      closePicker();
      stopPickerAccess();
    },
    { once: true },
  );
  window.addEventListener(
    "message",
    (event) => {
      if (
        event.origin !== "null" ||
        event.source !== guestWindow() ||
        event.data?.documentBinding !== token
      )
        return;
      const input = event.data;
      if (input.action === "picker-blur") {
        composeInput = undefined;
        closePicker();
        return;
      }
      if (!focused()) return;
      if (
        input.action === "comments-shortcut" &&
        !embedded &&
        target.entrypoint === "file" &&
        typeof input.quote === "string" &&
        input.quote.length <= 2000
      ) {
        void openFileComments(input.quote).catch((error: unknown) => {
          if (!controller.signal.aborted)
            events.actionFailed?.(
              failureText("Couldn't open comments.", error),
            );
        });
        return;
      }
      if (
        input.action === "host-shortcut" &&
        typeof input.code === "string" &&
        typeof input.key === "string"
      ) {
        // 02 S-81, 07 PB-16: a shell shortcut the package left unhandled.
        if (input.code === "KeyS" && !input.shift) {
          if (!embedded && target.entrypoint === "file")
            events.saveShortcut?.();
          return;
        }
        frame.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: input.key,
            code: input.code,
            ctrlKey: input.ctrl === true,
            metaKey: input.meta === true,
            shiftKey: input.shift === true,
            altKey: input.alt === true,
            bubbles: true,
            cancelable: true,
          }),
        );
        return;
      }
      if (
        input.action === "picker-trigger" &&
        typeof input.x === "number" &&
        typeof input.y === "number"
      ) {
        trigger = {
          kind: input.kind,
          at: performance.now(),
          x: input.x,
          y: input.y,
        };
      } else if (
        input.action === "picker-key" &&
        picker &&
        typeof input.key === "string"
      ) {
        pickerKey = { id: picker.id, key: input.key, at: performance.now() };
      }
    },
    { signal: controller.signal },
  );
  handle("work-system/picker.open", async (params, signal) => {
    const request = parseCommandInput(
      pluginBridge["work-system/picker.open"],
      params,
    );
    const input = trigger;
    trigger = undefined;
    const rect = frame.getBoundingClientRect();
    const lifetime = AbortSignal.any([controller.signal, signal]);
    if (
      embedded ||
      target.entrypoint !== "file" ||
      !view.hostContext.file?.writable ||
      !input ||
      input.kind !== request.kind ||
      usedPickerIds.has(request.pickerId) ||
      performance.now() - input.at > 1500 ||
      Math.abs(input.x - request.rect.x) > 48 ||
      Math.abs(input.y - request.rect.y) > 48 ||
      request.rect.x < 0 ||
      request.rect.x > rect.width ||
      request.rect.y < 0 ||
      request.rect.y > rect.height
    )
      throw new CommandError(
        "forbidden",
        "Type a picker trigger in the active file.",
        403,
      );
    assertFocused();
    inputs.recordOpen();
    closePicker();
    usedPickerIds.add(request.pickerId);
    const menu =
      request.kind === "app"
        ? (() => {
            const appMenuController = new AbortController();
            const appMenu = createAppPicker({ viewId }, { focused })(
              {
                kind: "app",
                query: request.query,
                rect: {
                  x: rect.left + request.rect.x,
                  y: rect.top + request.rect.y,
                  width: request.rect.width,
                  height: request.rect.height,
                },
              },
              AbortSignal.any([lifetime, appMenuController.signal]),
            );
            return {
              result: appMenu.result,
              update: appMenu.update,
              key: (k: string) =>
                appMenu.key(k as Parameters<typeof appMenu.key>[0]),
              close: () => appMenuController.abort(),
            };
          })()
        : showDocumentPicker({
            ...request,
            frame,
            focused,
            signal: lifetime,
            options: (check) => pickerData.list(request.kind, check),
            select: (choice, check) =>
              pickerData.select(request.kind, choice, check),
          });
    picker = { id: request.pickerId, menu };
    try {
      return { markdown: await menu.result };
    } finally {
      if (picker?.menu === menu) closePicker();
    }
  });
  handle("work-system/picker.update", (params) => {
    const input = parseCommandInput(
      pluginBridge["work-system/picker.update"],
      params,
    );
    if (picker?.id === input.pickerId && focused())
      picker.menu.update(input.query);
    return {};
  });
  handle("work-system/picker.key", (params) => {
    const input = parseCommandInput(
      pluginBridge["work-system/picker.key"],
      params,
    );
    if (picker?.id !== input.pickerId) return {};
    const observed = pickerKey;
    pickerKey = undefined;
    if (
      !focused() ||
      observed?.id !== input.pickerId ||
      observed.key !== input.key ||
      performance.now() - observed.at > 1000
    )
      throw new CommandError(
        "forbidden",
        "Use the keyboard in the current picker.",
        403,
      );
    picker.menu.key(input.key);
    return {};
  });
  handle("work-system/picker.close", (params) => {
    const input = parseCommandInput(
      pluginBridge["work-system/picker.close"],
      params,
    );
    if (picker?.id === input.pickerId) closePicker();
    return {};
  });
  async function openFileComments(quote: string) {
    const file = view.hostContext.file;
    const signal = controller.signal;
    if (!file || !("projectId" in file) || access.get().state !== "active")
      return;
    const status = await callCommand(
      pluginCommands.viewStatus,
      { viewId },
      signal,
    );
    signal.throwIfAborted();
    if (
      !focused() ||
      status.state !== "active" ||
      access.get().state !== "active"
    )
      return;
    if (status.canComment && file.canComment && events.composeComment) {
      inputs.recordOpen();
      const { selection } = await extensions
        .request(
          { method: "work-system/comments.selection", params: {} },
          pluginBridgeResults["work-system/comments.selection"],
          { signal, timeout: 5000 },
        )
        .catch((error: unknown) => {
          if (
            error instanceof McpError &&
            error.code === ErrorCode.MethodNotFound
          )
            return { selection: null };
          throw error;
        });
      signal.throwIfAborted();
      if (!focused() || access.get().state !== "active") return;
      // 07 CC-02: a plugin anchor names a place in the view, so only a text
      // anchor has to match the text the member selected.
      if (
        selection &&
        (!("text" in selection.anchor) ||
          (quote &&
            selection.quote === quote &&
            selection.anchor.text.quote === quote))
      ) {
        await events.composeComment(
          viewId,
          "text" in selection.anchor ? selection.anchor.text : selection.anchor,
          signal,
        );
        return;
      }
    }
    events.openComments?.(viewId);
  }
  handle("work-system/comments.compose", async (params, signal) => {
    const selected = parseCommandInput(
      pluginBridge["work-system/comments.compose"],
      params,
    );
    const evidence = composeInput;
    composeInput = undefined;
    const file = view.hostContext.file;
    const anchor =
      "text" in selected.anchor ? selected.anchor.text : selected.anchor;
    const textAnchor = "quote" in anchor ? anchor : undefined;
    if (
      embedded ||
      target.entrypoint !== "file" ||
      !file ||
      !("projectId" in file) ||
      !file.canComment ||
      !events.composeComment ||
      !evidence ||
      performance.now() - evidence.at > 1500 ||
      (textAnchor &&
        (selected.quote !== textAnchor.quote ||
          selected.quote !== evidence.quote))
    )
      throw new CommandError(
        "forbidden",
        textAnchor
          ? "Select text in the current file."
          : "Choose Comment in the current file.",
        403,
      );
    assertFocused();
    inputs.recordOpen();
    const live = AbortSignal.any([controller.signal, signal]);
    const status = await callCommand(
      pluginCommands.viewStatus,
      { viewId },
      live,
    );
    if (status.state !== "active" || !status.canComment)
      throw new CommandError("forbidden", "Commenting is unavailable.", 403);
    const { selection } = await extensions.request(
      { method: "work-system/comments.selection", params: {} },
      pluginBridgeResults["work-system/comments.selection"],
      { signal: live, timeout: 5000 },
    );
    if (
      !selection ||
      selection.quote !== selected.quote ||
      JSON.stringify(selection.anchor) !== JSON.stringify(selected.anchor)
    )
      throw new CommandError("forbidden", "The selection has changed.", 403);
    live.throwIfAborted();
    assertFocused();
    await events.composeComment(viewId, anchor, live);
    return {};
  });
  handle("work-system/comments.open", async (params) => {
    if (
      embedded ||
      target.entrypoint !== "file" ||
      !view.hostContext.file ||
      !("projectId" in view.hostContext.file)
    )
      throw new CommandError(
        "forbidden",
        "Open the project file to view its comments.",
        403,
      );
    const { threadIds, gesture, x, y } = inputs.consumeComments(
      params,
      focused(),
    );
    const rect = frame.getBoundingClientRect();
    if (x < 0 || y < 0 || x > rect.width || y > rect.height)
      throw new CommandError(
        "forbidden",
        "Select the comment in this frame.",
        403,
      );
    async function locations(ids: string[]) {
      const { comments } = await host.comments({});
      ready();
      return ids.map((id) => {
        const row = comments.find((comment) => comment.id === id);
        if (!row)
          throw new CommandError("not_found", "Comment unavailable.", 404);
        return { kind: "thread", id: row.id, title: row.firstLine || "Thread" };
      });
    }
    const threads = await locations([...new Set(threadIds)]);
    assertFocused();
    if (threads.length === 1 && threads[0])
      events.openLocation(threads[0], gesture, "thread");
    else
      events.commentMenu({
        x: rect.left + x,
        y: rect.top + y,
        threads,
        async select(id) {
          if (!threadIds.includes(id)) return;
          const [place] = await locations([id]);
          if (place) events.openLocation(place, gesture, "thread");
        },
      });
    return {};
  });
  let commentSnapshot: string | undefined,
    commentEpoch = 0;
  async function readComments(params: unknown, notify = false) {
    const epoch = ++commentEpoch;
    const result = await host.comments(params);
    ready();
    if (commentEpoch === epoch) {
      const next = JSON.stringify(result.comments);
      const changed = commentSnapshot !== undefined && commentSnapshot !== next;
      commentSnapshot = next;
      if (notify && changed)
        await extensions.notification({
          method: "work-system/notifications/comments-changed",
          params: {},
        });
    }
    return result;
  }
  handle("work-system/comments.list", (params) => {
    // 07 CC-02: attachments and nested embeds have no file comment thread.
    if (
      embedded ||
      !view.hostContext.file ||
      !("projectId" in view.hostContext.file)
    )
      throw new CommandError(
        "forbidden",
        "Open the project file to view its comments.",
        403,
      );
    return readComments(params);
  });
  let commentRefresh: number | undefined;
  window.addEventListener(
    noticeRefresh,
    (event) => {
      if (
        commentSnapshot === undefined ||
        access.get().state !== "active" ||
        (event instanceof CustomEvent &&
          event.detail &&
          !String(event.detail).startsWith("thread."))
      )
        return;
      window.clearTimeout(commentRefresh);
      commentRefresh = window.setTimeout(() => {
        void readComments({}, true).catch(() => {});
      }, 100);
    },
    { signal: controller.signal },
  );
  controller.signal.addEventListener(
    "abort",
    () => window.clearTimeout(commentRefresh),
    { once: true },
  );
  handle("work-system/comments.create", (params) => host.comment(params));
  handle("work-system/navigate", (params) => {
    const { path } = parseCommandInput(
      z.object({ path: z.string().startsWith("/").max(2048) }),
      params,
    );
    events.navigate(path);
    return {};
  });
  let editingSequence = 0;
  handle("work-system/editing", async (params) => {
    const edit = parseCommandInput(
      pluginBridge["work-system/editing"].strip(),
      params,
    );
    const sequence = ++editingSequence;
    if (edit.dirty && edit.revision !== undefined) host.noteEdit(edit.revision);
    const conflictEtag = observer?.conflictEtag(edit);
    const recorded =
      localQuery &&
      !target.ref &&
      attached?.writable &&
      edit.revision !== undefined
        ? localQuery.edit({ ...edit, revision: edit.revision, conflictEtag })
        : undefined;
    if (edit.dirty) {
      if (conflictEtag && attached?.writable && !events.dirty())
        events.diskChanged(
          diskConflict(extensions, conflictEtag, controller.signal),
        );
      await Promise.all([events.editing(true), recorded]);
    } else {
      try {
        await recorded;
      } finally {
        // A clean revision may be recorded after the next edit has arrived.
        if (sequence === editingSequence) await events.editing(false);
      }
    }
    return {};
  });
  const blockInput = blockFile
    ? fileBlockInput(
        {
          workspaceId: view.hostContext.workspace.id,
          memberId: view.hostContext.member.id,
        },
        {
          kind: "file",
          projectId: blockFile.projectId,
          path: blockFile.path,
          fileSource: target.fileSource ?? "remote",
          viewId,
          ref: blockFile.ref,
          refOrigin: blockFile.refOrigin,
        },
        () =>
          initialized &&
          !controller.signal.aborted &&
          access.get().state === "active",
        async (params) => {
          await extensions.notification({
            method: "work-system/notifications/blocks-insert",
            params,
          });
        },
        (operation, error) =>
          events.actionFailed?.(
            failureText(
              operation === "drag"
                ? "Couldn't drop these blocks."
                : "Couldn't paste these blocks.",
              error,
            ),
          ),
        controller.signal,
      )
    : undefined;
  if (blockInput)
    window.addEventListener(
      "message",
      (event) => {
        if (
          event.origin === "null" &&
          event.source === guestWindow() &&
          event.data?.blockBinding === token
        )
          blockInput.observe(event.data);
      },
      { signal: controller.signal },
    );
  handle("work-system/openQueryInSqlEditor", async (params) => {
    const { name, token } = parseCommandInput(
      z.strictObject({ name: z.string(), token: z.uuid() }),
      params,
    );
    if (!(await takeInput()) || !focused())
      throw new CommandError(
        "forbidden",
        "Select the query menu in this File.",
        403,
      );
    ready();
    const draft = queryEditors.read(name, token);
    if (!draft || !events.openQueryEditor) {
      const message = "The document changed. Run the query again.";
      events.actionFailed?.(message);
      throw new CommandError("conflict", message, 409);
    }
    inputs.recordOpen();
    events.openQueryEditor(draft);
    return {};
  });
  handle("work-system/clipboard.write", async (params) => {
    if (
      params &&
      typeof params === "object" &&
      ("format" in params || "operation" in params)
    ) {
      const write = parseCommandInput(blockWrite, params);
      if (!blockInput)
        throw new CommandError(
          "forbidden",
          "Copy or drag from a Markdown File.",
          403,
        );
      await blockInput.confirm(write);
      return {};
    }
    const { text } = parseCommandInput(
      z.object({ text: z.string().max(1048576) }),
      params,
    );
    if (!(await takeInput()) || !focused())
      throw new CommandError(
        "forbidden",
        "Copy with a click or key press in this view.",
        403,
      );
    ready();
    await copyText(text);
    return {};
  });
  void bridge
    .connect(
      withOpenaiFallback(
        embedded
          ? embedTransport(embedded.port)
          : new PostMessageTransport(peer, peer),
      ),
    )
    .then(() => {
      if (controller.signal.aborted) return;
      if (embedded)
        embedded.port.postMessage({ start: true, widget: embedded.widget });
      else loadSandboxProxy(frame, proxy);
    })
    .catch(report);
  const appearance = new MutationObserver(() =>
    updateHostContext(hostAppearance()),
  );
  appearance.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style"],
  });
  const dimensions = new ResizeObserver(([entry]) => {
    if (entry)
      updateHostContext({
        containerDimensions: {
          width: entry.contentRect.width,
          height: entry.contentRect.height,
        },
      });
  });
  dimensions.observe(frame);
  const extensions: Pick<
    Protocol<Request, Notification, Result>,
    "request" | "notification"
  > = bridge;
  const supportsFileSync = () => {
    const caps = z
      .object({ experimental: z.record(z.string(), z.unknown()).optional() })
      .safeParse(bridge.getAppCapabilities());
    return initialized && !!caps.data?.experimental?.["work-system/fileSync"];
  };
  let downloading = false;
  return {
    // The trusted widget menu supplies no path. Read only this live preview's bound resource.
    async download(stillVisible: () => boolean = () => true) {
      if (
        downloading ||
        !attached ||
        !events.saveDownload ||
        target.entrypoint !== "preview"
      )
        return;
      downloading = true;
      try {
        ready();
        if (!stillVisible()) return;
        let blob: Blob;
        if (attached.attachment && events.downloadAttachment) {
          blob = await events.downloadAttachment(
            attached.attachmentId,
            controller.signal,
          );
        } else {
          const { contents } = await readResource(attached.resourceUri);
          const item = contents.find(
            (entry) => entry.uri === attached.resourceUri,
          );
          if (!item) throw Error("Missing original.");
          blob = new Blob(
            [
              "text" in item
                ? item.text
                : Uint8Array.from(atob(item.blob), (c) => c.charCodeAt(0)),
            ],
            { type: item.mimeType },
          );
        }
        ready();
        if (stillVisible()) events.saveDownload(blob, attached.name);
      } catch {
        if (!controller.signal.aborted && stillVisible())
          events.actionFailed?.("Couldn't download this file.");
      } finally {
        downloading = false;
      }
    },
    observeOutdated(listener: (ids: ReadonlySet<string>) => void) {
      outdatedListeners.add(listener);
      listener(outdated);
      return () => {
        outdatedListeners.delete(listener);
      };
    },
    async revealComment(
      threadId: string,
      pluginName: string,
      current: () => boolean,
      sameCheckout: () => Promise<boolean>,
    ) {
      ready();
      if (
        embedded ||
        target.entrypoint !== "file" ||
        !view.hostContext.file ||
        !("projectId" in view.hostContext.file) ||
        outdated.has(threadId)
      )
        return;
      const { comments } = await host.comments({});
      ready();
      if (!(await sameCheckout())) return;
      ready();
      const anchor = comments.find((row) => row.id === threadId)?.anchor;
      if (
        !anchor ||
        ("plugin" in anchor && anchor.plugin !== pluginName) ||
        outdated.has(threadId) ||
        !current()
      )
        return;
      await extensions.notification({
        method: "work-system/notifications/anchor-selected",
        params: { threadId, anchor },
      });
      if (current() && access.get().state === "active") frame.focus();
    },
    supportsFileSync,
    sourceUri: host.sourceUri,
    async save({
      cleanWithoutFileSync = false,
      requireFileSync = false,
    }: {
      cleanWithoutFileSync?: boolean;
      requireFileSync?: boolean;
    } = {}) {
      if (!requireFileSync && !supportsFileSync()) return cleanWithoutFileSync;
      const reply = await extensions.request(
        { method: "work-system/save", params: {} },
        z.object({ saved: z.boolean() }),
        { timeout: 10000, signal: controller.signal },
      );
      return reply.saved;
    },
    clearModelContext() {
      const update = { "openai/modelContext": emptyModelContext };
      if (context["openai/modelContext"] === emptyModelContext) {
        if (initialized)
          void Promise.resolve(bridge.sendHostContextChange(update)).catch(
            report,
          );
      } else {
        updateHostContext({ "openai/modelContext": emptyModelContext });
      }
    },
    setPath(path: string) {
      fileHostContext = { ...fileHostContext, path };
      updateHostContext({
        "openai/deepLink": path,
        "work-system/context": fileHostContext,
      });
    },
    dispose() {
      if (menuRevision) events.fileMenu?.(undefined);
      stopMedia();
      surface?.invalidate();
      controller.abort();
      outdatedListeners.clear();
      stopEmbeds();
      embeds.clear();
      stopPasteAccess();
      void paste.dispose();
      window.clearInterval(interval);
      window.removeEventListener("focus", observe);
      appearance.disconnect();
      dimensions.disconnect();
      window.clearTimeout(timeout);
      if (initialized)
        void bridge
          .teardownResource({}, { timeout: 250 })
          .catch(() => {})
          .finally(() => bridge.close());
      else void bridge.close();
    },
  };
}
