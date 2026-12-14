import { type APIRequestContext, expect } from "@playwright/test";
import { QueryClient } from "@tanstack/react-query";
import { accountCommands } from "@work-system/protocol/account";
import { rdbCommands } from "@work-system/protocol/rdb";
import { WebSocket } from "ws";
import { invoke, setupAccounts } from "../../../tests/e2e/setup-accounts";
import { test } from "../../../tests/e2e/workspace";
import { applyStructureEvent } from "../src/features/structured-data/structure-events";
import { historyAccessChanged } from "../src/history-access";
import { checkHistoryLocations } from "../src/history-checks";
import { workspaceEventStream } from "../src/workspace-events";
import {
  captureWidths,
  clickClock,
  expectVisibleAt,
  failRead,
  gate,
} from "./loading-feedback";
import { fixtureDatabase } from "./rdb-fixture";

async function connectReader(reader: APIRequestContext, origin: string) {
  const session = await invoke(reader, accountCommands.getSession, {});
  const { workspace, member } = session;
  const rdbId = workspace.id;
  const scope = ["rdb", workspace.id, member.id];
  const cache = new QueryClient();
  const keys = {
    schema: [...scope, "schemas", rdbId],
    table: [...scope, "tables", rdbId, "public"],
    detail: [...scope, "get", rdbId],
    other: [...scope, "schemas", "unrelated"],
  };
  const prime = () => {
    for (const key of Object.values(keys)) cache.setQueryData(key, true);
  };
  prime();
  const target = new EventTarget();
  let historyChecks = 0;
  target.addEventListener(historyAccessChanged, () => historyChecks++);
  const stream = workspaceEventStream(
    { workspaceId: workspace.id, memberId: member.id },
    target,
    new AbortController().signal,
  );
  const { cookies } = await reader.storageState();
  const url = new URL("/ws?from=latest", origin);
  url.protocol = "ws:";
  const socket = new WebSocket(url, {
    headers: {
      cookie: cookies.map(({ name, value }) => `${name}=${value}`).join("; "),
    },
  });
  const received: string[] = [];
  socket.on("message", (raw) => {
    const event = stream.receive(raw.toString());
    if (!event) return;
    received.push(event.type);
    applyStructureEvent(event, cache, workspace.id, member.id, target);
  });
  return {
    prime,
    received,
    session,
    checks: () => historyChecks,
    stale: (key: keyof typeof keys) =>
      cache.getQueryState(keys[key])?.isInvalidated,
    close: () => {
      socket.terminate();
      cache.clear();
    },
  };
}

test("DB-09 refresh rechecks stored schema visits and sends cache changes only to current readers", async ({
  playwright,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}) => {
  const a = await playwright.request.newContext({ baseURL: workspaceURL });
  const b = await playwright.request.newContext({ baseURL: workspaceURL });
  const observers: Awaited<ReturnType<typeof connectReader>>[] = [];
  try {
    await setupAccounts(a, b, modelProvider);
    const owner = await connectReader(a, workspaceURL);
    observers.push(owner);
    const peer = await connectReader(b, workspaceURL);
    observers.push(peer);
    for (const observer of observers)
      await expect.poll(() => observer.received).toContain("events.ready");
    const input = { rdbId: owner.session.workspace.id };
    const refresh = () => invoke(a, rdbCommands.refreshStructure, input);
    let fences = 0;
    async function drain() {
      expect(
        (
          await a.post("/api/commands/workspace.update", {
            data: { name: "DB-09" },
          })
        ).ok(),
      ).toBe(true);
      fences++;
      for (const observer of observers)
        await expect
          .poll(
            () =>
              observer.received.filter((type) => type === "workspace.updated")
                .length,
          )
          .toBe(fences);
    }
    async function visit(reader: APIRequestContext, observer: typeof owner) {
      let readable: boolean | undefined;
      await checkHistoryLocations(
        observer.session,
        [
          {
            kind: "database-schema",
            id: JSON.stringify(["workspace", "ledger_qa"]),
          },
        ],
        new AbortController().signal,
        (_targets, results) => {
          readable = results[0];
        },
        {
          desktop: () => false,
          local: async () => {
            throw new Error("Unexpected local read");
          },
          posts: async () => [],
          remote: async (name, data) => {
            const response = await reader.post(`/api/commands/${name}`, {
              data,
            });
            expect(response.status()).toBe(200);
            return response.json();
          },
        },
      );
      return readable;
    }
    const sql = await fixtureDatabase(workspaceDataDir);
    try {
      expect((await refresh()).schema_changed).toBe(false);
      await drain();
      for (const observer of observers) expect(observer.checks()).toBe(0);
      await sql`create schema ledger_qa`;
      expect((await refresh()).schema_changed).toBe(true);
      await drain();
      for (const observer of observers) {
        expect(observer.checks()).toBe(1);
        expect(observer.stale("schema")).toBe(true);
        expect(observer.stale("table")).toBe(true);
        expect(observer.stale("detail")).toBe(false);
        expect(observer.stale("other")).toBe(false);
        observer.prime();
      }
      expect(await visit(b, peer)).toBe(true);
      await sql`insert into work_system_internal.builtin_rdb_settings (workspace_id,private) values (${input.rdbId},true) on conflict (workspace_id) do update set private=true`;
      expect(
        (
          await b.post("/api/commands/rdb.refreshStructure", { data: input })
        ).status(),
      ).toBe(404);
      await sql`drop schema ledger_qa`;
      await sql`revoke select on work_system.members from ws_sql_reader`;
      expect(await refresh()).toEqual({
        ...input,
        schema_changed: true,
        sql_setup_required: true,
      });
      await drain();
      expect(owner.checks()).toBe(2);
      expect(owner.stale("detail")).toBe(true);
      expect(peer.checks()).toBe(1);
      expect(peer.stale("schema")).toBe(false);
      expect(peer.stale("detail")).toBe(false);
      expect((await invoke(a, rdbCommands.get, input)).sql_setup_required).toBe(
        true,
      );
      expect(await visit(a, owner)).toBe(false);
      expect(await visit(b, peer)).toBe(false);
    } finally {
      await sql.end();
    }
  } finally {
    for (const observer of observers) observer.close();
    await Promise.all([a.dispose(), b.dispose()]);
  }
});

