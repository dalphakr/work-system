import type { FileTabContent } from "@work-system/ui/patterns/files/index";
import {
  AudioFileView,
  fileFormatOf,
  fileNameOf,
  ImageFileView,
  PdfFileView,
  VideoFileView,
} from "@work-system/ui/patterns/files/index";
import { PluginView } from "@work-system/ui/patterns/plugin/plugin-view";
import { useEffect, useState } from "react";
import { PdfPage, usePdf } from "./pdf-preview";

/** Built-in File entry shared by repository files and authorized attachments. */
export function useBuiltinMedia(
  path: string,
  blob?: Blob,
  page?: number,
): FileTabContent {
  const format = fileFormatOf(path);
  const [media, setMedia] = useState<{
      url: string;
      width: number;
      height: number;
    }>(),
    [failed, setFailed] = useState(false);
  const { pdf, error } = usePdf(format === "pdf" ? blob : undefined);
  useEffect(() => {
    setMedia(undefined);
    setFailed(false);
    if (!blob || format === "pdf") return;
    const url = URL.createObjectURL(blob);
    let active = true;
    if (format === "image") {
      const img = new Image();
      img.onload = () => {
        if (active)
          setMedia({ url, width: img.naturalWidth, height: img.naturalHeight });
      };
      img.onerror = () => {
        if (active) setFailed(true);
      };
      img.src = url;
    } else setMedia({ url, width: 0, height: 0 });
    return () => {
      active = false;
      URL.revokeObjectURL(url);
    };
  }, [blob, format]);
  if (error || failed) return { kind: "error" };
  if (!blob) return { kind: "loading" };
  let view: import("react").ReactNode;
  if (format === "pdf") {
    if (!pdf) return { kind: "loading" };
    view = (
      <PdfFileView
        pages={Array.from({ length: pdf.numPages }, (_, i) => (
          <PdfPage key={i} doc={pdf} number={i + 1} selected={page === i + 1} />
        ))}
      />
    );
  } else {
    if (!media) return { kind: "loading" };
    if (format === "image")
      view = (
        <ImageFileView
          name={fileNameOf(path)}
          src={media.url}
          width={media.width}
          height={media.height}
          size={blob.size}
        />
      );
    else if (format === "audio") view = <AudioFileView src={media.url} />;
    else if (format === "video") view = <VideoFileView src={media.url} />;
    else return { kind: "no-preview", size: blob.size };
  }
  return {
    kind: "plugin",
    view: (
      <PluginView
        plugin={{ name: `builtin-${format}`, displayName: fileNameOf(path) }}
        content={{ state: "ready" }}
      >
        {view}
      </PluginView>
    ),
  };
}
