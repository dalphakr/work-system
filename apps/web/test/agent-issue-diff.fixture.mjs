import assert from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import React from "react";
import { createServer } from "vite";

export async function checkRecordedIssueDiff(
  entry,
  readLog,
  readSnapshot,
  agentName,
) {
  const dom = new JSDOM("<main></main>", { url: "http://localhost" });
  const previous = new Map();
  for (const key of ["window", "document", "HTMLElement"]) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      value: dom.window[key],
      configurable: true,
    });
  }
  const vite = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    configFile: false,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "error",
  });
  const { createRoot } = await import("react-dom/client");
  const { flushSync } = await import("react-dom");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const host = document.querySelector("main");
  const root = createRoot(host);
  try {
    const { rowChangeLogItem } = await vite.ssrLoadModule(
      "/src/features/conversations/agent-row-log.tsx",
    );
    const { deviceDiffs } = await vite.ssrLoadModule(
      "/src/features/structured-data/device-discard.tsx",
    );
    const { DataDiff } = await vite.ssrLoadModule(
      "@work-system/ui/patterns/structured-data/data-diff",
    );
    const navigation = Promise.withResolvers();
    const item = rowChangeLogItem(
      entry,
      async () => (await readLog()).entries[0],
      navigation.resolve,
    );
    flushSync(() => root.render(item.content));
    const button = host.querySelector("button");
    assert.equal(button.textContent, "Changed 2 rows in public.customers");
    button.click();
    const timeout = setTimeout(
      () =>
        navigation.reject(
          new Error("The work log did not open the Issue Diff."),
        ),
      5000,
    );
    const location = await navigation.promise.finally(() =>
      clearTimeout(timeout),
    );
    assert.equal(location.kind, "database-local-changes");
    assert.deepEqual(JSON.parse(location.id), [entry.database, entry.issueKey]);

    const snapshot = await readSnapshot();
    const groups = deviceDiffs(
      snapshot.changes,
      entry.database,
      snapshot.recordedRowNames,
    );
    const fragment = JSDOM.fragment(
      groups
        .map((group) =>
          renderToStaticMarkup(
            React.createElement(DataDiff, { ...group, defaultOpen: true }),
          ),
        )
        .join(""),
    );
    const icons = [
      ...fragment.querySelectorAll('[role="img"][aria-label^="Recorded by "]'),
    ];
    // Two row edits plus the column addition (08 DA-06 marks definition changes too).
    assert.equal(icons.length, 3);
    for (const icon of icons) {
      assert.equal(icon.getAttribute("aria-label"), "Recorded by " + agentName);
      assert.ok(icon.querySelector("svg"));
    }
    const rowIcons = icons.filter((icon) =>
      icon.closest("tr")?.textContent.includes("active"),
    );
    assert.equal(rowIcons.length, 2);
    const human = [...fragment.querySelectorAll("tr")].find((row) =>
      row.textContent.includes("Member edit"),
    );
    assert.ok(human);
    assert.equal(human.querySelector('[aria-label^="Recorded by "]'), null);
  } finally {
    flushSync(() => root.unmount());
    await nextTurn();
    await vite.close();
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}