test("RDB Refresh updates another reader's open Schema and preserves its address on reload", async ({
  browser,
  workspaceURL,
  workspaceDataDir,
  modelProvider,
}, info) => {
  const owner = await browser.newContext({
    baseURL: workspaceURL,
    colorScheme: "light",
    viewport: { width: 1424, height: 900 },
  });
  const peer = await browser.newContext({ baseURL: workspaceURL });
  try {
    await setupAccounts(owner.request, peer.request, modelProvider);
    const { workspace } = await invoke(
      owner.request,
      accountCommands.getSession,
      {},
    );
    const ownerPage = await owner.newPage();
    const peerPage = await peer.newPage();
    for (const page of [ownerPage, peerPage]) {
      await page.goto("/data/workspace");
      await expect(
        page.getByRole("heading", { name: "Schemas" }),
      ).toBeVisible();
    }
    async function refresh(page: typeof ownerPage, changed: boolean) {
      const panel = page.getByRole("region", { name: "Database details" });
      await panel.getByRole("button", { name: "More", exact: true }).click();
      const call = page.waitForResponse(
        (res) =>
          new URL(res.url()).pathname === "/api/commands/rdb.refreshStructure",
      );
      await page
        .getByRole("menuitem", { name: "Refresh", exact: true })
        .click();
      const response = await call;
      expect(response.ok()).toBe(true);
      expect(response.request().postDataJSON()).toEqual({
        rdbId: workspace.id,
      });
      expect(
        rdbCommands.refreshStructure.output.parse(await response.json()),
      ).toMatchObject({ rdbId: workspace.id, schema_changed: changed });
    }
    await refresh(peerPage, false);
    await peerPage
      .getByRole("button")
      .filter({ has: peerPage.getByText("public", { exact: true }) })
      .click();
    const screen = peerPage.locator('[data-slot="schema-screen"]');
    await expect(screen.getByText("No tables yet")).toBeVisible();
    const sql = await fixtureDatabase(workspaceDataDir);
    try {
      await sql`create table public.ledger_refresh(id integer)`;
    } finally {
      await sql.end();
    }
    const fail = gate();
    const success = gate();
    let requests = 0;
    await ownerPage.route(
      `**/api/commands/${rdbCommands.refreshStructure.name}`,
      async (route) => {
        expect(route.request().postDataJSON()).toEqual({
          rdbId: workspace.id,
        });
        if (++requests === 1) {
          await fail.wait;
          await route.fulfill(failRead);
        } else {
          await success.wait;
          await route.continue();
        }
      },
    );
    try {
      const panel = ownerPage.getByRole("region", { name: "Database details" });
      const status = panel.getByRole("status").filter({
        hasText: "Refreshing database structure…",
      });
      const error = panel.getByRole("alert").filter({
        hasText: "Couldn't refresh the database structure.",
      });
      await panel.getByRole("button", { name: "More", exact: true }).click();
      await clickClock(
        ownerPage.getByRole("menuitem", { name: "Refresh", exact: true }),
      );
      const first = await expectVisibleAt(status);
      await expect(
        panel.getByRole("heading", { name: "Schemas" }),
      ).toBeVisible();
      await expect(
        screen.getByText("ledger_refresh", { exact: true }),
      ).toHaveCount(0);
      fail.release();
      const failed = await expectVisibleAt(error);
      const retry = error.getByRole("button", { name: "Try again" });
      await clickClock(retry);
      const retryFirst = await expectVisibleAt(status);
      await captureWidths(ownerPage, info, "rdb-refresh-running");
      const response = ownerPage.waitForResponse(
        (res) =>
          new URL(res.url()).pathname ===
          `/api/commands/${rdbCommands.refreshStructure.name}`,
      );
      success.release();
      const settled = await response;
      expect(settled.ok()).toBe(true);
      expect(
        rdbCommands.refreshStructure.output.parse(await settled.json()),
      ).toMatchObject({ rdbId: workspace.id, schema_changed: true });
      const peerTable = screen.getByText("ledger_refresh", { exact: true });
      await expect(peerTable).toBeVisible();
      await expect(status).toHaveCount(0);
      await expect(error).toHaveCount(0);
      const complete = await expectVisibleAt(
        panel.getByRole("heading", { name: "Schemas" }),
      );
      expect(requests).toBe(2);
      console.log(
        JSON.stringify({
          flow: "rdb-refresh",
          first,
          failed,
          retryFirst,
          complete,
        }),
      );
    } finally {
      fail.release();
      success.release();
    }
    await expect(
      ownerPage
        .getByRole("button")
        .filter({ has: ownerPage.getByText("public", { exact: true }) }),
    ).toContainText("1 table");
    await peerPage.reload();
    await expect(peerPage).toHaveURL(
      new URL("/data/workspace/schemas/public", workspaceURL).href,
    );
    await peerPage.screenshot({
      path: test.info().outputPath("refresh-peer-schema.png"),
    });
  } finally {
    await Promise.all([owner.close(), peer.close()]);
  }
});
