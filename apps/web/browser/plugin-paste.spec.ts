import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { checkDropSelection } from "./file-drop-fixture";
import { resourceDocument } from "../src/features/plugins/sandbox";

test("opaque plugin input preserves each paste selection and cancels a drop when only the cursor moves", async ({
  page,
  context,
}, info) => {
  const base = "http://localhost";
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: base,
  });
  const source = await readFile(
    new URL("../src/features/plugins/guest-input.js", import.meta.url),
    "utf8",
  );
  const proxy = await readFile(
    new URL("../src/features/plugins/sandbox-proxy.html", import.meta.url),
    "utf8",
  );
  const binding = randomUUID();
  const html = resourceDocument(
    `<script data-binding="${binding}">${source}</script><textarea>editing</textarea><output></output>
<script>
const field=document.querySelector("textarea"), output=document.querySelector("output");
field.onpaste=e=>{
 e.preventDefault();
 const id=window.workSystemPluginInput.pasteId(e);
 output.append(JSON.stringify({id,start:field.selectionStart,end:field.selectionEnd})+"\\n");
};
</script>`,
    {},
  );
  await page.route(base + "/**", (r) =>
    r.fulfill({
      contentType: "text/html",
      body: '<iframe title="proxy" sandbox="allow-scripts"></iframe><output></output>',
    }),
  );
  await page.goto(base);
  await page.evaluate(
    async ({ html, proxy, binding }) => {
      const frame = document.querySelector("iframe");
      const out = document.querySelector("output");
      if (!frame || !out) throw Error("Missing fixture");
      window.addEventListener("message", async (e) => {
        if (
          e.source === frame.contentWindow &&
          e.data?.method === "ui/notifications/sandbox-proxy-ready"
        )
          frame.contentWindow?.postMessage(
            {
              jsonrpc: "2.0",
              method: "ui/notifications/sandbox-resource-ready",
              params: { html },
            },
            "*",
          );
        if (
          e.data?.pasteBinding === binding &&
          e.origin === "null" &&
          e.source === frame.contentWindow?.[0] &&
          e.data.image instanceof Blob
        ) {
          const digest = new Uint8Array(
            await crypto.subtle.digest(
              "SHA-256",
              await e.data.image.arrayBuffer(),
            ),
          );
          out.append(
            JSON.stringify({
              id: e.data.inputId,
              size: e.data.image.size,
              hash: Array.from(digest),
              focused: document.activeElement === frame,
            }) + "\n",
          );
        }
      });
      frame.srcdoc = proxy;
      const canvas = document.createElement("canvas");
      canvas.width = 2;
      canvas.height = 2;
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((b) => (b ? resolve(b) : reject(Error("Missing PNG")))),
      );
      await navigator.clipboard.write([
        new ClipboardItem({ "image/png": blob }),
      ]);
    },
    { html, proxy, binding },
  );
  const inside = page.frameLocator("iframe").frameLocator("iframe");
  const field = inside.getByRole("textbox");
  await field.focus();
  for (let i = 0; i < 2; i++) {
    await field.evaluate((el, i) => {
      if (el instanceof HTMLTextAreaElement) el.setSelectionRange(i, i + 1);
    }, i);
    await page.keyboard.press("ControlOrMeta+v");
    await expect
      .poll(
        async () =>
          (await page.locator("output").textContent())
            ?.trim()
            .split("\n")
            .filter(Boolean).length,
      )
      .toBe(i + 1);
  }
  const observations = ((await page.locator("output").textContent()) ?? "")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  await field.evaluate((el) =>
    el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true })),
  );
  const selections = (await inside.locator("output").textContent())
    ?.trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(selections).toEqual([
    { id: observations[0].id, start: 0, end: 1 },
    { id: observations[1].id, start: 1, end: 2 },
    { id: null, start: 1, end: 2 },
  ]);
  expect(observations[0].id).not.toBe(observations[1].id);
  expect(observations[1]).toEqual({
    ...observations[0],
    id: observations[1].id,
    focused: true,
  });
  expect(observations[0].size).toBeGreaterThan(0);
  await expect(page.locator("output")).not.toContainText("null");
  await checkDropSelection(page, info);
});
