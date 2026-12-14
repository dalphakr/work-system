import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { openSession } from "./device-data-session";
import { withMixedFixture } from "./mixed-pull.fixture.mjs";

test("reopen a saved file-only attempt when the device also has data to send", async ({
  browser,
}, info) => {
  await withMixedFixture(
    async ({
      origin,
      a,
      b,
      author,
      reader,
      branch,
      rdb,
      selectedPath,
      excludedPath,
    }) => {
      const writer = await browser.newContext(),
        reviewer = await browser.newContext();
      try {
        const A = await openSession(
          writer,
          origin,
          a.state.headers,
          author.discovery,
        );
        const B = await openSession(
          reviewer,
          origin,
          b.state.headers,
          reader.discovery,
        );
        const id = randomUUID(),
          title = "Publish the saved file selection";
        const key = JSON.stringify(["pull-composer", rdb, a.id, branch, null]);
        const draft = {
          body: title,
          draft: false,
          isPrivate: false,
          excluded: [excludedPath],
          attempt: {
            id,
            paths: [selectedPath],
            branch: "flow-001",
            message: title,
            committed: false,
            pushed: false,
            pullId: null,
          },
        };
        await A.goto(origin);
        await A.evaluate(
          ({ key, draft }) => localStorage.setItem(key, JSON.stringify(draft)),
          { key, draft },
        );
        await author.restart();
        await A.goto(origin + "/#/thread/" + branch);
        await A.getByRole("textbox", { name: "Reply..." }).click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        await expect(
          A.getByText(/Retrying the saved file selection/),
        ).toBeVisible();
        const requests: { command: string; id?: string }[] = [];
        A.on("request", (req) => {
          if (req.method() !== "POST") return;
          const command = new URL(req.url()).pathname.split("/").pop();
          if (
            command &&
            [
              "local.preparePullCommit",
              "local.pushPullCommit",
              "projects.pull.create",
              "local.data.upload",
            ].includes(command)
          ) {
            const body = req.postDataJSON();
            requests.push({ command, id: body.threadId ?? body.id });
          }
        });
        const opening = A.waitForResponse(
          (r) =>
            r.url().endsWith("/projects.pull.create") &&
            r.request().method() === "POST",
        );
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const response = await opening;
        expect(await response.json()).toMatchObject({ threadId: id });
        expect(requests).toEqual(
          [
            "local.preparePullCommit",
            "local.pushPullCommit",
            "projects.pull.create",
          ].map((command) => ({ command, id })),
        );
        expect(
          (await author.list()).changes.map((c) => c.tableName).sort(),
        ).toEqual(["people", "web_input"]);
        await B.goto(origin + "/#/pull-request/" + id);
        await expect(B.locator('[data-slot="data-changes"]')).toHaveCount(0);
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify({ id, requests, selectedPath, deviceChanges: 2 }),
        );
      } finally {
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
  );
});
