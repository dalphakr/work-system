// WKWebView may wait for a gesture before reading audio metadata. The
// authorized file bytes are already in memory. Read only PCM frame counts,
// without decoding, allocating a second buffer or starting playback.
export function waveDuration(bytes: Uint8Array): number | undefined {
  if (bytes.byteLength < 44) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tagAt = (offset: number, tag: string) =>
    view.getUint8(offset) === tag.charCodeAt(0) &&
    view.getUint8(offset + 1) === tag.charCodeAt(1) &&
    view.getUint8(offset + 2) === tag.charCodeAt(2) &&
    view.getUint8(offset + 3) === tag.charCodeAt(3);

  if (!tagAt(0, "RIFF") || !tagAt(8, "WAVE")) return;
  const end = view.getUint32(4, true) + 8;
  if (end > view.byteLength) return;
  let offset = 12;
  let rate = 0;
  let frame = 0;
  // Unusual layouts and compressed streams use the media element's parser.
  for (let chunks = 0; offset + 8 <= end && chunks < 256; chunks++) {
    const size = view.getUint32(offset + 4, true);
    const data = offset + 8;
    if (data + size > end) return;
    if (tagAt(offset, "fmt ")) {
      if (size < 16 || frame) return;
      const encoding = view.getUint16(data, true);
      const channels = view.getUint16(data + 2, true);
      const hz = view.getUint32(data + 4, true);
      rate = view.getUint32(data + 8, true);
      frame = view.getUint16(data + 12, true);
      const bits = view.getUint16(data + 14, true);
      if (
        (encoding !== 1 && encoding !== 3) ||
        !rate ||
        !frame ||
        !bits ||
        channels * Math.ceil(bits / 8) !== frame ||
        rate !== hz * frame
      )
        return;
    } else if (tagAt(offset, "data")) {
      if (!frame || !size || size % frame !== 0) return;
      return size / rate;
    }
    offset = data + size + (size % 2);
  }
}
