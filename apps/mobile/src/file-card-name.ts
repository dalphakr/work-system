const segmenter =
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : undefined;

// Both spans remain literal slices of the filename. CSS shortens only the
// first slice so copying the text and opening the file keep the original name.
export function fileCardName(
  name: string,
  width: number,
  measure: (text: string) => number,
) {
  if (width <= 0 || measure(name) <= width) return { at: 0, wrap: false };
  if (!segmenter) return { at: 0, wrap: true };
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const offsets = Array.from(segmenter.segment(stem), (part) => part.index);
  let first = Math.max(0, offsets.length - 4);
  const word =
    Math.max(
      stem.lastIndexOf("-"),
      stem.lastIndexOf("_"),
      stem.lastIndexOf(" "),
    ) + 1;
  if (
    word > 0 &&
    word < (offsets[first] ?? 0) &&
    measure(name.slice(word)) <= width / 2
  ) {
    const index = offsets.indexOf(word);
    if (index !== -1) first = index;
  }
  let start = first;
  while (start > 1 && measure(name.slice(offsets[start - 1])) <= width * 0.46) {
    start--;
  }
  const required = name.slice(offsets[first]);
  const number = name.match(/^\D*?\d+/u)?.[0];
  if (
    number &&
    start < first &&
    measure(`${number}…${name.slice(offsets[start])}`) > width &&
    measure(`${number}…${required}`) <= width
  ) {
    start = first;
  }
  const at = offsets[start] ?? 0;
  const minPrefix = name.slice(0, Math.min(at, offsets[4] ?? at));
  const wrap = !at || measure(`${minPrefix}…${name.slice(at)}`) > width;
  return { at, wrap };
}
