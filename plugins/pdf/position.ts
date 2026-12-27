import { z } from "zod";
import {
  type Layout,
  rowFor,
  rowIndex,
  type Settings,
  type Size,
} from "./layout.ts";

// The host binds the state to a member, frame, resource and release.
// Don't store paths, document text, URLs or search terms.
const position = z.object({
  v: z.literal(1),
  page: z.int().positive(),
  y: z.number().min(0).max(1),
  x: z.number().min(0).max(1),
  zoom: z.union([
    z.number().min(0.25).max(5),
    z.enum(["auto", "fit-width", "fit-page"]),
  ]),
  view: z.enum(["continuous", "single", "two"]).default("continuous"),
  rotation: z
    .union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)])
    .default(0),
  thumbnails: z.boolean().optional(),
  atTop: z.boolean(),
});

export type Anchor = { page: number; x: number; y: number; atTop: boolean };
declare global {
  interface Window {
    openai?: {
      widgetState: unknown;
      setWidgetState(value: Anchor & Settings & { v: 1 }): Promise<void>;
    };
  }
}

export function readPosition(total: number, requested?: number) {
  const saved = position.safeParse(window.openai?.widgetState).data;
  if (!saved || saved.page > total) return;
  if (requested !== undefined && requested !== saved.page) return;
  return saved;
}

export function remember(point: Anchor, settings: Settings) {
  const { thumbnails, ...view } = settings;
  const { page, x, y, atTop } = point;
  void window.openai
    ?.setWidgetState({
      v: 1,
      page,
      x,
      y,
      atTop,
      ...view,
      ...(thumbnails !== undefined && { thumbnails }),
    })
    .catch(() => {});
}

const mark = 0.35;
export function measure(
  layout: Layout,
  viewport: Size,
  top: number,
  left: number,
): Anchor {
  const y = top + viewport.height * mark;
  const bottom = layout.height - viewport.height;
  const row =
    layout.rows[
      top > 0 && top >= bottom - 1
        ? layout.rows.length - 1
        : rowIndex(layout.rows, y)
    ];
  return {
    page: row?.sheets[0]?.page ?? 1,
    y: row ? Math.min(1, Math.max(0, (y - row.top) / row.height)) : 0,
    x: Math.min(
      1,
      Math.max(0, left / Math.max(1, layout.width - viewport.width)),
    ),
    atTop: top <= 0,
  };
}

export function restore(
  layout: Layout,
  viewport: Size,
  settings: Settings,
  point: Anchor,
) {
  const row = rowFor(layout, point.page, settings.view);
  return {
    top: !row
      ? 0
      : point.atTop
        ? Math.max(0, row.top - 24)
        : row.top + row.height * point.y - viewport.height * mark,
    left: point.x * (layout.width - viewport.width),
  };
}
