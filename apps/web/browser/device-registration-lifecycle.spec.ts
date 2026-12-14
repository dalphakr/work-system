import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type BrowserContext, expect, test } from "@playwright/test";
import {
  command,
  desktop,
  prepareHost,
} from "../../../tests/e2e/builtin-document.fixture.mjs";
import { postId } from "../../local/src/post-id.ts";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

const table = "/data/workspace/schemas/public/tables/web_input";
const issueChanges = "/data/workspace/local-changes/FLOW-001";
const restartWarning = "Editing is unavailable. Restart Work System to edit.";

type Discovery = { baseUrl: string; token: string };
type Registration = { origin: string; workspaceId: string; memberId: string };
type Counts = { agentThreads: number; dataChanges: number };

async function setSession(
  context: BrowserContext,
  origin: string,
  cookie: string,
) {
  const index = cookie.indexOf("=");
  await context.addCookies([
    {
      url: origin,
      name: cookie.slice(0, index),
      value: cookie.slice(index + 1),
    },
  ]);
}

test("08 5.1 an open Issue table becomes read only when its Runtime stops and recovers in place", async ({
  browser,
}, info) => {
  await withInsertFixture(async ({ a, author, origin, rdb }) => {
    const context = await browser.newContext();
    try {
      await author.insert("web_input", { label: "Only on the bound device" });
      const saved = await author.list();
      await context.exposeFunction("qaLocalDiscovery", () => author.discovery);
      await context.addInitScript(() => {
        Object.defineProperty(window, "workSystemLocal", {
          value: { discovery: Reflect.get(window, "qaLocalDiscovery") },
        });
      });
      const page = await openSession(context, origin, a.state.headers);
      let writes = 0;
      page.on("request", (request) => {
        if (/\/(row\.update|local\.data\.record)$/.test(request.url()))
          writes++;
      });
      await page.goto(origin + table + "?branch=FLOW-001");
      const badge = page.getByText("Read only", { exact: true });
      const original = page
        .locator('[data-slot="data-cell"][data-column="label"]')
        .filter({ hasText: /^Existing$/ });
      const local = page.getByText("Only on the bound device", { exact: true });
      await expect(local).toBeVisible();
      await expect(badge).toHaveCount(0);

      await author.disconnect();
      await expect(badge).toBeVisible({ timeout: 20_000 });
      await expect(local).toHaveCount(0);
      await original.dblclick();
      await expect(page.locator('[data-slot="toast-title"]')).toHaveText(
        restartWarning,
      );
      await expect(original).toHaveText("Existing");
      await expect(
        original.locator("input,textarea,[contenteditable]"),
      ).toHaveCount(0);
      expect(writes).toBe(0);
      await page.screenshot({ path: info.outputPath("runtime-read-only.png") });

      await author.reconnect();
      await expect(local).toBeVisible({ timeout: 20_000 });
      await expect(badge).toHaveCount(0);
      expect(await author.list()).toEqual(saved);
      const list = (expectedWorkspaceId: string) =>
        page.request.post(
          author.discovery.baseUrl + "/api/commands/local.data.listBranches",
          {
            headers: {
              origin,
              authorization: "Bearer " + author.discovery.token,
            },
            data: { expectedMemberId: a.id, expectedWorkspaceId },
          },
        );
      expect((await list(rdb)).status()).toBe(200);
      const crossed = await list(postId());
      console.log("Wrong workspace with the same member:", crossed.status());
      expect(crossed.status()).toBe(403);
      expect(await crossed.json()).toMatchObject({
        error: { code: "wrong_account" },
      });
    } finally {
      await context.close();
    }
  });
});

