import { useLayoutEffect, useState } from "react";
import type { Discussion } from "./discussion";
import type { Route } from "./navigation";

export function largeReaderText(
  fontSize: number,
  height: number,
  compact: boolean,
  minimum = 24,
) {
  return fontSize >= minimum && (!compact || height < 700);
}

// Follow the same 16px base as the grid, including a text-size change while
// the reader stays open. Unrelated composers do not observe the viewport.
export function useLargeReaderText(
  enabled = true,
  compact = false,
  minimum = 24,
) {
  const [large, setLarge] = useState(false);
  useLayoutEffect(() => {
    if (!enabled) return;
    const root = document.documentElement;
    const update = () =>
      setLarge(
        largeReaderText(
          Number.parseFloat(getComputedStyle(root).fontSize),
          window.innerHeight,
          compact,
          minimum,
        ),
      );
    update();
    const observer = new MutationObserver(update);
    observer.observe(root, { attributeFilter: ["style", "class"] });
    window.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [enabled, compact, minimum]);
  return enabled && large;
}

// Only the current reader can supply a title. Never fold display text into
// the discussion address, which also identifies its draft and retries.
export function firstSourceName(route: Route, target: Discussion) {
  if (target.anchor) return;
  if (
    route.kind === "file" &&
    !route.ref &&
    target.kind === "file" &&
    route.projectId === target.file.projectId &&
    route.path === target.file.path
  )
    return route.path.split("/").at(-1);
  if (
    route.kind === "table" &&
    !route.row &&
    target.kind === "data" &&
    route.rdbId === target.data.rdb &&
    route.schema === target.data.schema &&
    route.table === target.data.table
  )
    return route.table;
}

export function firstTableComment(target?: Discussion) {
  if (target?.kind === "data" && !target.anchor && target.data.table)
    return `Comment on ${target.data.table}`;
}
