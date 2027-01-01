// WK installs this closure at document start in the workspace's main frame.
// Each read replies only to its requesting document, never a replacement page.
((nonce) => {
  if (
    window !== window.top ||
    location.protocol !== "http:" ||
    location.hostname !== "127.0.0.1" ||
    location.pathname === "/plugin-embed.html" ||
    location.pathname === "/__desktop/plugin-proxy.html"
  )
    return;
  const handler = window.webkit.messageHandlers.workSystemTranscription;
  const post = handler.postMessage.bind(handler);
  let memberId;
  let workspaceId;
  let current;
  let generation = 0;
  let gestureUntil = 0;
  let preparing;
  function disarm() {
    gestureUntil = 0;
    preparing = undefined;
  }
  const now = performance.now.bind(performance);
  // The workspace can await an allocation on its server before it calls start.
  // Accept one recent, trusted action in this document, never an iframe event.
  function gesture(event) {
    if (!event.isTrusted) return;
    disarm();
    // A click during capture cannot authorize a later recording or resume.
    if (current && (!current.paused || current.starting || current.finishing))
      return;
    if (
      !document.hidden &&
      (event.type === "click" || event.key === "Enter" || event.key === " ")
    )
      gestureUntil = now() + 5000;
  }
  window.addEventListener("click", gesture, true);
  window.addEventListener("keydown", gesture, true);
  window.addEventListener("blur", disarm);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) disarm();
  });
  function requireAction(start = false) {
    const allowed = now() < gestureUntil || (start && preparing?.ready);
    disarm();
    if (!memberId || !workspaceId || document.hidden || !allowed)
      throw Error("Start recording from the open Mac workspace.");
  }
  async function request(action, id, options) {
    if (!memberId || !workspaceId)
      throw Error("Sign in to the workspace first.");
    const owner = generation;
    try {
      const result = await post({
        nonce,
        memberId,
        workspaceId,
        action,
        ...(id !== undefined && { id }),
        ...(options && { options }),
      });
      if (owner !== generation) throw Error("The workspace session changed.");
      return result;
    } catch (error) {
      if (typeof error === "string") throw Error(error);
      throw error;
    }
  }
  function release() {
    if (current) void request("release", current.id).catch(() => {});
    generation++;
    current = undefined;
    memberId = undefined;
    workspaceId = undefined;
    disarm();
  }
  window.addEventListener("work-system:workspace-unread-ready", (event) => {
    if (
      event.detail?.memberId !== memberId ||
      event.detail?.workspaceId !== workspaceId
    )
      release();
    memberId = event.detail?.memberId;
    workspaceId = event.detail?.workspaceId;
  });
  window.addEventListener("work-system:workspace-unread-stop", release);
  window.addEventListener("work-system:unauthenticated", release);
  window.addEventListener("pagehide", release);

  function deliver(session, events) {
    for (const event of events) {
      if (current !== session) return;
      if (event.type !== "audio") session.paused = true;
      window.dispatchEvent(
        new CustomEvent("work-system-transcription", {
          detail: { ...event, id: session.id },
        }),
      );
    }
  }
  async function listen(session) {
    try {
      while (current === session && !session.finishing && !session.paused) {
        const events = await request("read", session.id);
        if (!events.length) return;
        deliver(session, events);
      }
    } catch {
      if (current === session && !session.finishing) {
        void request("release", session.id).catch(() => {});
        deliver(session, [
          { type: "error", message: "The Mac audio connection closed." },
        ]);
        current = undefined;
      }
    }
  }
  function active(id) {
    if (!current || current.id !== id)
      throw Error("This recording is no longer active.");
    return current;
  }
  async function begin(session, options) {
    session.starting = true;
    try {
      await request(options ? "start" : "resume", session.id, options);
      if (current !== session || session.finishing)
        throw Error("Recording was cancelled.");
      session.paused = false;
      session.read = listen(session);
    } catch (error) {
      if (current === session && options && !session.finishing)
        current = undefined;
      throw error;
    } finally {
      session.starting = false;
    }
  }
  async function finish(id, action) {
    const session = active(id);
    // Stop can also be clicked while paused, when gestures can arm Resume.
    disarm();
    if (session.starting && action === "pause")
      throw Error("Wait for recording to start.");
    if (session.finishing) {
      await session.finishing;
      if (current === session && action === "stop") await finish(id, action);
      return;
    }
    session.finishing = (async () => {
      const tail = await request(action, id);
      // A full chunk can be in flight when native releases the device.
      await session.read;
      deliver(session, tail);
      session.paused = true;
      if (current === session && action === "stop") current = undefined;
    })();
    try {
      await session.finishing;
    } catch (error) {
      if (current === session) {
        void request("release", session.id).catch(() => {});
        current = undefined;
      }
      throw error;
    } finally {
      session.finishing = undefined;
    }
  }
  Object.defineProperty(window, "workSystemTranscription", {
    value: Object.freeze({
      devices: () => request("devices"),
      async vault(input) {
        if (input?.memberId !== memberId || input?.workspaceId !== workspaceId)
          throw Error("The workspace session changed.");
        if (input.op === "forget") preparing = undefined;
        return request("vault", undefined, input);
      },
      async prepareSpeech(language) {
        const userAction = !document.hidden && now() < gestureUntil;
        // Native preparation and the fallback worker can both take longer
        // than transient activation. Reserve just this start, once, until
        // focus, input or the signed-in document changes. Never arm resume.
        const intent = userAction && !current ? {} : undefined;
        if (intent) preparing = intent;
        try {
          const available = await request("prepareSpeech", undefined, {
            language,
            userAction,
          });
          if (intent && preparing === intent) intent.ready = true;
          return available;
        } catch (error) {
          if (preparing === intent) preparing = undefined;
          throw error;
        }
      },
      recognize: async ({ language, pcm, final }) =>
        request("recognize", undefined, { language, pcm, final }),
      async start({ id, source, microphoneId, appId }) {
        if (current) throw Error("Finish the current recording first.");
        requireAction(true);
        current = { id };
        await begin(current, {
          source,
          ...(microphoneId !== undefined && { microphoneId }),
          ...(appId !== undefined && { appId }),
        });
      },
      pause: (id) => finish(id, "pause"),
      async resume(id) {
        const session = active(id);
        if (!session.paused || session.starting || session.finishing)
          throw Error("Pause the recording first.");
        requireAction();
        await begin(session);
      },
      stop: (id) => finish(id, "stop"),
      async settings() {
        requireAction();
        await request("settings", undefined, { target: "microphone" });
      },
    }),
  });
})(/* native nonce */);
