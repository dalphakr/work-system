import { useLayoutEffect, useState } from "react";
import type { Discussion } from "./discussion";

export function largeReaderText(
  fontSize: number,
  height: number,
  compact: boolean,
) {
  return fontSize >= 24 && (!compact || height < 700);
}

// Follow the same 16px base as the grid, including a text-size change while
// the reader stays open. Unrelated composers do not observe the viewport.
export function useLargeReaderText(enabled = true, compact = false) {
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
  }, [enabled, compact]);
  return enabled && large;
}

export function firstTableComment(target?: Discussion) {
  if (target?.kind === "data" && !target.anchor && target.data.table)
    return `Comment on ${target.data.table}`;
}
