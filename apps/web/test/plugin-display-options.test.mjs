import assert from "node:assert/strict";
import test from "node:test";
import { pluginMetadata } from "@work-system/protocol/plugins";
import { displayOptions } from "../src/features/plugins/display-options.ts";

const flags = [
  {
    key: "outline",
    label: "Outline",
    description: "Show a diagram outline.",
    default: true,
  },
  {
    key: "gutter",
    label: "Gutter",
    description: "Show the gutter.",
    default: false,
  },
];
test("plugin display options reject ambiguous keys", () => {
  const schema = pluginMetadata.shape.displayOptions;
  assert.deepEqual(schema.parse(flags), flags);
  for (const bad of [
    [...flags, flags[0]],
    [{ ...flags[0], key: "constructor" }],
    [{ ...flags[1], default: "yes" }],
  ]) {
    assert.equal(schema.safeParse(bad).success, false);
  }
});
test("device switches update live and stay within the declared plugin, member and workspace", (t) => {
  const memory = new Map();
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => memory.get(key),
      setItem: (key, value) => memory.set(key, value),
    },
  });
  globalThis.window = new EventTarget();
  t.after(() => {
    delete globalThis.window;
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  const view = displayOptions("workspace", "me", "diagram", flags);
  const tab = displayOptions("workspace", "me", "diagram", flags);
  let changes = 0;
  const off = tab.subscribe(() => changes++);
  assert.equal(view.set("extra", true), false);
  assert.equal(view.set("outline", false), true);
  assert.equal(view.set("gutter", true), true);
  assert.deepEqual(tab.read(), { outline: false, gutter: true });
  assert.equal(changes, 2);
  for (const scope of [
    ["workspace", "me", "other"],
    ["elsewhere", "me", "diagram"],
    ["workspace", "them", "diagram"],
  ]) {
    assert.deepEqual(displayOptions(...scope, flags).read(), {
      outline: true,
      gutter: false,
    });
  }
  assert.deepEqual(
    displayOptions("workspace", "me", "diagram", flags.slice(1)).read(),
    { gutter: true },
  );
  off();
  view.set("outline", true);
  assert.equal(changes, 2);
  memory.set([...memory.keys()][0], '{"outline":"false","extra":true}');
  assert.deepEqual(tab.read(), { outline: true, gutter: false });
});
