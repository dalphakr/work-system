import { Toaster } from "@work-system/ui/components/ui/toast";
import "./viewer.css";
import {
  MarkdownEditor,
  type MarkdownEditorHandle,
  type MarkdownHostPicker,
} from "@work-system/editor";
import {
  compileDocumentQuery,
  type DocumentMetricBigValue,
  type DocumentQueryBigValue,
  type DocumentQueryBlock,
  type DocumentQueryChart,
  type DocumentQueryInlineValue,
  type DocumentQueryVariables,
  FramedPage,
  framePageUrl,
  type IsolatedFrame,
  MarkdownFileProvider,
  MarkdownView,
  markdownSection,
  parseDocumentQueries,
  readDocumentQueryChart,
  readDocumentQueryInlineValue,
  revealNamedAnchor,
} from "@work-system/markdown";
import {
  readDocumentMetricBigValue,
  readDocumentQueryBigValue,
  readDocumentQueryTable,
} from "@work-system/markdown/document-queries";
import {
  attachmentExcerpt,
  declaredMarkdownProjectIssues,
} from "@work-system/markdown/syntax";
import {
  pluginBridge,
  pluginBridgeResults,
  pluginOpenInput,
} from "@work-system/protocol/plugins";
import { Button } from "@work-system/ui/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyTitle,
} from "@work-system/ui/components/ui/empty";
import { Skeleton } from "@work-system/ui/components/ui/skeleton";
import { FileBannerArea } from "@work-system/ui/patterns/files/file-banner";
import { RotateCwIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import { assetOperations, pasteInputId, startDrop } from "./asset-operations";
import { fileBlockTransfer, pluginBlockInput } from "./block-transfer";
import { connectHost } from "./bridge";
import {
  type MarkdownCommentHandle,
  MarkdownCommentSurface,
} from "./comment-surface";
import {
  FileDocumentMetric,
  FileDocumentQuery,
  FileDocumentQueryChart,
  FileDocumentQueryDisplay,
  FileDocumentQueryValue,
  FileQueryResults,
  useFileDropdowns,
} from "./document-query";
import { currentFilePosition } from "./file-position";
import {
  discardMarkdownDraft,
  keepMarkdownDraft,
  readMarkdownDraft,
  readMarkdownFile,
  resourceUri,
  writeMarkdownFile,
} from "./file-resource";
import { type FileState, MarkdownFileSync } from "./file-sync";
import { fileTransition } from "./file-transition";
import { markdownHostPicker } from "./picker";
import { readsProjectDocuments, useProjectMarkdown } from "./project-markdown";
import { DocumentReference, documentReferences } from "./references";

import { TabletControls } from "./tablet";

const linkedFile = pluginOpenInput
  .pick({
    lines: true,
    heading: true,
    block: true,
    page: true,
  })
  .extend({
    name: z.string(),
    resourceUri,
    ref: z.string().optional(),
    writable: z.boolean().optional(),
    canComment: z.boolean().optional(),
    attachment: z.boolean().optional(),
  })
  .strip();
const size = pluginOpenInput.shape.size;
const fileContext = z.object({
  readerLayout: z.literal("ipad").optional(),
  file: linkedFile.optional(),
  documentMetric: z.boolean().optional(),
  writable: z.boolean().optional(),
  canComment: z.boolean().optional(),
  attachment: z.boolean().optional(),
  size,
});
const hostContext = z.object({
  "work-system/saveBanner": z.boolean().optional(),
  "work-system/context": fileContext.optional(),
});
const ready = z.object({ hostContext });
const toolInput = z.object({ arguments: z.object({ file: linkedFile, size }) });
const change = z.object({
  uri: resourceUri,
  reason: z.enum(["changed", "deleted", "sourceChanged"]).default("changed"),
  etag: z.string().optional(),
});
type LinkedFile = z.output<typeof linkedFile>;
type FrameContext = z.output<typeof fileContext>;
type Open = z.input<(typeof pluginBridge)["work-system/open"]>;

// 06 FM-02: the host lets only this bundled plugin frame https pages.
function renderFramedPage(frame: IsolatedFrame) {
  const page = frame.kind === "iframe" && framePageUrl(frame.src);
  if (page)
    return (
      <FramedPage
        src={page.href}
        deferred={
          !!document.querySelector(
            'meta[name="work-system-deferred-frame-pages"]',
          )
        }
      />
    );
}

function hostChip(target: EventTarget | null) {
  return target instanceof Element
    ? target
        .closest("[data-markdown-host-chip]")
        ?.getAttribute("data-markdown-host-chip")
    : undefined;
}

function linkTarget(
  target: EventTarget | null,
): { target: string; element: Open["element"] } | undefined {
  if (!(target instanceof Element)) return;
  if (hostChip(target)) return;
  const link = target.closest("a[href],[data-markdown-host-target]");
  if (link?.matches("[data-footnote-ref], [data-footnote-backref]")) return;
  const hostTarget = link?.getAttribute("data-markdown-host-target");
  if (hostTarget)
    return {
      target: hostTarget,
      element:
        link?.getAttribute("data-markdown-host-element") === "chip"
          ? "chip"
          : "link",
    };
  const href = link?.getAttribute("href");
  const wiki = link?.getAttribute("data-markdown-wiki");
  if (wiki)
    return {
      target: wiki.startsWith("#") ? wiki : `[[${wiki}]]`,
      element: "chip",
    };
  if (href) return { target: href, element: "link" };
  const image = target.closest("img[src]")?.getAttribute("src");
  if (image) return { target: image, element: "image" };
}

function Viewer({ preview }: { preview: boolean }) {
  const editor = useRef<MarkdownEditorHandle>(null);
  const selectionEpoch = useRef(0);
  const comments = useRef<MarkdownCommentHandle>(null);
  const content = useRef<HTMLElement>(null);
  const retryInitialize = useRef<() => void>(undefined);
  const current = useRef<{
    position: ReturnType<typeof currentFilePosition>;
    blocks: ReturnType<typeof fileBlockTransfer>;
    assets: ReturnType<typeof assetOperations>;
    sync: MarkdownFileSync;
    host: ReturnType<typeof connectHost>;
    commentJump: { threadId?: string };
    references: ReturnType<typeof documentReferences>;
  }>(undefined);
  const [references, setReferences] =
    useState<ReturnType<typeof documentReferences>>();
  const [issueAccessEpoch, setIssueAccessEpoch] = useState(0);
  const [hostPicker, setHostPicker] = useState<MarkdownHostPicker>();
  const [frame, setFrame] = useState<FrameContext>();
  const [state, setState] = useState<FileState>();
  const [hostBanner, setHostBanner] = useState(false);
  const [localPosition, setLocalPosition] = useState<{
    heading?: string;
    block?: string;
  }>();
  const [loadError, setLoadError] = useState("");
  const [initializationFailed, setInitializationFailed] = useState(false);

  useEffect(() => {
    let file: LinkedFile | undefined;
    let scope: FrameContext | undefined;
    let closed = false;
    let commentsAvailable = false;
    let reportSaveFailure = false;
    let reportedFailure = false;
    const transition = fileTransition();
    const canReadComments = (file: LinkedFile) =>
      !preview &&
      !scope?.attachment &&
      !file.attachment &&
      !file.resourceUri.startsWith("attachment://");
    const canWrite = (file: LinkedFile) =>
      !preview &&
      file.ref === undefined &&
      !scope?.attachment &&
      !file.attachment &&
      file.resourceUri.startsWith("ws-file://") &&
      (scope?.writable ?? file.writable) === true;

    function clearComments() {
      if (current.current) current.current.commentJump.threadId = undefined;
      comments.current?.clear();
    }

    async function show(next: LinkedFile, nextSize?: FrameContext["size"]) {
      if (closed) return;
      if (file?.resourceUri === next.resourceUri) {
        if (!transition.stayCurrent()) return;
        if (
          file.heading !== next.heading ||
          file.block !== next.block ||
          file.lines?.start !== next.lines?.start
        )
          setLocalPosition(undefined);
        file = {
          ...file,
          lines: next.lines,
          heading: next.heading,
          block: next.block,
          page: next.page,
          ...next,
        };
        setFrame({ ...scope, file, size: nextSize ?? scope?.size });
        if (!canWrite(file)) current.current?.assets.cancelPending();
        current.current?.sync.setWritable(canWrite(file));
        return;
      }
      current.current?.assets.cancelPending();
      await transition.switchFile(
        () => current.current?.sync.flush() ?? Promise.resolve(true),
        async () => {
          clearComments();
          if (file)
            void host
              .request("resources/unsubscribe", { uri: file.resourceUri })
              .catch(() => {});
          blocks.cancel();
          current.current?.assets.dispose();
          current.current?.position?.dispose();
          current.current?.sync.dispose();
          const restorePosition =
            !file && !next.lines && !next.heading && !next.block;
          file = next;
          commentsAvailable = canReadComments(next);
          setLocalPosition(undefined);
          setFrame({ ...scope, file, size: nextSize ?? scope?.size });
          setState(undefined);
          setLoadError("");
          // The host can return to a quote before this File's first read completes.
          const commentJump: { threadId?: string } = {};
          const sync = new MarkdownFileSync(
            {
              read: () => readMarkdownFile(host, next.resourceUri),
              async write(input) {
                const saved = await writeMarkdownFile(
                  host,
                  next.resourceUri,
                  input,
                );
                if (current.current?.sync === sync)
                  current.current.references.documentSaved();
                return saved;
              },
              readDraft: () => readMarkdownDraft(host, next.resourceUri),
              keepDraft: (draft) =>
                keepMarkdownDraft(host, next.resourceUri, draft),
              discardDraft: (draft) =>
                discardMarkdownDraft(host, next.resourceUri, draft),
              async editing(edit) {
                try {
                  await host.request("work-system/editing", edit);
                } catch (error) {
                  if (!closed)
                    setLoadError("Couldn't update the file's editing status.");
                  throw error;
                }
              },
              readOnlyNotice() {
                void host
                  .request("work-system/readOnlyNotice", {})
                  .catch(() => {
                    if (!closed) setLoadError("This file is read-only.");
                  });
              },
            },
            canWrite(next),
            (state) => {
              commentsAvailable =
                canReadComments(next) &&
                !state.reopening &&
                state.problem !== "load-failed" &&
                state.problem !== "source-changed" &&
                state.problem !== "deleted";
              if (!commentsAvailable) commentJump.threadId = undefined;
              const active = current.current;
              if (active?.sync === sync)
                active.assets.selectionRevisionChanged(
                  ++selectionEpoch.current,
                );
              if (
                !closed &&
                reportSaveFailure &&
                active?.sync === sync &&
                reportedFailure !== (state.problem === "save-failed")
              ) {
                reportedFailure = state.problem === "save-failed";
                host.notify("work-system/notifications/save-failure", {
                  failed: reportedFailure,
                });
              }
              setState(state);
            },
          );
          const references = documentReferences(host);
          const assets = assetOperations(
            host,
            sync,
            (message) => {
              if (!closed && current.current?.sync === sync)
                setLoadError(message);
            },
            () => {
              const active = current.current;
              if (closed || active?.sync !== sync) return;
              active.references = documentReferences(host);
              setReferences(active.references);
            },
          );
          current.current = {
            position: preview
              ? undefined
              : currentFilePosition(restorePosition),
            blocks,
            assets,
            sync,
            host,
            references,
            commentJump,
          };
          setReferences(references);
          setHostPicker(() => markdownHostPicker(host));
          void host
            .request("resources/subscribe", { uri: next.resourceUri })
            .catch(() => {});
          await sync.load();
        },
      );
    }

    const host = connectHost(async (method, params) => {
      switch (method) {
        case "ping":
          return {};
        case "ui/resource-teardown":
          closed = true;
          transition.close();
          commentsAvailable = false;
          clearComments();
          blocks.cancel();
          current.current?.assets.dispose();
          current.current?.position?.dispose();
          current.current?.sync.dispose();
          current.current = undefined;
          setReferences(undefined);
          setHostPicker(undefined);
          setFrame(undefined);
          setState(undefined);
          setLoadError("");
          return {};
        case "ui/notifications/tool-input": {
          const input = toolInput.safeParse(params);
          if (input.success)
            await show(input.data.arguments.file, input.data.arguments.size);
          return {};
        }
        case "ui/notifications/host-context-changed": {
          const updated =
            hostContext.safeParse(params).data?.["work-system/context"];
          if (updated) {
            scope = updated;
            const attachment = updated.attachment || updated.file?.attachment;
            if (
              attachment ||
              (updated.file && updated.file.resourceUri !== file?.resourceUri)
            ) {
              commentsAvailable = false;
              clearComments();
            } else if (commentsAvailable) comments.current?.refresh();
            if (updated.file) await show(updated.file, updated.size);
            else if (file) {
              setFrame({ ...scope, file });
              if (!canWrite(file)) current.current?.assets.cancelPending();
              current.current?.sync.setWritable(canWrite(file));
            }
          } else if (commentsAvailable) comments.current?.refresh();
          return {};
        }
        case "notifications/resources/updated": {
          const updated = change.parse(params);
          if (updated.uri === file?.resourceUri) {
            if (
              updated.reason === "sourceChanged" ||
              updated.reason === "deleted"
            ) {
              commentsAvailable = false;
              clearComments();
              current.current?.assets.cancelPending();
            }
            const active = current.current;
            if (active && updated.reason === "sourceChanged") {
              active.references = documentReferences(host);
              setReferences(active.references);
            }
            await current.current?.sync.changed(updated.reason, updated.etag);
          }
          return {};
        }
        case "work-system/comments.selection":
          return pluginBridgeResults[method].parse({
            selection: commentsAvailable
              ? (comments.current?.selection() ?? null)
              : null,
          });
        case "work-system/notifications/comments-changed":
          if (commentsAvailable) comments.current?.refresh();
          return {};
        case "work-system/notifications/query-invalidated":
          pluginBridge[method].parse(params);
          setIssueAccessEpoch((epoch) => epoch + 1);
          return {};
        case "work-system/notifications/anchor-selected": {
          const input = pluginBridge[method].safeParse(params);
          const active = current.current;
          if (
            commentsAvailable &&
            active &&
            input.success &&
            "text" in input.data.anchor
          ) {
            active.commentJump.threadId = input.data.threadId;
            comments.current?.revealPending();
          }
          return {};
        }
        case "work-system/notifications/embed-size-changed": {
          const { id, height } = pluginBridge[method].parse(params);
          current.current?.references.resize(id, height);
          return {};
        }
        case "work-system/save":
          current.current?.position?.flush();
          return { saved: (await current.current?.sync.flush()) ?? true };
        case "work-system/resolveConflict": {
          const input = pluginBridge[method].parse(params);
          return {
            saved:
              (await current.current?.sync.resolve(
                input.choice,
                input.choice === "overwrite" ? input.etag : undefined,
              )) ?? false,
          };
        }
        case "work-system/notifications/blocks-insert": {
          const message = z.object({ text: z.string() }).safeParse(params);
          blocks.deliver(
            message.success && file && canWrite(file) && !closed
              ? message.data.text
              : "",
          );
          return {};
        }
        case "work-system/notifications/assets-paste-ready":
          if (!preview) await current.current?.assets.pasteReady(params);
          return {};
        case startDrop:
          return pluginBridgeResults[startDrop].parse(
            preview
              ? { accepted: false }
              : (current.current?.assets.dropStart(params, (x, y) =>
                  editor.current?.stageMediaInsertion({ left: x, top: y }),
                ) ?? { accepted: false }),
          );
        case "work-system/notifications/assets-dropped":
          if (!preview) await current.current?.assets.dropReady(params);
          return {};
      }
    });

    const blocks = fileBlockTransfer(host, pluginBlockInput);

    async function initialize() {
      setInitializationFailed(false);
      try {
        const result = await host.request("ui/initialize", {
          protocolVersion: "2026-01-26",
          appInfo: { name: "Markdown", version: "0.1.0" },
          appCapabilities: { experimental: { "work-system/fileSync": {} } },
        });
        if (closed) return;
        const context = ready.parse(result).hostContext;
        reportSaveFailure = context["work-system/saveBanner"] === true;
        setHostBanner(reportSaveFailure);
        scope = context["work-system/context"];
        host.notify("ui/notifications/initialized");
        if (scope?.file) await show(scope.file, scope.size);
      } catch {
        if (!closed) setInitializationFailed(true);
      }
    }
    retryInitialize.current = () => void initialize();
    void initialize();

    return () => {
      closed = true;
      transition.close();
      retryInitialize.current = undefined;
      blocks.cancel();
      current.current?.assets.dispose();
      current.current?.position?.dispose();
      current.current?.sync.dispose();
      current.current = undefined;
      host.dispose();
    };
  }, [preview]);

  const showComments =
    !preview &&
    Boolean(frame?.file) &&
    !frame?.attachment &&
    !frame?.file?.attachment &&
    !frame?.file?.resourceUri.startsWith("attachment://") &&
    state?.problem !== "load-failed" &&
    state?.problem !== "source-changed" &&
    state?.problem !== "deleted";
  const canComment =
    showComments && (frame?.canComment ?? frame?.file?.canComment) === true;
  useEffect(() => {
    const host = current.current?.host;
    if (!canComment || !host) return;
    const method = "work-system/notifications/scrolling";
    let timer: ReturnType<typeof setTimeout> | undefined;
    function scroll() {
      if (timer === undefined)
        host?.notify(method, pluginBridge[method].parse({ scrolling: true }));
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        host?.notify(method, pluginBridge[method].parse({ scrolling: false }));
      }, 150);
    }
    document.addEventListener("scroll", scroll, true);
    return () => {
      document.removeEventListener("scroll", scroll, true);
      if (timer !== undefined) {
        clearTimeout(timer);
        host.notify(method, { scrolling: false });
      }
    };
  }, [canComment]);

  useEffect(() => {
    const main = content.current;
    const host = current.current?.host;
    if (!preview || !frame?.file || !main || !host) return;
    let previous = 0;
    const observer = new ResizeObserver(() => {
      const height = Math.ceil(main.getBoundingClientRect().height);
      if (height === previous) return;
      previous = height;
      host.notify("ui/notifications/size-changed", { height });
    });
    observer.observe(main);
    return () => observer.disconnect();
  }, [preview, frame?.file, state !== undefined]);

  const file = frame?.file;
  const text = state?.text ?? "";
  // A Preview may read only its own file, so only the File lists the project.
  const projectMarkdown = useProjectMarkdown(
    references ? current.current?.host : undefined,
    file?.resourceUri,
    !preview && readsProjectDocuments(text),
  );
  const section = useMemo(
    () => file && markdownSection(text, file),
    [file, text],
  );
  const localLine = useMemo(
    () => localPosition && markdownSection(text, localPosition)?.start,
    [localPosition, text],
  );
  const focused = Boolean(file?.lines || file?.heading || file?.block);
  const displayed = useMemo(
    () =>
      preview && !focused && file?.attachment
        ? attachmentExcerpt(text)
        : preview && focused
          ? section
            ? text
                .split(/\r?\n/)
                .slice(section.start - 1, section.end)
                .join("\n")
            : ""
          : text,
    [text, preview, focused, file?.attachment, section],
  );
  const queryDocument = useMemo(
    () =>
      !preview && (text.includes("sql") || text.includes("dropdown"))
        ? parseDocumentQueries(text)
        : undefined,
    [preview, text],
  );
  const issueKey = useMemo(
    () => [...declaredMarkdownProjectIssues(displayed)].join(","),
    [displayed],
  );
  const [resolvedIssues, setResolvedIssues] = useState<{
    references: ReturnType<typeof documentReferences>;
    key: string;
    epoch: number;
    allowed: ReadonlySet<string>;
  }>();
  useEffect(() => {
    if (!references || !issueKey) return;
    let active = true;
    void references.resolveProjectIssues(issueKey.split(",")).then(
      (allowed) => {
        if (active)
          setResolvedIssues({
            references,
            key: issueKey,
            epoch: issueAccessEpoch,
            allowed,
          });
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [references, issueKey, issueAccessEpoch]);
  const projectIssueLinks =
    resolvedIssues?.references === references &&
    resolvedIssues?.key === issueKey &&
    resolvedIssues.epoch === issueAccessEpoch
      ? resolvedIssues.allowed
      : undefined;

  const active = current.current;
  const position =
    state && !state.reopening && state.problem !== "load-failed"
      ? active?.position
      : undefined;
  useLayoutEffect(() => {
    if (content.current) return position?.attach(content.current);
  }, [position]);
  const querySource =
    !preview && !file?.attachment ? active?.sync.queryInput() : undefined;
  const dropdowns = useFileDropdowns(
    active?.host,
    active?.sync,
    querySource,
    queryDocument?.dropdowns,
    text,
    issueAccessEpoch,
  );
  const dropdownProps = {
    documentDropdownOptions: dropdowns.options,
    documentDropdownErrors: dropdowns.errors,
    documentQueryVariables: dropdowns.variables,
    onDocumentDropdownSelect: dropdowns.select,
  };
  const queryExpansion = useRef(new Map<string, boolean>());
  const queryResults = useMemo(
    () => new FileQueryResults(),
    [
      active?.sync,
      querySource?.revision.etag,
      querySource?.revision.revision,
      querySource?.documentText,
      issueAccessEpoch,
    ],
  );
  if (initializationFailed || state?.problem === "load-failed") {
    const retry = () => {
      if (initializationFailed) {
        retryInitialize.current?.();
        return;
      }
      const sync = current.current?.sync;
      if (!sync) return;
      setState(undefined);
      void sync.load();
    };
    return (
      <main
        ref={content}
        className={preview ? undefined : "flex min-h-svh flex-col"}
      >
        {preview ? (
          <div className="flex items-center justify-between gap-2 p-3">
            <p role="alert" className="text-sm">
              Couldn't load this file.
            </p>
            <Button size="sm" variant="ghost" onClick={retry}>
              Try again
            </Button>
          </div>
        ) : initializationFailed ? (
          // 07 CF-06: the declared File itself failed to start.
          <Empty>
            <EmptyTitle role="alert">Couldn't open Markdown</EmptyTitle>
            <EmptyDescription>
              Something went wrong while loading the plugin.
            </EmptyDescription>
            <Button size="sm" variant="outline" onClick={retry}>
              <RotateCwIcon data-icon="inline-start" />
              Try again
            </Button>
          </Empty>
        ) : (
          // 06 file tab: the file read failed.
          <Empty>
            <EmptyTitle role="alert">Couldn't load this file.</EmptyTitle>
            <Button size="sm" variant="outline" onClick={retry}>
              <RotateCwIcon data-icon="inline-start" />
              Try again
            </Button>
          </Empty>
        )}
      </main>
    );
  }
  if (!state || state.reopening)
    return (
      <main ref={content}>
        {loadError ? (
          <p className="p-3 text-sm" role="status">
            {loadError}
          </p>
        ) : preview ? (
          <Skeleton className="m-3 h-16" aria-busy="true" />
        ) : (
          // 06 file tab: one heading line and six paragraph lines, aligned
          // with the editor text after its block handle gutter.
          <div
            aria-busy="true"
            className="mx-auto w-full max-w-200 px-4 pt-6 pb-24 sm:px-6"
          >
            <div className="flex flex-col gap-3 ps-10">
              <Skeleton className="mb-3 h-8 w-2/3" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-11/12" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-4/5" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-3/5" />
            </div>
          </div>
        )}
      </main>
    );
  const empty = !state.text && !state.editable;
  const name = frame?.file?.name;
  const bounds = preview ? frame?.size : undefined;
  const open = (
    link: ReturnType<typeof linkTarget>,
    gesture: Open["gesture"],
  ) => {
    if (!link) return false;
    if (link.target.startsWith("#")) {
      const fragment = link.target.slice(1);
      let target = fragment;
      try {
        target = decodeURIComponent(fragment);
      } catch {
        // The source may contain a literal percent sign.
      }
      if (revealNamedAnchor(content.current, target)) return true;
      if (!preview) {
        setLocalPosition(
          target.startsWith("^")
            ? { block: target.slice(1) }
            : { heading: target },
        );
      }
    } else {
      const method = "work-system/open";
      void current.current?.host
        .request(method, pluginBridge[method].parse({ ...link, gesture }))
        .catch(() => {});
    }
    return true;
  };
  function queryVariables(
    block: DocumentQueryBlock,
    selected: DocumentQueryVariables,
  ) {
    const entries = block.dependencies.flatMap((id) => {
      const value = selected[id];
      return Object.hasOwn(selected, id) && value !== undefined
        ? [[id, value] as const]
        : [];
    });
    return Object.fromEntries(entries);
  }
  function queryResultKey(
    block: DocumentQueryBlock,
    variables: DocumentQueryVariables,
  ) {
    return JSON.stringify([block.name, block.sql, variables]);
  }
  function renderQuery(
    block: DocumentQueryBlock,
    selected: DocumentQueryVariables = dropdowns.variables,
    runs = 0,
    editing = false,
  ) {
    if (!querySource || !active) return undefined;
    const variables = queryVariables(block, selected);
    const resultKey = queryResultKey(block, variables);
    const key = JSON.stringify([
      file?.resourceUri,
      querySource.revision,
      state?.dirty,
      issueAccessEpoch,
      block.name,
      block.sourceSql,
      block.connection,
    ]);
    const expansionKey = JSON.stringify([file?.resourceUri, block.name]);
    return (
      <FileDocumentQuery
        key={key}
        block={block}
        host={active.host}
        source={querySource}
        sync={active.sync}
        variables={variables}
        results={queryResults}
        resultKey={resultKey}
        runs={runs}
        expansion={
          editing
            ? {
                choices: queryExpansion.current,
                key: expansionKey,
              }
            : undefined
        }
      />
    );
  }
  function renderQueryChart(
    block: DocumentQueryBlock,
    selected: DocumentQueryVariables,
    display: DocumentQueryChart,
  ) {
    if (!querySource) return undefined;
    const resultKey = queryResultKey(block, queryVariables(block, selected));
    return (
      <FileDocumentQueryChart
        block={block}
        display={display}
        results={queryResults}
        resultKey={resultKey}
      />
    );
  }
  function renderQueryDisplay(
    block: DocumentQueryBlock,
    selected: DocumentQueryVariables,
    bigValue?: DocumentQueryBigValue,
  ) {
    if (!querySource) return undefined;
    return (
      <FileDocumentQueryDisplay
        block={block}
        bigValue={bigValue}
        results={queryResults}
        resultKey={queryResultKey(block, queryVariables(block, selected))}
      />
    );
  }
  function renderQueryValue(
    block: DocumentQueryBlock,
    selected: DocumentQueryVariables,
    display: DocumentQueryInlineValue,
  ) {
    if (!querySource) return undefined;
    return (
      <FileDocumentQueryValue
        column={display.value}
        results={queryResults}
        resultKey={queryResultKey(block, queryVariables(block, selected))}
      />
    );
  }
  function renderMetricBigValue(display: DocumentMetricBigValue) {
    if (!querySource || !active || !frame?.documentMetric) return undefined;
    return (
      <FileDocumentMetric
        display={display}
        host={active.host}
        source={querySource}
        sync={active.sync}
        accessEpoch={issueAccessEpoch}
      />
    );
  }
  function renderEditableInlineValue(source: string) {
    if (!querySource || !queryDocument) return;
    const display = readDocumentQueryInlineValue(source);
    if (!display || !queryDocument.byName.has(display.data)) return;
    try {
      return renderQueryValue(
        compileDocumentQuery(queryDocument, display.data, dropdowns.variables),
        dropdowns.variables,
        display,
      );
    } catch {
      return;
    }
  }
  function renderEditableQuery(name: string, sql: string, runs: number) {
    const declaration = queryDocument?.byName.get(name);
    if (!queryDocument || !declaration || declaration.sql !== sql) return;
    try {
      return renderQuery(
        compileDocumentQuery(queryDocument, name, dropdowns.variables),
        dropdowns.variables,
        runs,
        true,
      );
    } catch (error) {
      return (
        <p role="alert">
          {error instanceof Error ? error.message : "Invalid document query."}
        </p>
      );
    }
  }
  function reportAssetSelection() {
    if (active && active === current.current)
      active.assets.selectionChanged(++selectionEpoch.current);
  }
  const body = state.editable ? (
    <section
      aria-label={name}
      onBlur={(event) => {
        if (
          state.problem !== "save-failed" &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          void current.current?.sync.flush();
      }}
    >
      {frame?.readerLayout === "ipad" && <TabletControls />}
      <MarkdownEditor
        ref={editor}
        blockTransfer={
          state.problem === "source-changed"
            ? undefined
            : active?.blocks.transfer
        }
        hostPicker={state.problem === "source-changed" ? undefined : hostPicker}
        draftTextSelection={position?.selection}
        ariaLabel="Edit Markdown"
        placeholder="Write something, or press / for blocks"
        revealLine={section?.start}
        revealAnchor={file?.heading}
        value={state.text}
        onComment={
          showComments && canComment
            ? () => comments.current?.compose()
            : undefined
        }
        onSelectionChange={reportAssetSelection}
        onChange={(text) => {
          if (!active || active !== current.current) return;
          active.sync.edit(text);
        }}
        onImagePaste={(event, files, insertion) => {
          if (active && active === current.current)
            active.assets.paste(pasteInputId(event), files, insertion);
          else insertion.cancel();
        }}
      />
    </section>
  ) : (
    <section
      aria-label={name}
      tabIndex={preview ? undefined : 0}
      onKeyDown={(event) => {
        if (
          !preview &&
          !event.nativeEvent.isComposing &&
          event.key.length === 1 &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.altKey
        )
          current.current?.sync.edit(state.text);
      }}
    >
      {empty && state.problem ? (
        <p role="alert">Couldn't read this Markdown file.</p>
      ) : empty && !preview ? (
        <Empty>
          <EmptyTitle>This file is empty</EmptyTitle>
        </Empty>
      ) : (
        <MarkdownView
          source={displayed}
          {...dropdownProps}
          renderDocumentQuery={querySource ? renderQuery : undefined}
          renderDocumentQueryTable={
            querySource ? renderQueryDisplay : undefined
          }
          renderDocumentQueryBigValue={
            querySource ? renderQueryDisplay : undefined
          }
          renderDocumentMetricBigValue={
            frame?.documentMetric ? renderMetricBigValue : undefined
          }
          renderDocumentQueryChart={querySource ? renderQueryChart : undefined}
          renderDocumentQueryValue={querySource ? renderQueryValue : undefined}
          blockTransfer={preview ? undefined : active?.blocks.transfer}
          revealLine={preview ? undefined : (localLine ?? section?.start)}
        />
      )}
    </section>
  );
  return (
    <MarkdownFileProvider
      value={
        references && state.problem !== "source-changed"
          ? {
              ...projectMarkdown,
              projectPictures: true,
              renderIsolatedFrame: renderFramedPage,
              renderQueryResult: preview ? undefined : renderEditableQuery,
              renderDocumentInlineValue: preview
                ? undefined
                : renderEditableInlineValue,
              renderDocumentBlock: (source) => {
                if (!querySource) return;
                const metric = frame?.documentMetric
                  ? readDocumentMetricBigValue(source)
                  : undefined;
                if (metric) return renderMetricBigValue(metric);
                if (!queryDocument) return;
                const chart = readDocumentQueryChart(source);
                const bigValue = readDocumentQueryBigValue(source);
                const data =
                  chart?.data ??
                  bigValue?.data ??
                  readDocumentQueryTable(source);
                if (data && queryDocument.byName.has(data)) {
                  try {
                    const block = compileDocumentQuery(
                      queryDocument,
                      data,
                      dropdowns.variables,
                    );
                    return chart
                      ? renderQueryChart(block, dropdowns.variables, chart)
                      : renderQueryDisplay(
                          block,
                          dropdowns.variables,
                          bigValue,
                        );
                  } catch {
                    return;
                  }
                }
                if (
                  !queryDocument.dropdowns.some(
                    ({ start, end }) =>
                      text.slice(start, end).trim() === source.trim(),
                  )
                )
                  return;
                if (!dropdowns.options && !dropdowns.errors) return;
                return <MarkdownView source={source} {...dropdownProps} />;
              },
              projectIssueLinks,
              renderProjectIssueReference: (identifier, label) =>
                projectIssueLinks?.has(identifier) ? (
                  <button
                    type="button"
                    data-markdown-host-target={`issue://${identifier}`}
                  >
                    {label}
                  </button>
                ) : (
                  label
                ),
              renderReference: (reference) =>
                reference.target ? (
                  <DocumentReference
                    reference={reference}
                    bridge={references}
                  />
                ) : undefined,
            }
          : {
              // Keep the editor parser stable without exposing the old source's resolvers.
              projectPictures: state.editable,
              renderIsolatedFrame: renderFramedPage,
            }
      }
    >
      {!hostBanner && state.problem === "save-failed" && (
        <FileBannerArea
          banners={[{ kind: "save-failed" }]}
          onAction={(action) => {
            if (action === "try-again") return current.current?.sync.flush();
          }}
        />
      )}
      <main
        ref={content}
        data-reader={frame?.readerLayout}
        data-markdown-file={preview ? undefined : ""}
        className={
          preview
            ? "mx-auto max-w-200 overflow-auto p-4"
            : "mx-auto max-w-200 overflow-auto px-4 pt-6 pb-24 sm:px-6"
        }
        style={bounds && { maxWidth: bounds.width, maxHeight: bounds.height }}
        onClickCapture={(event) => {
          const gesture =
            event.metaKey || event.ctrlKey ? "modifierClick" : "click";
          if (comments.current?.openAt(event.nativeEvent, gesture)) {
            event.stopPropagation();
            event.preventDefault();
          } else if (open(linkTarget(event.target), gesture))
            event.preventDefault();
        }}
        onAuxClickCapture={(event) => {
          if (event.button !== 1) return;
          if (comments.current?.openAt(event.nativeEvent, "middleClick")) {
            event.stopPropagation();
            event.preventDefault();
          } else if (open(linkTarget(event.target), "middleClick"))
            event.preventDefault();
        }}
        onContextMenuCapture={(event) => {
          const chip = hostChip(event.target);
          if (
            chip &&
            "pointerType" in event.nativeEvent &&
            event.nativeEvent.pointerType === "touch"
          )
            return;
          const link = chip
            ? { target: chip, element: "chip" as const }
            : linkTarget(event.target);
          if (!link || link.target.startsWith("#")) return;
          event.preventDefault();
          if (chip) event.stopPropagation();
          const method = "work-system/contextMenu";
          const input = pluginBridge[method].parse({
            ...link,
            x: event.clientX,
            y: event.clientY,
          });
          void current.current?.host.request(method, input).catch(() => {});
        }}
        onKeyDownCapture={(event) => {
          if (
            event.key === "Enter" &&
            !event.nativeEvent.isComposing &&
            open(linkTarget(event.target), "keyboard")
          )
            event.preventDefault();
        }}
      >
        {loadError && (
          <p role="alert" className="text-sm text-destructive">
            {loadError}
          </p>
        )}
        {/* Changing the editor's parent would discard its selection and undo history. */}
        {(showComments || state.editable) && active ? (
          <MarkdownCommentSurface
            key={file?.resourceUri}
            enabled={showComments}
            host={active.host}
            jump={active.commentJump}
            ref={comments}
            source={text}
            canCompose={canComment}
            hideFloatingButton={state.editable}
          >
            {body}
          </MarkdownCommentSurface>
        ) : (
          body
        )}
      </main>
    </MarkdownFileProvider>
  );
}

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <Toaster>
      <Viewer preview={root.dataset.mode === "preview"} />
    </Toaster>,
  );
