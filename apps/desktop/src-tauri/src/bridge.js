if (window.top === window && !window.workSystemLocal) {
  let memberId;
  let printing = false;
  window.addEventListener("work-system:workspace-unread-ready", (event) => {
    memberId = event.detail?.memberId;
  });
  Object.defineProperty(window, "workSystemLocal", {
    value: Object.freeze({
      discovery: () => window.__TAURI__.core.invoke("discover"),
      chooseFolder: () => window.__TAURI__.core.invoke("choose_folder"),
      chooseHarnessExecutable: (harness) =>
        window.__TAURI__.core.invoke("choose_harness_executable", { harness }),
      async printPdf(base64, name) {
        if (!memberId || document.hidden)
          throw Error("Open the signed-in workspace to print.");
        if (printing) throw Error("A print request is already in progress.");
        if (
          typeof base64 !== "string" ||
          !/^(?:JVBERi0|iVBORw0KGgo|\/9j\/)/.test(base64) ||
          base64.length > Math.ceil((100 * 1024 * 1024) / 3) * 4 ||
          typeof name !== "string" ||
          !name.trim() ||
          name.length > 255
        )
          throw Error("Choose a PDF, PNG, or JPEG up to 100 MB.");
        printing = true;
        try {
          // WK checks the sending frame. Keep print data out of the runtime and server.
          return await window.webkit.messageHandlers.workSystemPrintPdf.postMessage(
            {
              base64,
              name,
              memberId,
            },
          );
        } finally {
          printing = false;
        }
      },
    }),
  });
}

if (window.top === window && !window.workSystemNotifications) {
  const call = (action) =>
    window.__TAURI__.core.invoke("notification", { action });
  let handler;
  let account;
  let permission;
  let permissionRequest;
  let draining = false;
  let checkAgain = false;
  async function drain() {
    if (draining) {
      checkAgain = true;
      return;
    }
    if (!account || !handler) return;
    draining = true;
    try {
      do {
        checkAgain = false;
        const current = account;
        const id = await call({ type: "take" });
        if (id && account === current && handler) {
          await handler(id);
          checkAgain = true;
        }
      } while (checkAgain && account && handler);
    } finally {
      draining = false;
    }
  }
  window.addEventListener(
    "work-system:notification-activated",
    () => void drain(),
  );
  async function readPermission(type) {
    const current = account;
    if (type === "requestPermission") {
      permissionRequest ??= call({ type }).finally(() => {
        permissionRequest = undefined;
      });
    }
    const result = await (type === "requestPermission"
      ? permissionRequest
      : call({ type }));
    if (account === current) permission = result;
    return result;
  }
  function userAction() {
    if (!navigator.userActivation?.isActive)
      throw Error("Choose the notification setting to continue.");
  }
  window.addEventListener("focus", () => {
    if (account) void readPermission("permissionStatus").catch(() => {});
  });
  Object.defineProperty(window, "workSystemNotifications", {
    value: Object.freeze({
      async start(accountId) {
        account = accountId;
        permission = undefined;
        const result = await call({ type: "start", account: accountId });
        if (account === accountId) {
          permission = result;
          if (result === "not-determined") {
            // Start unread tracking while the macOS permission sheet is open.
            void readPermission("requestPermission").catch(() => {});
          }
        }
        await drain();
        return result;
      },
      permissionStatus: () => readPermission("permissionStatus"),
      requestPermission() {
        userAction();
        return readPermission("requestPermission");
      },
      openSettings() {
        userAction();
        return call({ type: "openSettings" });
      },
      badge(count) {
        return call({ type: "badge", count });
      },
      deliver(note) {
        if (
          !account ||
          permission !== "granted" ||
          !note.enabled ||
          note.visible ||
          ["reaction", "share"].includes(note.kind)
        )
          return;
        if (note.muted && !["agent_run", "mention"].includes(note.kind)) return;
        const title =
          note.previews === false
            ? "Work System"
            : note.direct
              ? note.actorName
              : `${note.actorName} in ${note.location}`;
        const body =
          note.previews === false
            ? "You have a new notification."
            : note.plainText == null
              ? note.sentence
              : Array.from(
                  new Intl.Segmenter(undefined, {
                    granularity: "grapheme",
                  }).segment(note.plainText),
                  (item) => item.segment,
                )
                  .slice(0, 140)
                  .join("");
        return call({
          type: "deliver",
          id: note.id,
          title,
          body,
          ...(note.sound === true && { sound: true }),
        });
      },
      remove(ids) {
        return call({ type: "remove", ids });
      },
      onActivate(listener) {
        handler = listener;
        void drain();
        return () => {
          if (handler === listener) handler = undefined;
        };
      },
      async stop() {
        account = undefined;
        permission = undefined;
        await call({ type: "stop" });
      },
    }),
  });
}

