import {
  createToastManager,
  Toaster,
} from "@work-system/ui/components/ui/toast";
import { useEffect, useState } from "react";

declare global {
  interface Window {
    /** The desktop bridge opens links outside the workspace in the system browser. */
    workSystemExternal?: { open(address: string): Promise<void> };
  }
}

export const externalLinkErrorEvent = "work-system:external-link-error";

/** Reports a failed opening in the system browser. */
export function reportExternalLinkError(message: string, title?: string) {
  window.dispatchEvent(
    new CustomEvent(externalLinkErrorEvent, { detail: { message, title } }),
  );
}

export function externalLinkError(event: Event) {
  if (!(event instanceof CustomEvent)) return;
  const message: unknown = event.detail?.message;
  const title: unknown = event.detail?.title;
  return {
    title: typeof title === "string" && title ? title : "Couldn't open link",
    description:
      typeof message === "string" && message
        ? message
        : "Couldn't open the link in your browser.",
  };
}

/** Shows why the desktop app couldn't open a link instead of failing silently. */
export function ExternalLinkNotices() {
  const [manager] = useState(() => createToastManager());
  useEffect(() => {
    function show(event: Event) {
      const notice = externalLinkError(event);
      if (notice) manager.add({ ...notice, type: "error" });
    }
    window.addEventListener(externalLinkErrorEvent, show);
    return () => window.removeEventListener(externalLinkErrorEvent, show);
  }, [manager]);
  return <Toaster toastManager={manager} />;
}
