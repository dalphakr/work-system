// Only injected into a trusted FM-02 renderer. Each port belongs to one DOM element.
export function startFramePages(measure, watch) {
  const host = window.top;
  const frames = new Map();
  const selector = "iframe[data-ws-frame-page]";
  function mount(frame, url) {
    const leaf = frame.contentWindow;
    const index = Array.from(
      { length: window.length },
      (_, i) => window[i],
    ).indexOf(leaf);
    if (index < 0) return;
    const { port1, port2 } = new MessageChannel();
    function blank() {
      frame.removeAttribute("src");
      frame.removeAttribute("srcdoc");
    }
    let stop;
    function close() {
      stop?.();
      port1.postMessage("unmount");
      port1.close();
      blank();
    }
    frames.set(frame, { url, close });
    port1.onmessage = ({ data }) => {
      if (
        !frame.isConnected ||
        frame.contentWindow !== leaf ||
        frame.dataset.wsFramePage !== url
      )
        return;
      if (
        data?.type === "identify" &&
        /^[0-9a-f-]{36}$/.test(data.instanceId)
      ) {
        frame.srcdoc =
          "<script>top.postMessage({type:'ws-frame-page-ready',instanceId:'" +
          data.instanceId +
          "'},'*')<" +
          "/script>";
      } else if (data?.type === "observe" && !stop) {
        let previous;
        stop = watch(frame, () => {
          const live =
            frame.isConnected &&
            frame.contentWindow === leaf &&
            frame.dataset.wsFramePage === url;
          const layout = live ? measure(frame) : null;
          const value = layout && {
            layout,
            viewportHeight: window.innerHeight,
          };
          const key = JSON.stringify(value);
          if (key === previous) return;
          previous = key;
          port1.postMessage({ type: "layout", value });
        });
      } else if (data?.type === "load") {
        frame.src = url;
        frame.removeAttribute("srcdoc");
      } else if (data?.type === "closed") {
        stop?.();
        blank();
        port1.close();
      }
    };
    host.postMessage({ type: "ws-frame-page-mount", index, url }, "*", [port2]);
  }
  function scan() {
    for (const [frame, binding] of frames) {
      if (!frame.isConnected || frame.dataset.wsFramePage !== binding.url) {
        binding.close();
        frames.delete(frame);
      }
    }
    for (const frame of document.querySelectorAll(selector)) {
      if (!frames.has(frame)) mount(frame, frame.dataset.wsFramePage);
    }
  }
  function clear() {
    for (const binding of frames.values()) binding.close();
    frames.clear();
  }
  const changes = new MutationObserver(scan);
  changes.observe(document, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-ws-frame-page"],
  });
  window.addEventListener("message", (e) => {
    if (e.source === host && e.data?.type === "ws-frame-pages-refresh") {
      clear();
      scan();
    }
  });
  window.addEventListener(
    "pagehide",
    () => {
      changes.disconnect();
      clear();
    },
    { once: true },
  );
  scan();
}