if (window.top === window && typeof document !== "undefined") {
  // The workspace webview refuses new windows. Every link or window.open call
  // that leaves the workspace origin opens in the system browser instead, and a
  // refused or failed opening is reported to the page so it is never silent.
  // Any http, https or mailto address opens, including team-internal hosts.
  // Addresses with sign-in details and other schemes are refused.
  const refusedScheme =
    "Only http, https and mailto links can open from Work System.";
  const refusedCredentials =
    "Links with sign-in details can't open from Work System.";
  // Schemes the page itself handles (downloads and blank popups).
  const pageSchemes = ["about:", "blob:", "data:"];
  // Returns undefined for addresses the page handles, { url } for addresses
  // that open in the system browser and { refused } for refused addresses.
  const classify = (value) => {
    if (value === undefined || value === null || value === "") return;
    let url;
    try {
      url = new URL(String(value), location.href);
    } catch {
      return;
    }
    if (pageSchemes.includes(url.protocol)) return;
    if (url.protocol === "mailto:") return { url };
    if (!["http:", "https:"].includes(url.protocol))
      return { refused: refusedScheme };
    if (url.username || url.password) return { refused: refusedCredentials };
    if (url.origin === location.origin) return;
    return { url };
  };
  const open = (url) =>
    window.__TAURI__.core.invoke("open_external", { address: url.href });
  const report = (cause) =>
    window.dispatchEvent(
      new CustomEvent("work-system:external-link-error", {
        detail: {
          message:
            typeof cause === "string" && cause
              ? cause
              : "Couldn't open the link in your browser.",
        },
      }),
    );
  Object.defineProperty(window, "workSystemExternal", {
    value: Object.freeze({
      async open(address) {
        const link = classify(address);
        if (!link) throw Error("This link isn't valid.");
        if (link.refused) throw Error(link.refused);
        await open(link.url).catch((cause) => {
          throw Error(
            typeof cause === "string" && cause
              ? cause
              : "Couldn't open the link in your browser.",
          );
        });
      },
    }),
  });
  const nativeOpen =
    typeof window.open === "function" ? window.open.bind(window) : undefined;
  window.open = (address, target, features) => {
    const link = classify(address);
    if (!link) return nativeOpen ? nativeOpen(address, target, features) : null;
    if (link.refused) report(link.refused);
    else open(link.url).catch(report);
    return null;
  };
  document.addEventListener("click", (event) => {
    // Bubble phase: a page handler that already took the click wins.
    if (event.defaultPrevented || event.button !== 0) return;
    const anchor = event.target?.closest?.("a[href]");
    const link = anchor && classify(anchor.href);
    if (!link) return;
    event.preventDefault();
    if (link.refused) report(link.refused);
    else open(link.url).catch(report);
  });
}

