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

// Scope recovery to a brief foreground transition, including the time
// between WebKit visibility and the native scene activation callback.
let returningUntil = 0;
let suspended = false;

export function returningToTablet() {
  return suspended || performance.now() < returningUntil;
}

export function trackTabletNavigation() {
  function returned() {
    suspended = false;
    returningUntil = performance.now() + 12000;
  }
  function visibility() {
    if (document.hidden) suspended = true;
    else returned();
  }
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("work-system:ipad-resumed", returned);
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
    document.removeEventListener("visibilitychange", visibility);
    window.removeEventListener("work-system:ipad-resumed", returned);
    suspended = false;
    returningUntil = 0;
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

// A stalled loopback read can remain pending in WebKit even after the
// request is cancelled. Release the caller independently, and never apply
// a late response to the next workspace. Only use this for startup reads.
export async function readForStartup<T>(
  lifetime: AbortSignal | undefined,
  milliseconds: number,
  read: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const deadline = new AbortController();
  const signal = lifetime
    ? AbortSignal.any([lifetime, deadline.signal])
    : deadline.signal;
  signal.throwIfAborted();
  const timeout = setTimeout(
    () =>
      deadline.abort(new DOMException("Workspace timed out.", "TimeoutError")),
    milliseconds,
  );
  let cancel: (() => void) | undefined;
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
  });
  try {
    const result = await Promise.race([read(signal), cancelled]);
    signal.throwIfAborted();
    return result;
  } finally {
    clearTimeout(timeout);
    if (cancel) signal.removeEventListener("abort", cancel);
  }
}

export function retireTabletDocument() {
  // If a replacement navigation fails, the old DOM is no longer usable.
  documentLifetime ??= new AbortController();
  documentLifetime.abort();
  document.getElementById("root")?.setAttribute("data-ipad-retired", "");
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
