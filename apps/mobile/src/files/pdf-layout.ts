// Keep page slots in document coordinates. Only the visible window owns pixels.
const start = 8;
const gap = 12;

export function pageLayout(
  count: number,
  width: number,
  turn: number,
  ratios: ReadonlyMap<number, number>,
) {
  // Unknown pages borrow the first page's aspect ratio until they approach the viewport.
  const fallback = ratios.get(1) ?? 842 / 595;
  const tops = new Float64Array(count + 1);
  tops[0] = start;
  for (let i = 0; i < count; i++) {
    const ratio = ratios.get(i + 1) ?? fallback;
    tops[i + 1] =
      (tops[i] ?? start) + width * (turn % 180 ? 1 / ratio : ratio) + gap;
  }
  const top = (page: number) => tops[page - 1] ?? start;
  const height = (page: number) => top(page + 1) - top(page) - gap;
  function at(y: number) {
    let low = 1;
    let high = count;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (top(middle + 1) > y) high = middle;
      else low = middle + 1;
    }
    return low;
  }
  function windowAt(y: number, viewport: number, preferred?: number) {
    const first = at(y);
    const last = at(y + viewport);
    let current = first;
    let best = 0;
    for (let n = first; n <= last; n++) {
      const visible =
        Math.min(y + viewport, top(n + 1) - gap) - Math.max(top(n), y);
      // A short document can fit several complete pages after a rotation.
      // Retain the requested page when it fits, even if its neighbor is taller.
      if (n === preferred && visible >= height(n) - 1 && visible > 0) {
        current = n;
        break;
      }
      if (visible > best + 1) {
        best = visible;
        current = n;
      }
    }
    return {
      first: Math.max(first - 1, 1),
      last: Math.min(count, last + 1),
      current,
    };
  }
  return { width, turn, top, height, at, windowAt, end: top(count + 1) - gap };
}

export function pageNumber(value: string, count: number) {
  const n = Number(value);
  return /^\d+$/.test(value) && n >= 1 && n <= count ? n : undefined;
}
