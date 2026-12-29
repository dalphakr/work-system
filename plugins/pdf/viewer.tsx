import {
  getDocument,
  InvalidPDFException,
  PasswordException,
  type PDFDocumentProxy,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import "pdfjs-dist/legacy/build/pdf.worker.min.mjs";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import { app, connect } from "./bridge";
import { tabletReader } from "./file-menu";
import { PdfFailure, PdfLoading } from "./read-state";
import { Preview, Reader } from "./reader";
import "./style.css";

const input = z.object({
  file: z.object({
    name: z.string().optional(),
    resourceUri: z.union([
      z.string().startsWith("ws-file://"),
      z.string().startsWith("attachment://"),
    ]),
    page: z.number().int().positive().optional(),
  }),
});
type File = z.infer<typeof input>["file"];
const element = document.getElementById("root");
if (!element) throw Error("Missing PDF view");
const entry = element.dataset.entry === "preview" ? "preview" : "file";
const root = createRoot(element);
let current: File | undefined;
let read: AbortController | undefined;
let documentTask: ReturnType<typeof getDocument> | undefined;
let loaded: PDFDocumentProxy | undefined;
let tables: Record<string, Record<string, string>> | undefined;

// The iframe has no network or Worker grant. PDF.js uses its packaged in-process
// worker and reads auxiliary font and character map bytes through this factory.
class PackagedData {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    tables ??= z
      .record(z.string(), z.record(z.string(), z.string()))
      .parse(
        JSON.parse(document.getElementById("pdf-data")?.textContent ?? "{}"),
      );
    const encoded = tables[kind]?.[filename];
    if (!encoded) throw Error("Missing PDF font or character map");
    return Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
  }
}

function clear() {
  read?.abort();
  read = undefined;
  loaded = undefined;
  flushSync(() => root.render(null));
  if (documentTask) void documentTask.destroy().catch(() => {});
  documentTask = undefined;
}
function renderError() {
  showError(undefined, "render");
}

function showPages(doc: PDFDocumentProxy, file: File) {
  const View = entry === "file" ? Reader : Preview;
  root.render(
    <View
      doc={doc}
      name={file.name}
      requested={file.page}
      onError={renderError}
    />,
  );
}
const resourceError = z.object({
  data: z.object({
    code: z.string(),
    byteSize: z.number().int().nonnegative().optional(),
  }),
});

function showError(error?: unknown, stage: "read" | "render" = "read") {
  clear();
  const { code, byteSize } = resourceError.safeParse(error).data?.data ?? {};
  if (code === "too_large") {
    root.render(
      <PdfFailure kind="too-large" name={current?.name} byteSize={byteSize} />,
    );
    return;
  }
  if (
    code === "forbidden" ||
    code === "not_found" ||
    code === "unauthenticated"
  ) {
    root.render(<PdfFailure kind="no-access" />);
    return;
  }
  const message =
    error instanceof InvalidPDFException
      ? "This file is damaged or isn't a PDF."
      : error instanceof PasswordException
        ? "This PDF is password-protected."
        : stage === "render"
          ? "Couldn't display this PDF."
          : "Couldn't read this PDF.";
  root.render(
    <PdfFailure
      kind="error"
      message={message}
      attachment={
        entry === "file" && !!current?.resourceUri.startsWith("attachment://")
      }
      retry={current ? () => void load() : undefined}
    />,
  );
}
async function load() {
  clear();
  const file = current;
  if (!file) return;
  const controller = new AbortController();
  read = controller;
  root.render(<PdfLoading />);
  let stage: "read" | "render" = "read";
  try {
    const response = await app.readServerResource(
      { uri: file.resourceUri },
      { signal: controller.signal },
    );
    controller.signal.throwIfAborted();
    const item = response.contents.find(
      (item) => item.uri === file.resourceUri,
    );
    // The iPad checkout can return a lossless UTF-8 resource for an ASCII
    // PDF. Encode it unchanged, including the line endings used by xref.
    const data =
      item && "blob" in item && typeof item.blob === "string"
        ? Uint8Array.from(atob(item.blob), (char) => char.charCodeAt(0))
        : item &&
            tabletReader() &&
            "text" in item &&
            typeof item.text === "string"
          ? new TextEncoder().encode(item.text)
          : undefined;
    if (!data) throw Error("Missing PDF bytes");
    stage = "render";
    documentTask = getDocument({
      data,
      useWorkerFetch: false,
      useWasm: false,
      wasmUrl: "ws-pdf:decoder/",
      BinaryDataFactory: PackagedData,
    });
    const doc = await documentTask.promise;
    controller.signal.throwIfAborted();
    loaded = doc;
    if (current) showPages(doc, current);
  } catch (error) {
    if (!controller.signal.aborted) showError(error, stage);
  }
}

function selectFile(args: unknown) {
  document.documentElement.classList.toggle(
    "dark",
    app.getHostContext()?.theme === "dark",
  );
  const previous = current;
  current = input.safeParse(args).data?.file;
  if (!current) return showError();
  if (previous?.resourceUri !== current.resourceUri || !read) void load();
  else if (loaded && previous.page !== current.page) showPages(loaded, current);
}
app.onhostcontextchanged = (context) => {
  if (context.theme)
    document.documentElement.classList.toggle("dark", context.theme === "dark");
  if ("work-system/context" in context)
    selectFile(context["work-system/context"]);
};
connect({
  input: selectFile,
  invalidate(uri) {
    if (current && (!uri || uri === current.resourceUri)) void load();
  },
  teardown() {
    current = undefined;
    clear();
  },
  failure: showError,
});
