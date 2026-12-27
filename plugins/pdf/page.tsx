import type {
  PDFDocumentProxy,
  RenderTask,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import { useEffect, useRef } from "react";
import type { Size } from "./layout";
import { pageContent } from "./page-content";

export type PageSource = {
  doc: PDFDocumentProxy;
  rotation: number;
  onSize: (page: number, size: Size) => void;
  onError: () => void;
};

export function Page({
  source: { doc, rotation, onSize, onError },
  number,
  width,
  jump,
  thumbnail,
}: {
  source: PageSource;
  number: number;
  width: number;
  jump?: (page: number) => void;
  thumbnail?: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !width) return;
    let disposed = false;
    let job: RenderTask | undefined;
    async function paint(canvas: HTMLCanvasElement) {
      const page = await doc.getPage(number);
      if (disposed) return;
      const original = page.getViewport({ scale: 1 });
      onSize(number, { width: original.width, height: original.height });
      const angle = (page.rotate + rotation) % 360;
      const natural = page.getViewport({ scale: 1, rotation: angle });
      const scale = Math.min(
        (width * Math.min(devicePixelRatio, 2)) / natural.width,
        Math.sqrt(16_000_000 / (natural.width * natural.height)),
        16384 / Math.max(natural.width, natural.height),
      );
      const viewport = page.getViewport({ scale, rotation: angle });
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));
      job = page.render({ canvas, viewport });
      await job.promise;
    }
    void paint(canvas).catch(() => {
      if (!disposed && !thumbnail) onError();
    });
    return () => {
      disposed = true;
      job?.cancel();
      canvas.width = canvas.height = 1;
    };
  }, [doc, number, width, rotation, onSize, onError, thumbnail]);

  // Keep selection and links intact across zoom and viewport resizes.
  useEffect(() => {
    const surface = overlay.current;
    if (!surface || !jump) return;
    let disposed = false;
    void doc
      .getPage(number)
      .then((page) =>
        pageContent(doc, page, jump, (page.rotate + rotation) % 360),
      )
      .then((layer) => {
        if (!disposed) surface.replaceChildren(layer);
      })
      .catch(() => {}); // A damaged text layer need not hide the canvas.
    return () => {
      disposed = true;
      surface.replaceChildren();
    };
  }, [doc, number, rotation, jump]);
  return (
    <>
      <canvas
        ref={ref}
        className="block size-full"
        aria-hidden={thumbnail}
        aria-label={thumbnail ? undefined : `Page ${number}`}
      />
      {jump && <div ref={overlay} />}
    </>
  );
}
