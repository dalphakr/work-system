import {
  NodeViewContent,
  type NodeViewProps,
  NodeViewWrapper,
} from "@tiptap/react";
import { MarkdownSourcePreview } from "@work-system/markdown/source-preview";
import { useMemo } from "react";
import { readPreviewBlock } from "./document";

export function SourcePreviewNodeView({ node }: NodeViewProps) {
  const source = node.textContent;
  const preview = useMemo(() => readPreviewBlock(source), [source]);
  // mermaidBlock holds every fenced preview block (mermaid, geojson, topojson,
  // stl, query, base). Its fence language decides the preview.
  const kind =
    node.type.name === "mathBlock"
      ? "math"
      : preview && preview.kind !== "math"
        ? preview.kind
        : "mermaid";
  return (
    <NodeViewWrapper>
      <div contentEditable={false}>
        <MarkdownSourcePreview
          kind={kind}
          value={preview?.kind === kind ? preview.value : undefined}
          fallback={<span>{kind}</span>}
        />
      </div>
      <NodeViewContent<"pre"> as="pre" className="work-markdown-raw" />
    </NodeViewWrapper>
  );
}
