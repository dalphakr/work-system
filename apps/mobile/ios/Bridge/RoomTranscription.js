// Installed by the native shell at document start, before the bundled client.
(() => {
  if (window !== window.top || window.workSystemTranscription) return;
  const apple = window.webkit?.messageHandlers?.roomCapture;
  const host = apple || window.WorkSystemRoom;
  if (!host) return;

  // The host substitutes a per-view capability. An injected handler alone
  // (e.g. in a subframe) is insufficient to request microphone access.
  const key = "__WORK_SYSTEM_ROOM_KEY__";
  const page = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
  const send = host.postMessage.bind(host);
  const pending = new Map();
  let next = 0;
  let activated = -Infinity;
  let preparing = -Infinity;
  const remember = (event) => {
    if (event.isTrusted && !document.hidden) activated = performance.now();
  };
  for (const event of ["click", "keydown", "pointerup"]) {
    window.addEventListener(event, remember, true);
  }
  const post = (packet) => {
    const text = JSON.stringify({ ...packet, key, page });
    if (text.length > 1_070_000) throw new Error("The audio clip is too long.");
    send(text);
  };
  const request = (op, options) =>
    new Promise((resolve, reject) => {
      if (op === "start" && options?.source !== "room") {
        throw new Error("This device can record only an in-person meeting. Select a Mac for call audio.");
      }
      const now = performance.now();
      const direct = now - activated <= 10000;
      if (op === "prepareSpeech") {
        // Automatic recovery cannot open a system authorization dialog.
        if (document.hidden || !direct) return resolve(false);
        // Cold local model initialization may outlive transient user activation.
        preparing = activated;
      }
      if (op === "start" || op === "resume" || op === "settings") {
        if (document.hidden || (!direct && (op !== "start" || now - preparing > 120000))) {
          throw new Error("Return to Work System and try again.");
        }
        preparing = activated = -Infinity;
      }
      const seq = ++next;
      pending.set(seq, { resolve, reject });
      try {
        post({ op, seq, options });
      } catch (error) {
        pending.delete(seq);
        reject(error);
      }
    });

  function receive(packet) {
    if (packet.page !== page) return;
    if (packet.detail) {
      window.dispatchEvent(
        new CustomEvent("work-system-transcription", { detail: packet.detail }),
      );
      if (packet.delivery) post({ op: "received", delivery: packet.delivery });
      return;
    }
    const response = pending.get(packet.seq);
    if (!response) return;
    if (typeof packet.part === "string") {
      response.json = (response.json || "") + packet.part;
      if (!packet.last) return;
      try {
        packet.value = JSON.parse(response.json);
      } catch {
        packet.error = "Couldn’t read this local recording.";
      }
    }
    pending.delete(packet.seq);
    if (packet.error) response.reject(new Error(packet.error));
    else response.resolve(packet.value);
  }
  if (apple) {
    Object.defineProperty(window, "__workSystemRoomReceive", { value: receive });
  } else {
    host.onmessage = (event) => receive(JSON.parse(event.data));
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) preparing = activated = -Infinity;
  });
  window.addEventListener("pagehide", () => {
    preparing = activated = -Infinity;
    for (const { reject } of pending.values()) {
      reject(new Error("The workspace closed."));
    }
    pending.clear();
    post({ op: "detach" });
  });
  Object.defineProperty(window, "workSystemTranscription", {
    value: Object.freeze({
      prepareSpeech: (language) => request("prepareSpeech", { language }),
      recognize: (options) => request("recognize", options),
      vault: (input) => request("vault", input),
      devices: () => request("devices"),
      start: (options) => request("start", options),
      pause: (id) => request("pause", { id }),
      resume: (id) => request("resume", { id }),
      stop: (id) => request("stop", { id }),
      settings: () => request("settings"),
    }),
  });
})();
