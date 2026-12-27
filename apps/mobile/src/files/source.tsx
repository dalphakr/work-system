import {
  Fragment,
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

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

export function tokens(line: string) {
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

// Keep offscreen source selectable and searchable without creating a React
// element per token for every line in a large file. Promote chunks close to
// the viewport, preserving their measured wrapping height when they leave.
const chunkSize = 128;
const SourceChunk = memo(function SourceChunk({
  lines,
  from,
  wrap,
  digits,
  line,
  endLine,
  active,
}: {
  lines: string[];
  from: number;
  wrap: boolean;
  digits: number;
  line?: number;
  endLine?: number;
  active: boolean;
}) {
  const chunk = lines.slice(from, from + chunkSize);
  const frame = useRef<HTMLDivElement>(null);
  const height = useRef(0);
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el || !active || !wrap) return;
    const observer = new ResizeObserver(() => {
      height.current = el.clientHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [active, wrap]);
  const estimate = `${chunk.length * 1.25}rem`;
  return (
    <div
      ref={frame}
      data-start={from}
      className="fr-chunk"
      style={{
        containIntrinsicHeight: `auto ${estimate}`,
        height: active
          ? undefined
          : wrap && height.current
            ? height.current
            : estimate,
      }}
    >
      {!active ? (
        <div className="fr-offscreen">{chunk.join("\n")}</div>
      ) : (
        chunk.map((value, i) => {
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
        })
      )}
    </div>
  );
});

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
        port.scrollTop = Math.max(
          0,
          target.getBoundingClientRect().top -
            port.getBoundingClientRect().top -
            port.clientHeight / 3,
        );
    });
    return () => cancelAnimationFrame(id);
  }, [line]);
  const digits = Math.max(2, String(lines.length).length);
  const [shown, update] = useState<ReadonlySet<number>>(() => new Set([0]));
  const large = lines.length > chunkSize * 8;
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || !large) return;
    const observer = new IntersectionObserver(
      (entries) => {
        update((prev) => {
          const next = new Set(prev);
          for (const entry of entries) {
            const start = Number(entry.target.getAttribute("data-start"));
            if (entry.isIntersecting) next.add(start);
            else next.delete(start);
          }
          return next;
        });
      },
      { root: el.closest(".m-scroll"), rootMargin: "140% 0px" },
    );
    for (const child of el.children) observer.observe(child);
    return () => observer.disconnect();
  }, [large, lines]);
  const blocks = [];
  for (let from = 0; from < lines.length; from += chunkSize) {
    const selected = !!line && line > from && line <= from + chunkSize;
    blocks.push(
      <SourceChunk
        key={from}
        from={from}
        wrap={wrap}
        line={line}
        endLine={endLine}
        digits={digits}
        lines={lines}
        active={!large || shown.has(from) || selected}
      />,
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
