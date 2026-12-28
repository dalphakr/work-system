import { useLayoutEffect } from "react";
import { native } from "../native";

// The native keyboard guide and Android navigation inset are outside the
// WebView. Match only a mounted reader, never its loading or error page.
export function useReaderSurface(surface: "media" | "video" | undefined) {
  useLayoutEffect(() => {
    if (!surface) return;
    void native("appearance", { reader: surface }).catch(() => {});
    return () => {
      void native("appearance", { reader: "page" }).catch(() => {});
    };
  }, [surface]);
}
