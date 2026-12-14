import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "@work-system/ui/components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@work-system/ui/components/ui/native-select";
import { cn } from "@work-system/ui/lib/utils";
import { newMessagePeople } from "@work-system/ui/patterns/dm/dm.fixtures";
import { type ReactNode, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { expect, fireEvent, userEvent, waitFor, within } from "storybook/test";
import type { AppMenuApp } from "./app-menu";
import { calendarPlugin, companyIcon, crmPlugin } from "./plugin.fixtures";
import {
  type PluginInputRect,
  PluginPicker,
  type PluginPickerHandle,
  type PluginPickerMenu,
  type PluginPickerTarget,
} from "./plugin-picker";
import { PluginContextMenu } from "./plugin-picker-context-menu";

const meta = {
  title: "Patterns/Plugin/Host menus",
  parameters: { layout: "padded" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

// A same-origin editing surface for the stories. The production components
// never inspect a plugin document. Only the selected text goes into this input.
function ExampleFrame({
  children,
  overlay,
  narrow,
}: {
  children: ReactNode;
  overlay: (iframe: HTMLIFrameElement) => ReactNode;
  narrow?: boolean;
}) {
  const [surface, setSurface] = useState<{
    iframe: HTMLIFrameElement;
    body: HTMLElement;
  }>();
  return (
    <div
      className={cn(
        "w-full overflow-hidden rounded-lg border border-border",
        narrow ? "max-w-120" : "max-w-356",
      )}
    >
      <iframe
        title="Markdown"
        className="block h-72 w-full border-0"
        srcDoc={
          '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body></body></html>'
        }
        onLoad={({ currentTarget: iframe }) => {
          const doc = iframe.contentDocument;
          if (!doc) return;
          for (const style of iframe.ownerDocument.head.querySelectorAll(
            'style, link[rel="stylesheet"]',
          )) {
            doc.head.append(style.cloneNode(true));
          }
          setSurface({ iframe, body: doc.body });
        }}
      />
      {surface && createPortal(children, surface.body)}
      {surface && overlay(surface.iframe)}
    </div>
  );
}

const people = newMessagePeople.filter(({ id }) =>
  ["anna", "james", "mina"].includes(id),
);
const files = [
  { path: "docs/안내.md" },
  { path: "docs/일정.md" },
  { path: "docs/형식.md" },
];
const apps: AppMenuApp[] = [
  {
    ...calendarPlugin,
    description: "Your meetings and free time from your calendar.",
  },
  {
    ...crmPlugin,
    description: "Companies, deals, and notes kept as .company files.",
    searchable: true,
  },
];
const items = [
  {
    id: "hanbit",
    title: "한빛",
    description: "Active · Jinsu Choi",
    icon: companyIcon,
  },
  { id: "hanul", title: "한울", description: "Lead · Anna", icon: companyIcon },
];
const trigger = { member: "@", file: "[[", app: "$" };

type ExampleRequest = {
  id: string;
  rect: PluginInputRect;
  query: string;
  caret: number;
  searchFrom: number;
  app?: AppMenuApp;
};

function exampleHost() {
  return {
    events: new WeakSet<Event>(),
    receipts: new WeakMap<KeyboardEvent, symbol>(),
    observeKeys: true,
    delayDelivery: false,
    focused: true,
    readable: true,
    deliver: (_key?: string) => false,
    checked: [] as PluginPickerTarget[],
    results: [] as (string | null)[],
  };
}
const exampleHosts = new WeakMap<
  HTMLTextAreaElement,
  ReturnType<typeof exampleHost>
>();

function PickerExample({
  kind: initialKind,
  bottom,
  movable,
  scopeControls,
  emptyDefaults,
  missingHost,
}: {
  kind: keyof typeof trigger;
  bottom?: boolean;
  movable?: boolean;
  scopeControls?: boolean;
  emptyDefaults?: boolean;
  missingHost?: boolean;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<PluginPickerHandle>(null);
  const composing = useRef(false);
  const activeRequest = useRef<string | undefined>(undefined);
  const [model] = useState(exampleHost);
  const [request, setRequest] = useState<ExampleRequest>();
  const [placement, setPlacement] = useState<"main" | "drawer">("main");
  const [binding, setBinding] = useState("original");
  const kind = binding === "kind" ? "file" : initialKind;
  const documentKey = binding === "document" ? "docs/일정.md" : "docs/안내.md";
  const inputRangeKey =
    binding === "outside"
      ? null
      : binding === "range"
        ? "paragraph-2"
        : "paragraph-1";
  const prefix = trigger[kind];

  function update(input: HTMLTextAreaElement) {
    const caret = input.selectionStart ?? input.value.length;
    if (
      !input.value.startsWith(prefix) ||
      caret < prefix.length ||
      /\s/u.test(input.value.slice(prefix.length, caret))
    ) {
      activeRequest.current = undefined;
      setRequest(undefined);
      return;
    }
    const rect = input.getBoundingClientRect();
    const id = activeRequest.current ?? crypto.randomUUID();
    activeRequest.current = id;
    setRequest((previous) => {
      const searchFrom = previous?.searchFrom ?? prefix.length;
      return {
        ...previous,
        id,
        caret: previous?.caret ?? caret,
        searchFrom,
        rect,
        query: input.value.slice(searchFrom, caret),
      };
    });
  }

  function finish(id: string, markdown?: string, restore = false) {
    model.results.push(markdown ?? null);
    if (activeRequest.current !== id) return;
    activeRequest.current = undefined;
    const input = field.current;
    if (input && request && (markdown !== undefined || restore)) {
      if (markdown !== undefined) input.value = markdown;
      const caret = markdown?.length ?? request.caret;
      input.setSelectionRange(caret, caret);
    }
    setRequest(undefined);
  }

  function menuFor(current: ExampleRequest): PluginPickerMenu {
    const matches = (text: string) =>
      text.toLocaleLowerCase().includes(current.query.toLocaleLowerCase());
    if (kind === "member")
      return {
        kind,
        state: "ready",
        members: people.filter((person) => matches(person.name)),
        onSelect: (person) =>
          finish(current.id, `[@${person.name}](member://${person.id})`),
      };
    if (kind === "file")
      return {
        kind,
        state: "ready",
        files: files.filter((file) => matches(file.path)),
        onSelect: (file) =>
          finish(
            current.id,
            `[[${file.path.slice("docs/".length, -".md".length)}]]`,
          ),
      };
    return {
      kind,
      query: current.query,
      content: current.app
        ? {
            kind: "items",
            state: "ready",
            app: current.app,
            items: items.filter((item) => matches(item.title)),
          }
        : {
            kind: "apps",
            state: "ready",
            apps: apps.filter((app) => matches(app.displayName)),
          },
      onEnterApp: (app) =>
        setRequest({
          ...current,
          app,
          query: "",
          searchFrom: field.current?.selectionStart ?? prefix.length,
        }),
      onBack: () => {
        const input = field.current;
        if (!input) return;
        input.value = input.value.slice(0, current.searchFrom);
        setRequest({
          ...current,
          app: undefined,
          searchFrom: prefix.length,
          query: input.value.slice(prefix.length),
        });
      },
      onSelectApp: (app) =>
        finish(current.id, `[$${app.displayName}](app://${app.name})`),
      onSelectItem: (item) =>
        finish(current.id, `[${item.title}](plugin://crm/company/${item.id})`),
    };
  }

  return (
    <div
      className="flex flex-col items-start gap-2"
      onClickCapture={(event) => {
        // The Storybook pointer driver dispatches a synthetic click in the host document.
        if (
          event.target instanceof Element &&
          event.target.ownerDocument === event.currentTarget.ownerDocument &&
          event.target.closest('[data-slot="plugin-picker"] [role="option"]')
        )
          model.events.add(event.nativeEvent);
      }}
    >
      <ExampleFrame
        narrow={bottom || placement === "drawer"}
        overlay={(iframe) =>
          request && (
            <PluginPicker
              ref={picker}
              key={request.id}
              session={{
                requestId: request.id,
                iframe,
                frameKey: placement,
                documentKey,
                inputRangeKey,
                kind,
              }}
              host={{
                witnessedInput: (_session, event) =>
                  event.isTrusted || model.events.has(event),
                isFocusedSession: missingHost
                  ? undefined
                  : (opened) =>
                      model.focused &&
                      opened.requestId === activeRequest.current &&
                      opened.frameKey === placement &&
                      opened.documentKey === documentKey &&
                      opened.inputRangeKey === inputRangeKey &&
                      opened.kind === kind &&
                      iframe.ownerDocument.activeElement === iframe,
                canReadItem: missingHost
                  ? undefined
                  : (_session, target) => {
                      model.checked.push(target);
                      return model.readable;
                    },
              }}
              rect={request.rect}
              menu={menuFor(request)}
              onDismiss={(opened, reason) => {
                finish(opened.requestId, undefined, reason === "cancel");
              }}
            />
          )
        }
      >
        <div
          className={cn(
            "flex h-screen flex-col items-start bg-background p-6",
            bottom && "justify-end",
          )}
        >
          <textarea
            rows={1}
            ref={(node) => {
              field.current = node;
              if (node) exampleHosts.set(node, model);
            }}
            aria-label="Document text"
            placeholder={prefix}
            autoComplete="off"
            className="field-sizing-content min-w-4 max-w-full resize-none bg-transparent text-sm text-foreground outline-none"
            onInput={(event) => {
              if (!composing.current) update(event.currentTarget);
            }}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={(event) => {
              composing.current = false;
              update(event.currentTarget);
            }}
            onKeyDownCapture={(event) => {
              // Privileged input observer fixture; the message handler below only receives key fields.
              if (!request || !model.observeKeys || composing.current) return;
              model.events.add(event.nativeEvent);
              const receipt = picker.current?.observeHostKey(
                request.id,
                event.nativeEvent,
              );
              if (receipt) model.receipts.set(event.nativeEvent, receipt);
            }}
            onKeyDown={(event) => {
              const handle = picker.current;
              if (!handle || !request || composing.current) return;
              const {
                key,
                keyCode,
                isComposing,
                altKey,
                ctrlKey,
                metaKey,
                shiftKey,
              } = event.nativeEvent;
              const receipt = model.receipts.get(event.nativeEvent);
              const deliver = (forwarded = key) =>
                handle.handleKey(
                  request.id,
                  {
                    key: forwarded,
                    keyCode,
                    isComposing,
                    altKey,
                    ctrlKey,
                    metaKey,
                    shiftKey,
                  },
                  receipt,
                );
              if (model.delayDelivery) model.deliver = deliver;
              else if (deliver()) event.preventDefault();
            }}
          />
          {emptyDefaults && (
            <textarea
              aria-label="Next paragraph"
              rows={1}
              className="w-full resize-none bg-transparent text-sm outline-none"
            />
          )}
        </div>
      </ExampleFrame>
      {movable && (
        <NativeSelect
          aria-label="Host frame"
          size="sm"
          value={placement}
          onChange={(event) =>
            setPlacement(
              event.currentTarget.value === "drawer" ? "drawer" : "main",
            )
          }
        >
          <NativeSelectOption value="main">Main tab</NativeSelectOption>
          <NativeSelectOption value="drawer">Drawer tab</NativeSelectOption>
        </NativeSelect>
      )}
      {scopeControls && (
        <NativeSelect
          size="sm"
          aria-label="Picker binding"
          value={binding}
          onChange={(event) => setBinding(event.currentTarget.value)}
        >
          <NativeSelectOption value="original">
            Original input
          </NativeSelectOption>
          <NativeSelectOption value="document">
            Different document
          </NativeSelectOption>
          <NativeSelectOption value="range">
            Different input range
          </NativeSelectOption>
          <NativeSelectOption value="outside">
            Outside the input range
          </NativeSelectOption>
          <NativeSelectOption value="kind">
            Different search kind
          </NativeSelectOption>
        </NativeSelect>
      )}
    </div>
  );
}

function ContextMenuExample({ file }: { file?: boolean }) {
  const [point, setPoint] = useState<{ x: number; y: number }>();
  return (
    <ExampleFrame
      narrow={file}
      overlay={(iframe) =>
        point && (
          <PluginContextMenu
            iframe={iframe}
            point={point}
            frame={file ? "drawer" : "main"}
            target={
              file
                ? {
                    kind: "file",
                    path: "docs/일정.md",
                    source: "local",
                    client: "desktop",
                  }
                : { kind: "link" }
            }
            onDismiss={() => setPoint(undefined)}
          />
        )
      }
    >
      <div className="p-6">
        <Button
          variant="link"
          size="sm"
          onContextMenu={(event) => {
            event.preventDefault();
            event.currentTarget.focus();
            setPoint({ x: event.clientX, y: event.clientY });
          }}
        >
          {file ? "일정.md" : "CRM"}
        </Button>
      </div>
    </ExampleFrame>
  );
}

async function exampleDocument(canvas: HTMLElement) {
  return waitFor(() => {
    const iframe = canvas.querySelector("iframe");
    const doc = iframe?.contentDocument;
    if (!iframe || !doc?.body.firstElementChild)
      throw new Error("Waiting for the plugin screen");
    return { iframe, doc, host: within(canvas.ownerDocument.body) };
  });
}

async function startPicker(canvas: HTMLElement, value: string) {
  const example = await exampleDocument(canvas);
  const input = example.doc.querySelector("textarea");
  if (!input) throw new Error("Document input is missing");
  input.focus();
  await fireEvent.input(input, { target: { value } });
  const model = exampleHosts.get(input);
  if (!model) throw new Error("Picker host is missing");
  return { ...example, input, model };
}

async function expectAnnouncement(
  iframe: HTMLIFrameElement,
  input: HTMLTextAreaElement,
  text: string,
) {
  await waitFor(() => {
    const status = iframe.ownerDocument.querySelector(
      '[data-slot="plugin-picker"] [role="status"]',
    );
    expect(status).toHaveTextContent(text);
    expect(status).toHaveClass("sr-only");
    expect(iframe.ownerDocument.activeElement).toBe(iframe);
    expect(input.ownerDocument.activeElement).toBe(input);
    expect(input.ownerDocument.querySelector('[role="status"]')).toBeNull();
  });
}

export const MemberBelow: Story = {
  render: () => <PickerExample kind="member" />,
  play: async ({ canvasElement }) => {
    const { iframe, host, input } = await startPicker(canvasElement, "@");
    const james = await host.findByRole("option", { name: /James/ });
    await expectAnnouncement(iframe, input, "Anna, 1 of 3");
    await fireEvent.keyDown(input, { key: "ArrowDown" });
    await waitFor(() => {
      expect(james).toHaveAttribute("aria-selected", "true");
      const picker = james.closest('[data-slot="plugin-picker"]');
      expect(picker).toHaveAttribute("data-side", "bottom");
      const field = input.getBoundingClientRect();
      expect(picker?.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        iframe.getBoundingClientRect().top + field.bottom - 1,
      );
    });
    await expect(iframe.ownerDocument.activeElement).toBe(iframe);
    await expectAnnouncement(iframe, input, "James, 2 of 3");
    await expect(
      within(input.ownerDocument.body).queryByRole("listbox"),
    ).toBeNull();
    await userEvent.click(james);
    await expect(input).toHaveValue("[@James](member://james)");
    await expect(input.ownerDocument.activeElement).toBe(input);
    await fireEvent.input(input, { target: { value: "@An" } });
    await host.findByRole("option", { name: /Anna/ });
  },
};

export const FileAboveDuringComposition: Story = {
  render: () => <PickerExample kind="file" bottom />,
  play: async ({ canvasElement }) => {
    const { iframe, host, input } = await startPicker(canvasElement, "[[");
    const row = await host.findByRole("option", { name: /안내\.md/ });
    await expectAnnouncement(iframe, input, "안내.md, 1 of 3");
    await waitFor(() => {
      const picker = row.closest('[data-slot="plugin-picker"]');
      expect(picker).toHaveAttribute("data-side", "top");
      expect(picker?.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        iframe.getBoundingClientRect().top +
          input.getBoundingClientRect().top +
          1,
      );
    });
    await fireEvent.compositionStart(input);
    await fireEvent.input(input, {
      target: { value: "[[일정" },
      isComposing: true,
    });
    await fireEvent.keyDown(input, {
      key: "Enter",
      isComposing: true,
      keyCode: 229,
    });
    await expect(row).toBeVisible();
    await expect(input).toHaveValue("[[일정");
    await fireEvent.compositionEnd(input, { data: "일정" });
    await host.findByRole("option", { name: /일정\.md/ });
    await expectAnnouncement(iframe, input, "일정.md, 1 of 1");
    await expect(host.queryByRole("option", { name: /안내\.md/ })).toBeNull();
    await fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    await expect(input).toHaveValue("[[일정");
    await fireEvent.keyDown(input, { key: "Enter" });
    await expect(input).toHaveValue("[[일정]]");
    await expect(input.ownerDocument.activeElement).toBe(input);
    await fireEvent.input(input, { target: { value: "[[일정" } });
    await host.findByRole("option", { name: /일정\.md/ });
  },
};

export const AppItemNavigation: Story = {
  render: () => <PickerExample kind="app" />,
  play: async ({ canvasElement }) => {
    const { iframe, host, input } = await startPicker(canvasElement, "$");
    await host.findByRole("option", { name: /Calendar/ });
    await expectAnnouncement(iframe, input, "Calendar, 1 of 2");
    await fireEvent.keyDown(input, { key: "ArrowDown" });
    await expectAnnouncement(iframe, input, "CRM, 2 of 2");
    await fireEvent.keyDown(input, { key: "ArrowRight" });
    await host.findByRole("option", { name: /한빛/ });
    await expectAnnouncement(iframe, input, "한빛, 1 of 2");
    await fireEvent.keyDown(input, { key: "Backspace" });
    await userEvent.click(
      await host.findByRole("button", { name: "Search CRM" }),
    );
    await expect(input.ownerDocument.activeElement).toBe(input);
    await fireEvent.keyDown(input, { key: "ArrowLeft" });
    await userEvent.click(
      await host.findByRole("button", { name: "Search CRM" }),
    );
    await host.findByRole("option", { name: /한빛/ });
    await fireEvent.keyDown(input, { key: "Tab" });
    await expect(input).toHaveValue("[한빛](plugin://crm/company/hanbit)");
    await fireEvent.input(input, { target: { value: "$" } });
    await userEvent.click(
      await host.findByRole("button", { name: "Search CRM" }),
    );
    await host.findByRole("option", { name: /한빛/ });
  },
};

export const DismissAndChangeFrame: Story = {
  render: () => <PickerExample kind="member" movable />,
  play: async ({ canvasElement }) => {
    const { iframe, host, input } = await startPicker(canvasElement, "@");
    await host.findByRole("option", { name: /Anna/ });
    await expect(
      await fireEvent.keyDown(input, { key: "Escape", shiftKey: true }),
    ).toBe(true);
    await expect(
      await fireEvent.keyDown(input, { key: "b", metaKey: true }),
    ).toBe(true);
    await fireEvent.input(input, { target: { value: "@An" } });
    await fireEvent.keyDown(input, { key: "Escape" });
    await expect(host.queryByRole("listbox")).toBeNull();
    await expect(input).toHaveValue("@An");
    await expect(input.selectionStart).toBe(1);
    await fireEvent.input(input, { target: { value: "@" } });
    await host.findByRole("option", { name: /James/ });
    const placement = host.getByRole("combobox", { name: "Host frame" });
    placement.focus();
    await waitFor(() => expect(host.queryByRole("listbox")).toBeNull());
    input.focus();
    await expect(host.queryByRole("listbox")).toBeNull();
    await fireEvent.input(input, { target: { value: "@A" } });
    await host.findByRole("option", { name: /Anna/ });
    // A host layout change while the editor still has focus.
    await fireEvent.change(placement, { target: { value: "drawer" } });
    await waitFor(() => expect(host.queryByRole("listbox")).toBeNull());
    await expect(iframe.ownerDocument.activeElement).toBe(iframe);
  },
};

export const ConfirmationCannotBeReplayed: Story = {
  render: () => <PickerExample kind="member" />,
  play: async ({ canvasElement }) => {
    const { host, input, model } = await startPicker(canvasElement, "@An");
    await host.findByRole("option", { name: /Anna/ });
    model.observeKeys = false;
    await expect(await fireEvent.keyDown(input, { key: "Enter" })).toBe(true);
    await expect(model.results).toEqual([]);
    await expect(model.checked).toEqual([]);

    model.observeKeys = true;
    model.delayDelivery = true;
    await fireEvent.keyDown(input, { key: "Enter" });
    const first = model.deliver;
    await expect(first("Tab")).toBe(false);
    await expect(first()).toBe(false);
    await expect(model.results).toEqual([]);

    await fireEvent.keyDown(input, { key: "Tab" });
    const second = model.deliver;
    await expect(second()).toBe(true);
    await expect(second()).toBe(false);
    await expect(input).toHaveValue("[@Anna](member://anna)");
    await fireEvent.input(input, { target: { value: "@J" } });
    await host.findByRole("option", { name: /James/ });
    await expect(second()).toBe(false);
    await expect(model.results).toEqual(["[@Anna](member://anna)"]);
  },
};

export const RevalidateBeforeSelection: Story = {
  render: () => <PickerExample kind="member" />,
  play: async ({ canvasElement }) => {
    const { host, input, model } = await startPicker(canvasElement, "@An");
    await host.findByRole("option", { name: /Anna/ });
    model.delayDelivery = true;
    await fireEvent.keyDown(input, { key: "Enter" });
    model.readable = false;
    model.deliver();
    await waitFor(() => expect(host.queryByRole("listbox")).toBeNull());
    await expect(model.checked).toEqual([{ kind: "member", id: "anna" }]);
    await expect(input).toHaveValue("@An");

    await fireEvent.input(input, { target: { value: "@J" } });
    await userEvent.click(await host.findByRole("option", { name: /James/ }));
    await expect(model.checked.at(-1)).toEqual({ kind: "member", id: "james" });
    await expect(input).toHaveValue("@J");

    model.readable = true;
    await fireEvent.input(input, { target: { value: "@An" } });
    await host.findByRole("option", { name: /Anna/ });
    await fireEvent.keyDown(input, { key: "Tab" });
    model.focused = false;
    model.deliver();
    await waitFor(() => expect(host.queryByRole("listbox")).toBeNull());
    await expect(model.results).toEqual([null, null, null]);
    await expect(input).toHaveValue("@An");
  },
};

export const MissingAuthorization: Story = {
  render: () => <PickerExample kind="file" missingHost />,
  play: async ({ canvasElement }) => {
    const { host, input, model } = await startPicker(canvasElement, "[[일정");
    await host.findByRole("option", { name: /일정\.md/ });
    await fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(host.queryByRole("listbox")).toBeNull());
    await expect(model.results).toEqual([null]);
    await expect(input).toHaveValue("[[일정");
  },
};

export const ChangedBindingDiscardsSelection: Story = {
  render: () => <PickerExample kind="member" movable scopeControls />,
  play: async ({ canvasElement }) => {
    const { iframe, host, input, model } = await startPicker(
      canvasElement,
      "@An",
    );
    const binding = host.getByRole("combobox", { name: "Picker binding" });
    const placement = host.getByRole("combobox", { name: "Host frame" });
    model.delayDelivery = true;
    for (const change of ["drawer", "document", "range", "outside", "kind"]) {
      await fireEvent.input(input, { target: { value: "@An" } });
      await host.findByRole("option", { name: /Anna/ });
      await fireEvent.keyDown(input, { key: "Enter" });
      const control = change === "drawer" ? placement : binding;
      await fireEvent.change(control, { target: { value: change } });
      await waitFor(() => expect(host.queryByRole("listbox")).toBeNull());
      await expect(model.deliver()).toBe(false);
      await expect(input).toHaveValue("@An");
      await expect(iframe.ownerDocument.activeElement).toBe(iframe);
      await fireEvent.change(control, {
        target: { value: change === "drawer" ? "main" : "original" },
      });
    }
    await expect(model.results).toEqual([null, null, null, null, null]);
    await expect(model.checked).toEqual([]);

    await fireEvent.input(input, { target: { value: "@An" } });
    await host.findByRole("option", { name: /Anna/ });
    await fireEvent.keyDown(input, { key: "Enter" });
    await fireEvent.input(input, { target: { value: "@J" } });
    await expectAnnouncement(iframe, input, "James, 1 of 1");
    await expect(model.deliver()).toBe(false);
    await expect(model.checked).toEqual([]);
  },
};

export const EmptyMenuKeepsEditorDefaults: Story = {
  render: () => <PickerExample kind="member" emptyDefaults />,
  play: async ({ canvasElement }) => {
    const { host, input, doc, model } = await startPicker(canvasElement, "@");
    await host.findByRole("option", { name: /Anna/ });
    const keyboard = userEvent.setup({ document: doc });
    await fireEvent.input(input, { target: { value: "@zz" } });
    await host.findByText("No people found");
    for (const key of ["ArrowUp", "ArrowDown"]) {
      await expect(await fireEvent.keyDown(input, { key })).toBe(true);
    }
    await keyboard.keyboard("{Enter}");
    await expect(host.queryByRole("listbox")).toBeNull();
    await expect(input).toHaveValue("@zz\n");

    await fireEvent.input(input, { target: { value: "@zz" } });
    await host.findByText("No people found");
    await keyboard.tab();
    await expect(host.queryByRole("listbox")).toBeNull();
    await expect(
      within(doc.body).getByRole("textbox", { name: "Next paragraph" }),
    ).toHaveFocus();
    await expect(model.results).toEqual([null, null]);
    await expect(model.checked).toEqual([]);
  },
};

async function rightClick(canvas: HTMLElement, name: string) {
  const { iframe, host, doc } = await exampleDocument(canvas);
  const target = within(doc.body).getByRole("button", { name });
  const rect = target.getBoundingClientRect();
  await fireEvent.contextMenu(target, {
    clientX: rect.left + rect.width / 2,
    clientY: rect.bottom,
  });
  const open = await host.findByRole("menuitem", { name: "Open" });
  const menu = open.closest('[role="menu"]');
  if (!menu) throw new Error("Context menu is missing");
  const x = iframe.getBoundingClientRect().left + rect.left + rect.width / 2;
  await waitFor(() => {
    const bounds = menu.getBoundingClientRect();
    expect(
      Math.min(Math.abs(bounds.left - x), Math.abs(bounds.right - x)),
    ).toBeLessThanOrEqual(2);
  });
  return host;
}

export const LinkContextMenu: Story = {
  render: () => <ContextMenuExample />,
  play: async ({ canvasElement }) => {
    const host = await rightClick(canvasElement, "CRM");
    (await host.findByRole("menuitem", { name: /^Open in$/ })).focus();
    await userEvent.keyboard("{ArrowRight}");
    await expect(
      await host.findByRole("menuitem", { name: /^Drawer$/ }),
    ).toBeVisible();
    await userEvent.keyboard("{ArrowLeft}");
    await expect(
      host.queryByRole("menuitem", { name: "Copy path" }),
    ).toBeNull();
  },
};

export const FileContextMenuInDrawer: Story = {
  render: () => <ContextMenuExample file />,
  play: async ({ canvasElement }) => {
    const host = await rightClick(canvasElement, "일정.md");
    await expect(
      host.getByRole("menuitem", { name: "Open comments" }),
    ).toBeVisible();
    await expect(
      host.getByRole("menuitem", { name: "Copy path" }),
    ).toBeVisible();
    (await host.findByRole("menuitem", { name: /^Open in$/ })).focus();
    await userEvent.keyboard("{ArrowRight}");
    await host.findByRole("menuitem", { name: /^Split view$/ });
    await expect(host.queryByRole("menuitem", { name: /^Drawer$/ })).toBeNull();
  },
};
