import { writeFile } from "node:fs/promises";
import { expect, type Page, type TestInfo } from "@playwright/test";
import {
  observedPaste,
  type DropStart,
} from "../src/features/plugins/observed-paste";

// Exercise the same two opaque documents as paste. Only storage and the editor
// are fixtures; the host operation, input capture and proxy are the shipping code.
export async function checkDropSelection(page: Page, info: TestInfo) {
  const field = page
    .frameLocator("iframe")
    .frameLocator("iframe")
    .getByRole("textbox");
  const version = {
    uri: "ws-file://FIXTURE/doc.md",
    ifMatch: "original",
    revision: 4,
  };
  const preparing = Promise.withResolvers<string>();
  const prepared = Promise.withResolvers<unknown>();
  const completion = Promise.withResolvers<void>();
  const canceled: string[] = [];
  const assets = observedPaste({
    version: () => version,
    prepare: async (input) => {
      expect(input.images.map((i) => i.originalName)).toEqual([
        "selection.png",
      ]);
      preparing.resolve(input.operationId);
      return prepared.promise;
    },
    cancel: async (id) => {
      canceled.push(id);
    },
  });
  const selectionChanged = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  const ack = Promise.withResolvers<boolean>();
  let pending: DropStart | undefined;
  type Notice = {
    operationId: string;
    revision?: number;
    x?: number;
    y?: number;
    paths?: string[];
    error?: { code: string; message: string };
  };
  const send = (method: string, params: DropStart | Notice, request = false) =>
    page.evaluate(
      ({ method, params, request }) => {
        document
          .querySelector("iframe")
          ?.contentWindow?.postMessage(
            { jsonrpc: "2.0", ...(request ? { id: 91 } : {}), method, params },
            "*",
          );
      },
      { method, params, request },
    );
  await page.exposeBinding(
    "recordDrop",
    async ({ frame }, kind: string, data) => {
      expect(frame).toBe(page.mainFrame());
      if (kind === "selection") {
        assets.selection(data);
        if (data.selectionEpoch === 1) ready.resolve();
        if (pending && data.selectionEpoch > pending.selectionEpoch)
          selectionChanged.resolve();
      } else if (kind === "accepted") {
        ack.resolve(data.accepted);
      } else if (kind === "cancel") {
        await assets.cancel(data.operationId);
      } else if (kind === "files") {
        try {
          expect(data.receiver).toBe("proxy");
          await assets.drop(
            [
              new File([Uint8Array.from(data.bytes)], data.name, {
                type: data.type,
              }),
            ],
            { x: data.x, y: data.y },
            async (start) => {
              pending = start;
              await send("work-system/assets.dropStart", start, true);
              return ack.promise;
            },
            async (notice) => {
              await send("work-system/notifications/assets-dropped", notice);
            },
          );
          completion.resolve();
        } catch (e) {
          completion.reject(e);
        }
      }
    },
  );
  await page.evaluate(() => {
    const record: (kind: string, data: unknown) => Promise<void> = Reflect.get(
      window,
      "recordDrop",
    );
    const proxy = document.querySelector("iframe");
    window.addEventListener("message", async (e) => {
      if (!proxy || e.origin !== "null" || e.source !== proxy.contentWindow)
        return;
      const m = e.data;
      if (m?.jsonrpc === "2.0") {
        if (m.method === "work-system/assets.selection")
          await record("selection", m.params);
        if (m.id === 91 && m.result) await record("accepted", m.result);
        if (m.method === "work-system/assets.cancel")
          await record("cancel", m.params);
      } else if (m?.hostFileDrop === true && m.files instanceof FileList) {
        const file = m.files.item(0);
        if (file)
          await record("files", {
            receiver: "proxy",
            x: m.x,
            y: m.y,
            name: file.name,
            type: file.type,
            bytes: Array.from(new Uint8Array(await file.arrayBuffer())),
          });
      }
    });
  });
  await field.evaluate((el) => {
    if (!(el instanceof HTMLTextAreaElement)) throw Error("Missing document");
    let epoch = 1,
      active: { id: string; epoch: number } | undefined;
    const revision = 4;
    const send = (m: object) =>
      parent.postMessage({ jsonrpc: "2.0", ...m }, "*");
    const select = () =>
      send({
        method: "work-system/assets.selection",
        params: { selectionEpoch: epoch, revision },
      });
    el.dataset.rawDrops = "0";
    window.addEventListener("drop", () => {
      el.dataset.rawDrops = "1";
    });
    el.addEventListener("select", () => {
      epoch++;
      select();
      if (active)
        send({
          method: "work-system/assets.cancel",
          params: { operationId: active.id },
        });
    });
    window.addEventListener("message", (e) => {
      if (e.source !== parent) return;
      const m = e.data;
      if (m.method === "work-system/assets.dropStart") {
        const accepted =
          m.params.selectionEpoch === epoch && m.params.revision === revision;
        if (accepted) active = { id: m.params.operationId, epoch };
        send({ id: m.id, result: { accepted } });
      }
      if (m.method === "work-system/notifications/assets-dropped") {
        if (
          m.params.paths &&
          active?.id === m.params.operationId &&
          active?.epoch === epoch
        )
          el.setRangeText(m.params.paths.join(","));
        el.dataset.dropResult = m.params.paths ? "prepared" : "canceled";
      }
    });
    select();
  });
  await ready.promise;
  const png = info.outputPath("selection.png");
  await writeFile(
    png,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN/MAAAAASUVORK5CYII=",
      "base64",
    ),
  );
  const box = await field.boundingBox();
  if (!box) throw Error("File editor is hidden");
  const cdp = await page.context().newCDPSession(page);
  try {
    const drag = {
      x: box.x + 8,
      y: box.y + 8,
      data: { files: [png], items: [], dragOperationsMask: 1 },
    };
    await cdp.send("Input.dispatchDragEvent", { ...drag, type: "dragEnter" });
    await cdp.send("Input.dispatchDragEvent", { ...drag, type: "dragOver" });
    const guestFrame = page.frameLocator("iframe").locator("iframe");
    await expect(guestFrame).toHaveCSS("pointer-events", "none");
    await cdp.send("Input.dispatchDragEvent", { ...drag, type: "dragOver" });
    await cdp.send("Input.dispatchDragEvent", { ...drag, type: "drop" });
    const id = await preparing.promise;
    const before = await field.inputValue();
    await field.focus();
    await field.press("Shift+ArrowRight");
    await selectionChanged.promise;
    prepared.resolve({
      operationId: id,
      revision: version.revision,
      paths: ["assets/selection.png"],
    });
    await completion.promise;
    await expect(field).toHaveAttribute("data-drop-result", "canceled");
    await expect(field).toHaveAttribute("data-raw-drops", "0");
    expect(pending?.revision).toBe(version.revision);
    expect(canceled).toEqual([id]);
    expect(await field.inputValue()).toBe(before);
  } finally {
    prepared.resolve(null);
    await assets.dispose();
    await cdp.detach();
  }
}
