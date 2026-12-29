import { isIPad } from "./platform.ts";

// A document survives just long enough to receive late query completions
// from the previous member. Once the native switch succeeds, retire its
// requests before WebKit unloads it. Preserve the caller's own cancellation.
let documentLifetime: AbortController | undefined;

export function tabletRequestSignal(signal?: AbortSignal) {
  if (!isIPad()) return signal;
  documentLifetime ??= new AbortController();
  const lifetime = documentLifetime.signal;
  lifetime.throwIfAborted();
  return signal ? AbortSignal.any([lifetime, signal]) : lifetime;
}

export function retireTabletDocument() {
  documentLifetime ??= new AbortController();
  documentLifetime.abort();
}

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
