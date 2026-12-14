import type { ElementContent } from "hast";
import { common, createLowlight } from "lowlight";

export type HighlightNode = ElementContent;
export const lowlight = createLowlight(common);

export function highlight(
  code: string,
  language: string,
): HighlightNode[] | undefined {
  const name = language.toLowerCase();
  if (!name || !lowlight.registered(name)) return;
  return lowlight
    .highlight(name, code)
    .children.filter((node) => node.type === "text" || node.type === "element");
}
