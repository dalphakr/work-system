import { useLayoutEffect, useRef, useState } from "react";

// A one-em probe catches text scaling independently of the reader's width.
export function useReportMeasure() {
  const probe = useRef<HTMLSpanElement>(null);
  const [size, setSize] = useState({ width: 0, em: 16, family: "" });
  useLayoutEffect(() => {
    const el = probe.current;
    if (!el) return;
    const sync = () => {
      const { width, height } = el.getBoundingClientRect();
      if (!width || !height) return;
      setSize({
        width: Math.round(width),
        em: height,
        family: getComputedStyle(el).fontFamily,
      });
    };
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    document.fonts.addEventListener("loadingdone", sync);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener("loadingdone", sync);
    };
  }, []);
  return { probe, size };
}

export function reportMeasure(
  size: { em: number; family: string },
  weight: number,
  px: number,
) {
  const ctx = size.family && document.createElement("canvas").getContext("2d");
  if (ctx) ctx.font = `${weight} ${(size.em * px) / 16}px ${size.family}`;
  return (text: string) => (ctx ? ctx.measureText(text).width : 0);
}
