// Keep the scrubber a single focusable range when it moves above the buttons.
export function splitTimeline(
  width: number,
  times: number,
  buttons: number,
  full: boolean,
) {
  const padding = full ? 16 + 8 : 12 + 2;
  const gaps = 2 * (buttons + 2) + 2 + 2 * 6;
  return width - padding - times - 48 * buttons - gaps < 120;
}

export function videoLayout({
  height,
  top,
  bottom,
  caption,
  full,
  allowBand,
}: {
  height: number;
  top: number;
  bottom: number;
  caption: number;
  full: boolean;
  allowBand: boolean;
}) {
  const end = height - bottom;
  const aboveCaption = end - (caption ? caption + 10 : 0);
  const room = aboveCaption - top;
  const compact = room < 56 + 8;
  const band = !full && allowBand && caption > 0 && room < 48 + 8;
  const lower = band ? end : aboveCaption;
  const center = height / 2;
  const clearance = (compact ? 24 : 28) + 4;
  const fits = center - top >= clearance && center + clearance <= lower;
  return { band, compact, center: fits ? center : (top + lower) / 2 };
}
