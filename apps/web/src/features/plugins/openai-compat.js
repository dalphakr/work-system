// 07 PB-08: ChatGPT's window.openai on top of the MCP Apps bridge. Runs in the
// opaque guest before package scripts. Requests go to the same parent as the
// package's own MCP Apps client, and the host checks every one of them.
(() => {
  const script = document.currentScript;
  const savedState = script?.dataset.widgetState;
  script?.remove();
  const host = parent;
  const pending = new Map();
  let serial = 0;
  // Who completes PB-06 initialization: the package's own MCP Apps client or this script.
  let ownInitialization = false;
  let packageInitialized = false;
  let retired = false;
  const delivered = {};
  const globals = {
    theme: "light",
    locale: navigator.language,
    displayMode: "inline",
    maxHeight: undefined,
    toolInput: null,
    toolOutput: null,
    toolResponseMetadata: null,
    widgetState: savedState === undefined ? null : JSON.parse(savedState),
  };
  function setGlobals(change) {
    Object.assign(globals, change);
    window.dispatchEvent(
      new CustomEvent("openai:set_globals", { detail: { globals: change } }),
    );
  }
  function applyHostContext(context) {
    if (!context || typeof context !== "object") return;
    const change = {};
    if (typeof context.theme === "string") change.theme = context.theme;
    if (typeof context.locale === "string") change.locale = context.locale;
    if (typeof context.displayMode === "string")
      change.displayMode = context.displayMode;
    const size = context.containerDimensions;
    const maxHeight = size?.maxHeight ?? size?.height;
    if (typeof maxHeight === "number") change.maxHeight = maxHeight;
    if (Object.keys(change).length) setGlobals(change);
  }
  function request(method, params, closed) {
    const id = `ws-openai/${++serial}`;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject, closed });
      host.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
    });
  }
  function respond(id, result) {
    host.postMessage({ jsonrpc: "2.0", id, result }, "*");
  }
  function failure(error) {
    const cause = new Error(
      typeof error?.message === "string" ? error.message : "Request failed.",
    );
    cause.code = error?.data?.code ?? error?.code;
    return cause;
  }
  function receive(message) {
    if (message.method === "ui/notifications/tool-input") {
      delivered.input = message;
      setGlobals({ toolInput: message.params?.arguments ?? {} });
    } else if (message.method === "ui/notifications/tool-result") {
      delivered.result = message;
      setGlobals({
        toolOutput: message.params?.structuredContent ?? null,
        toolResponseMetadata: message.params?._meta ?? null,
      });
    } else if (message.method === "ui/notifications/host-context-changed") {
      applyHostContext(message.params);
    } else if (
      ownInitialization &&
      !packageInitialized &&
      message.id !== undefined &&
      (message.method === "ping" || message.method === "ui/resource-teardown")
    ) {
      respond(message.id, {});
    }
  }
  // A package client that connects after this script initialized still gets
  // the one delivery the host made, replayed from this frame only.
  function replayTo() {
    const previous = [delivered.input, delivered.result];
    setTimeout(() => {
      if (retired) return;
      for (const message of previous)
        if (message)
          window.dispatchEvent(
            new MessageEvent("message", {
              data: message,
              origin: "null",
              source: host,
            }),
          );
    });
  }
  window.addEventListener("message", ({ source, origin, data }) => {
    if (
      retired ||
      source !== host ||
      origin !== "null" ||
      data?.jsonrpc !== "2.0"
    )
      return;
    if (typeof data.method === "string") {
      receive(data);
      return;
    }
    const waiting = pending.get(data.id);
    if (waiting) {
      pending.delete(data.id);
      if (data.error) waiting.reject(failure(data.error));
      else waiting.resolve(data.result);
      return;
    }
    const result = data.result;
    if (result?.protocolVersion && result.hostContext && !packageInitialized) {
      packageInitialized = true;
      applyHostContext(result.hostContext);
      if (ownInitialization) replayTo();
    }
  });
  window.addEventListener("pagehide", (event) => {
    retired = !event.persisted;
    for (const [id, waiting] of pending) {
      pending.delete(id);
      if (waiting.closed) waiting.resolve(waiting.closed);
      else waiting.reject(new Error("The view closed."));
    }
  });
  window.addEventListener("load", () => {
    setTimeout(async () => {
      if (retired || packageInitialized) return;
      try {
        const result = await request("ui/initialize", {
          _meta: { "work-system/openai-fallback": true },
          protocolVersion: "2026-01-26",
          appInfo: { name: "window.openai", version: "1.0.0" },
          appCapabilities: {},
        });
        if (
          retired ||
          packageInitialized ||
          !result?.protocolVersion ||
          !result.hostContext
        )
          return;
        ownInitialization = true;
        applyHostContext(result.hostContext);
        host.postMessage(
          {
            jsonrpc: "2.0",
            method: "ui/notifications/initialized",
            params: {},
          },
          "*",
        );
      } catch {
        // A package may already be initializing. Only a successful owner responds.
      }
    });
  });
  const openai = {
    callTool(name, args) {
      return request("tools/call", { name, arguments: args ?? {} });
    },
    sendFollowUpMessage({ prompt } = {}) {
      if (typeof prompt !== "string" || !prompt.trim())
        return Promise.resolve({ status: "unavailable" });
      return request(
        "ui/message",
        {
          role: "user",
          content: [{ type: "text", text: prompt }],
          target: "active",
          send: true,
        },
        { status: "unavailable" },
      );
    },
    async openExternal({ href } = {}) {
      await request("ui/open-link", { url: String(href) });
    },
    async requestModal({ template, params } = {}) {
      await request("work-system/requestModal", {
        ...(template !== undefined && { template }),
        ...(params !== undefined && { params }),
      });
    },
    async setWidgetState(state) {
      const value = state === undefined ? null : state;
      setGlobals({ widgetState: value });
      await request("work-system/widgetState", { state: value });
    },
    uploadFile(file) {
      if (!(file instanceof File))
        return Promise.reject(new TypeError("uploadFile expects a File."));
      return request("work-system/files/upload", { file });
    },
    // The URL points at a copy in this frame, so the page can fetch it or
    // show it without reaching the host's origin.
    async getFileDownloadUrl({ fileId } = {}) {
      const result = await request("resources/read", { uri: String(fileId) });
      const content = result?.contents?.[0];
      if (!content) throw new Error("File unavailable.");
      const body =
        typeof content.text === "string"
          ? content.text
          : Uint8Array.from(atob(content.blob ?? ""), (c) => c.charCodeAt(0));
      const type = content.mimeType ?? "application/octet-stream";
      return {
        downloadUrl: URL.createObjectURL(new Blob([body], { type })),
      };
    },
    async selectFiles() {
      const result = await request("work-system/files/select", {});
      return result.files;
    },
  };
  for (const name of Object.keys(globals))
    Object.defineProperty(openai, name, {
      enumerable: true,
      get: () => globals[name],
    });
  // Configurable like a plain global, so a page script may still declare
  // `const openai = window.openai` at its top level.
  Object.defineProperty(window, "openai", {
    value: Object.freeze(openai),
    enumerable: true,
    configurable: true,
  });
})();
