globalThis.boardBridge = (() => {
  let nextId = 0;
  let origin;
  const pending = new Map();
  const listeners = new Map();

  function send(message) {
    window.parent.postMessage(
      { jsonrpc: "2.0", ...message },
      origin === "null" ? "*" : (origin ?? "*"),
    );
  }

  function receive(event) {
    if (
      event.source !== window.parent ||
      (origin !== undefined && origin !== event.origin)
    )
      return;
    const message = event.data;
    if (!message || typeof message !== "object" || message.jsonrpc !== "2.0")
      return;
    if (typeof message.method === "string") {
      if (origin === undefined) return;
      for (const listener of listeners.get(message.method) ?? [])
        listener(message.params ?? {});
      if (Object.hasOwn(message, "id")) {
        if (
          message.method === "ui/resource-teardown" ||
          message.method === "ping"
        )
          send({ id: message.id, result: {} });
        else
          send({
            id: message.id,
            error: { code: -32601, message: "Method not found" },
          });
      }
      return;
    }
    const call = pending.get(message.id);
    if (!call) return;
    if (
      origin === undefined &&
      call.method === "ui/initialize" &&
      message.result
    )
      origin = event.origin;
    clearTimeout(call.timeout);
    pending.delete(message.id);
    if (message.error) {
      const error = new Error(
        message.error.message || "The host rejected the request.",
      );
      error.code = message.error.data?.code ?? message.error.code;
      call.reject(error);
    } else call.resolve(message.result);
  }

  window.addEventListener("message", receive);

  function request(method, params = {}) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error("Work System did not answer. Try again."));
      }, 15_000);
      pending.set(id, { method, resolve, reject, timeout });
      send({ id, method, params });
    });
  }

  return {
    request,
    notify(method, params = {}) {
      send({ method, params });
    },
    on(method, listener) {
      const callbacks = listeners.get(method) ?? [];
      callbacks.push(listener);
      listeners.set(method, callbacks);
    },
  };
})();
