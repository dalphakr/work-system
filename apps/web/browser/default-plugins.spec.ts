import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { pluginCommands } from "@work-system/protocol/plugins";
import { test } from "../../../tests/e2e/workspace";

// A quarter second of uncompressed PCM. The media player must parse a real WAV header.
function sampleAudio() {
  const frames = 2000;
  const bytes = Buffer.alloc(44 + frames * 2);
  bytes.write("RIFF");
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(frames * 2, 40);
  return bytes;
}

for (const format of ["wav", "md"] as const) {
  test(`default ${format} attachment opens the shipped File and Preview in a fresh workspace`, async ({
    workspaceURL,
    page,
    modelProvider,
  }) => {
    const send = async (
      command: string,
      input: Record<string, unknown>,
    ): Promise<unknown> => {
      const response = await page.request.post(
        `${workspaceURL}/api/commands/${command}`,
        { data: input },
      );
      expect(response.status(), command).toBe(200);
      return response.json();
    };
    await send("setup.createOwner", {
      workspaceName: "File viewers",
      name: "Viewer",
      email: "viewer@example.test",
      password: randomUUID(),
    });
    await send("workspace_model.set", {
      baseUrl: modelProvider.url,
      modelId: "integration-model",
      alias: "Test model",
      apiKey: modelProvider.key,
    });
    const text = "A read-only note from the attachment";
    const bytes = format === "wav" ? sampleAudio() : Buffer.from(text);
    const attachmentId = randomUUID();
    await send("attachment.upload", {
      id: attachmentId,
      name: `sample.${format}`,
      size: bytes.length,
      offset: 0,
      data: bytes.toString("base64"),
    });
    // An upload becomes readable once a post references it (01 T-60, 07 PB-07).
    const channels = (await send("channel.list", { joinedOnly: true })) as {
      id: string;
      isDefault: boolean;
    }[];
    const general = channels.find((channel) => channel.isDefault);
    if (!general) throw new Error("Missing default channel");
    await send("thread.create", {
      channelId: general.id,
      body: `[sample.${format}](attachment://${attachmentId})`,
    });
    const { viewer } = pluginCommands.resolveAttachment.output.parse(
      await send("plugin.resolveAttachment", { attachmentId }),
    );
    expect(viewer?.preview).toBeTruthy();
    if (!viewer) throw new Error("Missing default plugin for uploaded file");
    await page.goto(workspaceURL);
    const plugin = pluginCommands.get.output.parse(
      await send("plugin.get", { pluginId: viewer.pluginId }),
    );
    expect(plugin.builtIn).toBe(true);
    await page
      .getByRole("button", { name: "Custom Apps", exact: true })
      .click();
    const builtIn = page
      .locator('[data-slot="sidebar-items"]')
      .filter({ has: page.getByText("Built-in", { exact: true }) });
    for (const name of ["Markdown", "Media", "PDF"]) {
      await expect(
        builtIn.getByRole("button", { name, exact: true }),
      ).toBeVisible();
    }
    const opened = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/commands/plugin.open") &&
        response.request().postDataJSON().pluginId === plugin.id &&
        response.request().postDataJSON().entrypoint === "global",
    );
    await builtIn
      .getByRole("button", { name: plugin.displayName, exact: true })
      .click();
    expect((await opened).status()).toBe(200);
    for (const entrypoint of ["file", "preview"] as const) {
      const target = {
        source: "installed",
        pluginId: viewer.pluginId,
        entrypoint,
        attachmentId,
      };
      await page.goto(
        `${workspaceURL}/#/plugin/${encodeURIComponent(JSON.stringify(target))}`,
      );
      await page.reload();
      const guest = page
        .frameLocator(".ws-pane iframe")
        .frameLocator('iframe[title="Plugin content"]');
      if (format === "wav") {
        // Native audio surface renders in the host pane (07 PB-15, #1124).
        const audio = page.locator(".ws-pane audio");
        await expect(audio).toBeVisible();
        await expect
          .poll(() => audio.evaluate((element) => element.readyState))
          .toBeGreaterThan(0);
        const url = await audio.getAttribute("src");
        if (!url) throw new Error("The media plugin did not receive a ticket");
        const range = await page.request.get(new URL(url, workspaceURL).href, {
          headers: { Range: "bytes=0-15" },
        });
        expect(range.status()).toBe(206);
        expect(await range.body()).toEqual(bytes.subarray(0, 16));
      } else {
        await expect(
          guest.getByText(text, { exact: true }).first(),
        ).toBeVisible();
        await expect(guest.locator('[contenteditable="true"]')).toHaveCount(0);
      }
    }
  });
}
