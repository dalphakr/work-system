import { z } from "zod";
import { createUuid } from "../../uuid.ts";
import {
  type FramePageLayout,
  type InnerFramePage,
  measureFramePage,
  watchFramePage,
} from "./frame-page-layout.js";

type ReleaseFramePage = (() => void) & {
  place?(layout: FramePageLayout | null): void;
};

const axis = z.number();
const length = z.number().positive();
const rect = z.tuple([axis, axis, length, length]);
const innerFrame = z.object({
  viewportHeight: length,
  layout: z.object({
    viewportWidth: length,
    full: rect,
    clip: rect,
    rounded: z.array(
      z.tuple([axis, axis, length, length, z.number().nonnegative()]),
    ),
  }),
});

declare global {
  interface Window {
    workSystemFramePages?: {
      readonly presentation?: "native";
      prepare(
        input: { documentId: string; instanceId: string; url: string },
        leafWindow: Window,
      ): Promise<ReleaseFramePage>;
    };
  }
}

export function desktopFramePages() {
  return (
    typeof document !== "undefined" &&
    document.head
      .querySelector('meta[name="work-system-plugin-proxy"]')
      ?.getAttribute("content") === "/__desktop/plugin-proxy.html"
  );
}

/** Only the trusted renderer inside this particular host proxy can introduce a leaf. */
export function observeFramePages(
  guest: () => Window | undefined,
  declared: (url: string) => boolean,
  frame: HTMLIFrameElement,
) {
  let documentId = createUuid();
  const lifetime = new AbortController();
  const instances = new Map<string, () => void>();
  function receive(event: MessageEvent) {
    const renderer = guest();
    const request = event.data;
    if (
      !renderer ||
      event.source !== renderer ||
      event.origin !== "null" ||
      request?.type !== "ws-frame-page-mount" ||
      event.ports.length !== 1
    )
      return;
    const port = event.ports[0];
    if (!port) return;
    const { url, index } = request;
    if (
      typeof url !== "string" ||
      !URL.canParse(url) ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= renderer.length ||
      !declared(url)
    ) {
      port.postMessage({ type: "closed" });
      port.close();
      return;
    }
    const parsed = new URL(url);
    const leaf = renderer[index];
    if (
      !leaf ||
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      parsed.href !== url
    ) {
      port.close();
      return;
    }
    const instanceId = createUuid();
    const generation = documentId;
    const listening = new AbortController();
    let revoke: (() => void) | undefined;
    let stopPlacement: (() => void) | undefined;
    let onLayout: ((value: unknown) => void) | undefined;
    const close = () => {
      if (listening.signal.aborted) return;
      listening.abort();
      stopPlacement?.();
      instances.delete(instanceId);
      revoke?.();
      port.postMessage({ type: "closed" });
      port.close();
    };
    const current = () => {
      return (
        !listening.signal.aborted &&
        generation === documentId &&
        guest() === renderer &&
        renderer.parent === frame.contentWindow &&
        !leaf.closed &&
        leaf.parent === renderer &&
        declared(url)
      );
    };
    const identify = async (reply: MessageEvent) => {
      if (
        reply.source !== leaf ||
        reply.origin !== "null" ||
        reply.data?.type !== "ws-frame-page-ready" ||
        reply.data.instanceId !== instanceId
      )
        return;
      window.removeEventListener("message", identify);
      try {
        const host = window.workSystemFramePages;
        if (!current() || !host) return close();
        const presentation = host.presentation;
        const release = await host.prepare(
          { documentId: generation, instanceId, url },
          leaf,
        );
        if (!current()) {
          release();
          return close();
        }
        revoke = release;
        if (presentation !== "native") {
          port.postMessage({ type: "load" });
          return;
        }
        if (!release.place) return close();
        let inner: InnerFramePage | undefined;
        let previous: string | undefined;
        function update() {
          if (!current()) return close();
          const layout = inner ? measureFramePage(frame, inner) : null;
          const key = JSON.stringify(layout);
          if (key !== previous) {
            previous = key;
            release.place?.(layout);
          }
        }
        onLayout = (value) => {
          inner = innerFrame.safeParse(value).data;
          update();
        };
        stopPlacement = watchFramePage(frame, update);
        port.postMessage({ type: "observe" });
      } catch {
        close();
      }
    };
    instances.set(instanceId, close);
    port.onmessage = (message) => {
      if (message?.data?.type === "layout" && onLayout)
        onLayout(message.data.value);
      else close();
    };
    window.addEventListener("message", identify, { signal: listening.signal });
    port.postMessage({ type: "identify", instanceId });
  }
  window.addEventListener("message", receive, { signal: lifetime.signal });
  function clear() {
    documentId = createUuid();
    for (const close of instances.values()) close();
  }
  return {
    refresh() {
      clear();
      guest()?.postMessage({ type: "ws-frame-pages-refresh" }, "*");
    },
    dispose() {
      lifetime.abort();
      clear();
    },
  };
}
