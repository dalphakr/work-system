import { expect, test } from "@playwright/test";
import {
  prepareSalesDeals,
  salesYaml,
} from "../../../tests/e2e/issue-metric.fixture.mjs";
import { openSession } from "./device-data-session";
import { verifyMetricReview } from "./metric-view-review";
import { withInsertFixture } from "./table-insert.fixture.mjs";

test("08 10.4 selects the recorded sales definition and reviews its YAML in the same data PR", async ({
  browser,
}, info) => {
  await withInsertFixture(
    async ({ a, b, rdb, branch, db, origin, author, reader, invoke }) => {
      await prepareSalesDeals({ db });
      const { changes } = await invoke(a, "metricView.save", {
        rdb,
        branch,
        local_changes: [],
        name: "sales",
        yaml: salesYaml,
        includeTargetId: true,
      });
      expect(changes).toHaveLength(1);
      await author.recordCalculated(changes);
      const entry = (await author.list()).changes.find(
        (change) => change.op === "metric_view",
      );
      if (!entry) throw new Error("Missing saved sales change.");
      const writer = await browser.newContext();
      try {
        const page = await openSession(
          writer,
          origin,
          a.state.headers,
          author.discovery,
        );
        await verifyMetricReview({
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
          yaml: salesYaml,
          info,
        });
      } finally {
        await writer.close();
      }
    },
    { gitAccess: false, readerIsMember: true },
  );
});
