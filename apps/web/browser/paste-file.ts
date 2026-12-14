import type { Locator } from "@playwright/test";

export async function pasteFile(
  field: Locator,
  name: string,
  content: string,
  focus = true,
) {
  if (focus) await field.click();
  await field.evaluate(
    (el, payload) => {
      const transfer = new DataTransfer();
      transfer.items.add(
        new File([payload.content], payload.name, { type: "text/plain" }),
      );
      const event = new ClipboardEvent("paste", {
        clipboardData: transfer,
        bubbles: true,
        cancelable: true,
      });
      el.dispatchEvent(event);
    },
    { name, content },
  );
}
