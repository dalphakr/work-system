export type FrameRect = [number, number, number, number];
export interface FramePageLayout {
  full: FrameRect;
  clip: FrameRect;
  rounded: [number, number, number, number, number][];
  viewportWidth: number;
}
export interface InnerFramePage {
  layout: FramePageLayout;
  viewportHeight: number;
}
export function measureFramePage(
  frame: HTMLIFrameElement,
  inner?: InnerFramePage,
): FramePageLayout | null;
export function watchFramePage(
  frame: HTMLIFrameElement,
  update: () => void,
): () => void;
