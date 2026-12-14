import { renderAsync } from "pele/lazy";
import { lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import { BaseBlock } from "./base-block";
import { MarkdownMath } from "./math-block";
import { QueryBlock } from "./query-block";
import type { DisplayBlockKind } from "./syntax";

// Map and 3D libraries load only when a document has such a block.
const GeoMap = lazy(() => import("./geo-map"));
const StlModel = lazy(() => import("./stl-model"));

function MermaidDiagram({
  source,
  fallback,
}: {
  source: string | undefined;
  fallback: ReactNode;
}) {
  const [diagram, setDiagram] = useState<{
    source: string;
    src: string;
    width: number;
    height: number;
  }>();
  useEffect(() => {
    if (!source?.trim()) return;
    let current = true;
    void renderAsync(source, {
      links: false,
      images: false,
      responsive: false,
    })
      .then(({ svg, width, height }) => {
        if (!current) return;
        setDiagram({
          source,
          src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
          width,
          height,
        });
      })
      .catch(() => {
        if (current) setDiagram(undefined);
      });
    return () => {
      current = false;
    };
  }, [source]);

  if (!diagram || diagram.source !== source) return fallback;

  // Use the SVG as an image so diagram markup never enters the app DOM.
  return (
    <img
      className="work-markdown-diagram"
      alt="Mermaid diagram"
      src={diagram.src}
      width={diagram.width}
      height={diagram.height}
    />
  );
}

export function MarkdownSourcePreview({
  kind,
  value,
  fallback,
}: {
  kind: DisplayBlockKind;
  value: string | undefined;
  fallback: ReactNode;
}) {
  if (value === undefined) return fallback;
  switch (kind) {
    case "math":
      return <MarkdownMath formula={value} fallback={fallback} />;
    case "mermaid":
      return <MermaidDiagram source={value} fallback={fallback} />;
    case "geojson":
    case "topojson":
      return (
        <Suspense fallback={fallback}>
          <GeoMap kind={kind} source={value} fallback={fallback} />
        </Suspense>
      );
    case "stl":
      return (
        <Suspense fallback={fallback}>
          <StlModel source={value} fallback={fallback} />
        </Suspense>
      );
    case "query":
      return <QueryBlock source={value} fallback={fallback} />;
    case "base":
      return <BaseBlock source={value} fallback={fallback} />;
  }
}
