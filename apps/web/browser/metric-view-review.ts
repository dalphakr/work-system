import { writeFile } from "node:fs/promises";
import {
  type Browser,
  expect,
  type Page,
  type TestInfo,
} from "@playwright/test";
import {
  type dataChange,
  dataPullCommands,
  dataUploadReceipt,
} from "@work-system/protocol/data-pulls";
import { getMetricView } from "@work-system/protocol/metrics";
import { tableCommands } from "@work-system/protocol/rdb-structure";
import type { z } from "zod";
import { openSession } from "./device-data-session";

type Change = z.output<typeof dataChange>;
type Metric = Extract<Change, { op: "metric_view" }>;
type Member = { id: string; state: { headers: Headers } };

function response(page: Page, command: string) {
  return page.waitForResponse(
    (result) =>
      result.request().method() === "POST" &&
      result.url().endsWith(`/${command}`),
  );
}

export async function verifyMetricReview({
  browser,
  page,
  a,
  b,
  rdb,
  branch,
  origin,
  author,
  reader,
  invoke,
  entry,
  yaml,
  info,
}: {
  browser: Browser;
  page: Page;
  a: Member;
  b: Member;
  rdb: string;
  branch: string;
  origin: string;
  author: {
    insert: (table: string, values: { name: string }) => Promise<void>;
    list: () => Promise<{ hash: string; changes: Change[] }>;
  };
  reader: { discovery: NonNullable<Parameters<typeof openSession>[3]> };
  invoke: (member: Member, command: string, input: unknown) => Promise<unknown>;
  entry: Pick<Metric, "id" | "version" | "targetId" | "after">;
  yaml: string;
  info: Pick<TestInfo, "outputPath">;
}) {
  const labelLine = /^ +label: .+$/m.exec(yaml)?.[0].trim();
  if (!labelLine) throw new Error("Missing sales label in the saved YAML.");
  await author.insert("people", { name: "Unselected edit" });
  const staged = await author.list();
  const sales = staged.changes.find(
    (change) =>
      change.op === "metric_view" && change.targetId === entry.targetId,
  );
  if (!sales) throw new Error("Missing saved sales change.");
  const retained = staged.changes.filter(
    (change) => change.targetId !== sales.targetId,
  );
  expect(retained).toHaveLength(1);
  expect(retained[0]).toMatchObject({ op: "insert", tableName: "people" });
  expect(sales).toMatchObject({
    ...entry,
    op: "metric_view",
    before: null,
    after: { yaml },
    recordedBy: a.id,
  });
  const original = () =>
    invoke(b, "metricView.get", {
      rdb,
      branch: "original",
      local_changes: [],
      name: "sales",
    });
  await expect(original()).rejects.toMatchObject({ code: "not_found" });
  const reviewer = await browser.newContext();
  try {
    const B = await openSession(
      reviewer,
      origin,
      b.state.headers,
      reader.discovery,
    );
    await page.goto(`${origin}/data/workspace/local-changes/FLOW-001`);
    await expect(
      page.locator("diffs-container").getByText(labelLine),
    ).toBeVisible();
    await page.screenshot({
      path: info.outputPath("sales-device-changes.png"),
    });
    await page
      .getByRole("button", {
        name: "Open issue",
        exact: true,
      })
      .click();
    await page
      .getByRole("button", {
        name: "Open data PR composer",
        exact: true,
      })
      .click();
    const reply = page.getByRole("textbox", { name: "Reply..." });
    await expect(
      page.getByRole("checkbox", { name: "Include sales", exact: true }),
    ).toBeChecked();
    const includePeople = page.getByRole("checkbox", {
      name: "Include people",
      exact: true,
    });
    await expect(includePeople).toBeChecked();
    await includePeople.click();
    await expect(includePeople).not.toBeChecked();
    await reply.fill("Review sales revenue");
    await page
      .getByRole("tab", {
        name: "Ready for review",
        exact: true,
      })
      .click();
    const upload = response(page, "local.data.upload");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const uploaded = await upload;
    expect(uploaded.ok()).toBe(true);
    expect(uploaded.request().postDataJSON()).toMatchObject({
      rdb,
      branch,
      expectedMemberId: a.id,
      baseHash: staged.hash,
      targetIds: [sales.targetId],
      draft: false,
    });
    const receipt = dataUploadReceipt.parse(await uploaded.json());
    expect(receipt.accepted).toEqual([
      { id: sales.id, version: sales.version },
    ]);
    expect((await author.list()).changes).toEqual(retained);
    const pullRequestId = receipt.requestId;
    await B.goto(`${origin}/#/pull-request/${pullRequestId}`);
    const diff = response(B, "dataDiff.get");
    await B.locator('[data-slot="data-changes"]')
      .getByRole("button", { name: "sales", exact: true })
      .click();
    const loaded = await diff;
    expect(loaded.ok()).toBe(true);
    expect(loaded.request().postDataJSON()).toEqual({
      pullRequestId,
      rdb,
      metric_view: "sales",
      cursor: 0,
    });
    const diffPage = dataPullCommands.diff.output.parse(await loaded.json());
    expect(diffPage.dataVersion).toBe(receipt.dataVersion);
    expect(diffPage.changes).toHaveLength(1);
    expect(diffPage.changes[0]).toMatchObject({
      id: sales.id,
      version: sales.version,
      targetId: sales.targetId,
      before: null,
      after: { yaml },
    });
    await expect(
      B.locator("diffs-container").getByText(labelLine),
    ).toBeVisible();
    await B.screenshot({ path: info.outputPath("sales-review-yaml.png") });
    const approval = response(B, "thread.create");
    await B.getByRole("button", { name: "Approve", exact: true }).click();
    const approved = await approval;
    expect(approved.ok()).toBe(true);
    expect(approved.request().postDataJSON()).toMatchObject({
      parentThreadId: pullRequestId,
      review: { data_version: receipt.dataVersion, verdict: "approve" },
    });
    const merge = response(B, "pullRequest.merge");
    await B.getByRole("button", {
      name: "Merge pull request",
      exact: true,
    }).click();
    const merged = await merge;
    expect(merged.ok()).toBe(true);
    expect(merged.request().postDataJSON()).toEqual({
      pullRequestId,
      expectedDataVersion: receipt.dataVersion,
    });
    expect(getMetricView.output.parse(await original()).yaml).toBe(yaml);
    const people = tableCommands.rows.output.parse(
      await invoke(b, "table.rows", { rdb, schema: "public", table: "people" }),
    );
    expect(
      people.rows.some(({ values }) => values.name === "Unselected edit"),
    ).toBe(false);
    await writeFile(
      info.outputPath("sales-pr-receipt.json"),
      JSON.stringify(
        {
          branch,
          rdb,
          pullRequestId,
          dataVersion: receipt.dataVersion,
          selectedTargetId: sales.targetId,
          accepted: receipt.accepted,
          retained: retained.map(({ id, version, targetId }) => ({
            id,
            version,
            targetId,
          })),
          yaml,
          diffStatus: loaded.status(),
          approvalStatus: approved.status(),
          mergeStatus: merged.status(),
        },
        null,
        2,
      ),
    );
  } finally {
    await reviewer.close();
  }
}
