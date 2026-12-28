// Use the selected weight for every label, even before a bar is selected.
export function barTicks(width: number, labels: number[]) {
  const band = width / labels.length;
  const centers = labels.map((size, i) => {
    const half = Math.min(size, width) / 2;
    return Math.max(half, Math.min(width - half, (i + 0.5) * band));
  });
  let step = 1;
  for (; step < centers.length; step++) {
    let end = -Infinity;
    let fits = true;
    for (let i = 0; i < centers.length; i += step) {
      const half = (labels[i] ?? 0) / 2;
      const center = centers[i] ?? 0;
      if (center - half < end + 8) {
        fits = false;
        break;
      }
      end = center + half;
    }
    if (fits) break;
  }
  return { centers, interval: step - 1 };
}

export function valueTicks(values: number[]) {
  let low = 0;
  let high = 0;
  for (const value of values) {
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  const target = (high - low) / 5;
  const unit = 10 ** Math.floor(Math.log10(target));
  if (!unit || !Number.isFinite(unit)) return;
  const step = unit * ([1, 2, 5].find((n) => n * unit >= target) ?? 10);
  const first = Math.floor(low / step);
  const last = Math.ceil(high / step);
  if (!Number.isFinite(first * step) || !Number.isFinite(last * step)) return;
  return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step);
}

export function reportColumns(width: number, widths: number[]) {
  if (widths.length < 2 || !width) return { sizes: [width], starts: [1] };
  const key = Math.min(Math.ceil(width * 0.4), widths[0] ?? 0);
  const pane = width - key;
  const sizes = [key];
  const starts: number[] = [];
  // Reserve the header arrows inside each group. A single oversize value
  // wraps within its own page rather than being cut off at the scroll limit.
  for (let start = 1; start < widths.length; ) {
    starts.push(start);
    const before = start > 1 ? 34 : 0;
    let end = start;
    let used = before;
    while (end < widths.length) {
      const next = used + (widths[end] ?? 0);
      if (end > start && next + (end + 1 < widths.length ? 34 : 0) > pane)
        break;
      used = next;
      end++;
    }
    // Balance a final singleton when the preceding group has room to split.
    if (end - start >= 3 && end === widths.length - 1) {
      end--;
      used -= widths[end] ?? 0;
    }
    const after = end < widths.length ? 34 : 0;
    const extra = (pane - used - after) / (end - start);
    let remaining = pane;
    for (let i = start; i < end; i++) {
      const size =
        i === end - 1
          ? remaining
          : (widths[i] ?? 0) +
            Math.round((i - start + 1) * extra) -
            Math.round((i - start) * extra) +
            (i === start ? before : 0);
      sizes.push(size);
      remaining -= size;
    }
    start = end;
  }
  return { sizes, starts };
}

// Coordinates are relative to the unshifted transcript viewport. Leave the
// channel edge and the rounded top of the sheet clear of partial blocks.
export function postedRange(
  space: number,
  author: number,
  blockEnds: Iterable<number>,
  earlierAuthors: Iterable<number>,
) {
  const start = 12;
  const end = space - 10;
  let last = author;
  for (const bottom of blockEnds) {
    if (bottom - author > end - start) break;
    last = Math.max(last, bottom);
  }
  if (last === author) return null;
  let first = author;
  for (const top of earlierAuthors) {
    if (last - top > end - start || top < start - 1) break;
    first = top;
  }
  const shift = Math.max(
    start - first,
    Math.min(0, end - last, start + 24 - first),
  );
  return { first, last, shift: Math.round(shift) };
}
