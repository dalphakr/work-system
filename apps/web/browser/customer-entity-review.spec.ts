import { writeFile } from "node:fs/promises";
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  dataPullCommands,
  dataUploadReceipt,
} from "@work-system/protocol/data-pulls";
import {
  entitySnapshot,
  listEntities,
  saveEntity,
} from "@work-system/protocol/entities";
import { openSession } from "./device-data-session";
import { withInsertFixture } from "./table-insert.fixture.mjs";

function response(page: Page, command: string) {
  return page.waitForResponse(
    (result) =>
      result.request().method() === "POST" &&
      result.url().endsWith("/" + command),
  );
}

function measureForeignKey(address: Locator) {
  return address.evaluate((text) => {
    const row = text.closest("li");
    const list = row?.closest("ul");
    const badge = row?.querySelector('[data-slot="badge"]');
    if (!list || !badge) throw new Error("Missing Entity link or badge.");
    const bounds = list.getBoundingClientRect();
    const textRects = (element: Element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return [...range.getClientRects()].filter(({ width }) => width > 0);
    };
    const inBounds = (rect: DOMRect, container: DOMRect) =>
      rect.left >= container.left - 1 &&
      rect.right <= container.right + 1 &&
      rect.top >= container.top - 1 &&
      rect.bottom <= container.bottom + 1;
    const readable = (element: Element, rects: DOMRect[]) =>
      rects.length > 0 &&
      rects.every((rect) => {
        const owner = element.getBoundingClientRect();
        return (
          inBounds(rect, owner) &&
          inBounds(rect, bounds) &&
          [0.1, 0.5, 0.9].every((position) =>
            element.contains(
              document.elementFromPoint(
                rect.left + rect.width * position,
                rect.top + rect.height / 2,
              ),
            ),
          )
        );
      });
    const addressRects = textRects(text);
    const badgeBounds = badge.getBoundingClientRect();
    return {
      addressReadable: readable(text, addressRects),
      badgeReadable:
        inBounds(badgeBounds, bounds) && readable(badge, textRects(badge)),
      addressLines: new Set(addressRects.map(({ top }) => top)).size,
      badgeBelowAddress: badgeBounds.top >= text.getBoundingClientRect().bottom,
      listWidth: bounds.width,
    };
  });
}

