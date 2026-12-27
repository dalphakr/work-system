import { type ReactNode, useMemo, useState } from "react";

const svgPrefix = "data:image/svg+xml;base64,";

// Plugin bytes stay in an image resource. Only a monochrome currentColor
// drawing needs a mask to inherit the host's light or dark foreground.
function presentation(src: string) {
  if (!/^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/]+=*$/i.test(src)) return;
  if (!src.startsWith(svgPrefix)) return "image";
  let svg: string;
  try {
    svg = atob(src.slice(svgPrefix.length));
  } catch {
    return;
  }
  let current = false;
  for (const match of svg.matchAll(
    /\b(?:fill|stroke|color|stop-color)\s*(?:=\s*["']|:)\s*([^"'\s;}]+)/gi,
  )) {
    const paint = match[1]?.toLowerCase();
    if (paint === "currentcolor") current = true;
    else if (paint !== "none" && paint !== "inherit") return "image";
  }
  return current ? "mask" : "image";
}

export function PluginImage({
  src,
  className = "size-4",
  tab,
  fallback,
}: {
  src: string;
  className?: string;
  tab?: boolean;
  fallback?: ReactNode;
}) {
  const mode = useMemo(() => presentation(src), [src]);
  const [failed, setFailed] = useState<string>();
  if (!mode || src === failed) return fallback ?? null;
  const props = {
    "data-file-tab-icon": tab ? "" : undefined,
    "aria-hidden": true,
    className: `${className} shrink-0 object-contain`,
  };
  return mode === "mask" ? (
    <span
      {...props}
      style={{
        backgroundColor: "currentColor",
        maskImage: `url("${src}")`,
        maskSize: "contain",
        maskRepeat: "no-repeat",
        maskPosition: "center",
      }}
    />
  ) : (
    <img
      {...props}
      alt=""
      draggable={false}
      src={src}
      onError={() => setFailed(src)}
    />
  );
}