test("08 5.2–5.3 sign out preserves Issue changes and removing a registration erases only its own changes", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, branch, origin, rdb, invoke }) => {
      const dir = await mkdtemp(join(tmpdir(), "data-registration-host-"));
      const cleanups: Array<() => Promise<unknown>> = [];
      const lifecycle = {
        after: (cleanup: () => Promise<unknown>) => cleanups.push(cleanup),
      };
      try {
        await prepareHost(
          dir,
          fileURLToPath(new URL("../dist/", import.meta.url)),
        );
        const home = join(dir, "shared-test-device");
        const ownerHost = await desktop(lifecycle, dir, origin, "owner", home);
        const readerHost = await desktop(
          lifecycle,
          dir,
          origin,
          "reader",
          home,
        );
        let ownerCookie = await a.signInDesktop(ownerHost);
        const readerCookie = await b.signInDesktop(readerHost);
        const connect = (
          host: typeof ownerHost,
          cookie: string,
        ): Promise<Discovery> => host.ipc("discover", { cookie });
        const send = (
          discovery: Discovery,
          host: typeof ownerHost,
          name: string,
          input: unknown,
        ) =>
          command(discovery.baseUrl, name, input, {
            origin: host.origin,
            authorization: "Bearer " + discovery.token,
          }).then(({ value }) => value);
        const ownerScope = {
          rdb,
          branch,
          expectedWorkspaceId: rdb,
          expectedMemberId: a.id,
        };
        const readerScope = { ...ownerScope, expectedMemberId: b.id };
        let owner = await connect(ownerHost, ownerCookie);
        const reader = await connect(readerHost, readerCookie);
        const get = "local.data.getChanges";
        const ownerSnapshot = () => send(owner, ownerHost, get, ownerScope);
        const readerSnapshot = () => send(reader, readerHost, get, readerScope);
        for (const [actor, host, discovery, scope, labels] of [
          [
            a,
            ownerHost,
            owner,
            ownerScope,
            ["Only owner row one", "Only owner row two"],
          ],
          [b, readerHost, reader, readerScope, ["Only peer row"]],
        ] as const) {
          for (const label of labels) {
            const snapshot = await send(discovery, host, get, scope);
            const { changes } = await command(
              host.origin,
              "row.insert",
              {
                rdb,
                branch,
                schema: "public",
                table: "web_input",
                local_changes: snapshot.changes,
                values: { label },
              },
              { cookie: actor === a ? ownerCookie : readerCookie },
            ).then(({ value }) => value);
            await send(discovery, host, "local.data.record", {
              ...scope,
              requestId: postId(),
              baseHash: snapshot.hash,
              changes,
            });
          }
        }
        const original = () =>
          invoke(a, "table.rows", {
            rdb,
            schema: "public",
            table: "web_input",
          });
        const pristine = await original();
        const ownerSaved = await ownerSnapshot();
        const readerSaved = await readerSnapshot();
        expect(ownerSaved.changes).toHaveLength(2);
        expect(readerSaved.changes).toHaveLength(1);

        const context = await browser.newContext();
        cleanups.push(() => context.close());
        const record = await ownerHost.ipc("register", { cookie: ownerCookie });
        const ownerKey = { origin, workspaceId: rdb, memberId: a.id };
        await context.exposeFunction("qaOwnerDiscovery", () => owner);
        await context.exposeFunction("qaCount", (key: Registration) => {
          expect(key).toEqual(ownerKey);
          return ownerHost.ipc("countLocalWork", { record });
        });
        await context.exposeFunction(
          "qaRemove",
          (key: Registration, expectedCounts: Counts) => {
            expect(key).toEqual(ownerKey);
            expect(expectedCounts).toEqual({ dataChanges: 2, agentThreads: 0 });
            return ownerHost.ipc("removeIfUnchanged", {
              record: {
                ...record,
                cookie: ownerCookie.slice(ownerHost.cookiePrefix.length),
              },
              expectedCounts,
            });
          },
        );
        await context.addInitScript((origin) => {
          Object.defineProperty(window, "workSystemLocal", {
            value: { discovery: Reflect.get(window, "qaOwnerDiscovery") },
          });
          Object.defineProperty(window, "workSystemWorkspaces", {
            value: {
              origin,
              countLocalWork: Reflect.get(window, "qaCount"),
              removeIfUnchanged: Reflect.get(window, "qaRemove"),
            },
          });
        }, origin);
        await setSession(context, ownerHost.origin, ownerCookie);
        const page = await context.newPage();
        const local = page.locator('[data-slot="local-changes-screen"]');
        const navigate = () => page.goto(ownerHost.origin + issueChanges);
        await navigate();
        await expect(local).toContainText("Only owner row one");
        await expect(local).not.toContainText("Only peer row");
        await page
          .getByRole("button", { name: "Account menu", exact: true })
          .click();
        await page
          .getByRole("menuitem", { name: "Sign out", exact: true })
          .click();
        await expect(
          page.getByRole("button", { name: "Sign in", exact: true }),
        ).toBeVisible();
        await expect(
          page.getByText("Only owner row one", { exact: true }),
        ).toHaveCount(0);
        await expect
          .poll(() =>
            ownerSnapshot().then(
              () => true,
              () => false,
            ),
          )
          .toBe(false);

        const previous = ownerCookie;
        ownerCookie = await a.signInDesktop(ownerHost);
        expect(ownerCookie).not.toBe(previous);
        owner = await connect(ownerHost, ownerCookie);
        await setSession(context, ownerHost.origin, ownerCookie);
        await navigate();
        await expect(local).toContainText("Only owner row one");
        await expect(local).toContainText("Only owner row two");
        expect(await ownerSnapshot()).toEqual(ownerSaved);

        await page
          .getByRole("button", { name: "Workspace menu", exact: true })
          .click();
        await page
          .getByRole("menuitem", { name: /Author@example.test/i })
          .click({ button: "right" });
        await page
          .getByRole("menuitem", { name: "Remove from this app", exact: true })
          .click();
        const confirm = page.getByRole("alertdialog");
        await expect(confirm).toContainText(
          "2 local data changes on this device will be deleted. They haven't been applied or added to a pull request.",
        );
        await page.screenshot({
          path: info.outputPath("remove-registration-warning.png"),
        });
        await confirm
          .getByRole("button", { name: "Remove from this app", exact: true })
          .click();
        await expect(confirm).toHaveCount(0);
        await expect(
          command(ownerHost.origin, "me.get", {}, { cookie: ownerCookie }),
        ).rejects.toMatchObject({ status: 401 });

        ownerCookie = await a.signInDesktop(ownerHost);
        owner = await connect(ownerHost, ownerCookie);
        await setSession(context, ownerHost.origin, ownerCookie);
        await navigate();
        await expect(
          local.getByText("No local changes", { exact: true }),
        ).toBeVisible();
        expect((await ownerSnapshot()).changes).toEqual([]);
        expect(await readerSnapshot()).toEqual(readerSaved);
        expect((await original()).rows).toEqual(pristine.rows);

        const peerContext = await browser.newContext();
        cleanups.push(() => peerContext.close());
        const peer = await openSession(
          peerContext,
          readerHost.origin,
          new Headers({ cookie: readerCookie }),
          reader,
        );
        await peer.goto(readerHost.origin + issueChanges);
        await expect(
          peer.getByText("Only peer row", { exact: true }),
        ).toBeVisible();
        await invoke(b, "rdb.leave", { rdbId: rdb });
        await expect(
          peer.getByText("Only peer row", { exact: true }),
        ).toHaveCount(0);
        await expect(
          invoke(b, "table.rows", {
            rdb,
            branch,
            schema: "public",
            table: "web_input",
            local_changes: readerSaved.changes,
          }),
        ).rejects.toMatchObject({ status: 403 });
        expect(
          (
            await invoke(b, "table.rows", {
              rdb,
              schema: "public",
              table: "web_input",
            })
          ).rows,
        ).toEqual(pristine.rows);
        expect(await readerSnapshot()).toEqual(readerSaved);
        expect((await original()).rows).toEqual(pristine.rows);
        console.log(
          "Registration warning: 2; re-registered: 0; peer retained: 1; revoked read: 403.",
        );
      } finally {
        for (const cleanup of cleanups.reverse()) await cleanup();
        await rm(dir, { recursive: true, force: true });
      }
    },
    { readerIsMember: true, liveEvents: true },
  );
});
