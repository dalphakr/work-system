// Installed at document start only in the workspace webview. The nonce belongs
// to its native controller and is never exposed by the page API.
((nonce) => {
  if (
    window !== top ||
    location.protocol !== "http:" ||
    location.hostname !== "127.0.0.1"
  )
    return;
  const post = (message) =>
    window.webkit.messageHandlers.workSystemFramePage.postMessage({
      ...message,
      nonce,
    });
  const pages = new Map();
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const proxyPath = "/__desktop/plugin-proxy.html";
  Object.defineProperty(window, "workSystemFramePages", {
    value: Object.freeze({
      presentation: "native",
      isPresent(documentId, instanceId) {
        const page = pages.get(instanceId);
        return (
          !document.hidden && page?.documentId === documentId && page.current()
        );
      },
      async prepare({ documentId, instanceId, url }, leaf) {
        const target = new URL(url);
        if (
          !uuid.test(documentId) ||
          !uuid.test(instanceId) ||
          pages.has(instanceId) ||
          target.protocol !== "https:" ||
          target.username ||
          target.password ||
          target.href !== url ||
          document.head.querySelector('meta[name="work-system-plugin-proxy"]')
            ?.content !== proxyPath
        ) {
          throw new Error("Page unavailable.");
        }
        const renderer = leaf.parent,
          proxy = renderer.parent;
        function containsLeaf() {
          for (let i = 0; i < renderer.length; i++) {
            if (renderer[i] === leaf) return true;
          }
          return false;
        }
        const frame = Array.from(document.querySelectorAll("iframe")).find(
          (f) => f.contentWindow === proxy,
        );
        const current = () =>
          frame?.isConnected &&
          frame.src === location.origin + proxyPath &&
          frame.getAttribute("sandbox") === "allow-scripts" &&
          !frame.hasAttribute("srcdoc") &&
          frame.contentWindow === proxy &&
          proxy.parent === window &&
          proxy[0] === renderer &&
          containsLeaf() &&
          !leaf.closed &&
          leaf.parent === renderer;
        if (!current()) throw new Error("Page unavailable.");
        const page = { documentId, current };
        const send = (action, fields) =>
          post({ action, documentId, instanceId, ...fields });
        const release = () => {
          if (pages.get(instanceId) !== page) return;
          pages.delete(instanceId);
          send("release");
        };
        release.place = (layout) => {
          if (pages.get(instanceId) !== page) return;
          if (!current()) {
            release();
            return;
          }
          if (!layout || document.hidden) {
            send("hide");
            return;
          }
          // Even a stale renderer measurement cannot place the view outside its proxy.
          const bounds = frame.getBoundingClientRect();
          const [x, y, w, h] = layout.clip;
          if (
            x < Math.max(0, bounds.left) - 0.01 ||
            y < Math.max(0, bounds.top) - 0.01 ||
            x + w > Math.min(innerWidth, bounds.right) + 0.01 ||
            y + h > Math.min(innerHeight, bounds.bottom) + 0.01 ||
            layout.viewportWidth !== innerWidth
          ) {
            send("hide");
            return;
          }
          send("place", { layout });
        };
        page.release = release;
        pages.set(instanceId, page);
        send("prepare", { url });
        return release;
      },
    }),
  });
  addEventListener("pagehide", () => {
    for (const page of pages.values()) page.release();
  });
})(/* native nonce */);
