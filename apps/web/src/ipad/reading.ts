import { isIPad } from "./platform.ts";

// The iPad transport changes the active registration before the browser
// replaces the document. Neither pane may acknowledge content as the next
// member, including on a late focus event from the outgoing document.
let current: AbortController | undefined;

export function visibleReadSignal() {
  if (!isIPad()) return;
  current ??= new AbortController();
  return current.signal;
}

export function stopVisibleReads() {
  current ??= new AbortController();
  const outgoing = current;
  outgoing.abort();
  return () => {
    if (current === outgoing) current = undefined;
  };
}
