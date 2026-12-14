import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Registers the Figma text styles as font sizes so they are not merged away with text colors.
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: [
        "paragraph-mini",
        "paragraph-small",
        "paragraph",
        "paragraph-large",
        "heading-1",
        "heading-2",
        "heading-3",
        "heading-4",
        "heading-5",
        "caption",
      ],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
