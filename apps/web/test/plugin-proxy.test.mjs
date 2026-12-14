import assert from "node:assert/strict";
import test from "node:test";
import { loadSandboxProxy } from "../src/features/plugins/sandbox.ts";

test("only the packaged gateway marker selects its same-origin sandbox proxy", () => {
  const path = "/__desktop/plugin-proxy.html";
  const origin = "http://127.0.0.1:46801";
  let marker;
  const attributes = new Map([["sandbox", "allow-scripts"]]);
  const frame = {
    ownerDocument: {
      location: { origin },
      baseURI: "https://other.example/",
      head: {
        querySelector(selector) {
          assert.equal(selector, 'meta[name="work-system-plugin-proxy"]');
          return marker;
        },
      },
    },
    removeAttribute: (key) => attributes.delete(key),
    set src(value) {
      attributes.set("src", value);
    },
    set srcdoc(value) {
      attributes.set("srcdoc", value);
    },
  };
  for (const content of [
    null,
    path,
    path + "?v=1",
    path + "#v",
    "https://other.example" + path,
    "/other.html",
    " " + path,
  ]) {
    marker = content === null ? null : { content };
    loadSandboxProxy(frame, "<html>web proxy</html>");
    assert.deepEqual(
      Object.fromEntries(attributes),
      content === path
        ? { sandbox: "allow-scripts", src: origin + path }
        : { sandbox: "allow-scripts", srcdoc: "<html>web proxy</html>" },
    );
  }
});
