import { useEffect, useRef } from "react";
import { messageOf } from "./api";
import { internalLink, readerAddress, resolveReader } from "./links";
import { native } from "./native";
import { useApp } from "./workspace";

export function useOpenLink() {
  const ui = useApp();
  const current = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => current.current?.abort(), []);
  return (target: string) => {
    current.current?.abort();
    const route = internalLink(target, ui.api.origin);
    if (route) {
      ui.go(route);
      return;
    }
    const address = readerAddress(target, ui.api.origin);
    if (address) {
      const control = new AbortController();
      current.current = control;
      void resolveReader(ui.api, address, control.signal)
        .then((next) => {
          if (!control.signal.aborted && !ui.api.lifetime.signal.aborted)
            ui.go(next);
        })
        .catch((error) => {
          if (!control.signal.aborted) ui.toast(messageOf(error));
        });
    } else if (/^https?:\/\//i.test(target)) {
      void native("external", { url: target }).catch((error) =>
        ui.toast(messageOf(error)),
      );
    }
  };
}
