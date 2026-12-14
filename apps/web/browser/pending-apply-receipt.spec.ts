import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { getApplyReceipt } from "@work-system/protocol/data-apply";
import { postId } from "../../../apps/local/src/post-id";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("check an existing apply receipt after review is enabled without submitting a pending write", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({
      a,
      b,
      rdb,
      origin,
      author,
      reader,
      applyAttempts,
      loseNextApplyReply,
      dropNextApplyBeforeCommit,
      invoke,
      setDatabasePrivate,
    }) => {
      const address = origin + "/data/workspace/local-changes/original";
      async function policy(value: boolean) {
        await invoke(a, "rdb.update", { rdbId: rdb, require_review: value });
      }
      await policy(false);
      async function send(
        actor: typeof a,
        device: typeof author,
        changes: Awaited<ReturnType<typeof author.list>>,
        requestId: string,
      ) {
        return fetch(
          device.discovery.baseUrl + "/api/commands/local.data.apply",
          {
            method: "POST",
            headers: {
              Origin: origin,
              Authorization: "Bearer " + device.discovery.token,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              rdb,
              branch: "original",
              expectedWorkspaceId: rdb,
              expectedMemberId: actor.id,
              requestId,
              baseHash: changes.hash,
              targetIds: [...new Set(changes.changes.map((c) => c.targetId))],
            }),
          },
        );
      }
      await author.updateLabel("Committed on A");
      const sent = await author.list(),
        requestA = postId();
      loseNextApplyReply();
      expect((await send(a, author, sent, requestA)).ok).toBe(false);
      // Keep a newer device edit while acknowledging the version committed before the reply was lost.
      await author.updateLabel("Later edit on A");
      const later = await author.list();
      await reader.updateLabel("Never submitted on B");
      const unsent = await reader.list(),
        requestB = postId();
      dropNextApplyBeforeCommit();
      expect((await send(b, reader, unsent, requestB)).ok).toBe(false);
      const attempts = applyAttempts();
      await policy(true);
      await author.restart();
      await reader.restart();
      const ac = await browser.newContext(),
        bc = await browser.newContext();
      try {
        const A = await openSession(
            ac,
            origin,
            a.state.headers,
            author.discovery,
          ),
          B = await openSession(bc, origin, b.state.headers, reader.discovery);
        await A.goto(address);
        await B.goto(address);
        const checkA = A.getByRole("button", {
            name: "Check apply status",
            exact: true,
          }),
          checkB = B.getByRole("button", {
            name: "Check apply status",
            exact: true,
          });
        await expect(checkA).toBeVisible();
        await expect(checkB).toBeVisible();
        const replyA = A.waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            r.url().endsWith("/local.data.getApplyReceipt"),
        );
        await checkA.click();
        const ack = getApplyReceipt.output.parse(
          await (await replyA).json(),
        ).receipt;
        expect(ack?.requestId).toBe(requestA);
        expect(ack?.state).toBe("applied");
        await expect(checkA).toHaveCount(0);
        expect((await author.list()).changes).toEqual(
          later.changes.filter(
            (c) =>
              !sent.changes.some(
                (old) => old.id === c.id && old.version === c.version,
              ),
          ),
        );
        await expect(
          A.getByText("Later edit on A", { exact: true }),
        ).toBeVisible();
        await B.route(
          "**/api/commands/local.data.getApplyReceipt",
          async (route) => {
            await policy(false);
            await route.continue();
          },
          { times: 1 },
        );
        const replyB = B.waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            r.url().endsWith("/local.data.getApplyReceipt"),
        );
        await checkB.click();
        expect(
          getApplyReceipt.output.parse(await (await replyB).json()),
        ).toEqual({ receipt: null });
        await expect(checkB).toBeEnabled();
        expect((await reader.list()).changes).toEqual(unsent.changes);
        expect(
          (await reader.list()).pendingApplies?.map((p) => p.requestId),
        ).toEqual([requestB]);
        expect(applyAttempts()).toBe(attempts);
        await expect(
          B.getByText("Never submitted on B", { exact: true }),
        ).toBeVisible();
        const rows = await invoke(a, "table.rows", {
          rdb,
          schema: "public",
          table: "web_input",
        });
        expect(rows.rows[0]?.values.label).toBe("Committed on A");
        await B.screenshot({ path: info.outputPath("pending-on-device.png") });
        await setDatabasePrivate(true);
        await invoke(b, "rdb.leave", { rdbId: rdb });
        await expect(checkB).toHaveCount(0);
        await expect(
          B.getByText("Never submitted on B", { exact: true }),
        ).toHaveCount(0);
        await B.reload();
        await expect(
          B.getByText(/doesn.t exist|don.t have access/i).first(),
        ).toBeVisible();
        expect((await reader.list()).changes).toEqual(unsent.changes);
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify(
            {
              requestA,
              requestB,
              applied: ack?.state === "applied" ? ack.accepted : [],
              pending: [requestB],
              additionalApplyRequests: applyAttempts() - attempts,
              original: rows.rows[0]?.values.label,
              revoked: true,
            },
            null,
            2,
          ),
        );
      } finally {
        await setDatabasePrivate(false);
        await bc.close();
        await ac.close();
      }
    },
    { original: true, readerIsMember: true, liveEvents: true },
  );
});
