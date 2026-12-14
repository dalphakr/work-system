import {
  framedPageHtml,
  framePageUrl,
  type IsolatedFrame,
  isolatedHtmlDocument,
} from "@work-system/markdown";
import { useEffect, useRef } from "react";
import { framePageScript } from "../features/plugins/frame-page-script";
import {
  desktopFramePages,
  observeFramePages,
} from "../features/plugins/frame-pages";
import {
  loadSandboxProxy,
  resourceDocument,
} from "../features/plugins/sandbox";
import proxy from "../features/plugins/sandbox-proxy.html?raw";

/**
 * 06 FM-02: `{% html %}` and `{% iframe %}` run in the plugin sandbox proxy,
 * the only frame the desktop app's CSP allows.
 */
function ProxyFrame({
  document,
  kind,
  className,
  page,
  documentKey,
}: {
  document: string;
  kind: IsolatedFrame["kind"];
  className: string;
  page?: string;
  documentKey?: string;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const pages =
      page && documentKey && desktopFramePages()
        ? observeFramePages(
            () => {
              const proxy = element.contentWindow;
              return proxy?.length ? proxy[0] : undefined;
            },
            (url) => element.isConnected && url === page,
            element,
          )
        : undefined;
    function ready(event: MessageEvent) {
      if (
        event.source !== element?.contentWindow ||
        event.data?.method !== "ui/notifications/sandbox-proxy-ready"
      )
        return;
      element?.contentWindow?.postMessage(
        {
          jsonrpc: "2.0",
          method: "ui/notifications/sandbox-resource-ready",
          params: { html: document },
        },
        "*",
      );
    }
    window.addEventListener("message", ready);
    loadSandboxProxy(element, proxy);
    return () => {
      window.removeEventListener("message", ready);
      pages?.dispose();
    };
  }, [document, page, documentKey]);
  return (
    <iframe
      ref={frame}
      title={kind === "html" ? "HTML" : "Embedded page"}
      data-isolated-frame={kind}
      className={className}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
    />
  );
}

export function renderIsolatedFrame(
  frame: IsolatedFrame,
  documentKey?: string,
) {
  if (frame.kind === "html")
    return (
      <ProxyFrame
        kind="html"
        className="my-2 block h-80 w-full rounded-lg border"
        document={isolatedHtmlDocument(frame.html)}
      />
    );
  const page = framePageUrl(frame.src);
  if (!page) return;
  const deferred = desktopFramePages();
  // The page's own origin is the only frame its guest document may load.
  return (
    <ProxyFrame
      kind="iframe"
      className="block size-full"
      key={documentKey}
      page={page.href}
      documentKey={documentKey}
      document={resourceDocument(
        (deferred && documentKey ? framePageScript : "") +
          framedPageHtml(page, deferred),
        {
          frameDomains:
            deferred &&
            documentKey &&
            window.workSystemFramePages?.presentation === "native"
              ? []
              : [page.origin],
        },
      )}
    />
  );
}
