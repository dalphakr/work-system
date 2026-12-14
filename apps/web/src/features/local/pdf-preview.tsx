import type { PDFDocumentProxy } from "pdfjs-dist";
import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { useEffect, useRef, useState } from "react";
export function usePdf(blob: Blob | undefined) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>(),
    [error, setError] = useState(false);
  useEffect(() => {
    setPdf(undefined);
    setError(false);
    if (!blob) return;
    let disposed = false,
      task: ReturnType<typeof import("pdfjs-dist").getDocument> | undefined;
    void Promise.all([import("pdfjs-dist"), blob.arrayBuffer()])
      .then(async ([lib, data]) => {
        if (disposed) return;
        lib.GlobalWorkerOptions.workerSrc = worker;
        task = lib.getDocument({
          data: new Uint8Array(data),
          useSystemFonts: true,
        });
        const doc = await task.promise;
        if (!disposed) setPdf(doc);
      })
      .catch(() => {
        if (!disposed) setError(true);
      });
    return () => {
      disposed = true;
      void task?.destroy();
    };
  }, [blob]);
  return { pdf, error };
}
export function PdfPage({
  doc,
  number,
  selected,
}: {
  doc: PDFDocumentProxy;
  number: number;
  selected?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (selected) canvas.current?.scrollIntoView({ block: "start" });
  }, [selected]);
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    let dead = false,
      render:
        | ReturnType<Awaited<ReturnType<typeof doc.getPage>>["render"]>
        | undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        observer.disconnect();
        void doc
          .getPage(number)
          .then((page) => {
            if (dead) return;
            const base = page.getViewport({ scale: 1 }),
              width = el.parentElement?.clientWidth || base.width;
            const viewport = page.getViewport({
              scale:
                (Math.min(2, window.devicePixelRatio) * width) / base.width,
            });
            el.width = viewport.width;
            el.height = viewport.height;
            render = page.render({ canvas: el, viewport });
            return render.promise;
          })
          .catch(() => {});
      },
      { rootMargin: "100%" },
    );
    observer.observe(el);
    return () => {
      dead = true;
      observer.disconnect();
      render?.cancel();
    };
  }, [doc, number]);
  return (
    <canvas
      ref={canvas}
      aria-label={`Page ${number}`}
      className="block h-auto w-full"
    />
  );
}
