import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

test("plugin file output", async (t) => {
  const dom = new JSDOM("<!doctype html><body></body>", {
    url: "http://localhost",
    pretendToBeVisual: true,
  });
  for (const key of [
    "window",
    "document",
    "Element",
    "HTMLElement",
    "HTMLButtonElement",
    "HTMLInputElement",
    "Node",
    "ShadowRoot",
    "MutationObserver",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "getComputedStyle",
  ])
    globalThis[key] = dom.window[key];
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    appType: "custom",
  });
  t.after(async () => {
    await vite.close();
    dom.window.close();
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  const { act } = await import("react");
  const { presentOutput } = await vite.ssrLoadModule(
    "/src/features/plugins/file-output.tsx",
  );
  const { deferInlineData } = await vite.ssrLoadModule(
    "@work-system/protocol/plugin-inline-data",
  );
  await t.test(
    "preview data is read in bounded pieces from this document alone",
    () => {
      const first = "A".repeat(1024 * 1024);
      const block = (data) =>
        `<script type="application/octet-stream" id="payload" data-work-system-defer="sample">${data}</script>`;
      const full = deferInlineData(
        `<h1>Document</h1>${block(first + "YQ==")}<p>Rest</p>`,
      );
      assert.equal(
        full.html,
        '<h1>Document</h1><script type="application/octet-stream" id="payload" data-work-system-defer="sample" data-work-system-deferred="true"></script><p>Rest</p>',
      );
      assert.deepEqual(full.read({ name: "sample", offset: 0 }), {
        part: first,
        length: first.length + 4,
      });
      assert.deepEqual(full.read({ name: "sample", offset: first.length }), {
        part: "YQ==",
        length: first.length + 4,
      });
      for (const offset of [1, -1, 0.5, first.length * 2])
        assert.equal(full.read({ name: "sample", offset }), undefined);
      assert.equal(full.read({ name: "unknown", offset: 0 }), undefined);
      for (const html of [
        block("YQ=="),
        block(`${first}<span>`),
        block(first).replace("octet-stream", "javascript"),
        block(first).replace("data-work-system-defer", "data-other"),
      ]) {
        const untouched = deferInlineData(html);
        assert.equal(untouched.html, html);
        assert.equal(untouched.read({ name: "sample", offset: 0 }), undefined);
      }
    },
  );
  const { fileMenuSchema, useFileCommands } = await vite.ssrLoadModule(
    "/src/features/plugins/file-menu.tsx",
  );
  await t.test(
    "shape menus accept display hints without binding guest keys",
    () => {
      const rows = [
        ["Rectangle", "rectangleHorizontal", "R"],
        ["Line", "slash", "L"],
        ["Arrow", "moveUpRight", "⇧L"],
        ["Ellipse", "circle", "O"],
        ["Polygon", "triangle"],
        ["Star", "star"],
      ].map(([label, icon, shortcut], index) => ({
        id: label.toLowerCase(),
        label,
        icon,
        shortcut,
        placement: "center",
        menu: "Rectangle",
        menuIcon: index === 0 ? "rectangleHorizontal" : undefined,
        presentation: "icon",
        checked: index === 0,
      }));
      const menu = { revision: 1, copy: false, print: false, printing: false };
      assert.ok(fileMenuSchema.safeParse({ ...menu, items: rows }).success);
      const accepts = (shortcut) =>
        fileMenuSchema.safeParse({ ...menu, items: [{ ...rows[0], shortcut }] })
          .success;
      for (const hint of [
        ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ",
        "⇧L",
        "⌘9",
        "⌥⇧R",
        "⌘↩",
        "⌘+",
      ])
        assert.equal(accepts(hint), true, hint);
      for (const hint of [
        "",
        "a",
        "Z ",
        " A",
        "A\n",
        "AB",
        "9",
        "+",
        "−",
        "=",
        "[",
        "]",
        "↩",
        "⌘",
        "⇧a",
        "Alt+L",
        "Ａ",
        "Å",
        "가",
      ])
        assert.equal(accepts(hint), false, hint);
      assert.equal(
        fileMenuSchema.safeParse({
          ...menu,
          items: [{ ...rows[0], keyBinding: "R" }],
        }).success,
        false,
      );
    },
  );
  const sizes = Array.from({ length: 80 }, (_, index) => {
    const column = (index % 10) + 1;
    const row = Math.floor(index / 10) + 1;
    return {
      id: `size.${column}.${row}`,
      label: `${column}x${row} area`,
      placement: "toolbar",
      menu: "Create",
      menuIcon: index === 0 ? "plus" : undefined,
      menuPath: [{ label: "Area", icon: "grid3x3" }],
      menuCell: { column, row },
    };
  });
  await t.test(
    "dimension menus require one complete bounded rectangle of fixed commands",
    () => {
      const valid = (items) =>
        fileMenuSchema.safeParse({
          revision: 3,
          copy: true,
          print: false,
          printing: false,
          items,
        }).success;
      assert.equal(valid(sizes), true);
      assert.equal(
        valid(
          sizes.filter(
            ({ menuCell }) => menuCell.column <= 3 && menuCell.row <= 4,
          ),
        ),
        true,
      );
      assert.equal(valid(sizes.slice(1)), false);
      assert.equal(valid(sizes.slice(0, -1)), false);
      assert.equal(valid(sizes.toReversed()), false);
      const first = sizes[0];
      for (const change of [
        { menuCell: { column: 2, row: 1 } },
        { menuCell: { column: 0, row: 1 } },
        { menuCell: { column: 1, row: 0 } },
        { menuCell: { column: 1, row: 1.5 } },
        { menuCell: { column: 1, row: 1, params: {} } },
        { icon: "plus" },
        { shortcut: "⌘P" },
        { menuRow: "icons" },
        { swatch: "none" },
        { menu: undefined },
      ])
        assert.equal(
          valid([{ ...first, ...change }, ...sizes.slice(1)]),
          false,
        );
      assert.equal(
        valid([
          ...sizes,
          { ...first, id: "nine", menuCell: { column: 1, row: 9 } },
        ]),
        false,
      );
      assert.equal(
        valid([
          ...sizes.slice(0, 10),
          { ...first, id: "eleven", menuCell: { column: 11, row: 1 } },
        ]),
        false,
      );
      const split = { ...first, id: "other", menuCell: undefined };
      assert.equal(
        valid([...sizes.slice(0, 10), split, ...sizes.slice(10)]),
        false,
      );
      assert.equal(valid([...sizes, { ...split, swatch: "none" }]), false);
    },
  );
  await t.test(
    "a view can only contribute unique, non-reserved document commands",
    () => {
      const menu = { revision: 1, copy: true, print: false, printing: false };
      const item = {
        id: "add",
        label: "Row",
        placement: "toolbar",
        menu: "Insert",
        icon: "plus",
      };
      const valid = (...items) =>
        fileMenuSchema.safeParse({ ...menu, items }).success;
      assert.equal(
        valid(item, {
          id: "overview",
          label: "Summary",
          presentation: "label",
        }),
        true,
      );
      assert.equal(valid(item, item), false);
      const captioned = { ...item, menuCaption: "Saved here" };
      const second = { ...item, id: "other" };
      assert.equal(valid(captioned, second), true);
      assert.equal(valid(second, captioned), false);
      for (const icon of [
        "square",
        "chevronLeft",
        "chevronRight",
        "penLine",
        "rotateCwSquare",
        "archiveRestore",
        "command",
        "folderOpen",
        "panelBottom",
        "workflow",
        "layoutPanelTop",
        "unlinkChain",
      ])
        assert.equal(valid({ ...captioned, icon }), true);
      for (const change of [
        { menuCaption: "Broken\nline" },
        { menuCaption: "x".repeat(81) },
        { menuCaption: "Copy link" },
        { menuCaption: "Orphan", menu: undefined },
        { menuCaption: "Export", group: "export" },
        { menu: "Open in" },
        { label: "Split right" },
        { label: "New tab" },
        { id: ":save" },
        { label: "Print…" },
        { label: "Save a copy..." },
        { label: "Copy path" },
        { label: "Bad\nline" },
        { icon: "unknown" },
        { html: "<button></button>" },
      ])
        assert.equal(valid({ ...item, ...change }), false);
      assert.equal(
        valid(
          ...Array.from({ length: 257 }, (_, i) => ({
            ...item,
            id: `cmd-${i}`,
          })),
        ),
        false,
      );
    },
  );
  await t.test(
    "nested choices keep the flat limit and cannot supply commands, styles or ambiguous parents",
    () => {
      const part = { label: "Fill", icon: "paintBucket" };
      const chip = {
        id: "a",
        menu: "Format",
        menuPath: [part],
        label: "Red",
        swatch: "#FF0000",
        swatchGroup: "Theme",
      };
      const plain = { id: "flat", menu: "Format", label: "Style" };
      const valid = (...items) =>
        fileMenuSchema.safeParse({
          revision: 1,
          copy: false,
          print: false,
          printing: false,
          items,
        }).success;
      const other = { ...chip, id: "b" };
      assert.equal(valid(chip, other, plain), true);
      assert.equal(valid(chip, plain, other), false);
      assert.equal(
        valid(chip, { ...other, menuPath: [{ ...part, icon: "bold" }] }),
        false,
      );
      assert.equal(valid(chip, { ...plain, menuValue: "44%" }), false);
      assert.equal(valid({ ...plain, menuRow: "icons", icon: "bold" }), true);
      assert.equal(valid({ ...plain, menuRow: "icons" }), false);
      assert.equal(valid({ ...plain, menuPath: [part, part] }), true);
      for (const change of [
        { menu: undefined },
        { group: "export" },
        { menuPath: [] },
        { menuPath: [part, part, part] },
        { menuPath: [{ ...part, label: "Print…" }] },
        { menuPath: [{ ...part, label: "x".repeat(33) }] },
        { menuPath: [{ ...part, command: "write" }] },
        { menuPath: [{ ...part, icon: "other" }] },
        { menuPath: [{ ...part, label: "Hidden\nline" }] },
        { swatchGroup: "Open with" },
        { swatch: "none" },
        { swatch: "#333" },
        { swatch: undefined },
        { swatch: "#fff00000" },
        { swatch: "url(https://invalid)" },
        { icon: "bold" },
        { menuRow: "icons" },
        { shortcut: "⌘S" },
        { value: 1 },
        { style: {} },
        { children: [plain] },
        { menuValue: "40%" },
      ])
        assert.equal(valid({ ...chip, ...change }), false);
      const limit = Array.from({ length: 256 }, (_, i) => ({
        ...chip,
        id: `color.${i}`,
      }));
      assert.equal(valid(...limit), true);
      assert.equal(valid(...limit, plain), false);
    },
  );
  await t.test(
    "navigation reuses validated menu fields without allowing export or numeric injection",
    () => {
      const item = {
        id: "part",
        label: "First",
        menu: "Parts",
        placement: "center",
        counter: { current: 1, total: 3 },
        menuValue: "Summer",
      };
      const valid = (change) =>
        fileMenuSchema.safeParse({
          revision: 1,
          copy: false,
          print: false,
          printing: false,
          items: [{ ...item, ...change }],
        }).success;
      assert.equal(valid({}), true);
      assert.equal(valid({ counter: undefined, menuValue: "125%" }), true);
      assert.equal(valid({ menu: undefined, menuValue: undefined }), true);
      for (const change of [
        { placement: "toolbar" },
        { menu: undefined },
        { counter: { current: 4, total: 3 } },
        { group: "export" },
        { menuValue: "bad\nvalue" },
        { menuValue: "a".repeat(33) },
        { counter: undefined },
        { menuIcon: "arbitrary" },
      ])
        assert.equal(valid(change), false);
    },
  );

  await t.test(
    "the single file header routes live navigation, command groups, counters and overflow",
    async (t) => {
      const { createElement: h } = await import("react");
      const { createRoot } = await import("react-dom/client");
      const { FileTabHeader } = await vite.ssrLoadModule(
        "@work-system/ui/patterns/files/file-tab-header",
      );
      const { TooltipProvider } = await vite.ssrLoadModule(
        "@work-system/ui/components/ui/tooltip",
      );
      const node = document.createElement("section");
      document.body.append(node);
      const root = createRoot(node);
      let width = 1118;
      const observers = new Set();
      const previous = globalThis.ResizeObserver;
      globalThis.ResizeObserver = class {
        constructor(fn) {
          this.measure = fn;
        }
        observe() {
          observers.add(this.measure);
        }
        disconnect() {
          observers.delete(this.measure);
        }
      };
      window.ResizeObserver = globalThis.ResizeObserver;
      t.mock.method(
        window.HTMLCanvasElement.prototype,
        "getContext",
        () => null,
      );
      t.mock.getter(window.Element.prototype, "clientWidth", function () {
        return this === document.documentElement || this.tagName === "HEADER"
          ? width
          : 0;
      });
      t.mock.getter(window.Element.prototype, "clientHeight", function () {
        return this === document.documentElement ? 856 : 0;
      });
      t.after(async () => {
        await act(async () => root.unmount());
        node.remove();
        globalThis.ResizeObserver = previous;
        delete window.ResizeObserver;
      });
      const calls = [];
      function Screen({ data }) {
        const tools = useFileCommands(
          { viewId: "sample", data, invoke: (...args) => calls.push(args) },
          true,
        );
        return h(FileTabHeader, {
          ...tools,
          layout: "wide",
          projectName: "Work",
          path: "a/b/Long file.txt",
          branch: "test",
          source: "local",
          client: "desktop",
          commentCount: 2,
          hasCurrentIssue: false,
        });
      }
      async function render(items) {
        const data = fileMenuSchema.parse({
          revision: 1,
          copy: false,
          print: false,
          printing: false,
          items,
        });
        await act(async () =>
          root.render(h(TooltipProvider, { delay: 0 }, h(Screen, { data }))),
        );
      }
      const center = () => node.querySelector('[data-slot="file-center"]');
      const bar = () => node.querySelector('[data-slot="file-tools"]');
      const base = { placement: "center", presentation: "icon" };
      const back = {
        ...base,
        id: "b",
        label: "Earlier",
        icon: "previous",
        disabled: true,
      };
      const picker = {
        placement: "center",
        id: "v",
        label: "Part",
        menu: "Parts",
        menuValue: "Coast",
        counter: { current: 1, total: 2 },
      };
      const next = { ...base, id: "n", label: "Later", icon: "next" };
      const undo = {
        placement: "toolbar",
        id: "u",
        label: "Undo",
        icon: "undo",
      };
      const row = {
        placement: "toolbar",
        id: "i",
        label: "Row above",
        menu: "Insert",
        menuIcon: "plus",
        icon: "betweenHorizontalStart",
        separator: true,
      };
      const primary = [back, picker, next, undo, row];
      await render(primary);
      assert.equal(node.querySelectorAll("header").length, 1);
      assert.equal(center().textContent, "Coast1/2");
      assert.equal(center().querySelector("input"), null);
      assert.equal(
        center().querySelector('button[aria-label="Earlier"]').disabled,
        true,
      );
      await act(async () =>
        center().querySelector('button[aria-label="Later"]').click(),
      );
      assert.deepEqual(calls, [["n"]]);
      assert.equal(bar().querySelectorAll("span.border-l").length, 2);
      assert.ok(bar().querySelector("button[aria-label=Insert] .lucide-plus"));
      const { userEvent } = await import("@testing-library/user-event");
      const user = userEvent.setup({ document });
      await render([
        { ...row, menuCaption: "Saved here" },
        {
          ...row,
          id: "plain",
          label: "No icon",
          icon: undefined,
          menuIcon: undefined,
          shortcut: "⌘K",
        },
        {
          ...row,
          id: "draw",
          label: "Draw",
          icon: "penLine",
          menuIcon: undefined,
          separator: false,
        },
      ]);
      await act(async () => {
        bar().querySelector("button[aria-label=Insert]").focus();
        await user.keyboard("{ArrowDown}");
      });
      const openMenu = document.querySelector('[role="menu"]');
      assert.ok(openMenu);
      assert.equal(
        openMenu.querySelector("[data-slot=dropdown-menu-label]")?.textContent,
        "Saved here",
      );
      const rows = [...openMenu.querySelectorAll('[role="menuitem"]')];
      assert.equal(rows.length, 3);
      assert.equal(openMenu.querySelectorAll("[role=separator]").length, 1);
      assert.ok(rows[0].querySelector(".lucide-between-horizontal-start"));
      assert.equal(rows[1].querySelector("svg"), null);
      assert.equal(rows[1].textContent, "No icon⌘K");
      assert.ok(rows[2].querySelector(".lucide-pen-line"));
      await act(async () => user.click(rows[1]));
      assert.deepEqual(calls.pop(), ["plain"]);
      const key = async (value) => act(async () => user.keyboard(value));
      const menus = () => [...document.querySelectorAll('[role="menu"]')];
      const activeMenu = () => menus().at(-1);
      const openButton = async (label) => {
        await act(async () => {
          node.querySelector(`button[aria-label="${label}"]`).focus();
          await user.keyboard("{ArrowDown}");
        });
      };
      const submenu = async (label) => {
        const trigger = [
          ...activeMenu().querySelectorAll(
            '[data-slot="dropdown-menu-sub-trigger"]',
          ),
        ].find((entry) => entry.textContent === label);
        assert.ok(trigger, `Missing submenu ${label}`);
        const count = menus().length;
        await act(async () => {
          trigger.focus();
          await user.keyboard("{ArrowRight}");
        });
        assert.equal(menus().length, count + 1);
        return activeMenu();
      };
      const rootMenu = { placement: "toolbar", menu: "Styles" };
      const fill = {
        ...rootMenu,
        menuPath: [{ label: "Tint", icon: "paintBucket", separator: true }],
      };
      const swatches = Array.from({ length: 70 }, (_, i) => ({
        ...fill,
        id: `tint.${i}`,
        label: `Color ${i}`,
        swatch: i % 2 ? "#0066ff" : "#111111",
        swatchGroup: i < 60 ? "Theme" : "Standard",
        separator: i === 0,
        checked: i === 4,
        disabled: i === 2,
      }));
      const nested = [
        {
          ...rootMenu,
          id: "strong",
          label: "Strong",
          menuIcon: "letterText",
          icon: "bold",
          menuRow: "icons",
          shortcut: "⌘B",
          checked: true,
        },
        {
          ...rootMenu,
          id: "em",
          label: "Emphasis",
          icon: "italic",
          menuRow: "icons",
        },
        {
          ...fill,
          id: "clear",
          label: "Clear",
          swatch: "none",
          checked: false,
        },
        ...swatches,
        {
          ...fill,
          id: "custom",
          label: "Custom…",
          icon: "palette",
          separator: true,
        },
        {
          ...rootMenu,
          id: "extra",
          label: "Diagram",
          icon: "workflow",
          menuPath: [
            { label: "Shapes", icon: "layoutPanelTop" },
            { label: "Recent", icon: "history" },
          ],
        },
      ];
      // A checked tool controls the trigger even when its siblings are pickers.
      // The choices inside those pickers must never select the tool themselves.
      const tool = {
        ...rootMenu,
        id: "tool",
        label: "Tool",
        menuIcon: "pen",
        icon: "pen",
      };
      const choices = [
        ...nested,
        {
          ...rootMenu,
          id: "shade",
          label: "Shade",
          swatch: "#336699",
          checked: true,
        },
        {
          ...rootMenu,
          id: "leaf",
          label: "Choice",
          checked: true,
          menuPath: [{ label: "Options", icon: "settings" }],
        },
        {
          ...rootMenu,
          id: "cell",
          label: "1x1",
          checked: true,
          menuCell: { column: 1, row: 1 },
          menuPath: [{ label: "Size", icon: "grid3x3" }],
        },
      ];
      for (const checked of [true, false, undefined]) {
        await render([{ ...tool, checked }, ...choices]);
        const trigger = bar().querySelector('button[aria-label="Styles"]');
        assert.equal(
          trigger.getAttribute("aria-pressed"),
          checked === undefined ? null : String(checked),
        );
        assert.equal(trigger.classList.contains("bg-accent"), checked === true);
        assert.equal(trigger.classList.contains("ring-1"), checked === true);
      }
      await render([...choices, { ...tool, checked: true }]);
      assert.equal(
        bar().querySelector("button").getAttribute("aria-pressed"),
        "true",
      );
      await render([
        {
          ...base,
          id: "scale",
          label: "Scale",
          menu: "Sizes",
          menuValue: "100%",
          checked: true,
        },
      ]);
      assert.equal(
        center().querySelector("button").getAttribute("aria-pressed"),
        null,
      );
      assert.deepEqual(calls, [["n"]]);
      await render(nested);
      assert.ok(bar().querySelector(".lucide-letter-text"));
      assert.equal(
        bar().querySelector("button").getAttribute("aria-pressed"),
        null,
      );
      await openButton("Styles");
      assert.equal(activeMenu().querySelectorAll("[role=separator]").length, 1);
      const strong = activeMenu().querySelector('[aria-label="Strong"]');
      assert.ok(strong.querySelector(".lucide-bold"));
      assert.equal(strong.getAttribute("aria-checked"), "true");
      // Provide the dimensions jsdom lacks, leaving tooltip collision handling
      // and alignment to the real positioner.
      t.mock.getter(window.HTMLElement.prototype, "offsetWidth", function () {
        return this.firstElementChild?.role === "tooltip" ? 77 : 0;
      });
      t.mock.getter(window.HTMLElement.prototype, "offsetHeight", function () {
        return this.firstElementChild?.role === "tooltip" ? 32 : 0;
      });
      let left = 816;
      t.mock.method(
        activeMenu(),
        "getBoundingClientRect",
        () => new window.DOMRect(left, 44, 224, 250),
      );
      t.mock.method(
        strong,
        "getBoundingClientRect",
        () => new window.DOMRect(left + 6, 48, 28, 28),
      );
      await act(async () => user.hover(strong));
      const hint = () =>
        document.getElementById(strong.getAttribute("aria-describedby"));
      assert.equal(hint().textContent, "Strong⌘B");
      assert.equal(hint().dataset.side, "left");
      assert.equal(hint().dataset.align, "center");
      assert.equal(
        hint().parentElement.style.transform,
        "translate(735px, 46px)",
      );
      await act(async () => user.unhover(strong));
      left = 8;
      await act(async () => user.hover(strong));
      assert.equal(hint().dataset.side, "right");
      assert.equal(hint().dataset.align, "center");
      assert.equal(
        hint().parentElement.style.transform,
        "translate(236px, 46px)",
      );
      await key("{ArrowRight}");
      assert.equal(
        document.activeElement.getAttribute("aria-label"),
        "Emphasis",
      );
      await key("{Enter}");
      assert.deepEqual(calls.pop(), ["em"]);
      await openButton("Styles");
      const colors = await submenu("Tint");
      assert.ok(colors.classList.contains("w-64"));
      assert.deepEqual(
        [...colors.querySelectorAll("[data-slot=dropdown-menu-label]")].map(
          (x) => x.textContent,
        ),
        ["Theme", "Standard"],
      );
      assert.equal(colors.querySelectorAll("[role=separator]").length, 2);
      const chips = colors.querySelectorAll("[title^=Color]");
      assert.equal(chips.length, 70);
      assert.equal(chips[4].getAttribute("aria-checked"), "true");
      assert.equal(chips[6].getAttribute("aria-checked"), "false");
      assert.equal(chips[2].getAttribute("aria-disabled"), "true");
      assert.equal(chips[1].style.backgroundColor, "rgb(0, 102, 255)");
      await act(async () => {
        await user.hover(chips[4]);
        chips[2].click();
      });
      assert.deepEqual(calls, [["n"]]);
      await act(async () => chips[54].focus());
      await key("{ArrowDown}");
      assert.equal(document.activeElement.getAttribute("title"), "Color 64");
      await key("{ArrowDown}");
      assert.equal(document.activeElement.textContent, "Custom…");
      await act(async () => chips[4].focus());
      await key("{ArrowUp}");
      assert.equal(document.activeElement.textContent, "Clear");
      await act(async () => chips[4].focus());
      await key("{ArrowDown}{ArrowRight}");
      assert.equal(document.activeElement, chips[15]);
      await key("{Enter}");
      assert.deepEqual(calls.pop(), ["tint.15"]);
      assert.equal(menus().length, 0);
      await openButton("Styles");
      await submenu("Shapes");
      const child = await submenu("Recent");
      assert.ok(child.querySelector(".lucide-workflow"));
      await key("{Escape}");
      assert.equal(menus().length, 2);
      await key("{Escape}");
      await key("{Escape}");
      assert.equal(menus().length, 0);
      assert.deepEqual(calls, [["n"]]);
      const area = {
        placement: "toolbar",
        menu: "Create",
        menuPath: sizes[0].menuPath,
      };
      await render([
        ...sizes,
        {
          ...area,
          id: "dialog",
          label: "Custom size…",
          separator: true,
          icon: "table",
        },
        { ...area, id: "draw-area", label: "Draw area", icon: "penLine" },
        {
          ...area,
          id: "preset",
          label: "Preset",
          menuPath: [
            ...area.menuPath,
            { label: "Presets", icon: "layoutTemplate" },
          ],
        },
      ]);
      await openButton("Create");
      const grid = await submenu("Area");
      const cells = grid.querySelectorAll("[data-choice-column]");
      assert.equal(cells.length, 80);
      const highlighted = () =>
        [...cells]
          .filter((cell) => cell.classList.contains("ring-(--badge-blue)"))
          .map((cell) => cell.getAttribute("aria-label"));
      await act(async () => user.hover(cells[12]));
      assert.equal(
        grid.querySelector("[data-slot=dropdown-menu-label]").textContent,
        "3x2 area",
      );
      assert.deepEqual(highlighted(), [
        "1x1 area",
        "2x1 area",
        "3x1 area",
        "1x2 area",
        "2x2 area",
        "3x2 area",
      ]);
      await act(async () => cells[0].focus());
      await key("{ArrowRight}{ArrowDown}");
      assert.equal(highlighted().length, 4);
      assert.deepEqual(calls, [["n"]]);
      await key("{Enter}");
      assert.deepEqual(calls.pop(), ["size.2.2"]);
      await openButton("Create");
      const latest = await submenu("Area");
      const last = latest.querySelector('[aria-label="10x8 area"]');
      await act(async () => last.focus());
      await key("{ArrowDown}");
      assert.equal(document.activeElement.textContent, "Custom size…");
      assert.equal(
        latest.querySelector("[data-slot=dropdown-menu-label]").textContent,
        "Area",
      );
      await submenu("Presets");
      await key("{Enter}");
      assert.deepEqual(calls.pop(), ["preset"]);
      await openButton("Create");
      const again = await submenu("Area");
      await act(async () =>
        user.click(again.querySelector('[aria-label="10x8 area"]')),
      );
      assert.deepEqual(calls.pop(), ["size.10.8"]);
      assert.deepEqual(calls, [["n"]]);
      function assertPickerButton(expanded) {
        const button = center().querySelector("button");
        assert.equal(button.getAttribute("aria-expanded"), String(expanded));
        assert.equal(button.getAttribute("aria-pressed"), null);
        assert.ok(!button.classList.contains("bg-accent"));
        assert.ok(!button.classList.contains("ring-1"));
        assert.ok(button.classList.contains("focus-visible:ring-3"));
        assert.ok(button.classList.contains("hover:bg-muted"));
        assert.ok(button.classList.contains("aria-expanded:bg-muted"));
      }
      async function openPicker(labels, value, current = 1) {
        await render(
          labels.map((label, i) => ({
            ...picker,
            id: `part${i}`,
            label,
            counter: { current, total: labels.length },
            checked: i + 1 === current,
            menuValue: value,
          })),
        );
        assertPickerButton(false);
        await act(async () => {
          center().querySelector("button").focus();
          await user.keyboard("{ArrowDown}");
        });
        assertPickerButton(true);
        const menu = document.querySelector('[role="menu"]');
        assert.ok(menu.classList.contains("w-56"));
        return [...menu.querySelectorAll('[role="menuitemcheckbox"]')];
      }
      const ordered = await openPicker(
        ["1 2027 Coast", "2 2 Harbor"],
        "2027 Coast",
      );
      assert.equal(ordered[0].querySelector(".tabular-nums").textContent, "1");
      assert.equal(
        ordered[0].querySelector("[title]").textContent,
        "2027 Coast",
      );
      assert.equal(ordered[1].querySelector("[title]").textContent, "2 Harbor");
      assert.equal(ordered[0].getAttribute("aria-checked"), "true");
      assert.equal(ordered[1].getAttribute("aria-checked"), "false");
      await act(async () => user.click(ordered[1]));
      assert.deepEqual(calls.pop(), ["part1"]);
      assertPickerButton(false);
      width = 704;
      const medium = await openPicker(
        ["1 Coast", "2 Harbor", "3 Sea"],
        "Harbor",
        2,
      );
      assert.equal(medium[1].getAttribute("aria-checked"), "true");
      await key("{Escape}");
      assertPickerButton(false);
      assert.equal(center().textContent, "Harbor2/3");
      width = 1118;
      for (const [labels, value] of [
        [["1 Coast", "3 Harbor"], "Coast"],
        [["1 Coast", "2 Harbor"], "1 Coast"],
      ]) {
        const plain = await openPicker(labels, value);
        assert.equal(plain[0].querySelector(".tabular-nums"), null);
        assert.equal(plain[0].querySelector("[title]").textContent, "1 Coast");
        await act(async () => user.keyboard("{Escape}"));
      }
      await render([
        { ...picker, menuValue: "Harbor", counter: { current: 2, total: 2 } },
        next,
      ]);
      assert.equal(center().textContent, "Harbor2/2");
      assert.equal(bar().childElementCount, 0);
      await render([
        {
          ...base,
          id: "move",
          label: "Move",
          menu: "Modes",
          icon: "cursor",
          checked: true,
        },
      ]);
      const toggle = center().querySelector('button[aria-pressed="true"]');
      assert.ok(toggle.classList.contains("bg-accent"));
      assert.ok(toggle.classList.contains("ring-1"));
      await render([
        {
          ...base,
          id: "page",
          label: "Unit",
          counter: { current: 1, total: 3 },
        },
        { ...base, id: "zoom", label: "Fit", menu: "Scale", menuValue: "88%" },
      ]);
      const input = center().querySelector("input");
      assert.equal(input.value, "1");
      await act(async () => {
        input.value = "8";
        input.dispatchEvent(
          new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
        );
      });
      assert.deepEqual(calls.at(-1), ["page", 3]);
      assert.equal(center().querySelector("button").textContent, "88%");
      await render(primary);
      width = 474;
      await act(async () => {
        for (const measure of observers) measure();
      });
      assert.equal(center(), null);
      assert.ok(node.querySelector("button[aria-label=More]"));
      // jsdom reports zero for both header regions without layout.
      const right = t.mock.method(
        node.querySelector('[data-slot="file-header-actions"]'),
        "getBoundingClientRect",
        () => ({ width: 160 }),
      );
      const crumb = t.mock.method(
        node.querySelector("nav").firstElementChild,
        "getBoundingClientRect",
        () => ({ width: 300 }),
      );
      await render([undo, row, ...nested]);
      assert.equal(bar().childElementCount, 0);
      await openButton("More");
      await submenu("Tools");
      await submenu("Styles");
      const compact = await submenu("Tint");
      await act(async () =>
        user.click(compact.querySelector('[title="Color 69"]')),
      );
      assert.deepEqual(calls.at(-1), ["tint.69"]);
      assert.equal(menus().length, 0);
      right.mock.restore();
      crumb.mock.restore();
      await render([undo]);
      assert.equal(center(), null);
      assert.ok(bar().querySelector("[aria-label=Undo]"));
      await render([]);
      assert.equal(bar().childElementCount, 0);
    },
  );

  const bytes = Buffer.from([0, 127, 128, 255]);
  const file = new File([bytes], "export/사본.pdf");
  const source = {
    resourceUri: "ws-file://p/Reports/Budget.xlsx",
    projectId: "p",
    path: "Reports/Budget.xlsx",
  };
  const view = {
    viewId: "fixture-view",
    hostContext: { file: source, member: { id: "m" }, workspace: { id: "w" } },
  };
  window.workSystemLocal = {
    discovery: async () => ({
      baseUrl: "http://127.0.0.1:4000",
      token: "fixture",
    }),
  };
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const input = JSON.parse(init.body);
    requests.push([url.pathname, input, init.signal]);
    return Response.json({ path: input.path });
  });
  const button = (name) =>
    [...document.querySelectorAll("button")].find(
      (b) => b.textContent === name,
    );
  const dialog = () => document.querySelector('[role="dialog"]');
  const input = () => dialog().querySelector("input");
  await t.test(
    "a pinned or non-project source cannot present an export",
    async () => {
      for (const original of [
        undefined,
        { attachment: true },
        { ...source, ref: "fixed" },
      ]) {
        await assert.rejects(
          presentOutput({
            view: { hostContext: { ...view.hostContext, file: original } },
            file,
            project: true,
            signal: new AbortController().signal,
            check() {},
            async verify() {},
          }),
          { code: "forbidden" },
        );
        assert.equal(dialog(), null);
        assert.deepEqual(requests, []);
      }
    },
  );

  const open = async (t, options = {}) => {
    requests.length = 0;
    const controller = new AbortController();
    const request = {
      view,
      file,
      project: true,
      signal: controller.signal,
      check: t.mock.fn(),
      verify: t.mock.fn(async () => {}),
      download: t.mock.fn(),
      ...options,
    };
    let result;
    await act(async () => {
      result = presentOutput(request);
    });
    t.after(async () => {
      await act(async () => controller.abort());
      assert.equal(dialog(), null);
    });
    assert.match(dialog().textContent, /Export file/);
    assert.doesNotMatch(dialog().textContent, /Install|Open in|Get .*Craft/i);
    assert.equal(dialog().querySelector("a"), null);
    return { request, result, controller };
  };

  await t.test(
    "project confirmation rechecks access and submits one separate copy",
    async (t) => {
      const { request, result } = await open(t);
      assert.equal(input().value, "Reports/사본.pdf");
      assert.equal(requests.length, 0);
      const save = button("Save to project");
      await act(async () => {
        save.click();
        save.click();
      });
      assert.equal(request.verify.mock.callCount(), 1);
      assert.equal(request.check.mock.callCount(), 2);
      assert.deepEqual(requests, [
        [
          "/api/commands/local.files.export",
          {
            projectId: "p",
            expectedMemberId: "m",
            expectedWorkspaceId: "w",
            sourcePath: source.path,
            uri: source.resourceUri,
            viewId: view.viewId,
            path: "Reports/사본.pdf",
            blob: bytes.toString("base64"),
          },
          request.signal,
        ],
      ]);
      assert.equal(request.download.mock.callCount(), 0);
      assert.deepEqual(await result, { accepted: true });
    },
  );

  await t.test(
    "download uses the leaf name without a local write",
    async (t) => {
      const { request, result } = await open(t, { project: false });
      assert.equal(button("Save to project"), undefined);
      assert.equal(input().value, "사본.pdf");
      await act(async () => button("Download").click());
      assert.deepEqual(request.download.mock.calls[0].arguments, [
        file,
        "사본.pdf",
      ]);
      assert.equal(request.verify.mock.callCount(), 1);
      assert.deepEqual(request.verify.mock.calls[0].arguments, ["download"]);
      assert.deepEqual(requests, []);
      assert.deepEqual(await result, { accepted: true });
    },
  );

  await t.test(
    "revoked access cannot send a download while the dialog is open",
    async (t) => {
      const { request, result } = await open(t, {
        verify: async () => {
          throw Error("Access revoked.");
        },
      });
      await act(async () => button("Download").click());
      assert.match(dialog().textContent, /Access revoked/);
      assert.equal(request.download.mock.callCount(), 0);
      await act(async () => button("Cancel").click());
      assert.deepEqual(await result, { accepted: false });
    },
  );
  await t.test(
    "a failed grant check leaves the dialog open without a fallback",
    async (t) => {
      const { request, result } = await open(t, {
        verify: async () => {
          throw new Error("Access revoked.");
        },
      });
      await act(async () => button("Save to project").click());
      assert.equal(
        dialog().querySelector('[role="alert"]').textContent,
        "Access revoked.",
      );
      assert.equal(request.download.mock.callCount(), 0);
      assert.deepEqual(requests, []);
      assert.equal(dialog().querySelector("a"), null);
      await act(async () => button("Cancel").click());
      assert.deepEqual(await result, { accepted: false });
    },
  );

  await t.test(
    "same path leaves the original intact and cancel declines the export",
    async (t) => {
      const { request, result } = await open(t, {
        file: new File([bytes], "Budget.xlsx"),
      });
      await act(async () => button("Save to project").click());
      assert.match(
        dialog().querySelector('[role="alert"]').textContent,
        /different name/,
      );
      await act(async () => button("Cancel").click());
      assert.deepEqual(await result, { accepted: false });
      assert.equal(request.download.mock.callCount(), 0);
      assert.deepEqual(requests, []);
    },
  );

  await t.test(
    "aborting during verification cancels a pending save",
    async (t) => {
      const grant = Promise.withResolvers();
      const { controller, result } = await open(t, {
        verify: () => grant.promise,
      });
      await act(async () => button("Save to project").click());
      assert.ok(button("Save to project").disabled);
      await act(async () => controller.abort());
      assert.deepEqual(await result, { accepted: false });
      await act(async () => grant.resolve());
      assert.deepEqual(requests, []);
    },
  );
});
