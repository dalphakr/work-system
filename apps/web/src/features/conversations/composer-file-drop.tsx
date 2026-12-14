import { ComposerDropOverlay } from "@work-system/ui/patterns/composer/composer-uploads";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useEffectEvent,
  useState,
} from "react";
import { createPortal } from "react-dom";

/**
 * 01 I-17: files dragged over the area that holds a composer attach to it.
 * In a main or split frame that is the frame. A Drawer or floating tab moves
 * the composer into its footer, so the area is the window's body and footer:
 * the comment list and its composer, never the file or table tab behind it.
 * The editor and an open edit row handle their own drops first.
 */
export function useComposerFileDrop(
  container: RefObject<HTMLElement | null>,
  onFiles: (files: File[]) => void,
  layout?: unknown,
): ReactNode {
  const [area, setArea] = useState<HTMLElement | null>(null);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const dropFiles = useEffectEvent(onFiles);
  // layout changes when the composer renders a different tree, so the area is found again.
  useEffect(() => {
    const element = container.current;
    const footerArea = element?.closest("[data-frame-footer-slot]")
      ?.parentElement?.parentElement;
    const target =
      footerArea instanceof HTMLElement
        ? footerArea
        : element?.closest<HTMLElement>("[data-frame]");
    setArea(target ?? null);
    if (!target) return;
    let depth = 0;
    const carriesFiles = (event: DragEvent) =>
      !!event.dataTransfer?.types.includes("Files");
    const enter = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      depth += 1;
      setDraggingFiles(true);
    };
    const leave = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setDraggingFiles(false);
    };
    const over = (event: DragEvent) => {
      if (carriesFiles(event)) event.preventDefault();
    };
    const finish = () => {
      depth = 0;
      setDraggingFiles(false);
    };
    const drop = (event: DragEvent) => {
      if (event.defaultPrevented || !carriesFiles(event)) return;
      event.preventDefault();
      dropFiles([...(event.dataTransfer?.files ?? [])]);
    };
    target.addEventListener("dragenter", enter);
    target.addEventListener("dragleave", leave);
    target.addEventListener("dragover", over);
    target.addEventListener("drop", finish, true);
    target.addEventListener("drop", drop);
    return () => {
      target.removeEventListener("dragenter", enter);
      target.removeEventListener("dragleave", leave);
      target.removeEventListener("dragover", over);
      target.removeEventListener("drop", finish, true);
      target.removeEventListener("drop", drop);
    };
  }, [container, layout]);
  return draggingFiles && area
    ? createPortal(
        // Frames and window bodies have square corners; the window clips them to its radius.
        <ComposerDropOverlay className="rounded-none" />,
        area,
      )
    : null;
}
