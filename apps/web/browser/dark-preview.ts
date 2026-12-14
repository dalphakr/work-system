import type { Page } from "@playwright/test";

/**
 * Previews the dark design tokens in a browser spec.
 *
 * v0.1 ships no dark mode (02 account and shell defers it), so neither the
 * account settings nor `prefers-color-scheme` change the app theme, and
 * `page.emulateMedia({ colorScheme: "dark" })` leaves it light. The UI's dark
 * tokens apply under a `.dark` root class (globals.css `@custom-variant dark`),
 * so this toggles that class in the page and every child frame, including
 * plugin views. Screenshots taken this way are token previews, not a product
 * setting.
 */
export async function previewDarkTokens(page: Page, dark: boolean) {
  for (const frame of page.frames()) {
    await frame
      .evaluate(
        (on) => document.documentElement.classList.toggle("dark", on),
        dark,
      )
      // A frame can detach between listing and evaluation.
      .catch(() => undefined);
  }
}
