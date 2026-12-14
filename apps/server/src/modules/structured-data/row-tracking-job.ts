import {
  type TrackingPass,
  trackOriginalTables,
} from "@work-system/db/original-row-edits";

function describe(pass: TrackingPass) {
  const { busy, unsupported, failed } = pass.skipped;
  return `Row tracking: ${pass.tracked} tracked, skipped ${busy} busy, ${unsupported} unsupported, ${failed} failed, fence ${pass.fence}.`;
}

/** P-279. Attaches row lifetime tracking to original tables without a member
 * request. The first pass finishes before the server takes requests, later
 * passes run every minute for tables created outside the product. Logs the
 * first pass and any later pass that changed something or skipped differently. */
export async function startRowTracking(
  sql: Parameters<typeof trackOriginalTables>[0],
  sqlAvailable: () => Promise<boolean>,
) {
  let last: string | undefined;
  async function track() {
    if (!(await sqlAvailable())) return;
    const pass = await trackOriginalTables(sql);
    const line = describe(pass);
    const skipped = line.slice(line.indexOf("skipped"));
    if (pass.tracked || pass.fence === "created" || skipped !== last)
      console.error(line);
    last = skipped;
  }
  await track().catch(() => console.error("Row tracking pass failed."));
  let running: Promise<void> | undefined;
  const timer = setInterval(() => {
    running ??= track()
      .catch(() => console.error("Row tracking pass failed."))
      .finally(() => {
        running = undefined;
      });
  }, 60_000);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await running;
  };
}
