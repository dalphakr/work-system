import { randomUUID } from "node:crypto";
import {
  type BrowserContext,
  expect,
  type Page,
  type TestInfo,
} from "@playwright/test";

async function mediaFiles(page: Page) {
  await page.setContent("<main>File preview fixture</main>");
  const rendered = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 48;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error("Canvas unavailable");
    ctx.fillRect(0, 0, 64, 48);
    const png = canvas.toDataURL().split(",")[1];
    const stream = canvas.captureStream(10);
    const rec = new MediaRecorder(stream, {
      mimeType: "video/webm;codecs=vp8",
    });
    const chunks: Blob[] = [];
    const stopped = new Promise<void>((resolve) => {
      rec.onstop = () => resolve();
    });
    rec.ondataavailable = (e) => chunks.push(e.data);
    try {
      rec.start();
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, 32, 24);
      await new Promise((resolve) => setTimeout(resolve, 250));
      rec.stop();
      await stopped;
      const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
      return { png, webm: btoa(String.fromCharCode(...bytes)) };
    } finally {
      for (const track of stream.getTracks()) track.stop();
    }
  });
  const wav = Buffer.alloc(44 + 1600);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  return [
    ["image", "png", Buffer.from(rendered.png, "base64")],
    ["pdf", "pdf", await page.pdf()],
    ["audio", "wav", wav],
    ["video", "webm", Buffer.from(rendered.webm, "base64")],
  ] as const;
}

export async function exerciseMedia(
  author: BrowserContext,
  reviewer: BrowserContext,
  url: string,
  channelId: string,
  info: TestInfo,
) {
  const make = await author.newPage(),
    view = await reviewer.newPage();
  try {
    const files = await mediaFiles(make);
    for (const [format, extension, bytes] of files) {
      const id = randomUUID(),
        name = `fixture.${extension}`;
      const uploaded = await author.request.post(
        "/api/commands/attachment.upload",
        {
          data: {
            id,
            name,
            offset: 0,
            size: bytes.length,
            data: bytes.toString("base64"),
          },
        },
      );
      expect(uploaded.status(), await uploaded.text()).toBe(200);
      const posted = await author.request.post("/api/commands/thread.create", {
        data: { channelId, body: `[${name}](attachment://${id})` },
      });
      expect(posted.status(), await posted.text()).toBe(200);
      await view.goto(
        `${new URL(url).origin}/#/file/${encodeURIComponent(JSON.stringify({ attachmentId: id }))}`,
      );
      await view.reload();
      const plugin = view
        .locator(`[data-slot="plugin-view"] [data-slot="file-${format}"]`)
        .last();
      await expect(plugin).toBeVisible();
      if (format === "image") {
        await expect
          .poll(() => plugin.locator("img").evaluate((img) => img.naturalWidth))
          .toBe(64);
        await plugin.getByRole("button", { name: "Show actual size" }).click();
        await expect(
          plugin.getByRole("button", { name: "Fit to window" }),
        ).toBeVisible();
      } else if (format === "pdf") {
        await expect
          .poll(() =>
            plugin
              .locator("canvas")
              .first()
              .evaluate((canvas) => canvas.width),
          )
          .toBeGreaterThan(300);
      } else {
        await expect
          .poll(() =>
            plugin
              .locator("video,audio")
              .evaluate(
                (el) =>
                  el instanceof HTMLMediaElement &&
                  el.readyState >= 1 &&
                  el.paused &&
                  el.controls,
              ),
          )
          .toBe(true);
      }
      await view.screenshot({
        path: info.outputPath(`attachment-${format}.png`),
      });
    }
  } finally {
    await make.close();
    await view.close();
  }
}
