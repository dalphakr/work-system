import type { MarkdownHostPicker } from "@work-system/editor";
import { pluginCommands } from "@work-system/protocol/plugins";
import {
  AppMenu,
  type AppMenuApp,
  type AppMenuItem,
} from "@work-system/ui/patterns/plugin/app-menu";
import { createRoot } from "react-dom/client";
import { callCommand } from "../../api";
import { historyAccessChanged } from "../../history-access";
import { iPadBuiltin } from "../../ipad/builtins.ts";
import { isIPad } from "../../ipad/platform.ts";
import { canRetryPicker } from "./picker-data";

type App = AppMenuApp & {
  pluginId: string;
  releaseId: string;
  server: boolean;
};

function markdownLink(label: string, uri: string) {
  // Angle delimiters preserve parentheses in plugin paths. A label is plain text.
  const text = label
    .replace(/[\r\n]+/g, " ")
    .replace(/[!-/:-@[-`{-~]/g, "\\$&");
  if (/[<>\\\s]/u.test(uri)) return null;
  return `[${text}](<${uri}>)`;
}

export type AppPickerScope =
  | string
  | { channelId: string }
  | { viewId: string };

export function createAppPicker(
  scope: AppPickerScope,
  config?: { focused?: () => boolean },
): MarkdownHostPicker {
  const scopeInput = typeof scope === "string" ? { channelId: scope } : scope;
  const isFocused = config?.focused ?? (() => true);
  return (input, signal) => {
    if (signal.aborted || input.kind !== "app")
      return { result: Promise.resolve(null), update() {}, key() {} };
    let resolve: (value: string | null) => void = () => {};
    const result = new Promise<string | null>((done) => {
      resolve = done;
    });
    const lifetime = new AbortController();
    const container = document.createElement("div");
    // Like the composer's mention popup: above the caret 4px off, kept 8px
    // inside the window, and below the caret only when more room is there.
    const gap = 4,
      edge = 8,
      width = 320;
    const above = input.rect.y - gap - edge,
      below =
        window.innerHeight - input.rect.y - input.rect.height - gap - edge;
    container.className = "fixed z-50";
    container.style.left =
      Math.max(edge, Math.min(input.rect.x, window.innerWidth - width - edge)) +
      "px";
    if (above >= below) {
      container.style.bottom = window.innerHeight - input.rect.y + gap + "px";
      container.style.setProperty("--available-height", above + "px");
    } else {
      container.style.top = input.rect.y + input.rect.height + gap + "px";
      container.style.setProperty("--available-height", below + "px");
    }
    document.body.append(container);
    const root = createRoot(container);
    let apps: App[] = [],
      options: AppMenuItem[] = [];
    let app: App | undefined,
      query = input.query,
      prefix = "",
      highlighted = 0;
    let state: "ready" | "loading" | "error" = "loading";
    let retryable = false;
    let search: AbortController | undefined;
    const discovery = new Map<string, Promise<boolean>>();
    const list = () =>
      apps
        .filter((row) =>
          row.displayName
            .toLocaleLowerCase()
            .includes(query.toLocaleLowerCase()),
        )
        .slice(0, 8);
    const source = (row: App) => ({
      ...scopeInput,
      pluginId: row.pluginId,
      releaseId: row.releaseId,
    });

    function close(markdown: string | null = null) {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      search?.abort();
      root.unmount();
      container.remove();
      resolve(markdown);
    }
    function discover(row: App) {
      let promise = discovery.get(row.pluginId);
      if (!promise) {
        promise = row.server
          ? callCommand(
              pluginCommands.getMentionSource,
              source(row),
              lifetime.signal,
            ).then(
              ({ searchTool }) => !!searchTool,
              () => false,
            )
          : Promise.resolve(false);
        discovery.set(row.pluginId, promise);
        void promise.then((available) => {
          if (available && !lifetime.signal.aborted) {
            row.searchable = true;
            draw();
          }
        });
      }
      return promise;
    }
    function searchItems() {
      search?.abort();
      if (!app) return;
      const request = new AbortController();
      search = request;
      options = [];
      highlighted = 0;
      state = "loading";
      draw();
      void callCommand(
        pluginCommands.searchMentions,
        { ...source(app), query: query.slice(prefix.length) },
        request.signal,
      ).then(
        ({ items }) => {
          if (request.signal.aborted) return;
          options = items.map((item) => ({ id: item.uri, title: item.name }));
          state = "ready";
          draw();
        },
        (error) => {
          if (request.signal.aborted) return;
          retryable = canRetryPicker(error);
          state = "error";
          draw();
        },
      );
    }
    function retrySearch() {
      if (
        app &&
        retryable &&
        state === "error" &&
        !lifetime.signal.aborted &&
        isFocused()
      )
        searchItems();
    }
    async function enter(row?: App) {
      if (
        !row ||
        app ||
        !(await discover(row)) ||
        lifetime.signal.aborted ||
        app ||
        !list().includes(row)
      )
        return;
      app = row;
      prefix = query;
      searchItems();
    }
    function back() {
      search?.abort();
      app = undefined;
      highlighted = 0;
      state = "ready";
      draw();
    }
    function selectApp(row: AppMenuApp) {
      if (!isFocused()) return close();
      if (!app && list().some((item) => item === row))
        close(markdownLink("$" + row.displayName, "app://" + row.name));
    }
    function selectItem(row: AppMenuItem) {
      if (!isFocused()) return close();
      if (app && options.includes(row)) close(markdownLink(row.title, row.id));
    }
    function draw() {
      if (lifetime.signal.aborted) return;
      const visible = list();
      if (!app) for (const row of visible) void discover(row);
      root.render(
        <AppMenu
          className="max-h-(--available-height)"
          content={
            app
              ? { kind: "items", app, state, items: options }
              : {
                  kind: "apps",
                  state: state === "loading" ? "loading" : "ready",
                  apps: visible,
                }
          }
          highlighted={
            app ? options[highlighted]?.id : visible[highlighted]?.name
          }
          onSelectApp={selectApp}
          onSelectItem={selectItem}
          onEnterApp={(row) => void enter(visible.find((o) => o === row))}
          onBack={back}
          onRetry={retryable ? retrySearch : undefined}
        />,
      );
    }
    signal.addEventListener("abort", () => close(), {
      signal: lifetime.signal,
    });
    container.addEventListener("mousedown", (event) => event.preventDefault(), {
      signal: lifetime.signal,
    });
    for (const name of [
      historyAccessChanged,
      "work-system:plugin-changed",
      "work-system:unauthenticated",
      "blur",
      "resize",
    ])
      window.addEventListener(name, () => close(), { signal: lifetime.signal });
    window.addEventListener(
      "pointerdown",
      (event) => {
        if (event.target instanceof Node && !container.contains(event.target))
          close();
      },
      { capture: true, signal: lifetime.signal },
    );
    draw();
    void callCommand(pluginCommands.list, {}, lifetime.signal).then(
      ({ plugins }) => {
        apps = plugins
          .filter(
            (p) => p.status === "enabled" && (!isIPad() || iPadBuiltin(p)),
          )
          .map((p) => ({
            pluginId: p.id,
            releaseId: p.activeReleaseId,
            name: p.name,
            displayName: p.displayName,
            description: p.description,
            server: p.runOn === "server",
          }));
        state = "ready";
        draw();
      },
      () => close(),
    );
    return {
      result,
      update(value) {
        if (query === value || lifetime.signal.aborted) return;
        query = value;
        highlighted = 0;
        if (app && !query.startsWith(prefix)) back();
        else if (app) searchItems();
        else draw();
      },
      key(key) {
        if (lifetime.signal.aborted || !isFocused()) return false;
        const visible = list(),
          length = app ? options.length : visible.length;
        if (key === "Escape") {
          close();
          return true;
        }
        if (key === "Backspace") {
          if (app && query.length === prefix.length) {
            back();
            return true;
          }
          return false;
        }
        if (key === "ArrowLeft" && app) {
          back();
          return true;
        }
        if (key === "ArrowRight" && !app) {
          void enter(visible[highlighted]);
          return true;
        }
        if ((key === "ArrowUp" || key === "ArrowDown") && length) {
          highlighted =
            (highlighted + (key === "ArrowDown" ? 1 : length - 1)) % length;
          draw();
          return true;
        }
        if (key === "Enter" && app && retryable && state === "error") {
          retrySearch();
          return true;
        }
        if ((key === "Enter" || key === "Tab") && length) {
          const item = options[highlighted],
            row = visible[highlighted];
          if (app && item) selectItem(item);
          else if (!app && row) selectApp(row);
          return true;
        }
        return false;
      },
    };
  };
}
