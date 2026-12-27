import { Fragment, memo, useLayoutEffect, useMemo, useRef } from "react";

function softWrap(text: string) {
  return text
    .split(/(?<=[.,:/]|[\w$)\]]\()(?=[A-Za-z_$]\S\S)/)
    .map((part, i) => (
      <Fragment key={i}>
        {i > 0 && <wbr />}
        {part}
      </Fragment>
    ));
}

function tokens(line: string) {
  if (line.length > 8192) return line;
  return line.split(/("[^"\n]{0,24}"|'[^'\n]{0,24}')/).map((part, i) =>
    i % 2 ? (
      <span key={i} className="fr-quoted">
        {softWrap(part)}
      </span>
    ) : (
      <Fragment key={i}>{softWrap(part)}</Fragment>
    ),
  );
}

// Avoid materializing a tree of spans for a multi-megabyte text file. Blocks
// outside the viewport use native skipped rendering, with the real line count.
export const TextFile = memo(function TextFile({
  text,
  line,
  endLine,
  wrap,
}: {
  text: string;
  line?: number;
  endLine?: number;
  wrap: boolean;
}) {
  const lines = useMemo(() => text.split(/\r\n?|\n/), [text]);
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = root.current;
    const port = el?.closest(".m-scroll");
    if (!line || !el || !port) return;
    const id = requestAnimationFrame(() => {
      const target = el.querySelector<HTMLElement>("[data-target]");
      if (target && port.scrollTop === 0)
        port.scrollTop = Math.max(0, target.offsetTop - port.clientHeight / 3);
    });
    return () => cancelAnimationFrame(id);
  }, [line]);
  const digits = Math.max(2, String(lines.length).length);
  const blocks = [];
  for (let from = 0; from < lines.length; from += 100) {
    const chunk = lines.slice(from, from + 100);
    blocks.push(
      <div
        className="fr-chunk"
        key={from}
        style={{ containIntrinsicHeight: `auto ${chunk.length * 1.25}rem` }}
      >
        {chunk.map((value, i) => {
          const n = from + i + 1;
          const indent = wrap
            ? (value.match(/^\s*/)?.[0].replaceAll("\t", "  ").length ?? 0)
            : 0;
          return (
            <div
              className="fr-code-line"
              key={n}
              data-target={
                (!!line && n >= line && n <= (endLine ?? line)) || undefined
              }
              data-comment={/^\s*\/\//.test(value) || undefined}
            >
              <span
                aria-hidden
                className="fr-line-number"
                style={{ width: `calc(${digits}ch + 28.4px)` }}
              >
                {n}
              </span>
              <span
                className="fr-line-source"
                style={
                  wrap
                    ? {
                        paddingLeft: `min(50%, ${indent + 2}ch)`,
                        textIndent: `max(-50%, -${indent + 2}ch)`,
                      }
                    : undefined
                }
              >
                {wrap ? tokens(value) : value}
              </span>
            </div>
          );
        })}
      </div>,
    );
  }
  return (
    <div
      className="fr-code"
      ref={root}
      data-wrap={wrap || undefined}
      role="document"
      aria-label="File contents"
    >
      {blocks}
    </div>
  );
});
