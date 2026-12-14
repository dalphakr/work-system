import katex from "katex";
import { type ReactNode, useMemo } from "react";

export function MarkdownMath({
  formula,
  fallback,
  inline = false,
}: {
  formula: string | undefined;
  fallback: ReactNode;
  inline?: boolean;
}) {
  const html = useMemo(() => {
    if (!formula?.trim()) return;
    try {
      return katex.renderToString(formula, {
        displayMode: !inline,
        output: "mathml",
        throwOnError: true,
        trust: false,
      });
    } catch (error) {
      if (!(error instanceof katex.ParseError)) throw error;
    }
  }, [formula, inline]);

  if (!html) return fallback;

  // KaTeX escapes user input and its trusted commands are disabled above.
  if (inline)
    return (
      <span
        className="work-markdown-math-inline"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  return (
    <div
      className="work-markdown-math"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
