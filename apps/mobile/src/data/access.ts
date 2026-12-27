import { useEffectEvent, useLayoutEffect } from "react";
import { useApp } from "../workspace";

// Row and metric sheets are outside the reader subtree. Dismiss the old
// snapshot when a new read fails, including a live permissions change.
export function useCloseOnAccessLoss(blocked: boolean) {
  const ui = useApp();
  const close = useEffectEvent(ui.close);
  useLayoutEffect(() => {
    if (blocked) close();
  }, [blocked]);
}
