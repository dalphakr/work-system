import { Popover } from "@base-ui/react/popover";
import {
  Command,
  CommandEmpty,
  CommandItem,
  CommandList,
} from "@work-system/ui/components/ui/command";
import { FilePickerMenu } from "@work-system/ui/patterns/files/file-picker";
import { pluginViewportRect } from "@work-system/ui/patterns/plugin/plugin-picker";
import { PersonAvatar } from "@work-system/ui/patterns/pr/person-avatar";
import { createRoot } from "react-dom/client";
import {
  canRetryPicker,
  type PickerChoice,
  type PickerKind,
} from "./picker-data";

export function showDocumentPicker(input: {
  kind: PickerKind;
  query: string;
  frame: HTMLIFrameElement;
  rect: { x: number; y: number; width: number; height: number };
  signal: AbortSignal;
  focused: () => boolean;
  options: (signal: AbortSignal) => Promise<PickerChoice[]>;
  select: (choice: PickerChoice, signal: AbortSignal) => Promise<string>;
}) {
  const container = document.createElement("div");
  const anchor = {
    contextElement: input.frame,
    getBoundingClientRect: () => pluginViewportRect(input.frame, input.rect),
  };
  document.body.append(container);
  const root = createRoot(container);
  const lifetime = new AbortController();
  let query = input.query,
    options: PickerChoice[] = [],
    index = 0;
  let state: "loading" | "ready" | "error" = "loading";
  let selected = false;
  let retryable = false;
  let resolve: (value: string | null) => void = () => {};
  const promise = new Promise<string | null>((done) => {
    resolve = done;
  });
  function close(value: string | null = null) {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    root.unmount();
    container.remove();
    resolve(value);
  }
  function matches() {
    const term = query.toLocaleLowerCase();
    return options
      .filter((o) => o.label.toLocaleLowerCase().includes(term))
      .slice(0, 8);
  }
  async function choose(id: string) {
    if (selected || !matches().some((o) => o.id === id) || !input.focused())
      return;
    selected = true;
    try {
      const fresh = await input.options(lifetime.signal);
      const choice = fresh.find((o) => o.id === id);
      if (!choice || !input.focused() || lifetime.signal.aborted) return;
      const result = await input.select(choice, lifetime.signal);
      if (input.focused() && !lifetime.signal.aborted) close(result);
    } finally {
      close();
    }
  }
  function render() {
    if (lifetime.signal.aborted) return;
    const rows = matches(),
      active = rows[index];
    root.render(
      <Popover.Root open modal={false}>
        <Popover.Portal container={container}>
          <Popover.Positioner
            anchor={anchor}
            positionMethod="fixed"
            side="bottom"
            align="start"
            sideOffset={4}
            collisionPadding={8}
            collisionAvoidance={{
              side: "flip",
              align: "shift",
              fallbackAxisSide: "none",
            }}
            className="z-50 data-[anchor-hidden]:invisible"
          >
            <Popover.Popup
              initialFocus={false}
              finalFocus={false}
              className="w-80 max-w-(--available-width) outline-none"
            >
              {input.kind === "file" ? (
                <FilePickerMenu
                  className="w-full max-h-(--available-height)"
                  state={state}
                  onRetry={retryable ? retryFiles : undefined}
                  files={rows.map((o) => ({ path: o.id }))}
                  highlighted={active && { path: active.id }}
                  onSelect={(o) => void choose(o.path).catch(() => close())}
                />
              ) : (
                <Command
                  shouldFilter={false}
                  value={active?.id ?? ""}
                  className="h-auto w-full max-h-(--available-height) shadow-md ring-1 ring-border"
                >
                  <CommandList>
                    <CommandEmpty>
                      {state === "error"
                        ? "Couldn't load suggestions"
                        : state === "loading"
                          ? "Loading…"
                          : "No matches"}
                    </CommandEmpty>
                    {rows.map((o) => (
                      <CommandItem
                        key={o.id}
                        value={o.id}
                        onSelect={() => void choose(o.id).catch(() => close())}
                      >
                        {input.kind === "member" ? (
                          <>
                            <PersonAvatar
                              size="sm"
                              person={{ name: o.label, avatarSrc: o.avatarSrc }}
                            />
                            <span className="min-w-0 truncate" title={o.label}>
                              {o.label}
                            </span>
                            <span
                              className="min-w-0 truncate text-xs text-muted-foreground"
                              title={o.email}
                            >
                              {o.email}
                            </span>
                          </>
                        ) : (
                          <span className="truncate" title={o.label}>
                            {o.label}
                          </span>
                        )}
                      </CommandItem>
                    ))}
                  </CommandList>
                </Command>
              )}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>,
    );
  }
  container.addEventListener("mousedown", (e) => e.preventDefault(), {
    signal: lifetime.signal,
  });
  window.addEventListener(
    "pointerdown",
    (e) => {
      if (e.target instanceof Node && !container.contains(e.target)) close();
    },
    { capture: true, signal: lifetime.signal },
  );
  window.addEventListener("blur", () => close(), { signal: lifetime.signal });
  window.addEventListener("resize", () => close(), { signal: lifetime.signal });
  input.signal.addEventListener("abort", () => close(), {
    once: true,
    signal: lifetime.signal,
  });
  async function loadOptions() {
    state = "loading";
    render();
    try {
      options = await input.options(lifetime.signal);
      state = "ready";
    } catch (error) {
      retryable = canRetryPicker(error);
      state = "error";
    }
    render();
  }
  function retryFiles() {
    if (
      input.kind === "file" &&
      retryable &&
      state === "error" &&
      !lifetime.signal.aborted &&
      input.focused()
    ) {
      void loadOptions();
    }
  }
  void loadOptions();
  return {
    result: promise,
    close: () => close(),
    update(value: string) {
      if (selected) return;
      query = value;
      index = 0;
      render();
    },
    key(key: string) {
      if (selected || !input.focused()) return;
      if (key === "Escape") return close();
      if (state === "error" && key === "Enter") return retryFiles();
      const rows = matches();
      if (!rows.length) return;
      if (key === "Enter" || key === "Tab") {
        const item = rows[index];
        if (item) void choose(item.id).catch(() => close());
      } else if (key === "ArrowDown" || key === "ArrowUp") {
        index =
          (index + (key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
        render();
      }
    },
  };
}
