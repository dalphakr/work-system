import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  firstPage,
  layoutPages,
  type Settings,
  type Size,
  visibleRows,
} from "./layout";
import { Page, type PageSource } from "./page";

export function Thumbnails({
  source,
  sizeOf,
  settings,
  page,
  height,
  jump,
  overlay,
}: {
  source: PageSource;
  sizeOf: (page: number) => Size;
  settings: Settings;
  page: number;
  height: number;
  jump: (page: number) => void;
  overlay: boolean;
}) {
  const ref = useRef<HTMLElement>(null);
  const [top, setTop] = useState(0);
  const browsing = useRef(false);
  const automatic = useRef(0);
  useLayoutEffect(() => {
    browsing.current = false;
  }, [page, height, settings.view, settings.rotation]);
  const layout = useMemo(
    () =>
      layoutPages(
        source.doc.numPages,
        sizeOf,
        { width: 151, height },
        settings,
        1,
        true,
      ),
    [source.doc, sizeOf, height, settings],
  );
  useLayoutEffect(() => {
    const panel = ref.current;
    const first = layout.rows[page - 1];
    const last = (settings.view === "two" && layout.rows[page]) || first;
    if (!height || !panel || !first || !last || browsing.current) return;
    if (page === 1) panel.scrollTop = 0;
    else if (
      first.top < panel.scrollTop ||
      last.top + last.height - first.top > height
    )
      panel.scrollTop = first.top;
    else if (last.top + last.height > panel.scrollTop + height)
      panel.scrollTop = last.top + last.height - height;
    automatic.current = panel.scrollTop;
    setTop(panel.scrollTop);
  }, [page, height, layout, settings.view]);
  return (
    <aside
      ref={ref}
      className="pdf-thumbnails"
      aria-label="Pages"
      data-overlay={overlay}
      onScroll={(e) => {
        const next = e.currentTarget.scrollTop;
        if (next !== automatic.current) browsing.current = true;
        setTop(next);
      }}
    >
      <div className="relative" style={{ height: layout.height }}>
        {visibleRows(layout, top, height).map((row) => {
          const sheet = row.sheets[0];
          if (!sheet) return null;
          return (
            <button
              type="button"
              key={sheet.page}
              aria-current={
                firstPage(sheet.page, settings.view) === page
                  ? "page"
                  : undefined
              }
              aria-label={`Page ${sheet.page}`}
              className="pdf-thumb"
              style={{ top: row.top }}
              onClick={() => jump(sheet.page)}
            >
              <span
                className="relative block overflow-hidden bg-white outline outline-1 outline-border dark:outline-white/10"
                style={{ width: sheet.width, height: sheet.height }}
              >
                <Page
                  source={source}
                  number={sheet.page}
                  width={sheet.width}
                  thumbnail
                />
              </span>
              <span>{sheet.page}</span>
            </button>
          );
        })}
      </div>
    </aside>
  );
}
