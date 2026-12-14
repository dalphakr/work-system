import { isAllowedLinkUrl } from "./conversation-links.ts";

export interface LinkInputDraft {
  value: string;
  kind?: "image";
}

export function canApplyLinkInput(input: LinkInputDraft): boolean {
  // A thread reference is a valid link target (01 T-10) but never an image.
  return !input.value || isAllowedLinkUrl(input.value, input.kind === "image");
}