test("08 10.1 records a Customer definition, reviews its YAML beside deals and shows the approved foreign key", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, rdb, branch, origin, author, reader, invoke }) => {
      await author.stageCustomerDeals();
      const writer = await browser.newContext();
      const reviewer = await browser.newContext();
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
        const database = `${origin}/data/workspace`;
        const entitiesPath = database + "/entities";
        await A.setViewportSize({ width: 1424, height: 860 });
        await A.goto(database);
        const picker = A.locator('[data-slot="data-branch-selector"]').first();
        if (!(await picker.isVisible()))
          await A.getByRole("button", { name: "Structured Data", exact: true })
            .first()
            .click();
        await picker.getByRole("button", { name: "Original" }).click();
        await A.getByPlaceholder("Search issues").fill("FLOW-001");
        await A.getByRole("option", { name: /FLOW-001.*Preview/ }).click();
        await A.getByRole("button", { name: "Entities", exact: true })
          .first()
          .click();
        await expect(A).toHaveURL(entitiesPath);
        const entities = A.locator('[data-slot="entities-screen"]');
        const newEntity = entities
          .getByRole("button", { name: "New entity", exact: true })
          .first();
        const dialog = A.getByRole("dialog", {
          name: "New entity",
          exact: true,
        });

        async function fillDefinition() {
          await newEntity.click();
          await dialog.getByLabel("Name", { exact: true }).fill("customer");
          await dialog
            .getByLabel("Display name", { exact: true })
            .fill("Customer");
          await dialog.getByLabel(/Description/).fill("Customer directory");
          await dialog
            .getByRole("combobox", { name: "Key table", exact: true })
            .fill("public.customers");
          await A.getByRole("option", {
            name: "public.customers",
            exact: true,
          }).click();
          await dialog.locator("#new-entity-key-columns").fill("id");
          await A.getByRole("option", { name: "id", exact: true }).click();
          await expect(
            dialog
              .locator('[data-slot="combobox-chip"]')
              .filter({ hasText: /^id$/ }),
          ).toBeVisible();
          await dialog.getByRole("combobox", { name: /Label column/ }).click();
          await A.getByRole("option", { name: "name", exact: true }).click();
          await dialog.getByLabel(/Synonyms/).fill("client");
        }

        let records = 0;
        A.on("request", (request) => {
          if (request.url().endsWith("/local.data.record")) records++;
        });
        await fillDefinition();
        const calculation = response(A, "entity.save");
        const recording = response(A, "local.data.record");
        await dialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        const calculated = await calculation;
        expect(calculated.ok()).toBe(true);
        expect(calculated.request().postDataJSON()).toMatchObject({
          branch,
          rdb,
          name: "customer",
          definition: {
            key_schema: "public",
            key_table: "customers",
            key_columns: ["id"],
            label_column: "name",
          },
        });
        const { changes: proposed } = saveEntity.output.parse(
          await calculated.json(),
        );
        expect(proposed).toHaveLength(1);
        expect(proposed[0]?.before).toBeNull();
        const recorded = await recording;
        expect(recorded.ok()).toBe(true);
        expect(recorded.request().postDataJSON().changes).toEqual(proposed);
        await expect(A).toHaveURL(database + "/local-changes/FLOW-001");
        const staged = (await author.list()).changes;
        const entity = staged.find((change) => change.op === "entity");
        if (!entity)
          throw new Error("The device did not record the Entity change.");
        const snapshot = entitySnapshot.parse(entity.after);
        expect(entity.targetId).not.toBe(snapshot.id);
        const deal = staged.find(
          (change) => change.op === "insert" && change.tableName === "deals",
        );
        if (!deal) throw new Error("The device did not record the deals row.");

        await A.goto(entitiesPath);
        await fillDefinition();
        const unchanged = response(A, "entity.save");
        await dialog
          .getByRole("button", { name: "Create", exact: true })
          .click();
        expect(
          saveEntity.output.parse(await (await unchanged).json()).changes,
        ).toEqual([]);
        await expect(dialog).toHaveCount(0);
        expect(records).toBe(1);
        expect((await author.list()).changes).toEqual(staged);
        await B.goto(entitiesPath);
        await expect(
          B.getByText("No entities yet", { exact: true }),
        ).toBeVisible();

        await A.goto(database + "/local-changes/FLOW-001");
        await A.getByRole("button", {
          name: "Open issue",
          exact: true,
        }).click();
        const reply = A.getByRole("textbox", { name: "Reply..." });
        await reply.click();
        await A.getByRole("tab", { name: "PR", exact: true }).click();
        for (const target of ["customer", "deals"])
          await expect(
            A.getByRole("checkbox", { name: "Include " + target, exact: true }),
          ).toBeChecked();
        await reply.fill("Add deals and Customer");
        await A.getByRole("tab", {
          name: "Ready for review",
          exact: true,
        }).click();
        const upload = response(A, "local.data.upload");
        await A.getByRole("button", { name: "Send", exact: true }).click();
        const uploaded = await upload;
        expect(uploaded.ok()).toBe(true);
        expect(uploaded.request().postDataJSON().targetIds.sort()).toEqual(
          [entity.targetId, deal.targetId].sort(),
        );
        const receipt = dataUploadReceipt.parse(await uploaded.json());
        expect(receipt.accepted).toContainEqual({
          id: entity.id,
          version: entity.version,
        });
        const pullId = receipt.requestId;

        await B.goto(origin + "/#/pull-request/" + pullId);
        const targets = B.locator('[data-slot="data-changes"]');
        const entityResponse = response(B, "dataDiff.get");
        await targets
          .getByRole("button", { name: "customer", exact: true })
          .click();
        const result = await entityResponse;
        expect(result.ok()).toBe(true);
        expect(result.request().postDataJSON()).toMatchObject({
          pullRequestId: pullId,
          rdb,
          schema: "public",
          entity: "customer",
        });
        expect(result.request().postDataJSON()).not.toHaveProperty("table");
        const definition = dataPullCommands.diff.output.parse(
          await result.json(),
        );
        expect(definition.dataVersion).toBe(receipt.dataVersion);
        expect(definition.changes[0]).toMatchObject({
          targetId: entity.targetId,
          before: null,
          after: snapshot,
        });
        await expect(
          B.locator("diffs-container").getByText(/label_column: name/),
        ).toBeVisible();
        await B.screenshot({ path: info.outputPath("customer-yaml.png") });
        const dealResponse = response(B, "dataDiff.get");
        await targets
          .getByRole("button", { name: "deals", exact: true })
          .click();
        const deals = dataPullCommands.diff.output.parse(
          await (await dealResponse).json(),
        );
        expect(deals.dataVersion).toBe(receipt.dataVersion);
        expect(
          deals.changes.find((change) => change.op === "insert"),
        ).toMatchObject({
          targetId: deal.targetId,
          after: { customer_id: { text: "7" } },
        });
        await expect(
          B.getByText("customer_id", { exact: true }).last(),
        ).toBeVisible();
        const approved = response(B, "thread.create");
        await B.getByRole("button", { name: "Approve", exact: true }).click();
        expect((await approved).ok()).toBe(true);
        const merged = response(B, "pullRequest.merge");
        await B.getByRole("button", {
          name: "Merge pull request",
          exact: true,
        }).click();
        expect((await merged).ok()).toBe(true);

        const loaded = response(B, "entity.list");
        await B.goto(entitiesPath);
        const live = listEntities.output.parse(await (await loaded).json());
        expect(live.entities).toContainEqual(
          expect.objectContaining({
            id: snapshot.id,
            name: "customer",
            links: [
              {
                kind: "foreign_key",
                schema_name: "public",
                table_name: "deals",
                columns: ["customer_id"],
              },
            ],
          }),
        );
        await B.getByRole("button", {
          name: /Customer.*public.customers/,
        }).click();
        const entityScreen = B.locator(
          '[data-slot="entity-definition-screen"]',
        );
        // Keep the former narrow content widths while the sidebar overlays the Tab Area.
        await B.addStyleTag({
          content: `
            @media (width < 1024px) {
              .ws-pane:has([data-slot="entity-definition-screen"]) {
                max-width: calc(100vw - 304px);
              }
            }
          `,
        });
        const address = entityScreen.getByText("public.deals.customer_id", {
          exact: true,
        });
        const links = address.locator("..");
        await expect(
          links.getByText("Foreign key", { exact: true }),
        ).toBeVisible();
        const foreignKeyLayout = [];
        for (const width of [1424, 710, 480]) {
          await B.setViewportSize({ width, height: 860 });
          await expect
            .poll(() => measureForeignKey(address))
            .toMatchObject({
              addressReadable: true,
              badgeReadable: true,
              ...(width === 480 ? { badgeBelowAddress: true } : {}),
            });
          const layout = await measureForeignKey(address);
          if (width === 480) expect(layout.addressLines).toBeGreaterThan(1);
          foreignKeyLayout.push({ width, ...layout });
          await B.screenshot({
            path: info.outputPath(`customer-links-${width}.png`),
          });
        }
        const originalDeals = await invoke(b, "table.rows", {
          rdb,
          schema: "public",
          table: "deals",
        });
        const originalCustomerId = originalDeals.rows[0]?.values.customer_id;
        expect(originalCustomerId).toBe("7");
        await writeFile(
          info.outputPath("receipt.json"),
          JSON.stringify({
            branch,
            rdb,
            pullId,
            dataVersion: receipt.dataVersion,
            entity: { id: snapshot.id, targetId: entity.targetId },
            deals: deal.targetId,
            originalCustomerId,
            foreignKeyLayout,
            accepted: receipt.accepted,
          }),
        );
      } finally {
        await Promise.all([writer.close(), reviewer.close()]);
      }
    },
    { readerIsMember: true },
  );
});
