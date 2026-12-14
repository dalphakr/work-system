import { expect, userEvent, within } from "storybook/test";

/** P-119. A sent reference occupies its original position and adds no tab stop. */
export function checkSentSkillReply(expectedText: string) {
  return async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    const list = canvasElement.querySelector<HTMLElement>(
      '[data-slot="reply-list"]',
    );
    if (!list) throw new Error("Expected the thread's reply list");
    const row = within(list).getByRole("article");
    const body = row.querySelector<HTMLElement>('[data-slot="thread-body"]');
    if (!body) throw new Error("Expected the sent prompt body");

    const chip = body.querySelector('[data-slot="composer-skill-chip"]');
    await expect(chip).toBeVisible();
    await expect(chip).toHaveTextContent(/^design-review$/u);
    await expect(body.textContent).toBe(expectedText);
    await expect(within(body).queryByRole("link")).not.toBeInTheDocument();
    await expect(within(body).queryByRole("button")).not.toBeInTheDocument();

    const replies = within(canvasElement).getByRole("tab", {
      name: /^Replies/u,
    });
    const reaction = within(row).getByRole("button", { name: "Add reaction" });
    replies.focus();
    await userEvent.tab();
    await expect(reaction).toHaveFocus();
    await userEvent.tab({ shift: true });
    await expect(replies).toHaveFocus();
  };
}
