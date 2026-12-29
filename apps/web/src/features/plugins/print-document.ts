import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { padAction } from "../../ipad/native.ts";
import { isIPad } from "../../ipad/platform.ts";
import { confirmFileAction } from "./file-action";

let busy = false;
export async function printFormat(file: Blob) {
  if (!file.size || file.size > 100 * 1024 * 1024)
    throw Error("Choose a document up to 100 MiB.");
  const signature = String.fromCharCode(
    ...new Uint8Array(await file.slice(0, 8).arrayBuffer()),
  );
  if (signature.startsWith("%PDF-")) return "pdf";
  if (
    signature.startsWith("\x89PNG\r\n\x1a\n") ||
    signature.startsWith("\xff\xd8\xff")
  )
    return "image";
  throw Error("This file can’t be printed.");
}

function encode(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(Error("Couldn’t read the print document."));
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.readAsDataURL(file);
  });
}

// Render only pages of the document, never the surrounding workspace or an
// arbitrary HTML document supplied by a plugin. The native bridge uses PDFKit.
async function printInBrowser(
  file: Blob,
  format: "pdf" | "image",
  name: string,
  signal: AbortSignal,
  verify: () => Promise<void>,
) {
  const frame = document.createElement("iframe");
  frame.title = "Print document";
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText =
    "position:fixed;left:-10000px;top:0;width:820px;height:1100px;border:0;pointer-events:none";
  document.body.append(frame);
  let opened = false;
  const remove = () => frame.remove();
  try {
    const win = frame.contentWindow;
    const doc = frame.contentDocument;
    if (!win || !doc) throw Error("The print view is unavailable.");
    doc.title = name;
    const style = doc.createElement("style");
    style.textContent =
      "@page{margin:0}body{margin:0}canvas{display:block;margin:auto;width:100%;max-height:100vh;object-fit:contain;break-inside:avoid;break-after:page}canvas:last-child{break-after:auto}";
    doc.head.append(style);
    if (format === "image") {
      const image = await createImageBitmap(file);
      try {
        const canvas = doc.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw Error("Couldn’t prepare the image.");
        ctx.drawImage(image, 0, 0);
        doc.body.append(canvas);
      } finally {
        image.close();
      }
    } else {
      const pdf = await import("pdfjs-dist");
      pdf.GlobalWorkerOptions.workerSrc = worker;
      const task = pdf.getDocument({
        data: new Uint8Array(await file.arrayBuffer()),
        useSystemFonts: true,
        maxImageSize: 64 * 1024 * 1024,
      });
      const cancel = () => {
        void task.destroy();
      };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        const source = await task.promise;
        for (let i = 1; i <= source.numPages; i++) {
          signal.throwIfAborted();
          const page = await source.getPage(i);
          const unit = page.getViewport({ scale: 1 });
          const scale = Math.min(
            2,
            4096 / Math.max(unit.width, unit.height),
            Math.sqrt(90000000 / (source.numPages * unit.width * unit.height)),
          );
          if (!Number.isFinite(scale) || scale <= 0)
            throw Error("Invalid page size.");
          const viewport = page.getViewport({ scale });
          const canvas = doc.createElement("canvas");
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          await page.render({ canvas, viewport, intent: "print" }).promise;
          doc.body.append(canvas);
          page.cleanup();
        }
      } finally {
        signal.removeEventListener("abort", cancel);
        await task.destroy();
      }
    }
    await verify();
    signal.throwIfAborted();
    win.addEventListener("afterprint", remove, { once: true });
    signal.addEventListener("abort", remove, { once: true });
    win.print();
    opened = true;
    window.setTimeout(remove, 120000);
    return true;
  } finally {
    if (!opened) remove();
  }
}

export async function printDocument(
  file: File,
  name: string,
  gesture: boolean,
  signal: AbortSignal,
  verify: () => Promise<void>,
) {
  if (busy) throw Error("Finish the current print job first.");
  busy = true;
  try {
    const format = await printFormat(file);
    if (
      !gesture &&
      !(await confirmFileAction("Print document?", name, "Print…", signal))
    )
      return false;
    const native = isIPad()
      ? (base64: string, name: string) =>
          padAction<boolean>("print", { base64, name })
      : window.workSystemLocal?.printPdf;
    if (!native)
      return await printInBrowser(file, format, name, signal, verify);
    const base64 = await encode(file);
    await verify();
    signal.throwIfAborted();
    return await native(base64, name);
  } finally {
    busy = false;
  }
}
