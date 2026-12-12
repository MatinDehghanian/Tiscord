// ID3v2.3/2.4 APIC frames. Only hand embedded raster images to the renderer.
export function mp3Cover(bytes: Uint8Array): Blob | undefined {
  const version = bytes[3];
  if (bytes.length < 10 || bytes[0] !== 73 || bytes[1] !== 68 || bytes[2] !== 51 ||
      (version !== 3 && version !== 4) || (bytes[5] & 0x80)) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = (i: number) => bytes[i] * 2 ** 21 + bytes[i + 1] * 2 ** 14 + bytes[i + 2] * 128 + bytes[i + 3];
  const end = Math.min(bytes.length, 10 + size(6));
  let i = 10;
  if (bytes[5] & 0x40) {
    if (end < 14) return;
    i += version === 4 ? size(i) : 4 + view.getUint32(i);
  }
  while (i + 10 <= end) {
    const id = view.getUint32(i);
    const length = version === 4 ? size(i + 4) : view.getUint32(i + 4);
    i += 10;
    if (!length || i + length > end) return;
    if (id === 0x41504943) {
      const frame = bytes.subarray(i, i + length);
      const mimeEnd = frame.indexOf(0, 1);
      if (mimeEnd < 0) return;
      const width = frame[0] === 1 || frame[0] === 2 ? 2 : 1;
      let j = mimeEnd + 2;
      while (j < frame.length && (frame[j] || (width === 2 && frame[j + 1]))) j += width;
      j += width;
      const jpeg = frame[j] === 255 && frame[j + 1] === 216;
      const png = frame[j] === 137 && frame[j + 1] === 80 && frame[j + 2] === 78 && frame[j + 3] === 71;
      if (jpeg || png) return new Blob([frame.slice(j)], { type: jpeg ? "image/jpeg" : "image/png" });
    }
    i += length;
  }
}
