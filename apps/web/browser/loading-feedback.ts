import {
  expect,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

export const failRead = {
  status: 500,
  json: { error: { code: "internal", message: "QA request failed." } },
};

export function gate() {
  const { promise: wait, resolve: release } = Promise.withResolvers<void>();
  return { wait, release: () => release() };
}

export async function clickClock(target: Locator) {
  await target.evaluate((element) => {
    element.addEventListener(
      "click",
      () => performance.mark("qa-interaction"),
      { capture: true, once: true },
    );
  });
  await target.click();
}

// Upper bound on the first visible frame, measured on the browser clock.
export async function expectVisibleAt(target: Locator) {
  await expect(target).toBeVisible();
  return target.page().evaluate(async () => {
    await new Promise<number>((done) => requestAnimationFrame(done));
    const clicked = performance.getEntriesByName("qa-interaction").at(-1);
    if (!clicked) throw Error("Missing click timestamp");
    return Math.round(performance.now() - clicked.startTime);
  });
}

export async function captureWidths(page: Page, info: TestInfo, name: string) {
  for (const width of [1424, 710, 480]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({
      path: info.outputPath(`${name}-${width}.png`),
      animations: "disabled",
    });
  }
  await page.setViewportSize({ width: 1424, height: 900 });
}
