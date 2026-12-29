import { isIPad } from "./platform.ts";

// A document survives just long enough to receive late query completions
// from the previous member. Once the native switch succeeds, retire its
// requests before WebKit unloads it. Preserve the caller's own cancellation.
let documentLifetime: AbortController | undefined;

// WebKit can deliver query callbacks after beforeunload but before pagehide.
// Don't launch another fetch in that interval. An unsaved editor may still
// cancel the navigation, so only retire existing requests on a real exit.
let navigation: BeforeUnloadEvent | undefined;

export function checkTabletNavigation() {
  if (navigation && !navigation.defaultPrevented)
    throw new DOMException("The document is leaving.", "AbortError");
}

export function trackTabletNavigation() {
  function leaving(event: BeforeUnloadEvent) {
    if (event.isTrusted) navigation = event;
  }
  function hidden(event: PageTransitionEvent) {
    if (!event.persisted) retireTabletDocument();
  }
  function shown() {
    navigation = undefined;
  }
  window.addEventListener("beforeunload", leaving);
  window.addEventListener("pagehide", hidden);
  window.addEventListener("pageshow", shown);
  return () => {
    window.removeEventListener("beforeunload", leaving);
    window.removeEventListener("pagehide", hidden);
    window.removeEventListener("pageshow", shown);
    shown();
  };
}

export function tabletRequestSignal(signal?: AbortSignal) {
  if (!isIPad()) return signal;
  checkTabletNavigation();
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
