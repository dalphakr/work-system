import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  NodeViewContent,
  type NodeViewProps,
  NodeViewWrapper,
} from "@tiptap/react";
import {
  AppDirectiveCard,
  IsolatedFrameBlock,
  readAppDirective,
  readIsolatedFrame,
  useMarkdownFiles,
} from "@work-system/markdown";
import { useEffect, useRef, useState } from "react";

export const runQueryEvent = "work-system:run-query";

/** The name of a named SQL fence (```sql name), as documents declare queries. */
export function queryBlockName(node: ProseMirrorNode) {
  const language = node.attrs.language;
  const meta = node.attrs.meta;
  return node.type.name === "codeBlock" &&
    language === "sql" &&
    typeof meta === "string"
    ? meta.trim().split(/\s+/u)[0] || undefined
    : undefined;
}

export function FileQueryCodeView({ node }: NodeViewProps) {
  const files = useMarkdownFiles();
  const language =
    typeof node.attrs.language === "string" ? node.attrs.language : undefined;
  const name = queryBlockName(node);
  const wrapper = useRef<HTMLDivElement>(null);
  // Each ⌘Enter asks the result below to run again (08 EV-09).
  const [runs, setRuns] = useState(0);
  useEffect(() => {
    const element = wrapper.current;
    if (!element) return;
    const run = () => setRuns((count) => count + 1);
    element.addEventListener(runQueryEvent, run);
    return () => element.removeEventListener(runQueryEvent, run);
  }, []);
  const result = name
    ? files?.renderQueryResult?.(name, node.textContent, runs)
    : undefined;
  return (
    <NodeViewWrapper ref={wrapper} data-file-query={name ? "" : undefined}>
      <pre>
        <NodeViewContent<"code">
          as="code"
          className={language ? `language-${language}` : undefined}
        />
      </pre>
      {result && <div contentEditable={false}>{result}</div>}
    </NodeViewWrapper>
  );
}

export function FileDocumentBlockView({ node }: NodeViewProps) {
  const files = useMarkdownFiles();
  const source = node.textContent;
  // 06 FM-02: the File view keeps the source editable and shows the isolated
  // frame or app directive card under it.
  const frame = readIsolatedFrame(source);
  const display =
    files?.renderDocumentBlock?.(source) ??
    (frame ? (
      <IsolatedFrameBlock frame={frame} />
    ) : readAppDirective(source) ? (
      <AppDirectiveCard raw={source} fallback={null} />
    ) : undefined);
  return (
    <NodeViewWrapper>
      <pre data-raw-markdown="" className="work-markdown-raw">
        <NodeViewContent<"code"> as="code" />
      </pre>
      {display && <div contentEditable={false}>{display}</div>}
    </NodeViewWrapper>
  );
}