if (window.top === window && typeof document !== "undefined") {
  const call = (name, args) => window.__TAURI__.core.invoke(name, args);
  let switchingWorkspace = false;
  async function selectWorkspace(key) {
    if (switchingWorkspace) return;
    switchingWorkspace = true;
    try {
      await call("select_registration", { key });
    } catch (error) {
      const title = "Couldn't open the workspace.";
      throw new Error(
        error?.code && error.reason ? `${title} ${error.reason}` : title,
      );
    } finally {
      switchingWorkspace = false;
    }
  }
  let liveVerifiedOrigins = null;
  const readVerifiedOrigins = () => {
    if (Array.isArray(liveVerifiedOrigins)) return [...liveVerifiedOrigins];
    const raw = document.querySelector(
      'meta[name="work-system-verified-origins"]',
    )?.content;
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter((item) => typeof item === "string")
        : [];
    } catch {
      return [];
    }
  };
  const setVerifiedOrigins = (origins) => {
    if (!Array.isArray(origins)) return;
    liveVerifiedOrigins = origins.filter((item) => typeof item === "string");
    const meta = document.querySelector(
      'meta[name="work-system-verified-origins"]',
    );
    if (meta) meta.setAttribute("content", JSON.stringify(liveVerifiedOrigins));
    window.dispatchEvent(
      new CustomEvent("work-system:verified-origins-changed", {
        detail: [...liveVerifiedOrigins],
      }),
    );
  };
  window.addEventListener("work-system:set-verified-origins", (event) => {
    setVerifiedOrigins(event.detail);
  });
  Object.defineProperty(window, "workSystemWorkspaces", {
    value: Object.freeze({
      get origin() {
        return (
          document.querySelector('meta[name="work-system-server-origin"]')
            ?.content ?? location.origin
        );
      },
      initialRegistrations(active) {
        if (matches(initialRegistrations, active)) return initialRegistrations;
      },
      get isIntegratedServer() {
        return (
          document.querySelector('meta[name="work-system-integrated-server"]')
            ?.content === "true"
        );
      },
      async hostRequestHeaders(command) {
        if (
          !this.isIntegratedServer ||
          ![
            "server.getInfo",
            "setup.createOwner",
            "server.getNetworkSettings",
            "server.setPublicAddress",
            "server.setLanAccess",
          ].includes(command)
        )
          return {};
        const ticket = await call("integrated_host_ticket", { command });
        return { "x-work-system-host-ticket": ticket };
      },
      get verifiedOrigins() {
        return readVerifiedOrigins();
      },
      manage: () => call("open_add_workspace", { address: "" }),
      select: selectWorkspace,
      countLocalWork: (key) => call("count_local_work", { key }),
      removeIfUnchanged: (key, expectedCounts) =>
        call("remove_if_unchanged", { key, expectedCounts }),
      updateAddress: (key, newAddress) =>
        call("update_server_address", { key, newAddress }),
      async verifyOrigin(candidateOrigin) {
        const result = await call("verify_workspace_origin", {
          candidateOrigin,
        });
        if (result?.verified && Array.isArray(result.origins)) {
          setVerifiedOrigins(result.origins);
        }
        return result;
      },
      openAddWorkspace: (address) => call("open_add_workspace", { address }),
    }),
  });
  let initialRegistrations;
  let generation = 0;
  let listening;
  let running = false;
  let pending = false;
  let ready = false;
  function matches(snapshot, active) {
    return (
      active &&
      snapshot?.active?.origin === active.origin &&
      snapshot.active.workspaceId === active.workspaceId &&
      snapshot.active.memberId === active.memberId
    );
  }
  function publish(snapshot) {
    window.dispatchEvent(
      new CustomEvent("work-system:workspace-unread", {
        detail: matches(snapshot, listening) ? snapshot : null,
      }),
    );
  }
  // A fresh gateway gets a new document. Ask for the local roster while
  // the bundled client loads, without starting subscriptions or a login.
  document.addEventListener("readystatechange", async () => {
    if (document.readyState !== "interactive" || generation !== 0) return;
    try {
      const snapshot = await call("unread_snapshot", { ready: false });
      if (generation === 0) initialRegistrations = snapshot;
    } catch {
      // The normal authenticated bind below also returns the complete roster.
    }
  });
  async function refresh() {
    if (!listening || running) return;
    running = true;
    try {
      while (listening && pending) {
        pending = false;
        const bind = ready;
        const revision = generation;
        ready = false;
        try {
          const snapshot = await call("unread_snapshot", { ready: bind });
          if (revision === generation && !pending) publish(snapshot);
        } catch {
          // A queued bind must still run if the previous session failed.
        }
      }
    } finally {
      running = false;
    }
  }
  function stopListening() {
    generation++;
    listening = undefined;
    pending = ready = false;
    initialRegistrations = undefined;
  }
  window.addEventListener("work-system:unauthenticated", stopListening);
  window.addEventListener("work-system:workspace-unread-stop", stopListening);
  window.addEventListener("work-system:workspace-unread-ready", (event) => {
    generation++;
    listening = event.detail;
    if (initialRegistrations) publish(initialRegistrations);
    initialRegistrations = undefined;
    ready = true;
    pending = true;
    void refresh();
  });
  window.addEventListener("work-system:desktop-unread-changed", () => {
    initialRegistrations = undefined;
    if (!listening) {
      generation++;
      return;
    }
    pending = true;
    void refresh();
  });
  let currentGitHubAttempt;
  function beginGitHub(setup) {
    if (!navigator.userActivation.isActive)
      throw Error("Choose a GitHub action to continue.");
    const attempt = Symbol();
    currentGitHubAttempt = attempt;
    let available = true;
    const args = setup ? { setup } : {};
    return Object.freeze({
      async open(address) {
        if (!available || currentGitHubAttempt !== attempt)
          throw Error("GitHub authorization cancelled.");
        available = false;
        await call("open_github", { ...args, address });
      },
      cancel() {
        if (currentGitHubAttempt !== attempt) return;
        currentGitHubAttempt = undefined;
        available = false;
        void call("open_github", { ...args, address: null }).catch(() => {});
      },
    });
  }
  Object.defineProperty(window, "workSystemGitHub", {
    value: Object.freeze({
      begin: () => beginGitHub(),
      beginAppSetup(kind) {
        if (kind !== "create-app" && kind !== "install")
          throw Error("Unknown GitHub App setup step.");
        return beginGitHub(kind);
      },
    }),
  });
}

