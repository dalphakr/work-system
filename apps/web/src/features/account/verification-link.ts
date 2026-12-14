import type { MouseEvent } from "react";

// Older desktop clients delegate the verification link by its original accessible name.
// The native command also checks the workspace webview and the official verification host.
export function openVerificationLink(
  event: MouseEvent,
  verificationUrl: string | undefined,
  onError: (message: string) => void,
) {
  if (
    !verificationUrl ||
    event.defaultPrevented ||
    !event.nativeEvent.isTrusted ||
    !window.workSystemLocal ||
    !(event.target instanceof Element)
  )
    return;
  const link = event.target.closest("a");
  if (link?.target !== "_blank" || link.href !== verificationUrl) return;
  const tauri = "__TAURI__" in window ? window.__TAURI__ : undefined;
  if (!tauri || typeof tauri !== "object" || !("core" in tauri)) return;
  const core = tauri.core;
  if (
    !core ||
    typeof core !== "object" ||
    !("invoke" in core) ||
    typeof core.invoke !== "function"
  )
    return;
  event.preventDefault();
  void Promise.resolve(
    core.invoke("open_verification", { address: link.href }),
  ).catch(() => onError("Couldn't open the sign-in page."));
}
