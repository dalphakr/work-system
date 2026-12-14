import { useEffect, useState } from "react";
import type { ViewerResource } from "./builtin-file-views";
import thumbnails from "./samples/guide-pages.json";

const guide = new URL("./samples/안내서.pdf", import.meta.url).href;
const recording = new URL("./samples/설명.ogg", import.meta.url).href;
const intro = new URL("./samples/intro.mp4", import.meta.url).href;
const flow = new URL("./samples/flow.png", import.meta.url).href;

let guideBytes: Promise<Blob> | undefined;
function readGuide() {
  guideBytes ??= fetch(guide)
    .then((response) => {
      if (!response.ok) throw new Error("Couldn't open PDF");
      return response.blob();
    })
    .catch((error: unknown) => {
      guideBytes = undefined;
      throw error;
    });
  return guideBytes;
}

/** Each /Thumb stream in the bundled PDF is a JPEG rendered from that page by Poppler.
 * Its byte range lets this script-free story display the real document without a browser PDF viewer.
 * The PDF package supplies its own decoded pages to PluginViewerBody. */
function GuidePage({
  number,
  offset,
  length,
}: {
  number: number;
  offset: number;
  length: number;
}) {
  const [src, setSrc] = useState<string>();
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  useEffect(() => {
    let active = true;
    let url: string | undefined;
    setState("loading");
    void readGuide()
      .then((bytes) => {
        if (!active) return;
        url = URL.createObjectURL(
          bytes.slice(offset, offset + length, "image/jpeg"),
        );
        setSrc(url);
      })
      .catch(() => {
        if (active) setState("error");
      });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [offset, length]);
  if (state === "error") return <p role="alert">Couldn't open PDF</p>;
  return (
    <img
      src={src}
      alt={`안내서.pdf · Page ${number}`}
      width={889}
      height={1100}
      data-render-state={state}
      className="block h-auto w-full"
      onLoad={({ currentTarget: image }) =>
        setState(
          image.naturalWidth === 889 && image.naturalHeight === 1100
            ? "ready"
            : "error",
        )
      }
      onError={() => {
        if (src) setState("error");
      }}
    />
  );
}

const pages = thumbnails.map((stream, index) => (
  <GuidePage key={stream.offset} number={index + 1} {...stream} />
));

export const viewerSamples = {
  pdf: {
    officialKind: "pdf",
    path: "docs/안내서.pdf",
    src: guide,
    resource: { kind: "pdf", sourceId: "PRA/local/docs/안내서.pdf", pages },
  },
  audio: {
    officialKind: "media",
    path: "docs/assets/설명.ogg",
    src: recording,
    resource: {
      kind: "audio",
      sourceId: "PRA/local/docs/assets/설명.ogg",
      src: recording,
    },
  },
  image: {
    officialKind: "media",
    path: "docs/assets/flow.png",
    src: flow,
    resource: {
      kind: "image",
      sourceId: "PRA/local/docs/assets/flow.png",
      src: flow,
      name: "flow.png",
      width: 2400,
      height: 1350,
      size: 22052,
    },
  },
  video: {
    officialKind: "media",
    path: "docs/assets/intro.mp4",
    src: intro,
    resource: {
      kind: "video",
      sourceId: "PRA/local/docs/assets/intro.mp4",
      src: intro,
    },
  },
} satisfies Record<
  ViewerResource["kind"],
  {
    officialKind: "pdf" | "media";
    path: string;
    src: string;
    resource: ViewerResource;
  }
>;