if (window.top === window && typeof document !== "undefined") {
  const invoke = (name, args) => window.__TAURI__.core.invoke(name, args);
  Object.defineProperty(window, "workSystemUpdates", {
    value: Object.freeze({
      getState: () => invoke("update_state", { refresh: false }),
      check: (reason) =>
        invoke("update_state", {
          refresh: true,
          manual: reason !== "reconnect",
        }),
      downloadInstaller() {
        if (!navigator.userActivation?.isActive)
          throw Error("Choose Download installer first.");
        return invoke("download_update_installer");
      },
      restart() {
        if (!navigator.userActivation?.isActive)
          throw Error("Choose Restart now to continue.");
        return invoke("update_restart");
      },
    }),
  });
  // Settings › Server for this Mac's built-in server (02 A-61).
  Object.defineProperty(window, "workSystemServer", {
    value: Object.freeze({
      available: () => invoke("embedded_shown"),
      restart() {
        if (!navigator.userActivation?.isActive)
          throw Error("Choose Restart server to continue.");
        return invoke("embedded_restart");
      },
      openLog() {
        if (!navigator.userActivation?.isActive)
          throw Error("Choose View server log to continue.");
        return invoke("embedded_open_log");
      },
    }),
  });
  function readShells() {
    const shells = {};
    const prefix = "work-system:shell:v1:";
    const origin = window.workSystemWorkspaces.origin;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const layout = localStorage.getItem(key);
      shells[key] = layout;
      // A new gateway port has a new storage area. Carry only this account's
      // preferences in its outgoing snapshot, without rewriting its live tabs.
      const value = localStorage.getItem(
        `work-system:notifications:v1:${origin}:${key.slice(prefix.length)}`,
      );
      if (value == null) continue;
      try {
        const state = JSON.parse(layout);
        state.deviceNotifications = { origin, value };
        shells[key] = JSON.stringify(state);
      } catch {
        // Leave an unrecognized shell in its original form.
      }
    }
    return shells;
  }
  Object.defineProperty(window, "__workSystemReadShells", {
    value: readShells,
  });
  window.addEventListener("work-system:native-before-exit", (e) => {
    const id = e.detail;
    void invoke("update_exit_seen", { id });
    let answered = false;
    const finish = (proceed) => {
      if (answered) return;
      answered = true;
      let shells = {};
      if (proceed) {
        try {
          shells = readShells();
        } catch {
          proceed = false;
        }
      }
      void invoke("update_exit_answer", {
        id,
        proceed: proceed === true,
        shells,
      });
    };
    if (
      window.dispatchEvent(
        new CustomEvent("work-system:before-app-exit", {
          cancelable: true,
          detail: { finish },
        }),
      )
    ) {
      finish(
        window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
      );
    }
  });
}
