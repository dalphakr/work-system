import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const bridge = await readFile(
  new URL("../src-tauri/src/bridge.js", import.meta.url),
  "utf8",
);

function fixture(postMessage, main = true) {
  const window = new EventTarget();
  window.top = main ? window : {};
  window.webkit = { messageHandlers: { workSystemPrintPdf: { postMessage } } };
  const document = new EventTarget();
  vm.runInNewContext(bridge, { window, document, CustomEvent });
  const signIn = (memberId) =>
    window.dispatchEvent(
      new CustomEvent("work-system:workspace-unread-ready", {
        detail: { memberId },
      }),
    );
  return { document, api: window.workSystemLocal, signIn };
}

const pdf = Buffer.from("%PDF-1.7\n%%EOF").toString("base64");

test("only the current top-level workspace sends print requests", async () => {
  assert.equal(fixture(assert.fail, false).api, undefined);
  const { document, api, signIn } = fixture(assert.fail);
  await assert.rejects(api.printPdf(pdf, "report.pdf"), /signed-in/);
  signIn("owner");
  document.hidden = true;
  await assert.rejects(api.printPdf(pdf, "report.pdf"), /signed-in/);
  document.hidden = false;
  for (const blob of [
    "",
    `data:application/pdf;base64,${pdf}`,
    "R0lGODlh",
    null,
  ])
    await assert.rejects(api.printPdf(blob, "report.pdf"), /PDF/);
  await assert.rejects(api.printPdf(pdf, "   "), /PDF/);
  await assert.rejects(api.printPdf(pdf, "x".repeat(256)), /PDF/);
});

test("one system sheet at a time, with cancellation, failure and a fresh retry", async () => {
  const calls = [];
  const { api, signIn } = fixture((payload) => {
    const request = Promise.withResolvers();
    calls.push({ payload, ...request });
    return request.promise;
  });
  signIn("owner");
  const first = api.printPdf(pdf, "서울 캠페인.pdf");
  await assert.rejects(api.printPdf(pdf, "copy.pdf"), /in progress/);
  assert.equal(calls.length, 1);
  assert.deepEqual(
    { ...calls[0].payload },
    {
      base64: pdf,
      name: "서울 캠페인.pdf",
      memberId: "owner",
    },
  );
  calls[0].resolve(false);
  assert.equal(await first, false);
  signIn("member");
  const second = api.printPdf("iVBORw0KGgoAAA==", "photo.png");
  assert.equal(calls[1].payload.memberId, "member");
  calls[1].reject(new Error("Rejected image"));
  await assert.rejects(second, /Rejected image/);
  const third = api.printPdf("/9j/4AAQ", "photo.jpg");
  calls[2].resolve(true);
  assert.equal(await third, true);
  assert.equal(calls.length, 3);
});

test("PDFKit accepts printable documents and photos, with a simulated print operation", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "print-test-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const binary = join(dir, "test");
  execFileSync("/usr/bin/xcrun", [
    "clang",
    "-fobjc-arc",
    "-fblocks",
    "-Wall",
    "-Wextra",
    "-Werror",
    fileURLToPath(new URL("printing.m", import.meta.url)),
    ...["AppKit", "WebKit", "ImageIO", "CoreGraphics", "PDFKit"].flatMap(
      (framework) => ["-framework", framework],
    ),
    "-o",
    binary,
  ]);
  execFileSync(binary, { timeout: 15000 });
});
